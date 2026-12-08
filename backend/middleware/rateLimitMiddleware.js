/**
 * Configurable In-Memory Endpoint Rate Limiter (SEC-11)
 *
 * Single-instance limitation: stores counters in process memory (Map).
 * Multi-instance strategy: swap the store interface with a shared MongoDB atomic
 * $inc / $setOnInsert window collection or Redis store when scaling horizontally.
 * Kept strictly separate from Gemini/Figma provider cooldown state (FigmaRateLimitState).
 */

function parsePositiveInt(val, fallback) {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function parseTrustProxy(val) {
  if (val === undefined || val === null || val === '') return false
  const trimmed = String(val).trim().toLowerCase()
  if (trimmed === 'false' || trimmed === '0') return false
  if (trimmed === 'true') return true
  if (/^\d+$/.test(trimmed)) return Number(trimmed)
  return String(val).trim()
}

const MAX_RATE_LIMIT_BUCKETS = 10000

function createRateLimiter({
  name = 'api',
  windowMs = 15 * 60 * 1000,
  max = 100,
  maxBuckets = MAX_RATE_LIMIT_BUCKETS,
  keyGenerator = null,
  skip = null,
  message = 'Too many requests. Please try again later.',
} = {}) {
  const safeWindowMs = Math.max(1000, Number(windowMs) || 15 * 60 * 1000)
  const safeMax = Math.max(1, Number(max) || 100)
  const buckets = new Map()

  const cleanupTimer = setInterval(() => {
    const now = Date.now()
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(k)
    }
  }, Math.max(60 * 1000, Math.min(safeWindowMs, 5 * 60 * 1000)))
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref()

  function middleware(req, res, next) {
    if (typeof skip === 'function' && skip(req)) {
      return next()
    }

    const now = Date.now()
    const rawKey = typeof keyGenerator === 'function'
      ? keyGenerator(req)
      : (req.user?.userId ? `user:${req.user.userId}` : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`)
    const key = `${name}:${rawKey}`

    let entry = buckets.get(key)
    if (!entry || entry.resetAt <= now) {
      if (!entry && buckets.size >= maxBuckets) {
        for (const [k, v] of buckets.entries()) {
          if (v.resetAt <= now) buckets.delete(k)
        }
        if (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value
          if (oldestKey !== undefined) buckets.delete(oldestKey)
        }
      }
      entry = { count: 0, resetAt: now + safeWindowMs }
      buckets.set(key, entry)
    }

    entry.count += 1
    const remaining = Math.max(0, safeMax - entry.count)
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))

    res.setHeader('RateLimit-Limit', String(safeMax))
    res.setHeader('RateLimit-Remaining', String(remaining))
    res.setHeader('RateLimit-Reset', String(retryAfterSeconds))

    if (entry.count > safeMax) {
      res.setHeader('Retry-After', String(retryAfterSeconds))
      return res.status(429).json({
        success: false,
        message,
        retryAfterSeconds,
      })
    }

    return next()
  }

  middleware.reset = () => buckets.clear()
  middleware.config = { name, windowMs: safeWindowMs, max: safeMax, maxBuckets }
  return middleware
}

const FIFTEEN_MIN_MS = 15 * 60 * 1000

const loginLimiter = createRateLimiter({
  name: 'auth-login',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_LOGIN_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_LOGIN_MAX, 10),
  keyGenerator: (req) => `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`,
  message: 'Too many login attempts. Please wait before trying again.',
})

const registerLimiter = createRateLimiter({
  name: 'auth-register',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_REGISTER_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_REGISTER_MAX, 5),
  keyGenerator: (req) => `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`,
  message: 'Too many registration attempts. Please wait before trying again.',
})

const aiEvaluationLimiter = createRateLimiter({
  name: 'ai-evaluation',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_AI_EVAL_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_AI_EVAL_MAX, 30),
  message: 'Too many AI evaluation requests. Please wait before retrying.',
})

const batchItemLimiter = createRateLimiter({
  name: 'batch-item',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_BATCH_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_BATCH_MAX, 120),
  message: 'Batch processing rate limit reached. Please pause briefly before continuing.',
})

const aiReevaluationLimiter = createRateLimiter({
  name: 'ai-reevaluation',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_AI_REEVAL_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_AI_REEVAL_MAX, 30),
  message: 'Too many AI re-evaluation requests. Please wait before retrying.',
})

const alternativeEvidenceUploadLimiter = createRateLimiter({
  name: 'alt-evidence-upload',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_ALT_EVIDENCE_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_ALT_EVIDENCE_MAX, 30),
  message: 'Too many evidence package uploads. Please wait before retrying.',
})

const batchProgressLimiter = createRateLimiter({
  name: 'batch-progress',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_BATCH_PROGRESS_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_BATCH_PROGRESS_MAX, 600),
  message: 'Batch progress polling rate limit reached. Slowing down requests.',
})

const generalApiLimiter = createRateLimiter({
  name: 'general-api',
  windowMs: parsePositiveInt(process.env.RATE_LIMIT_GENERAL_WINDOW_MS, FIFTEEN_MIN_MS),
  max: parsePositiveInt(process.env.RATE_LIMIT_GENERAL_MAX, 300),
  skip: (req) =>
    req.path === '/health' ||
    req.path === '/api/health' ||
    (req.method === 'GET' && /^\/batches\/[0-9a-fA-F]{24}\/progress\/?$/.test(req.path)),
  message: 'Too many API requests. Please slow down and try again shortly.',
})

module.exports = {
  aiEvaluationLimiter,
  aiReevaluationLimiter,
  alternativeEvidenceUploadLimiter,
  batchItemLimiter,
  batchProgressLimiter,
  createRateLimiter,
  generalApiLimiter,
  loginLimiter,
  parseTrustProxy,
  registerLimiter,
}
