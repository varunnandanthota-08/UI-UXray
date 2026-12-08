const mongoose = require('mongoose')

/**
 * Executes a callback inside a MongoDB ACID transaction using a single ClientSession.
 * Fails closed with 503 if MongoDB is disconnected or transactions are unsupported.
 */
async function withMongoTransaction(workFn) {
  if (mongoose.connection?.readyState !== 1) {
    const err = new Error('Database service is unavailable for transactional operation')
    err.statusCode = 503
    throw err
  }

  const session = await mongoose.startSession()
  try {
    let result
    await session.withTransaction(async () => {
      result = await workFn(session)
    })
    return result
  } catch (error) {
    if (
      error?.message &&
      /Transaction numbers are only allowed on a replica set member|sessions are not supported/i.test(error.message)
    ) {
      const txErr = new Error('MongoDB transactions are unavailable in this environment')
      txErr.statusCode = 503
      throw txErr
    }
    throw error
  } finally {
    await session.endSession()
  }
}

module.exports = {
  withMongoTransaction,
}
