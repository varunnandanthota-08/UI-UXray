const crypto = require('crypto')
const jwt = require('jsonwebtoken')

const JWT_ALGORITHM = 'HS256'
const MIN_JWT_SECRET_BYTES = 32

const KNOWN_PLACEHOLDER_PATTERNS = [
  /^your[_-]?secure[_-]?jwt[_-]?secret/i,
  /^your[_-]?jwt[_-]?secret/i,
  /^changeme/i,
  /^replace[_-]?me/i,
  /^secret$/i,
  /^dev[_-]?secret/i,
  /^test[_-]?secret$/i,
  /example/i,
]

function isPlaceholderJwtSecret(secret) {
  if (typeof secret !== 'string') return true
  const trimmed = secret.trim()
  if (!trimmed) return true
  return KNOWN_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed))
}

function validateJwtConfig({ env = process.env, logger = console } = {}) {
  const secret = env.JWT_SECRET
  const isProd = env.NODE_ENV === 'production'

  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    const msg = 'JWT_SECRET is not configured.'
    if (isProd) {
      throw new Error(msg)
    }
    logger.warn(`[Security Warning] ${msg}`)
    return { valid: false, reason: 'missing' }
  }

  const trimmed = secret.trim()
  const byteLength = Buffer.byteLength(trimmed, 'utf8')
  const placeholder = isPlaceholderJwtSecret(trimmed)

  if (placeholder || byteLength < MIN_JWT_SECRET_BYTES) {
    const reason = placeholder ? 'placeholder' : 'too_short'
    const msg = placeholder
      ? 'JWT_SECRET uses a known placeholder value. Rotate to a cryptographically random >= 256-bit secret.'
      : `JWT_SECRET is shorter than ${MIN_JWT_SECRET_BYTES} bytes (${byteLength} bytes). Use >= 256-bit random secret.`

    if (isProd) {
      throw new Error(msg)
    }
    logger.warn(`[Security Warning] ${msg}`)
    return { valid: false, reason }
  }

  return { valid: true }
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    const error = new Error('JWT_SECRET is not configured')
    error.statusCode = 500
    throw error
  }
  if (process.env.NODE_ENV === 'production' && isPlaceholderJwtSecret(secret)) {
    const error = new Error('JWT_SECRET configuration is invalid for production')
    error.statusCode = 500
    throw error
  }
  return secret
}

function signAuthToken(payload, { expiresIn = '7d' } = {}) {
  const secret = getJwtSecret()
  const jti = crypto.randomUUID()
  return jwt.sign(
    { ...payload, jti },
    secret,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn,
    },
  )
}

function verifyAuthToken(token) {
  const secret = getJwtSecret()
  return jwt.verify(token, secret, {
    algorithms: [JWT_ALGORITHM],
  })
}

module.exports = {
  JWT_ALGORITHM,
  MIN_JWT_SECRET_BYTES,
  getJwtSecret,
  isPlaceholderJwtSecret,
  signAuthToken,
  validateJwtConfig,
  verifyAuthToken,
}
