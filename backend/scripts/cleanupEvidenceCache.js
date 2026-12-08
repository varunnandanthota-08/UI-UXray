/**
 * Safe Expired Evidence Cache Cleanup CLI (Phase 4C)
 *
 * Defaults strictly to --dry-run (no deletions).
 * Pass --apply to delete bounded batches of expired FigmaEvidenceCache records.
 * Never touches FigmaRateLimitState, Submissions, Evaluations, or ReevaluationRequests.
 */

require('dotenv').config()
const mongoose = require('mongoose')
const { connectDB } = require('../config/db')
const { cleanupExpiredEvidenceCache } = require('../services/figmaEvidenceCache')

async function main() {
  const applyMode = process.argv.includes('--apply')
  const connected = await connectDB()
  if (!connected) {
    console.error('Unable to connect to MongoDB.')
    process.exit(1)
  }

  const result = await cleanupExpiredEvidenceCache({ dryRun: !applyMode, batchSize: 100 })
  console.log(JSON.stringify(result, null, 2))
  await mongoose.disconnect()
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Cache cleanup failed:', err)
    process.exit(1)
  })
}
