const DEV_DEFAULT_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5174',
]

function parseAllowedOrigins(env = process.env) {
  const isProd = env.NODE_ENV === 'production'
  const configured = [
    env.FRONTEND_URL,
    env.FACILITATOR_URL,
    ...(env.CORS_ALLOWED_ORIGINS ? String(env.CORS_ALLOWED_ORIGINS).split(',') : []),
  ]
    .map((o) => (typeof o === 'string' ? o.trim().replace(/\/+$/, '') : ''))
    .filter((o) => o && o !== '*')

  if (isProd) {
    return Array.from(new Set(configured))
  }
  return Array.from(new Set([...DEV_DEFAULT_ORIGINS, ...configured]))
}

function createCorsOriginValidator(env = process.env) {
  const isProd = env.NODE_ENV === 'production'
  const allowedOrigins = parseAllowedOrigins(env)

  return function validateOrigin(origin, callback) {
    if (!origin) {
      return callback(null, true)
    }
    const normalizedOrigin = String(origin).trim().replace(/\/+$/, '')
    if (allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true)
    }
    if (!isProd && /^http:\/\/localhost:\d+$/.test(normalizedOrigin)) {
      return callback(null, true)
    }
    return callback(new Error('Not allowed by CORS'))
  }
}

function createCorsOptions(env = process.env) {
  return {
    origin: createCorsOriginValidator(env),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }
}

module.exports = {
  createCorsOptions,
  createCorsOriginValidator,
  parseAllowedOrigins,
}
