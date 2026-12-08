const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')
const { signAuthToken } = require('../config/jwt')
const { DEFAULT_COHORT, DEFAULT_COURSE_ID } = require('../config/curriculum')

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_NAME_LENGTH = 120
const MAX_EMAIL_LENGTH = 254
const MIN_PASSWORD_LENGTH = 6
const MAX_BCRYPT_PASSWORD_BYTES = 72

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createToken(user) {
  const userId = user._id.toString()
  const courseId = user.courseId || DEFAULT_COURSE_ID
  const cohort = user.cohort || DEFAULT_COHORT
  const enrolledCourseIds =
    Array.isArray(user.enrolledCourseIds) && user.enrolledCourseIds.length > 0
      ? user.enrolledCourseIds
      : [courseId]

  return signAuthToken({
    id: userId,
    userId,
    role: user.role,
    courseId,
    cohort,
    enrolledCourseIds,
    tokenVersion: Number.isFinite(Number(user.tokenVersion)) ? Number(user.tokenVersion) : 0,
  })
}

function userResponse(user) {
  const courseId = user.courseId || DEFAULT_COURSE_ID
  const cohort = user.cohort || DEFAULT_COHORT
  const enrolledCourseIds =
    Array.isArray(user.enrolledCourseIds) && user.enrolledCourseIds.length > 0
      ? user.enrolledCourseIds
      : [courseId]
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    courseId,
    cohort,
    enrolledCourseIds,
    createdAt: user.createdAt,
  }
}

async function register(req, res) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Invalid request body' })
  }

  const { name, email, password, role } = req.body

  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ message: 'Name, email, and password must be valid strings' })
  }

  if (role !== undefined) {
    if (typeof role !== 'string') {
      return res.status(400).json({ message: 'Invalid role' })
    }
    const normalizedRole = role.trim().toLowerCase()
    if (normalizedRole === 'facilitator') {
      return res.status(403).json({ message: 'Facilitator accounts cannot be created via public registration' })
    }
    if (normalizedRole !== 'student') {
      return res.status(400).json({ message: 'Invalid role' })
    }
  }

  const cleanName = name.trim()
  if (cleanName.length < 2 || cleanName.length > MAX_NAME_LENGTH) {
    return res.status(400).json({ message: `Name must be between 2 and ${MAX_NAME_LENGTH} characters` })
  }

  const normalizedEmail = email.trim().toLowerCase()
  if (!normalizedEmail || normalizedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(normalizedEmail)) {
    return res.status(400).json({ message: 'A valid email address is required' })
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` })
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_PASSWORD_BYTES) {
    return res.status(400).json({ message: `Password cannot exceed ${MAX_BCRYPT_PASSWORD_BYTES} bytes` })
  }

  const existingUser = await User.findOne({ email: normalizedEmail })
  if (existingUser) {
    return res.status(409).json({ message: 'An account with this email already exists' })
  }

  try {
    // Public registration always assigns student role and canonical default enrollment
    const user = await User.create({
      name: cleanName,
      email: normalizedEmail,
      password,
      role: 'student',
      courseId: DEFAULT_COURSE_ID,
      cohort: DEFAULT_COHORT,
      enrolledCourseIds: [DEFAULT_COURSE_ID],
      isActive: true,
      tokenVersion: 0,
    })

    return res.status(201).json({ user: userResponse(user) })
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'An account with this email already exists' })
    }

    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: error.message })
    }

    throw error
  }
}

async function login(req, res) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Invalid request body' })
  }

  const { email, password } = req.body

  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ message: 'Email and password must be valid strings' })
  }

  const normalizedEmail = email.trim().toLowerCase()
  if (!normalizedEmail || !password) {
    return res.status(400).json({ message: 'Email and password are required' })
  }

  if (normalizedEmail.length > MAX_EMAIL_LENGTH || Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_PASSWORD_BYTES) {
    return res.status(401).json({ message: 'Invalid email or password' })
  }

  const user = await User.findOne({ email: normalizedEmail }).select('+password')
  const passwordMatches = Boolean(user && user.isActive !== false && (await user.comparePassword(password)))

  if (!passwordMatches) {
    return res.status(401).json({ message: 'Invalid email or password' })
  }

  return res.json({
    user: userResponse(user),
    token: createToken(user),
  })
}

async function getMe(req, res) {
  try {
    const user = await User.findById(req.user.userId)
    if (!user || user.isActive === false) {
      return res.status(404).json({ message: 'User not found' })
    }
    return res.json({ user: userResponse(user) })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: 'Internal server error' })
  }
}

async function logout(req, res) {
  try {
    const allSessions = Boolean(req.body && typeof req.body === 'object' && req.body.allSessions === true)
    if (allSessions) {
      await User.findByIdAndUpdate(req.user.userId, { $inc: { tokenVersion: 1 } })
      return res.json({ message: 'All sessions have been logged out' })
    }

    if (req.user?.jti) {
      const expiresAt = Number.isFinite(Number(req.user.exp))
        ? new Date(Number(req.user.exp) * 1000)
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

      await RevokedToken.findOneAndUpdate(
        { jti: req.user.jti },
        { $set: { jti: req.user.jti, userId: req.user.userId, expiresAt } },
        { upsert: true, new: true },
      )
    }

    return res.json({ message: 'Logged out successfully' })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: 'Internal server error' })
  }
}

async function logoutAll(req, res) {
  try {
    await User.findByIdAndUpdate(req.user.userId, { $inc: { tokenVersion: 1 } })
    return res.json({ message: 'All sessions have been logged out' })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: 'Internal server error' })
  }
}

module.exports = { register, login, getMe, logout, logoutAll, createToken }
