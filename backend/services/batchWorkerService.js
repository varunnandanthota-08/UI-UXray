/**
 * Persistent Server-Side Batch Worker Service (Phase 4D)
 *
 * Claims BatchJob items atomically from MongoDB with bounded concurrency (1..3),
 * supports expired job lease recovery, fair batch scheduling, provider deferral,
 * and graceful shutdown. Never auto-starts old historical batches without explicit BatchJobs.
 */

const crypto = require('crypto')
const mongoose = require('mongoose')
const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const BatchJob = require('../models/BatchJob')
const User = require('../models/User')
const { executeBatchItem } = require('./batchItemProcessor')

const REQUIRED_BATCH_JOB_INDEXES = [
  'uniq_batch_job_item',
  'idx_batch_job_claim',
  'idx_batch_job_recovery',
  'idx_batch_job_batch_state',
]

async function verifyRequiredBatchJobIndexes() {
  if (mongoose.connection?.readyState !== 1 || !mongoose.connection?.db) {
    return { ok: false, missing: [...REQUIRED_BATCH_JOB_INDEXES], reason: 'database_disconnected' }
  }
  try {
    const indexes = await BatchJob.collection.listIndexes().toArray()
    const presentNames = new Set(indexes.map((idx) => idx.name))
    const missing = REQUIRED_BATCH_JOB_INDEXES.filter((name) => !presentNames.has(name))
    return { ok: missing.length === 0, missing }
  } catch (err) {
    if (err?.code === 26 || /ns does not exist|NamespaceNotFound/i.test(err?.message || '')) {
      return { ok: false, missing: [...REQUIRED_BATCH_JOB_INDEXES], reason: 'collection_not_found' }
    }
    return { ok: false, missing: [...REQUIRED_BATCH_JOB_INDEXES], reason: err?.message || 'index_check_failed' }
  }
}

const DEFAULT_CONCURRENCY = 1
const MAX_CONCURRENCY = 3
const DEFAULT_POLL_MS = 2000
const DEFAULT_JOB_LEASE_MS = 180000

function resolveWorkerConfig(env = process.env) {
  const enabled = String(env.BATCH_WORKER_ENABLED ?? 'true').toLowerCase() !== 'false'
  const rawConc = Number(env.BATCH_WORKER_CONCURRENCY)
  const concurrency = Number.isFinite(rawConc)
    ? Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(rawConc)))
    : DEFAULT_CONCURRENCY
  const rawPoll = Number(env.BATCH_WORKER_POLL_MS)
  const pollIntervalMs = Number.isFinite(rawPoll) && rawPoll >= 200 ? Math.floor(rawPoll) : DEFAULT_POLL_MS
  const rawLease = Number(env.BATCH_JOB_LEASE_MS)
  const jobLeaseMs = Number.isFinite(rawLease) && rawLease >= 5000 ? Math.floor(rawLease) : DEFAULT_JOB_LEASE_MS
  return { enabled, concurrency, pollIntervalMs, jobLeaseMs }
}

function makeWorkerToken() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')
}

async function syncBatchStatusFromJobs(batchId) {
  const batch = await BatchEvaluation.findById(batchId)
  if (!batch || batch.status === 'paused' || batch.status === 'cancelled' || batch.status === 'completed') {
    return batch
  }
  const activeCount = await BatchJob.countDocuments({
    batchId,
    state: { $in: ['queued', 'processing', 'deferred'] },
  })
  if (activeCount === 0 && batch.status === 'processing') {
    batch.status = 'review_required'
    await batch.save()
  }
  return batch
}

async function claimNextBatchJob({
  workerId,
  jobLeaseMs = DEFAULT_JOB_LEASE_MS,
  lastBatchId = null,
  now = new Date(),
} = {}) {
  if (mongoose.connection?.readyState !== 1) return null

  // Exclude paused/cancelled/completed batches from claiming
  const inactiveBatches = await BatchEvaluation.find({
    status: { $in: ['paused', 'cancelled', 'completed'] },
  })
    .select('_id')
    .lean()
  const excludedBatchIds = inactiveBatches.map((b) => b._id)

  const fencingToken = makeWorkerToken()
  const leaseExpiresAt = new Date(now.getTime() + jobLeaseMs)

  const buildFilter = (preferDifferentBatch) => ({
    ...(excludedBatchIds.length > 0 || (preferDifferentBatch && lastBatchId)
      ? {
          batchId: {
            ...(excludedBatchIds.length > 0 ? { $nin: excludedBatchIds } : {}),
            ...(preferDifferentBatch && lastBatchId ? { $ne: lastBatchId } : {}),
          },
        }
      : {}),
    $or: [
      {
        state: { $in: ['queued', 'deferred'] },
        $or: [{ nextEligibleAt: null }, { nextEligibleAt: { $lte: now } }],
      },
      {
        state: 'processing',
        leaseExpiresAt: { $lte: now },
      },
    ],
  })

  const update = {
    $set: {
      state: 'processing',
      workerId,
      fencingToken,
      startedAt: now,
      heartbeatAt: now,
      leaseExpiresAt,
    },
    $inc: { attemptCount: 1 },
  }

  // Fair scheduling: try another active batch first if lastBatchId is set
  let claimed = null
  if (lastBatchId) {
    claimed = await BatchJob.findOneAndUpdate(buildFilter(true), update, {
      sort: { queuedAt: 1, _id: 1 },
      new: true,
    })
  }
  if (!claimed) {
    claimed = await BatchJob.findOneAndUpdate(buildFilter(false), update, {
      sort: { queuedAt: 1, _id: 1 },
      new: true,
    })
  }
  return claimed
}

function createBatchWorker(options = {}) {
  const config = resolveWorkerConfig(options.env || process.env)
  const concurrency = options.concurrency
    ? Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(options.concurrency)))
    : config.concurrency
  const pollIntervalMs = options.pollIntervalMs || config.pollIntervalMs
  const jobLeaseMs = options.jobLeaseMs || config.jobLeaseMs
  const workerId = options.workerId || `worker-${makeWorkerToken().slice(0, 8)}`
  const deps = options.deps || {}

  let running = false
  let stopping = false
  let timer = null
  let tickInFlight = false
  let lastBatchId = null
  const activePromises = new Set()

  async function processJob(job) {
    // Respect maxAttempts on reclaimed jobs
    if (job.attemptCount > (job.maxAttempts || 2)) {
      await BatchJob.updateOne(
        { _id: job._id, fencingToken: job.fencingToken },
        {
          $set: {
            state: 'failed',
            retryEligible: false,
            errorCategory: job.errorCategory || 'max_attempts',
            errorMessage: job.errorMessage || 'Exceeded maximum automatic processing attempts.',
            completedAt: new Date(),
          },
        },
      )
      await syncBatchStatusFromJobs(job.batchId)
      return
    }

    const batch = await BatchEvaluation.findById(job.batchId)
    if (!batch || batch.status === 'paused' || batch.status === 'cancelled' || batch.status === 'completed') {
      // Return job to queued so resume picks it up cleanly
      await BatchJob.updateOne(
        { _id: job._id, fencingToken: job.fencingToken },
        { $set: { state: batch?.status === 'cancelled' ? 'cancelled' : 'queued', workerId: '', fencingToken: '' } },
      )
      return
    }

    // Revalidate active facilitator, assignment ownership & cohort/course authorization before consuming provider quota
    if (mongoose.connection?.readyState === 1 && mongoose.connection?.db) {
      const [facDoc, asgDoc] = await Promise.all([
        User.findById(batch.createdBy).select('role isActive courseId cohort enrolledCourseIds').lean(),
        Assignment.findById(batch.assignmentId).select('_id createdBy courseId cohort').lean(),
      ])
      if (!facDoc || facDoc.role !== 'facilitator' || facDoc.isActive === false) {
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: 'failed',
              retryEligible: false,
              errorCategory: 'unauthorized_facilitator',
              errorMessage: 'Facilitator account is disabled or unauthorized to continue batch processing.',
              completedAt: new Date(),
            },
          },
        )
        await syncBatchStatusFromJobs(job.batchId)
        return
      }
      if (!asgDoc) {
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: 'failed',
              retryEligible: false,
              errorCategory: 'assignment_not_found',
              errorMessage: 'Target assignment no longer exists.',
              completedAt: new Date(),
            },
          },
        )
        await syncBatchStatusFromJobs(job.batchId)
        return
      }
      const ownsAssignment = String(asgDoc.createdBy) === String(batch.createdBy)
      const courseAuthorized =
        !asgDoc.courseId ||
        !Array.isArray(facDoc.enrolledCourseIds) ||
        facDoc.enrolledCourseIds.length === 0 ||
        facDoc.enrolledCourseIds.includes(asgDoc.courseId)
      const cohortAuthorized = !asgDoc.cohort || !facDoc.cohort || asgDoc.cohort === facDoc.cohort
      if (!ownsAssignment || !courseAuthorized || !cohortAuthorized) {
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: 'failed',
              retryEligible: false,
              errorCategory: 'unauthorized_assignment',
              errorMessage: 'Facilitator is not authorized for this assignment, course, or cohort.',
              completedAt: new Date(),
            },
          },
        )
        await syncBatchStatusFromJobs(job.batchId)
        return
      }
    }

    const heartbeatTimer = setInterval(() => {
      const hbNow = new Date()
      BatchJob.updateOne(
        { _id: job._id, fencingToken: job.fencingToken, state: 'processing' },
        { $set: { heartbeatAt: hbNow, leaseExpiresAt: new Date(hbNow.getTime() + jobLeaseMs) } },
      ).catch(() => {})
    }, Math.max(5000, Math.floor(jobLeaseMs / 3)))
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref()

    try {
      const result = await executeBatchItem({
        batch,
        submissionId: job.submissionId,
        reevaluationRequestId: job.reevaluationRequestId,
        options: {
          ...(job.options || {}),
          isLeaseRecovery: job.attemptCount > 1,
        },
        deps,
      })

      if (result.ok) {
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: result.outcomeType === 'skipped_finalized' ? 'skipped_finalized' : 'completed',
              retryEligible: false,
              errorCategory: '',
              errorMessage: '',
              completedAt: new Date(),
            },
          },
        )
      } else if (result.retryEligible && job.attemptCount < (job.maxAttempts || 2)) {
        const deferMs = Math.max(1000, Number(result.deferMs) || 5000)
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: 'deferred',
              retryEligible: true,
              nextEligibleAt: new Date(Date.now() + deferMs),
              errorCategory: result.errorCategory || 'transient',
              errorMessage: result.error || 'Deferred for retry.',
            },
          },
        )
      } else {
        await BatchJob.updateOne(
          { _id: job._id, fencingToken: job.fencingToken },
          {
            $set: {
              state: 'failed',
              retryEligible: Boolean(result.retryEligible),
              errorCategory: result.errorCategory || 'permanent',
              errorMessage: result.error || 'Batch item processing failed.',
              completedAt: new Date(),
            },
          },
        )
      }
      await syncBatchStatusFromJobs(job.batchId)
    } finally {
      clearInterval(heartbeatTimer)
    }
  }

  async function tick() {
    if (!running || stopping || tickInFlight) return
    tickInFlight = true
    try {
      while (running && !stopping && activePromises.size < concurrency) {
        const claimed = await claimNextBatchJob({ workerId, jobLeaseMs, lastBatchId })
        if (!claimed) break
        lastBatchId = claimed.batchId
        const p = processJob(claimed)
          .catch((err) => {
            console.error(`[BatchWorker:${workerId}] job error:`, err?.message || err)
          })
          .finally(() => {
            activePromises.delete(p)
          })
        activePromises.add(p)
      }
    } finally {
      tickInFlight = false
    }
  }

  function start() {
    if (running) return
    running = true
    stopping = false
    timer = setInterval(() => {
      tick().catch(() => {})
    }, pollIntervalMs)
    if (typeof timer.unref === 'function') timer.unref()
    tick().catch(() => {})
  }

  async function stop({ gracefulTimeoutMs = 10000 } = {}) {
    stopping = true
    running = false
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (activePromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(activePromises)),
        new Promise((resolve) => setTimeout(resolve, gracefulTimeoutMs)),
      ])
    }
  }

  function nudge() {
    if (running && !stopping) tick().catch(() => {})
  }

  function getStats() {
    return { workerId, running, stopping, concurrency, activeCount: activePromises.size }
  }

  return { start, stop, tick, nudge, getStats }
}

let defaultWorker = null

async function startDefaultBatchWorker(options = {}) {
  const cfg = resolveWorkerConfig(process.env)
  if (!cfg.enabled && options.force !== true) return null
  if (!options.skipIndexCheck) {
    const idxCheck = await verifyRequiredBatchJobIndexes()
    if (!idxCheck.ok) {
      console.warn(
        `[BatchWorker] Disabled at startup: missing required BatchJob indexes [${idxCheck.missing.join(', ')}] (${idxCheck.reason || 'not_deployed'}). Run "node scripts/migrateIndexes.js" first.`,
      )
      return null
    }
  }
  if (!defaultWorker) {
    defaultWorker = createBatchWorker(options)
  }
  defaultWorker.start()
  console.log(
    `[BatchWorker] Started (concurrency=${cfg.concurrency}, pollMs=${cfg.pollIntervalMs}, leaseMs=${cfg.jobLeaseMs}, indexesVerified=true)`,
  )
  return defaultWorker
}

function nudgeDefaultBatchWorker() {
  if (defaultWorker) defaultWorker.nudge()
}

async function stopDefaultBatchWorker(options = {}) {
  if (defaultWorker) {
    await defaultWorker.stop(options)
  }
}

module.exports = {
  DEFAULT_CONCURRENCY,
  DEFAULT_JOB_LEASE_MS,
  DEFAULT_POLL_MS,
  MAX_CONCURRENCY,
  REQUIRED_BATCH_JOB_INDEXES,
  claimNextBatchJob,
  createBatchWorker,
  nudgeDefaultBatchWorker,
  resolveWorkerConfig,
  startDefaultBatchWorker,
  stopDefaultBatchWorker,
  syncBatchStatusFromJobs,
  verifyRequiredBatchJobIndexes,
}
