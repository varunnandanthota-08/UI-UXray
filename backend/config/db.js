const mongoose = require('mongoose')

mongoose.set('bufferCommands', false)
mongoose.set('autoIndex', false)

let databaseConnected = false

function parseBoundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function resolvePoolConfig(env = process.env) {
  const maxPoolSize = parseBoundedInt(env.MONGO_MAX_POOL_SIZE, 10, 1, 50)
  const minPoolSize = parseBoundedInt(env.MONGO_MIN_POOL_SIZE, 2, 0, maxPoolSize)
  const serverSelectionTimeoutMS = parseBoundedInt(env.MONGO_SERVER_SELECTION_TIMEOUT_MS, 5000, 1000, 30000)
  const waitQueueTimeoutMS = parseBoundedInt(env.MONGO_WAIT_QUEUE_TIMEOUT_MS, 5000, 1000, 30000)
  return {
    maxPoolSize,
    minPoolSize,
    serverSelectionTimeoutMS,
    waitQueueTimeoutMS,
    autoIndex: false,
  }
}

mongoose.connection.on('connected', () => {
  databaseConnected = true
})

mongoose.connection.on('disconnected', () => {
  databaseConnected = false
})

mongoose.connection.on('error', () => {
  databaseConnected = false
})

async function connectDB() {
  if (!process.env.MONGODB_URI) {
    console.warn('MONGODB_URI is not configured; starting without a database connection.')
    return false
  }

  try {
    const poolConfig = resolvePoolConfig(process.env)
    await mongoose.connect(process.env.MONGODB_URI, poolConfig)
    databaseConnected = true
    console.log('MongoDB connected successfully')
    return true
  } catch (error) {
    databaseConnected = false
    console.error(
      `MongoDB connection failed: name=${error.name || 'UnknownError'} code=${error.code ?? 'N/A'} reason=${error.reason?.type || error.message || 'Unknown'}`,
    )
    return false
  }
}

function isDatabaseConnected() {
  return databaseConnected && mongoose.connection.readyState === 1
}

module.exports = { connectDB, isDatabaseConnected, resolvePoolConfig }
