const db = require('../config/db')
const { verifyAuthToken } = require('../config/jwt')
const RevokedToken = require('../models/RevokedToken')
const User = require('../models/User')

function handleVerifyError(error, res) {
  if (error?.statusCode === 500 || error?.message === 'JWT_SECRET is not configured') {
    return res.status(500).json({ message: 'JWT_SECRET is not configured' })
  }
  const message = error?.name === 'TokenExpiredError'
    ? 'Authentication token has expired'
    : 'Invalid authentication token'
  return res.status(401).json({ message })
}

module.exports = function authMiddleware(req, res, next) {
  const authorization = req.headers?.authorization
  const token = authorization?.startsWith('Bearer ')
    ? authorization.slice(7).trim()
    : null

  if (!token) {
    return res.status(401).json({ message: 'Authentication token is required' })
  }

  let decoded
  try {
    decoded = verifyAuthToken(token)
  } catch (error) {
    return handleVerifyError(error, res)
  }

  const resolvedUserId = decoded?.userId || decoded?.id
  if (!resolvedUserId) {
    return res.status(401).json({ message: 'Invalid authentication token' })
  }

  if (!db.isDatabaseConnected || !db.isDatabaseConnected()) {
    return res.status(503).json({ message: 'Database service is unavailable. Please try again later.' })
  }

  return (async () => {
    try {
      const userQuery = User.findById(resolvedUserId)
      const selectedQuery =
        userQuery && typeof userQuery.select === 'function'
          ? userQuery.select('role isActive tokenVersion courseId cohort enrolledCourseIds name email')
          : userQuery
      const userPromise =
        selectedQuery && typeof selectedQuery.lean === 'function'
          ? selectedQuery.lean()
          : selectedQuery

      const revokedPromise = decoded.jti ? RevokedToken.exists({ jti: decoded.jti }) : Promise.resolve(false)

      const [userSettled, revokedSettled] = await Promise.allSettled([userPromise, revokedPromise])
      if (userSettled.status === 'rejected' || revokedSettled.status === 'rejected') {
        return res.status(503).json({ message: 'Unable to validate authentication session' })
      }
      const user = userSettled.value
      const revoked = revokedSettled.value

      if (!user || user.isActive === false) {
        return res.status(401).json({ message: 'Authentication session is no longer valid' })
      }

      const dbTokenVersion = Number.isFinite(Number(user.tokenVersion)) ? Number(user.tokenVersion) : 0
      const jwtTokenVersion = Number.isFinite(Number(decoded.tokenVersion)) ? Number(decoded.tokenVersion) : 0
      if (jwtTokenVersion !== dbTokenVersion) {
        return res.status(401).json({ message: 'Session has been invalidated. Please sign in again.' })
      }

      if (revoked) {
        return res.status(401).json({ message: 'Session has been logged out. Please sign in again.' })
      }

      const resolvedId = user._id ? user._id.toString() : String(resolvedUserId)
      req.user = {
        ...decoded,
        id: resolvedId,
        userId: resolvedId,
        role: user.role,
        courseId: user.courseId,
        cohort: user.cohort,
        enrolledCourseIds: Array.isArray(user.enrolledCourseIds) ? user.enrolledCourseIds : [],
        tokenVersion: dbTokenVersion,
      }
      return next()
    } catch {
      return res.status(503).json({ message: 'Unable to validate authentication session' })
    }
  })()
}
