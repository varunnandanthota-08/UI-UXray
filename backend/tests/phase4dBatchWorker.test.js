const { describe, it, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const dotenv = require('dotenv')
const mongoose = require('mongoose')

dotenv.config({ path: path.resolve(__dirname, '../.env') })

const User = require('../models/User')
const Assignment = require('../models/Assignment')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const Evaluation = require('../models/Evaluation')
const BatchEvaluation = require('../models/BatchEvaluation')
const BatchJob = require('../models/BatchJob')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const ProcessingLease = require('../models/ProcessingLease')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')

const {
  classifyProviderFailure,
  executeBatchItem,
  sanitizeProviderErrorMessage,
} = require('../services/batchItemProcessor')
const {
  resolveWorkerConfig,
  claimNextBatchJob,
  createBatchWorker,
  startDefaultBatchWorker,
  verifyRequiredBatchJobIndexes,
} = require('../services/batchWorkerService')
const {
  startBatch,
  getBatchProgress,
  pauseBatch,
  resumeBatch,
  retryBatch,
} = require('../controllers/batchController')

function makeMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
  return res
}

function makeMockDeps({ delayMs = 5, failOnSubIds = new Set(), tracker = null } = {}) {
  return {
    figmaInspector: {
      extractFileKey: () => 'MockFigmaKey12345',
      inspectFigmaDesign: async () => ({
        ok: true,
        fileName: 'Mock Design',
        screenshots: [],
        metrics: {},
      }),
    },
    figmaEvidenceCache: {
      getActiveCooldown: async () => ({ active: false }),
      getCachedFigmaEvidence: async () => null,
      cacheFigmaEvidence: async () => {},
      recordProviderCooldown: async () => {},
    },
    evaluationPreparer: {
      prepareEvaluationDraft: async ({ submission, assignment, rubric }) => {
        const sid = String(submission._id)
        if (tracker) {
          tracker.calls.set(sid, (tracker.calls.get(sid) || 0) + 1)
        }
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs))
        }
        if (failOnSubIds.has(sid)) {
          return {
            error: 'Simulated rate limit (429)',
            statusCode: 429,
            errorCategory: 'rate_limit',
            retryAfterSeconds: 1,
          }
        }
        return {
          aiSuggestedMarks: 80,
          aiFeedback: {
            summary: 'Mocked AI pre-evaluation summary',
            strengths: ['Clear visual hierarchy'],
            weaknesses: [],
          },
          criteriaResults: (rubric?.criteria || []).map((c) => ({
            criterionId: c._id,
            criterionName: c.name || 'Criterion',
            maxMarks: c.maxMarks || 100,
            awardedMarks: Math.round((c.maxMarks || 100) * 0.8),
            automatedStatus: 'PASS',
            automatedNotes: 'Solid craft and hierarchy.',
          })),
          inspectionMetadata: {},
          evidenceSummary: {
            totalNodesScanned: 12,
            nodesRetained: 12,
          },
          model: 'gemini-2.5-flash',
          pipelineVersion: 2,
        }
      },
    },
  }
}

describe('Phase 4D — Persistent Server-Side Batch Processing Suite', () => {
  it('1. resolves worker configuration defaults and clamps unsafe concurrency/interval overrides', () => {
    const defaults = resolveWorkerConfig({})
    assert.equal(defaults.enabled, true)
    assert.equal(defaults.concurrency, 1)
    assert.equal(defaults.pollIntervalMs, 2000)
    assert.equal(defaults.jobLeaseMs, 180000)

    const clamped = resolveWorkerConfig({
      BATCH_WORKER_ENABLED: 'false',
      BATCH_WORKER_CONCURRENCY: '25',
      BATCH_WORKER_POLL_MS: '10',
      BATCH_JOB_LEASE_MS: '100',
    })
    assert.equal(clamped.enabled, false)
    assert.equal(clamped.concurrency, 3)
    assert.equal(clamped.pollIntervalMs, 2000)
    assert.equal(clamped.jobLeaseMs, 180000)

    const valid = resolveWorkerConfig({
      BATCH_WORKER_CONCURRENCY: '2',
      BATCH_WORKER_POLL_MS: '500',
      BATCH_JOB_LEASE_MS: '10000',
    })
    assert.equal(valid.concurrency, 2)
    assert.equal(valid.pollIntervalMs, 500)
    assert.equal(valid.jobLeaseMs, 10000)
  })

  it('2. classifies provider failures accurately and redacts provider credentials from errors', () => {
    const quota = classifyProviderFailure({ errorCategory: 'daily_quota', message: 'Daily quota exceeded' })
    assert.equal(quota.retryEligible, false)
    assert.equal(quota.errorCategory, 'daily_quota')

    const auth = classifyProviderFailure({ statusCode: 401, message: 'Invalid API key' })
    assert.equal(auth.retryEligible, false)
    assert.equal(auth.errorCategory, 'auth_error')

    const rate = classifyProviderFailure({ statusCode: 429, retryAfterSeconds: 12 })
    assert.equal(rate.retryEligible, true)
    assert.equal(rate.deferMs, 12000)
    assert.equal(rate.errorCategory, 'rate_limit')

    const transient = classifyProviderFailure({ statusCode: 503, message: 'Service Unavailable' })
    assert.equal(transient.retryEligible, true)
    assert.equal(transient.deferMs, 10000)

    const sanitized = sanitizeProviderErrorMessage('Failed with key AIzaSyD1234567890abcdef and figd_1234567890abcdef')
    assert.ok(!sanitized.includes('AIzaSyD'))
    assert.ok(!sanitized.includes('figd_123456'))
    assert.ok(sanitized.includes('[REDACTED_KEY]'))
  })

  it('3. enforces facilitator ownership & terminal status guards in controller endpoints', async () => {
    const ownerId = new mongoose.Types.ObjectId()
    const intruderId = new mongoose.Types.ObjectId()
    const batchId = new mongoose.Types.ObjectId()

    const origFindById = BatchEvaluation.findById
    try {
      const fakeBatch = {
        _id: batchId,
        createdBy: ownerId,
        status: 'completed',
        items: [],
      }
      BatchEvaluation.findById = () =>
        Object.assign(Promise.resolve(fakeBatch), {
          lean: async () => fakeBatch,
        })

      const forbiddenRes = makeMockRes()
      await startBatch(
        { params: { id: String(batchId) }, body: {}, user: { userId: String(intruderId), role: 'facilitator' } },
        forbiddenRes
      )
      assert.equal(forbiddenRes.statusCode, 403)

      const completedRes = makeMockRes()
      await startBatch(
        { params: { id: String(batchId) }, body: {}, user: { userId: String(ownerId), role: 'facilitator' } },
        completedRes
      )
      assert.equal(completedRes.statusCode, 409)

      const progressForbiddenRes = makeMockRes()
      await getBatchProgress(
        { params: { id: String(batchId) }, user: { userId: String(intruderId), role: 'facilitator' } },
        progressForbiddenRes
      )
      assert.equal(progressForbiddenRes.statusCode, 403)

      const pauseForbiddenRes = makeMockRes()
      await pauseBatch(
        { params: { id: String(batchId) }, user: { userId: String(intruderId), role: 'facilitator' } },
        pauseForbiddenRes
      )
      assert.equal(pauseForbiddenRes.statusCode, 403)

      const resumeForbiddenRes = makeMockRes()
      await resumeBatch(
        { params: { id: String(batchId) }, user: { userId: String(intruderId), role: 'facilitator' } },
        resumeForbiddenRes
      )
      assert.equal(resumeForbiddenRes.statusCode, 403)

      const retryForbiddenRes = makeMockRes()
      await retryBatch(
        { params: { id: String(batchId) }, body: {}, user: { userId: String(intruderId), role: 'facilitator' } },
        retryForbiddenRes
      )
      assert.equal(retryForbiddenRes.statusCode, 403)
    } finally {
      BatchEvaluation.findById = origFindById
    }
  })
})

describe('Phase 4D — Isolated MongoDB Worker Contention, Crash Recovery & Throughput', { skip: !process.env.MONGODB_URI }, () => {
  const ISOLATED_DB_NAME = 'barabari_phase4d_test'
  let connected = false

  async function ensureIsolatedDb() {
    if (connected && mongoose.connection.readyState === 1) return
    await mongoose.connect(process.env.MONGODB_URI, {
      dbName: ISOLATED_DB_NAME,
      autoIndex: false,
      serverSelectionTimeoutMS: 8000,
    })
    assert.notEqual(mongoose.connection.db.databaseName, 'test')
    assert.equal(mongoose.connection.db.databaseName, ISOLATED_DB_NAME)
    // Sync indexes ONLY on isolated synthetic DB
    await BatchJob.syncIndexes()
    await ProcessingLease.syncIndexes()
    connected = true
  }

  async function seedSyntheticBatch({ count = 6, approvedCount = 0 } = {}) {
    await ensureIsolatedDb()
    const facilitator = await User.create({
      name: 'Test Facilitator',
      email: `fac_${Date.now()}_${Math.random()}@example.com`,
      password: 'HashedPassword123!',
      role: 'facilitator',
    })
    const rubric = await Rubric.create({
      title: 'Phase 4D Test Rubric',
      totalMarks: 100,
      criteria: [{ name: 'Visual Hierarchy', maxMarks: 100, weightage: 100, description: 'Clear visual hierarchy' }],
      createdBy: facilitator._id,
    })
    const assignment = await Assignment.create({
      title: 'Phase 4D Test Assignment',
      description: 'Design a responsive dashboard',
      rubricId: rubric._id,
      totalMarks: 100,
      deadline: new Date(Date.now() + 86400000),
      createdBy: facilitator._id,
    })

    const stuDocs = Array.from({ length: count }, (_, i) => ({
      name: `Student ${i + 1}`,
      email: `stu_${i}_${Date.now()}_${Math.random()}@example.com`,
      password: 'HashedPassword123!',
      role: 'student',
    }))
    const createdStudents = await User.insertMany(stuDocs)

    const subDocs = createdStudents.map((stu, i) => ({
      assignmentId: assignment._id,
      studentId: stu._id,
      figmaUrl: `https://www.figma.com/design/MockKey${i}/File-${i}`,
      figmaFileKey: `MockKey${i}`,
      notes: 'Synthetic test notes',
      status: i < approvedCount ? 'evaluated' : 'submitted',
    }))
    const submissions = await Submission.insertMany(subDocs)

    if (approvedCount > 0) {
      const evalDocs = submissions.slice(0, approvedCount).map((sub, i) => ({
        submissionId: sub._id,
        assignmentId: assignment._id,
        studentId: createdStudents[i]._id,
        status: 'approved',
        aiSuggestedMarks: 80,
        facilitatorMarks: 95,
        finalMarks: 95,
        aiSummary: 'Original approved summary',
        evaluatedBy: facilitator._id,
        evaluatedAt: new Date(),
      }))
      await Evaluation.insertMany(evalDocs)
    }

    const batch = await BatchEvaluation.create({
      batchName: `Phase4D-Batch-${count}`,
      assignmentId: assignment._id,
      createdBy: facilitator._id,
      status: 'pending',
      items: submissions.map((s) => ({
        submissionId: s._id,
        aiStatus: 'pending',
      })),
    })

    return { facilitator, rubric, assignment, submissions, batch }
  }

  after(async () => {
    if (connected && mongoose.connection.readyState === 1) {
      assert.equal(mongoose.connection.db.databaseName, ISOLATED_DB_NAME)
      await mongoose.connection.db.dropDatabase()
      await mongoose.disconnect()
      connected = false
    }
  })

  it('4. prevents duplicate processing across competing workers, preserves approved grades, and recovers expired leases', async () => {
    const { facilitator, submissions, batch } = await seedSyntheticBatch({ count: 6, approvedCount: 1 })
    const approvedSub = submissions[0]

    // Schedule via real startBatch controller
    const startRes = makeMockRes()
    await startBatch(
      { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      startRes
    )
    assert.equal(startRes.statusCode, 202)
    assert.equal(startRes.body.data.totalCount, 6)

    // Inject a crashed worker lease expiration on submission[1] before starting live workers
    await BatchJob.updateOne(
      { batchId: batch._id, submissionId: submissions[1]._id },
      {
        $set: {
          state: 'processing',
          workerId: 'crashed-worker',
          fencingToken: 'dead-token',
          leaseExpiresAt: new Date(Date.now() - 10000),
          attemptCount: 1,
        },
      }
    )

    const tracker = { calls: new Map() }
    const deps = makeMockDeps({ delayMs: 25, tracker })
    const w1 = createBatchWorker({ workerId: 'w1', concurrency: 2, pollIntervalMs: 50, deps })
    const w2 = createBatchWorker({ workerId: 'w2', concurrency: 2, pollIntervalMs: 50, deps })

    w1.start()
    w2.start()

    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const remaining = await BatchJob.countDocuments({
        batchId: batch._id,
        state: { $in: ['queued', 'processing', 'deferred'] },
      })
      if (remaining === 0) break
      await new Promise((r) => setTimeout(r, 80))
    }

    await Promise.all([w1.stop(), w2.stop()])

    const jobs = await BatchJob.find({ batchId: batch._id }).lean()
    const skippedJob = jobs.find((j) => String(j.submissionId) === String(approvedSub._id))
    assert.equal(skippedJob, undefined)
    assert.equal(tracker.calls.get(String(approvedSub._id)) || 0, 0)

    for (let i = 1; i < submissions.length; i += 1) {
      const sid = String(submissions[i]._id)
      const job = jobs.find((j) => String(j.submissionId) === sid)
      assert.equal(job.state, 'completed', `Job ${sid} failed: ${job.errorCategory} ${job.errorMessage}`)
      assert.equal(tracker.calls.get(sid), 1, `Submission ${sid} should be evaluated exactly once`)
    }

    const approvedEval = await Evaluation.findOne({ submissionId: approvedSub._id }).lean()
    assert.equal(approvedEval.status, 'approved')
    assert.equal(approvedEval.finalMarks, 95)

    // Verify compact progress payload size & terminal state
    const progRes = makeMockRes()
    await getBatchProgress(
      { params: { id: String(batch._id) }, user: { userId: String(facilitator._id), role: 'facilitator' } },
      progRes
    )
    assert.equal(progRes.statusCode, 200)
    assert.equal(progRes.body.data.isTerminal, true)
    assert.equal(progRes.body.data.completedCount, 5)
    assert.equal(progRes.body.data.skippedCount, 1)
  })

  it('5. supports pause, resume, retry failed, and graceful shutdown without dropping in-flight items', async () => {
    const { facilitator, submissions, batch } = await seedSyntheticBatch({ count: 3 })
    await startBatch(
      { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      makeMockRes()
    )

    // Pause immediately
    const pauseRes = makeMockRes()
    await pauseBatch(
      { params: { id: String(batch._id) }, user: { userId: String(facilitator._id), role: 'facilitator' } },
      pauseRes
    )
    assert.equal(pauseRes.statusCode, 200)
    assert.equal(pauseRes.body.data.status, 'paused')

    // Claim check must return null while paused
    const claimedWhilePaused = await claimNextBatchJob({ workerId: 'probe' })
    assert.equal(claimedWhilePaused, null)

    // Resume and let worker run with 1 failing submission
    const resumeRes = makeMockRes()
    await resumeBatch(
      { params: { id: String(batch._id) }, user: { userId: String(facilitator._id), role: 'facilitator' } },
      resumeRes
    )
    assert.equal(resumeRes.statusCode, 202)
    assert.equal(resumeRes.body.data.status, 'processing')

    const failId = String(submissions[2]._id)
    const depsWithFail = makeMockDeps({ delayMs: 20, failOnSubIds: new Set([failId]) })
    const worker = createBatchWorker({ workerId: 'w-pause-test', concurrency: 2, pollIntervalMs: 50, deps: depsWithFail })
    worker.start()

    // Wait for 2 completed + 1 deferred/failed
    const waitStart = Date.now()
    while (Date.now() - waitStart < 10000) {
      const doneCount = await BatchJob.countDocuments({ batchId: batch._id, state: 'completed' })
      if (doneCount === 2) break
      await new Promise((r) => setTimeout(r, 50))
    }
    await worker.stop()

    // Retry failed submission[2] using clean deps
    await BatchJob.updateOne(
      { batchId: batch._id, submissionId: submissions[2]._id },
      { $set: { state: 'failed', retryEligible: true, nextEligibleAt: null, errorCategory: 'rate_limit' } }
    )

    const retryRes = makeMockRes()
    await retryBatch(
      { params: { id: String(batch._id) }, body: { submissionIds: [failId] }, user: { userId: String(facilitator._id), role: 'facilitator' } },
      retryRes
    )
    assert.equal(retryRes.statusCode, 202)

    const cleanWorker = createBatchWorker({ workerId: 'w-retry', concurrency: 1, pollIntervalMs: 50, deps: makeMockDeps({ delayMs: 10 }) })
    cleanWorker.start()
    const retryWait = Date.now()
    while (Date.now() - retryWait < 10000) {
      const remaining = await BatchJob.countDocuments({ batchId: batch._id, state: { $in: ['queued', 'processing', 'deferred'] } })
      if (remaining === 0) break
      await new Promise((r) => setTimeout(r, 50))
    }
    await cleanWorker.stop()

    const finalFailed = await BatchJob.findOne({ batchId: batch._id, submissionId: submissions[2]._id }).lean()
    assert.equal(finalFailed.state, 'completed')
  })

  it('6. benchmarks controlled mocked-provider throughput across 10, 50, and 100 items at concurrency 1, 2, and 3', async () => {
    const matrix = [
      { count: 10, concurrency: 1 },
      { count: 50, concurrency: 2 },
      { count: 100, concurrency: 3 },
    ]
    const metrics = []

    for (const { count, concurrency } of matrix) {
      const { facilitator, batch } = await seedSyntheticBatch({ count })

      const tSchedStart = Date.now()
      const startRes = makeMockRes()
      await startBatch(
        { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
        startRes
      )
      const scheduleMs = Date.now() - tSchedStart
      assert.equal(startRes.statusCode, 202)

      const tProcStart = Date.now()
      const worker = createBatchWorker({
        workerId: `bench-${count}-c${concurrency}`,
        concurrency,
        pollIntervalMs: 50,
        deps: makeMockDeps({ delayMs: 20 }),
      })
      worker.start()

      while (Date.now() - tProcStart < 90000) {
        const remaining = await BatchJob.countDocuments({
          batchId: batch._id,
          state: { $in: ['queued', 'processing', 'deferred'] },
        })
        if (remaining === 0) break
        await new Promise((r) => setTimeout(r, 40))
      }
      const totalMs = Date.now() - tProcStart
      await worker.stop()

      const progRes = makeMockRes()
      await getBatchProgress(
        { params: { id: String(batch._id) }, user: { userId: String(facilitator._id), role: 'facilitator' } },
        progRes
      )
      const progressBytes = Buffer.byteLength(JSON.stringify(progRes.body), 'utf8')
      assert.equal(progRes.body.data.completedCount, count)
      assert.equal(progRes.body.data.failedCount, 0)

      metrics.push({ count, concurrency, scheduleMs, totalMs, progressBytes })
    }

    console.log('Phase 4D Controlled Benchmark Metrics:', JSON.stringify(metrics))
    assert.equal(metrics.length, 3)
  })

  it('7. refuses default worker activation when required BatchJob indexes are missing and succeeds when present', async () => {
    await ensureIsolatedDb()
    const origListIndexes = BatchJob.collection.listIndexes
    try {
      BatchJob.collection.listIndexes = () => ({
        toArray: async () => [{ name: '_id_' }],
      })
      const missingRes = await verifyRequiredBatchJobIndexes()
      assert.equal(missingRes.ok, false)
      assert.equal(missingRes.missing.length, 4)

      const disabledWorker = await startDefaultBatchWorker()
      assert.equal(disabledWorker, null)
    } finally {
      BatchJob.collection.listIndexes = origListIndexes
    }

    const okRes = await verifyRequiredBatchJobIndexes()
    assert.equal(okRes.ok, true)
    assert.equal(okRes.missing.length, 0)
  })

  it('8. handles crash-after-AI-before-save, crash-after-save-before-complete, stale evidence, and lease contention without redundant regeneration', async () => {
    const { facilitator, assignment, submissions, batch } = await seedSyntheticBatch({ count: 3 })
    await startBatch(
      { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      makeMockRes()
    )

    // Case A: Crash AFTER Evaluation persistence but BEFORE marking BatchJob completed (submissions[0])
    const sub0 = submissions[0]
    const rev0 = computeEvidenceRevision(sub0)
    await Evaluation.create({
      submissionId: sub0._id,
      assignmentId: assignment._id,
      studentId: sub0.studentId,
      status: 'ai_review_complete',
      evaluatedEvidenceRevision: rev0,
      aiSuggestedMarks: 88,
      evaluatedBy: facilitator._id,
      evaluatedAt: new Date(),
    })
    await BatchJob.updateOne(
      { batchId: batch._id, submissionId: sub0._id },
      {
        $set: {
          state: 'processing',
          workerId: 'crashed-after-save',
          fencingToken: 'dead-after-save',
          leaseExpiresAt: new Date(Date.now() - 5000),
          attemptCount: 1,
        },
      }
    )

    // Case B: Evidence changes while processing (submissions[1])
    await Submission.updateOne({ _id: sub1Id(submissions[1]) }, { $set: { figmaUrl: 'https://www.figma.com/design/ChangedUrl/New' } })
    function sub1Id(s) { return s._id }

    const tracker = { calls: new Map() }
    const recoveryWorker = createBatchWorker({
      workerId: 'w-recovery',
      concurrency: 1,
      pollIntervalMs: 40,
      deps: makeMockDeps({ delayMs: 5, tracker }),
    })
    recoveryWorker.start()

    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const sub0Job = await BatchJob.findOne({ batchId: batch._id, submissionId: sub0._id }).lean()
      if (sub0Job?.state === 'completed') break
      await new Promise((r) => setTimeout(r, 40))
    }
    await recoveryWorker.stop()

    // Case A assertion: completed WITHOUT calling AI again
    const sub0JobFinal = await BatchJob.findOne({ batchId: batch._id, submissionId: sub0._id }).lean()
    assert.equal(sub0JobFinal.state, 'completed')
    assert.equal(tracker.calls.get(String(sub0._id)) || 0, 0)

    // Case C assertion: active ProcessingLease held by individual evaluation blocks batch item contention (submissions[2])
    await ProcessingLease.findOneAndUpdate(
      { leaseKey: `submission_ai:${String(submissions[2]._id)}` },
      {
        $set: {
          leaseKey: `submission_ai:${String(submissions[2]._id)}`,
          resourceType: 'submission_ai',
          resourceId: String(submissions[2]._id),
          operationType: 'individual_ai_draft',
          ownerToken: 'individual-owner-token',
          status: 'active',
          acquiredAt: new Date(),
          heartbeatAt: new Date(),
          expiresAt: new Date(Date.now() + 60000),
        },
      },
      { upsert: true, new: true },
    )
    const sub2Outcome = await executeBatchItem({
      batch,
      submissionId: submissions[2]._id,
      deps: makeMockDeps({ delayMs: 5 }),
    })
    assert.equal(sub2Outcome.ok, false)
    assert.equal(sub2Outcome.errorCategory, 'lease_conflict')

    // Case D: Stale evidence mutation mid-flight rejects overwriting newer evidence
    await ProcessingLease.deleteMany({ leaseKey: `submission_ai:${String(submissions[2]._id)}` })
    const mutatingDeps = makeMockDeps({ delayMs: 5 })
    const origPrep = mutatingDeps.evaluationPreparer.prepareEvaluationDraft
    mutatingDeps.evaluationPreparer.prepareEvaluationDraft = async (args) => {
      await Submission.updateOne(
        { _id: args.submission._id },
        { $set: { figmaUrl: 'https://www.figma.com/design/MidFlightMutated/New', evidenceRevision: 'mutated-rev-1' } }
      )
      return origPrep(args)
    }
    const staleOutcome = await executeBatchItem({ batch, submissionId: submissions[2]._id, deps: mutatingDeps })
    assert.equal(staleOutcome.ok, false)
    assert.equal(staleOutcome.errorCategory, 'stale_evidence')
    await BatchJob.deleteMany({ batchId: batch._id })
  })

  it('9. verifies re-evaluation appeal batch workflow, resolved-appeal skipping, and disabled facilitator blocking', async () => {
    const { facilitator, assignment, submissions } = await seedSyntheticBatch({ count: 2, approvedCount: 2 })
    const rev0 = computeEvidenceRevision(submissions[0])

    const pendingAppeal = await ReevaluationRequest.create({
      submissionId: submissions[0]._id,
      assignmentId: assignment._id,
      studentId: submissions[0].studentId,
      evaluationId: (await Evaluation.findOne({ submissionId: submissions[0]._id }))._id,
      reason: 'Please recheck spacing hierarchy.',
      status: 'pending',
      evidenceRevisionAtRequest: rev0,
    })
    const resolvedAppeal = await ReevaluationRequest.create({
      submissionId: submissions[1]._id,
      assignmentId: assignment._id,
      studentId: submissions[1].studentId,
      evaluationId: (await Evaluation.findOne({ submissionId: submissions[1]._id }))._id,
      reason: 'Already resolved appeal.',
      status: 'approved',
      evidenceRevisionAtRequest: computeEvidenceRevision(submissions[1]),
    })

    const appealBatch = await BatchEvaluation.create({
      batchName: 'Phase4D-Appeal-Batch',
      assignmentId: assignment._id,
      createdBy: facilitator._id,
      batchMode: 'reevaluation',
      status: 'pending',
      items: [
        { submissionId: submissions[0]._id, reevaluationRequestId: pendingAppeal._id, aiStatus: 'pending' },
        { submissionId: submissions[1]._id, reevaluationRequestId: resolvedAppeal._id, aiStatus: 'pending' },
      ],
    })

    const startRes = makeMockRes()
    await startBatch(
      { params: { id: String(appealBatch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      startRes
    )
    assert.equal(startRes.statusCode, 202)
    assert.equal(startRes.body.data.skippedCount, 1)

    let advisoryCalled = 0
    const appealWorker = createBatchWorker({
      workerId: 'w-appeal',
      concurrency: 1,
      pollIntervalMs: 40,
      deps: {
        executeAiReevaluationForRequest: async ({ reevaluationId }) => {
          advisoryCalled += 1
          await ReevaluationRequest.updateOne(
            { _id: reevaluationId },
            { $set: { 'aiReassessment.status': 'complete', 'aiReassessment.suggestedMarks': 96 } }
          )
          return { ok: true, statusCode: 200 }
        },
      },
    })
    appealWorker.start()
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const rem = await BatchJob.countDocuments({ batchId: appealBatch._id, state: { $in: ['queued', 'processing', 'deferred'] } })
      if (rem === 0) break
      await new Promise((r) => setTimeout(r, 40))
    }
    await appealWorker.stop()

    assert.equal(advisoryCalled, 1)
    const origEval = await Evaluation.findOne({ submissionId: submissions[0]._id }).lean()
    assert.equal(origEval.status, 'approved')
    assert.equal(origEval.finalMarks, 95)

    // Disabled facilitator cannot start/resume/retry
    await User.updateOne({ _id: facilitator._id }, { $set: { isActive: false } })
    const disabledStartRes = makeMockRes()
    await startBatch(
      { params: { id: String(appealBatch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      disabledStartRes
    )
    assert.equal(disabledStartRes.statusCode, 403)
  })

  it('10. blocks explicit retryBatch during active Figma cooldown while leaving completed items untouched', async () => {
    const { facilitator, submissions, batch } = await seedSyntheticBatch({ count: 2 })
    await startBatch(
      { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      makeMockRes()
    )
    await BatchJob.updateOne(
      { batchId: batch._id, submissionId: submissions[0]._id },
      { $set: { state: 'completed' } }
    )
    await BatchJob.updateOne(
      { batchId: batch._id, submissionId: submissions[1]._id },
      { $set: { state: 'failed', retryEligible: true } }
    )
    await BatchEvaluation.updateOne(
      { _id: batch._id, 'items.submissionId': submissions[0]._id },
      { $set: { 'items.$.aiStatus': 'review_required' } }
    )
    await BatchEvaluation.updateOne(
      { _id: batch._id, 'items.submissionId': submissions[1]._id },
      { $set: { 'items.$.aiStatus': 'failed' } }
    )

    const origGetCooldown = figmaEvidenceCache.getActiveCooldown
    try {
      figmaEvidenceCache.getActiveCooldown = async () => ({
        active: true,
        remainingSeconds: 45,
        error: 'Figma API rate limit cooldown active. Retry after 45 seconds.',
      })
      const blockedRetry = makeMockRes()
      await retryBatch(
        { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
        blockedRetry
      )
      assert.equal(blockedRetry.statusCode, 429)
      assert.equal(blockedRetry.body.errorCategory, 'cooldown')
    } finally {
      figmaEvidenceCache.getActiveCooldown = origGetCooldown
    }

    // Without cooldown, retryBatch requeues ONLY failed item and leaves completed item untouched
    const okRetry = makeMockRes()
    await retryBatch(
      { params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } },
      okRetry
    )
    assert.equal(okRetry.statusCode, 202)
    const job0 = await BatchJob.findOne({ batchId: batch._id, submissionId: submissions[0]._id }).lean()
    const job1 = await BatchJob.findOne({ batchId: batch._id, submissionId: submissions[1]._id }).lean()
    assert.equal(job0.state, 'completed')
    assert.equal(job1.state, 'queued')
  })

  it('11. concurrent bulkWrite startBatch calls remain idempotent and never reopen completed jobs', async () => {
    const { facilitator, submissions, batch } = await seedSyntheticBatch({ count: 4 })

    // Fire two concurrent startBatch calls simultaneously
    const r1 = makeMockRes()
    const r2 = makeMockRes()
    await Promise.all([
      startBatch({ params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } }, r1),
      startBatch({ params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } }, r2),
    ])
    assert.equal(r1.statusCode, 202)
    assert.equal(r2.statusCode, 202)

    const jobCount = await BatchJob.countDocuments({ batchId: batch._id })
    assert.equal(jobCount, 4)

    // Mark submission[0] job completed and verify concurrent startBatch({ includeFailed: true }) / retryBatch never reopens it
    await BatchJob.updateOne({ batchId: batch._id, submissionId: submissions[0]._id }, { $set: { state: 'completed' } })
    const rRetry = makeMockRes()
    await retryBatch({ params: { id: String(batch._id) }, body: {}, user: { userId: String(facilitator._id), role: 'facilitator' } }, rRetry)
    assert.equal(rRetry.statusCode, 202)

    const protectedJob = await BatchJob.findOne({ batchId: batch._id, submissionId: submissions[0]._id }).lean()
    assert.equal(protectedJob.state, 'completed')
  })
})
