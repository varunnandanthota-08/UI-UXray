const mongoose = require('mongoose')

function isValidObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value)
}

function fail(res, status, message) {
  return res.status(status).json({ success: false, message })
}

function ok(res, status, data) {
  return res.status(status).json({ success: true, data })
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return []
  }

  return value.map(normalizeString).filter(Boolean)
}

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch (_error) {
    return false
  }
}

function handleControllerError(res, error) {
  if (error?.code === 11000) {
    return fail(res, 409, 'A conflicting resource already exists')
  }

  if (error?.statusCode && [400, 403, 404, 409, 503].includes(error.statusCode)) {
    return fail(res, error.statusCode, error.message)
  }

  if (error?.name === 'ValidationError' || error?.name === 'CastError') {
    return fail(res, 400, error.name === 'CastError' ? 'Invalid request data' : error.message)
  }

  if (
    error?.name === 'MongooseError' ||
    (error?.message && (
      error.message.includes('buffering timed out') ||
      error.message.includes('before initial connection is complete')
    ))
  ) {
    return fail(res, 503, 'Database service is unavailable')
  }

  console.error(error)
  return fail(res, 500, 'Internal server error')
}

function parsePaginationParams(query = {}, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const hasPage = query?.page !== undefined && query.page !== ''
  const hasLimit = query?.limit !== undefined && query.limit !== ''
  if (!hasPage && !hasLimit) {
    return { enabled: false, page: 1, limit: defaultLimit, skip: 0 }
  }

  const rawPage = hasPage ? Number(query.page) : 1
  const rawLimit = hasLimit ? Number(query.limit) : defaultLimit

  if (!Number.isInteger(rawPage) || rawPage < 1) {
    return { error: 'page must be a positive integer (>= 1)' }
  }
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > maxLimit) {
    return { error: `limit must be an integer between 1 and ${maxLimit}` }
  }

  return {
    enabled: true,
    page: rawPage,
    limit: rawLimit,
    skip: (rawPage - 1) * rawLimit,
  }
}

function buildPaginationMeta({ page, limit, totalItems }) {
  const safeTotal = Math.max(0, Number(totalItems) || 0)
  const totalPages = Math.max(1, Math.ceil(safeTotal / limit))
  return {
    page,
    limit,
    totalItems: safeTotal,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  }
}

module.exports = {
  buildPaginationMeta,
  fail,
  handleControllerError,
  isHttpUrl,
  isValidObjectId,
  normalizeString,
  normalizeStringArray,
  ok,
  parsePaginationParams,
}
