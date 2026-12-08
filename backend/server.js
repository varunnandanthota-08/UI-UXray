require('dotenv').config()

const cors = require('cors')
const express = require('express')
const { createCorsOptions } = require('./config/cors')
const { createSecurityHeadersMiddleware } = require('./config/securityHeaders')
const { createCompressionMiddleware } = require('./middleware/compressionMiddleware')
const { generalApiLimiter, parseTrustProxy } = require('./middleware/rateLimitMiddleware')
const { connectDB, isDatabaseConnected } = require('./config/db')
const { validateJwtConfig } = require('./config/jwt')
const { startDefaultBatchWorker, stopDefaultBatchWorker } = require('./services/batchWorkerService')
const requireDatabase = require('./middleware/dbCheckMiddleware')
const authRoutes = require('./routes/authRoutes')
const assignmentRoutes = require('./routes/assignmentRoutes')
const curriculumRoutes = require('./routes/curriculumRoutes')
const rubricRoutes = require('./routes/rubricRoutes')
const submissionRoutes = require('./routes/submissionRoutes')
const evaluationRoutes = require('./routes/evaluationRoutes')
const reevaluationRoutes = require('./routes/reevaluationRoutes')
const batchRoutes = require('./routes/batchRoutes')

const app = express()
const port = Number(process.env.PORT) || 5000

app.disable('x-powered-by')
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))
app.use(createSecurityHeadersMiddleware(process.env))
app.use(cors(createCorsOptions(process.env)))
app.use(createCompressionMiddleware())
app.use('/api', generalApiLimiter)
// Skip global 100kb JSON parser ONLY for authenticated facilitator alternative-evidence upload
// (which enforces authMiddleware -> roleMiddleware -> ownership -> 22mb express.json inside submissionRoutes)
const defaultJsonParser = express.json()
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/api\/submissions\/[^/]+\/alternative-evidence\/?$/.test(req.path)) {
    return next()
  }
  return defaultJsonParser(req, res, next)
})

app.get('/', (_req, res) => {
  res.json({ message: 'Barabari Evaluation API is running' })
})

app.get('/api/health', (_req, res) => {
  res.json({
    server: 'ok',
    database: isDatabaseConnected() ? 'connected' : 'disconnected',
  })
})

app.use('/api/auth', requireDatabase, authRoutes)
app.use('/api/assignments', requireDatabase, assignmentRoutes)
app.use('/api/curriculum', requireDatabase, curriculumRoutes)
app.use('/api/rubrics', requireDatabase, rubricRoutes)
app.use('/api/submissions', requireDatabase, submissionRoutes)
app.use('/api/batches', requireDatabase, batchRoutes)
app.use('/api', evaluationRoutes)
app.use('/api/re-evaluations', requireDatabase, reevaluationRoutes)

app.use((error, _req, res, _next) => {
  if (
    error?.type === 'entity.too.large' ||
    error?.name === 'PayloadTooLargeError' ||
    error?.status === 413 ||
    error?.statusCode === 413
  ) {
    return res.status(413).json({
      success: false,
      message: 'Uploaded evidence package exceeds the maximum allowed request size (15 MB decoded limit).',
    })
  }
  if (
    error?.name === 'MongooseError' ||
    (error?.message && (
      error.message.includes('buffering timed out') ||
      error.message.includes('before initial connection is complete')
    ))
  ) {
    return res.status(503).json({ message: 'Database service is unavailable' })
  }
  console.error(error)
  res.status(500).json({ message: 'Internal server error' })
})

async function startServer() {
  try {
    validateJwtConfig()
    const dbConnected = await connectDB()

    const server = app.listen(port, () => {
      console.log(
        `Barabari Evaluation API listening on port ${port} (database: ${dbConnected ? 'connected' : 'disconnected'})`,
      )
      if (!dbConnected) {
        console.warn(
          'Warning: Database is disconnected. Database-dependent requests will return 503 Service Unavailable.',
        )
      }
    })

    if (dbConnected) {
      await startDefaultBatchWorker()
    }

    const gracefulShutdown = async () => {
      await stopDefaultBatchWorker({ gracefulTimeoutMs: 10000 })
      server.close(() => process.exit(0))
    }
    process.once('SIGTERM', gracefulShutdown)
    process.once('SIGINT', gracefulShutdown)
  } catch (error) {
    console.error(
      `Backend startup failed: name=${error.name || 'UnknownError'} code=${error.code ?? 'N/A'}`,
    )
  }
}

startServer()
