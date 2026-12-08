#!/usr/bin/env node
/**
 * Phase 4E — Isolated Load Testing, Scalability & Performance Validation Script
 *
 * Runs strictly against an isolated synthetic MongoDB database (`barabari_phase4e_loadtest`)
 * and an isolated Express server on port 5001 with mocked Gemini/Figma providers.
 * Never touches live academic data (`test` database) or port 5000.
 */

const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const zlib = require('node:zlib')
const { performance, monitorEventLoopDelay } = require('node:perf_hooks')
const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const dotenv = require('dotenv')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')

dotenv.config({ path: path.resolve(__dirname, '../.env') })

const User = require('../models/User')
const Rubric = require('../models/Rubric')
const Assignment = require('../models/Assignment')
const Submission = require('../models/Submission')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const BatchEvaluation = require('../models/BatchEvaluation')
const BatchJob = require('../models/BatchJob')
const ProcessingLease = require('../models/ProcessingLease')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const { createCompressionMiddleware } = require('../middleware/compressionMiddleware')
const { createRateLimiter } = require('../middleware/rateLimitMiddleware')
const { createBatchWorker } = require('../services/batchWorkerService')
const { executeBatchItem } = require('../services/batchItemProcessor')
const { startBatch, getBatchProgress, pauseBatch, resumeBatch } = require('../controllers/batchController')

const authRoutes = require('../routes/authRoutes')
const assignmentRoutes = require('../routes/assignmentRoutes')
const rubricRoutes = require('../routes/rubricRoutes')
const submissionRoutes = require('../routes/submissionRoutes')
const evaluationRoutes = require('../routes/evaluationRoutes')
const batchRoutes = require('../routes/batchRoutes')
const reevaluationRoutes = require('../routes/reevaluationRoutes')

const ISOLATED_DB_NAME = 'barabari_phase4e_loadtest'
const TEST_PORT = 5001

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Number(sorted[idx].toFixed(2))
}

function makeMockRes() {
  return {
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
}

function makeMockDeps({ delayMs = 10, failMode = null, tracker = null } = {}) {
  return {
    figmaInspector: {
      extractFileKey: () => 'MockPhase4EKey',
      inspectFigmaDesign: async () => {
        if (failMode === 'inaccessible') {
          return { ok: false, inspectionState: 'INACCESSIBLE', statusCode: 403, error: 'Private Figma file' }
        }
        return { ok: true, fileName: 'Synthetic Figma', screenshots: [], metrics: {} }
      },
    },
    figmaEvidenceCache: {
      getActiveCooldown: async () => ({ active: false }),
      getCachedFigmaEvidence: async () => null,
      cacheFigmaEvidence: async () => {},
      recordProviderCooldown: async () => {},
    },
    evaluationPreparer: {
      prepareEvaluationDraft: async ({ submission, rubric }) => {
        const sid = String(submission._id)
        if (tracker) tracker.calls.set(sid, (tracker.calls.get(sid) || 0) + 1)
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
        if (failMode === 'rate_limit_429') {
          return { error: '429 Too Many Requests', statusCode: 429, errorCategory: 'rate_limit', retryAfterSeconds: 1 }
        }
        if (failMode === 'daily_quota') {
          return { error: 'Daily Gemini model quota exceeded (GenerateRequestsPerDay)', statusCode: 429, errorCategory: 'rate_limit' }
        }
        if (failMode === 'timeout_504') {
          return { error: 'AI gateway timeout', statusCode: 504, errorCategory: 'timeout' }
        }
        if (failMode === 'invalid_key_401') {
          return { error: 'Invalid API key AIzaSySecret1234567890', statusCode: 401, errorCategory: 'auth_error' }
        }
        return {
          aiSuggestedMarks: 82.5,
          aiFeedback: { summary: 'Mocked Phase 4E AI draft', strengths: ['Clear layout'], weaknesses: [] },
          criteriaResults: (rubric?.criteria || []).map((c) => ({
            criterionId: c._id,
            criterionName: c.name || 'Criterion',
            maxMarks: c.maxMarks || 50,
            awardedMarks: Math.round((c.maxMarks || 50) * 0.8),
            automatedStatus: 'PASS',
            automatedNotes: 'Meets expectations.',
          })),
          inspectionMetadata: {},
          evidenceSummary: { totalNodesScanned: 24, nodesRetained: 18 },
          model: 'gemini-3.5-flash-lite',
          pipelineVersion: 2,
        }
      },
    },
  }
}

async function seedSyntheticDataset(submissionCount = 1000) {
  await Promise.all([
    User.deleteMany({}),
    Rubric.deleteMany({}),
    Assignment.deleteMany({}),
    Submission.deleteMany({}),
    Evaluation.deleteMany({}),
    ReevaluationRequest.deleteMany({}),
    BatchEvaluation.deleteMany({}),
    BatchJob.deleteMany({}),
    ProcessingLease.deleteMany({}),
  ])

  const t0 = performance.now()
  const facilitatorCount = 3
  const studentCount = Math.max(50, Math.ceil(submissionCount / 2))

  const facDocs = await User.insertMany(
    Array.from({ length: facilitatorCount }, (_, i) => ({
      name: `Facilitator ${i + 1}`,
      email: `fac4e_${i + 1}@example.test`,
      password: 'HashedPassword123!',
      role: 'facilitator',
      courseId: 'course-uiux-101',
      cohort: 'Cohort 4',
      enrolledCourseIds: ['course-uiux-101'],
      isActive: true,
    })),
  )

  const stuDocs = await User.insertMany(
    Array.from({ length: studentCount }, (_, i) => ({
      name: `Student ${i + 1}`,
      email: `stu4e_${i + 1}@example.test`,
      password: 'HashedPassword123!',
      role: 'student',
      courseId: 'course-uiux-101',
      cohort: 'Cohort 4',
      enrolledCourseIds: ['course-uiux-101'],
      isActive: true,
    })),
  )

  const rubricDocs = await Rubric.insertMany([
    {
      title: 'Rubric 20pt Integer',
      totalMarks: 20,
      scoringPrecision: 'integer',
      criteria: [
        { name: 'Visual Hierarchy', maxMarks: 10, weightage: 50, description: 'Layout clarity' },
        { name: 'Component Craft', maxMarks: 10, weightage: 50, description: 'Reusable components' },
      ],
      createdBy: facDocs[0]._id,
    },
    {
      title: 'Rubric 50pt Half',
      totalMarks: 50,
      scoringPrecision: 'half',
      criteria: [
        { name: 'Information Architecture', maxMarks: 25, weightage: 50, description: 'Navigation structure' },
        { name: 'Interaction Flow', maxMarks: 25, weightage: 50, description: 'States and feedback' },
      ],
      createdBy: facDocs[1]._id,
    },
    {
      title: 'Rubric 100pt Fractional',
      totalMarks: 100,
      scoringPrecision: 'decimal',
      criteria: [
        { name: 'Research Depth', maxMarks: 40, weightage: 40, description: 'User research synthesis' },
        { name: 'Prototype Execution', maxMarks: 60, weightage: 60, description: 'High-fidelity flow' },
      ],
      createdBy: facDocs[2]._id,
    },
  ])

  const asgDocs = await Assignment.insertMany(
    rubricDocs.map((rub, idx) => ({
      title: `Phase 4E Assignment ${idx + 1}`,
      description: 'Representative synthetic UI/UX evaluation assignment for scalability validation.',
      rubricId: rub._id,
      totalMarks: rub.totalMarks,
      courseId: 'course-uiux-101',
      cohort: 'Cohort 4',
      deadline: new Date(Date.now() + 7 * 86400000),
      createdBy: facDocs[idx]._id,
    })),
  )

  // Representative ~2 KB base64 evidence payload per sample (keeps total Mongo doc realistic without multi-GB bloat)
  const sampleThumbDataUrl = 'data:image/png;base64,' + Buffer.alloc(1024, 65).toString('base64')
  const baseTime = Date.now() - submissionCount * 60000

  const subPayload = Array.from({ length: submissionCount }, (_, i) => {
    const stu = stuDocs[i % studentCount]
    const asg = asgDocs[i % asgDocs.length]
    const isPending = i % 5 === 0
    const status = isPending || i % 5 === 1 ? 'submitted' : 'evaluated'
    return {
      assignmentId: asg._id,
      studentId: stu._id,
      attemptNumber: Math.floor(i / studentCount) + 1,
      figmaUrl: `https://www.figma.com/design/LoadKey${i}/Project-${i}`,
      figmaFileKey: `LoadKey${i}`,
      notes: `Synthetic student reflection notes for submission ${i}: persona flows, spacing system, and states.`,
      status,
      submittedAt: new Date(baseTime + i * 60000),
      alternativeEvidence: i % 10 === 0
        ? {
            ok: true,
            source: 'figma_plugin_json',
            fileName: `PluginExport_${i}.json`,
            renderedImages: [{ nodeId: '1:1', name: 'Home', dataUrl: sampleThumbDataUrl }],
          }
        : undefined,
    }
  })
  const subDocs = await Submission.insertMany(subPayload)

  const evalPayloads = []
  for (let i = 0; i < subDocs.length; i += 1) {
    if (i % 5 === 0) continue // keep 20% pending without evaluation
    const sub = subDocs[i]
    const asgIdx = i % asgDocs.length
    const rub = rubricDocs[asgIdx]
    const fac = facDocs[asgIdx]
    const isApproved = i % 5 !== 1
    const isZero = i % 25 === 0
    const isNull = i % 30 === 0
    const marks = isNull ? null : isZero ? 0 : Math.round(rub.totalMarks * 0.8)
    evalPayloads.push({
      submissionId: sub._id,
      assignmentId: sub.assignmentId,
      studentId: sub.studentId,
      rubricId: rub._id,
      status: isApproved ? 'approved' : 'ai_review_complete',
      aiSuggestedMarks: marks,
      facilitatorMarks: isApproved && marks !== null ? marks : undefined,
      finalMarks: isApproved && marks !== null ? marks : undefined,
      criteriaResults: rub.criteria.map((c, ci) => ({
        criterionId: c._id,
        criterionName: c.name,
        maxMarks: c.maxMarks,
        assessable: !(isNull && ci === 0),
        awardedMarks: isNull && ci === 0 ? null : isZero ? 0 : Math.round(c.maxMarks * 0.8),
        automatedStatus: isNull && ci === 0 ? 'INSUFFICIENT_EVIDENCE' : isZero ? 'MISSING' : 'PASS',
        automatedNotes: 'Synthetic benchmark observation.',
      })),
      aiFeedback: { summary: `Synthetic evaluation ${i}`, strengths: ['Grid alignment'], weaknesses: [] },
      versions: isApproved && i % 10 === 2
        ? [
            {
              versionNumber: 1,
              finalMarks: Math.max(0, (marks || 10) - 2),
              feedback: 'Initial grade before appeal adjustment.',
              recordedAt: new Date(),
            },
          ]
        : [],
      evaluationVersion: isApproved && i % 10 === 2 ? 2 : 1,
      rubricSnapshot: rub.criteria.map((c) => ({ name: c.name, maxMarks: c.maxMarks, weightage: c.weightage })),
      evaluatedEvidenceRevision: computeEvidenceRevision(sub),
      evaluatedBy: fac._id,
      evaluatedAt: new Date(),
    })
  }
  const evalDocs = await Evaluation.insertMany(evalPayloads)

  const reevalPayloads = evalDocs
    .filter((e) => e.status === 'approved')
    .slice(0, Math.min(40, Math.floor(submissionCount / 10)))
    .map((e, i) => ({
      submissionId: e.submissionId,
      assignmentId: e.assignmentId,
      studentId: e.studentId,
      evaluationId: e._id,
      reason: `Please review criterion marks for appeal #${i + 1}.`,
      status: i % 3 === 0 ? 'approved' : 'pending',
      evidenceRevisionAtRequest: e.evaluatedEvidenceRevision,
    }))
  const reevalDocs = reevalPayloads.length > 0 ? await ReevaluationRequest.insertMany(reevalPayloads) : []

  const batchPayloads = facDocs.map((fac, idx) => {
    const asg = asgDocs[idx]
    const slice = subDocs.filter((s) => String(s.assignmentId) === String(asg._id)).slice(0, 20)
    return {
      batchName: `Synthetic History Batch ${idx + 1}`,
      assignmentId: asg._id,
      createdBy: fac._id,
      status: idx === 0 ? 'completed' : 'review_required',
      submissionIds: slice.map((s) => s._id),
      items: slice.map((s) => ({ submissionId: s._id, aiStatus: 'review_required', processedAt: new Date() })),
    }
  })
  const batchDocs = await BatchEvaluation.insertMany(batchPayloads)

  const dbStats = await mongoose.connection.db.stats()
  return {
    seedDurationMs: Math.round(performance.now() - t0),
    counts: {
      users: facDocs.length + stuDocs.length,
      rubrics: rubricDocs.length,
      assignments: asgDocs.length,
      submissions: subDocs.length,
      evaluations: evalDocs.length,
      reevaluationrequests: reevalDocs.length,
      batchevaluations: batchDocs.length,
    },
    dbStorageBytes: dbStats.storageSize || 0,
    dbDataBytes: dbStats.dataSize || 0,
    facDocs,
    stuDocs,
    asgDocs,
    subDocs,
    evalDocs,
    batchDocs,
  }
}

function createIsolatedTestApp({ rateLimitMax = 100000 } = {}) {
  const app = express()
  app.use(helmet())
  app.use(cors())
  app.use(createCompressionMiddleware())
  app.use(express.json({ limit: '2mb' }))

  const limiter = createRateLimiter({ name: 'phase4e-api', windowMs: 15 * 60 * 1000, max: rateLimitMax })
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next()
    return limiter(req, res, next)
  })

  app.get('/api/health', (_req, res) => res.json({ status: 'ok', port: TEST_PORT, db: mongoose.connection.db.databaseName }))
  app.use('/api/auth', authRoutes)
  app.use('/api/assignments', assignmentRoutes)
  app.use('/api/rubrics', rubricRoutes)
  app.use('/api/submissions', submissionRoutes)
  app.use('/api', evaluationRoutes)
  app.use('/api/batches', batchRoutes)
  app.use('/api/re-evaluations', reevaluationRoutes)

  return app
}

function makeHttpRequest({ port, pathUrl, token, headers = {}, agent }) {
  return new Promise((resolve) => {
    const start = performance.now()
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathUrl,
        method: 'GET',
        agent,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          resolve({
            status: res.statusCode,
            bytes: buf.length,
            latencyMs: performance.now() - start,
            headers: res.headers,
            rawBody: buf,
          })
        })
      },
    )
    req.on('error', () => {
      resolve({ status: 599, bytes: 0, latencyMs: performance.now() - start, headers: {} })
    })
    req.end()
  })
}

async function runConcurrentHttpLoad({ port, requestsList, concurrency, totalRequests }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency + 16 })
  const latencies = []
  const statusCounts = {}
  let totalBytes = 0
  let completed = 0
  let nextIdx = 0

  const eld = monitorEventLoopDelay({ resolution: 10 })
  eld.enable()
  const cpuStart = process.cpuUsage()
  const wallStart = performance.now()

  async function workerLoop() {
    while (true) {
      const idx = nextIdx
      nextIdx += 1
      if (idx >= totalRequests) break
      const spec = requestsList[idx % requestsList.length]
      const res = await makeHttpRequest({
        port,
        pathUrl: spec.url,
        token: spec.token,
        headers: { 'Accept-Encoding': 'gzip' },
        agent,
      })
      latencies.push(res.latencyMs)
      statusCounts[res.status] = (statusCounts[res.status] || 0) + 1
      totalBytes += res.bytes
      completed += 1
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => workerLoop()))
  const wallMs = performance.now() - wallStart
  const cpuDiff = process.cpuUsage(cpuStart)
  eld.disable()
  agent.destroy()

  latencies.sort((a, b) => a - b)
  const mem = process.memoryUsage()
  const okCount = (statusCounts[200] || 0) + (statusCounts[401] || 0) + (statusCounts[403] || 0)
  const unexpectedErrors = Object.entries(statusCounts)
    .filter(([code]) => Number(code) >= 500)
    .reduce((s, [, c]) => s + c, 0)

  return {
    concurrency,
    totalRequests: completed,
    wallMs: Math.round(wallMs),
    rps: Number(((completed / wallMs) * 1000).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: percentile(latencies, 100),
    avgPayloadBytes: completed > 0 ? Math.round(totalBytes / completed) : 0,
    statusCounts,
    unexpectedErrorRatePct: completed > 0 ? Number(((unexpectedErrors / completed) * 100).toFixed(2)) : 0,
    cpuUserMs: Math.round(cpuDiff.user / 1000),
    cpuSystemMs: Math.round(cpuDiff.system / 1000),
    eventLoopP95Ms: Number((eld.percentile(95) / 1e6).toFixed(2)),
    eventLoopMaxMs: Number((eld.max / 1e6).toFixed(2)),
    rssMb: Number((mem.rss / 1048576).toFixed(1)),
    heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
  }
}

async function runQueryPlanAnalysis(seed) {
  const db = mongoose.connection.db
  const asgId = seed.asgDocs[0]._id
  const stuId = seed.stuDocs[0]._id
  const facId = seed.facDocs[0]._id

  const plans = []

  async function explainFind(label, col, filter, sort, skip = 0, limit = 20) {
    const cursor = db.collection(col).find(filter).sort(sort).skip(skip).limit(limit)
    const exp = await cursor.explain('executionStats')
    const stats = exp.executionStats || {}
    const planStr = JSON.stringify(exp.queryPlanner?.winningPlan || {})
    plans.push({
      label,
      collection: col,
      docsExamined: stats.totalDocsExamined ?? null,
      keysExamined: stats.totalKeysExamined ?? null,
      returned: stats.nReturned ?? null,
      execMs: stats.executionTimeMillis ?? null,
      hasBlockingSort: planStr.includes('"stage":"SORT"'),
    })
  }

  await explainFind(
    'submissions_by_asg_status_paginated',
    'submissions',
    { assignmentId: asgId, status: 'evaluated' },
    { submittedAt: -1, _id: -1 },
    20,
    20,
  )
  await explainFind(
    'submissions_by_student_paginated',
    'submissions',
    { studentId: stuId },
    { submittedAt: -1, _id: -1 },
    0,
    20,
  )
  await explainFind(
    'evaluations_by_asg_status_paginated',
    'evaluations',
    { assignmentId: asgId, status: 'approved' },
    { updatedAt: -1 },
    0,
    20,
  )
  await explainFind(
    'batches_by_fac_mode_status',
    'batchevaluations',
    { createdBy: facId, batchMode: 'initial', status: 'review_required' },
    { createdAt: -1 },
    0,
    20,
  )
  await explainFind(
    'reevals_by_asg_createdAt',
    'reevaluationrequests',
    { assignmentId: asgId },
    { createdAt: -1 },
    0,
    20,
  )
  await explainFind(
    'batchjobs_claim_fifo',
    'batchjobs',
    { state: 'queued', nextEligibleAt: null },
    { queuedAt: 1, _id: 1 },
    0,
    1,
  )

  return plans
}

async function runCompressionChecks(port, facToken, seed) {
  const agent = new http.Agent({ keepAlive: true })
  const bigPath = `/api/batches`
  const smallPath = `/api/health`

  const [rawBig, gzipBig, rawSmall, gzipSmall, authHeaderCheck] = await Promise.all([
    makeHttpRequest({ port, pathUrl: bigPath, token: facToken, headers: { 'Accept-Encoding': 'identity' }, agent }),
    makeHttpRequest({ port, pathUrl: bigPath, token: facToken, headers: { 'Accept-Encoding': 'gzip' }, agent }),
    makeHttpRequest({ port, pathUrl: smallPath, headers: { 'Accept-Encoding': 'identity' }, agent }),
    makeHttpRequest({ port, pathUrl: smallPath, headers: { 'Accept-Encoding': 'gzip' }, agent }),
    makeHttpRequest({ port, pathUrl: '/api/auth/me', token: facToken, headers: { 'Accept-Encoding': 'gzip' }, agent }),
  ])
  agent.destroy()

  return {
    largeEndpoint: bigPath,
    rawBytes: rawBig.bytes,
    gzipBytes: gzipBig.bytes,
    reductionPct: rawBig.bytes > 0 ? Number((((rawBig.bytes - gzipBig.bytes) / rawBig.bytes) * 100).toFixed(1)) : 0,
    varyHeader: gzipBig.headers?.vary || null,
    contentEncoding: gzipBig.headers?.['content-encoding'] || null,
    smallBypassedCompression: !gzipSmall.headers?.['content-encoding'] && rawSmall.bytes === gzipSmall.bytes,
    authRouteExcluded: !authHeaderCheck.headers?.['content-encoding'],
  }
}

async function runBatchWorkerScalability(seed) {
  // Representative matrix comparing concurrency 1/2/3 on identical 10 & 50 workloads, plus 100 & 500 scheduling + bounded concurrency=3 throughput
  const matrix = [
    { size: 10, concurrency: 1, maxWaitMs: 60000 },
    { size: 10, concurrency: 2, maxWaitMs: 60000 },
    { size: 10, concurrency: 3, maxWaitMs: 60000 },
    { size: 50, concurrency: 1, maxWaitMs: 90000 },
    { size: 50, concurrency: 2, maxWaitMs: 90000 },
    { size: 50, concurrency: 3, maxWaitMs: 90000 },
    { size: 100, concurrency: 3, maxWaitMs: 90000 },
    { size: 500, concurrency: 3, maxWaitMs: 60000 },
  ]

  const results = []
  const fac = seed.facDocs[0]
  const asg = seed.asgDocs[0]
  const eligibleSubs = seed.subDocs.slice(0, 500)

  for (const { size, concurrency, maxWaitMs } of matrix) {
    // Ensure clean BatchJob & fresh submissions for each cell
    await BatchJob.deleteMany({})
    const cellSubs = eligibleSubs.slice(0, size)
    await Evaluation.deleteMany({ submissionId: { $in: cellSubs.map((s) => s._id) } })

    const batch = await BatchEvaluation.create({
      batchName: `Scale-${size}-c${concurrency}`,
      assignmentId: asg._id,
      createdBy: fac._id,
      status: 'pending',
      submissionIds: cellSubs.map((s) => s._id),
      items: cellSubs.map((s) => ({ submissionId: s._id, aiStatus: 'pending' })),
    })

    const tSched = performance.now()
    const startRes = makeMockRes()
    await startBatch({ params: { id: String(batch._id) }, body: {}, user: { userId: String(fac._id), role: 'facilitator' } }, startRes)
    const scheduleMs = Math.round(performance.now() - tSched)

    const tracker = { calls: new Map() }
    let firstClaimMs = null
    const baseDeps = makeMockDeps({ delayMs: 8, tracker })
    const origPrep = baseDeps.evaluationPreparer.prepareEvaluationDraft
    baseDeps.evaluationPreparer.prepareEvaluationDraft = async (args) => {
      if (firstClaimMs === null) firstClaimMs = Math.round(performance.now() - tWork)
      return origPrep(args)
    }

    const tWork = performance.now()
    process.stderr.write(`[Phase4E] Worker scale cell size=${size} concurrency=${concurrency} (scheduleMs=${scheduleMs})...\n`)
    const worker = createBatchWorker({ workerId: `scale-${size}-c${concurrency}`, concurrency, pollIntervalMs: 30, deps: baseDeps })
    worker.start()

    let timedOutBound = false
    while (true) {
      const rem = await BatchJob.countDocuments({ batchId: batch._id, state: { $in: ['queued', 'processing', 'deferred'] } })
      if (rem === 0) break
      if (performance.now() - tWork >= maxWaitMs) {
        timedOutBound = true
        break
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    const totalMs = Math.round(performance.now() - tWork)
    await worker.stop({ gracefulTimeoutMs: 5000 })

    const progRes = makeMockRes()
    await getBatchProgress({ params: { id: String(batch._id) }, user: { userId: String(fac._id), role: 'facilitator' } }, progRes)
    const progressBytes = Buffer.byteLength(JSON.stringify(progRes.body || {}), 'utf8')
    const dupCalls = Array.from(tracker.calls.values()).filter((c) => c > 1).length
    const evalCount = await Evaluation.countDocuments({ submissionId: { $in: cellSubs.map((s) => s._id) } })
    const completed = progRes.body?.data?.completedCount || 0
    const mem = process.memoryUsage()

    results.push({
      size,
      concurrency,
      boundedStop: timedOutBound,
      scheduleMs,
      firstClaimMs,
      totalMs,
      itemsPerSec: Number(((completed / totalMs) * 1000).toFixed(2)),
      completed,
      failed: progRes.body?.data?.failedCount || 0,
      remaining: progRes.body?.data?.remainingCount || 0,
      dupCalls,
      evalDocsCreated: evalCount,
      progressBytes,
      rssMb: Number((mem.rss / 1048576).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
    })

    await BatchJob.deleteMany({ batchId: batch._id })
    await BatchEvaluation.deleteOne({ _id: batch._id })
  }

  return results
}

async function runProviderAndCrashStress(seed) {
  const fac = seed.facDocs[0]
  const asg = seed.asgDocs[0]
  const sub = seed.subDocs[0]
  await Evaluation.deleteOne({ submissionId: sub._id })
  await ProcessingLease.deleteMany({ leaseKey: `submission_ai:${String(sub._id)}` })

  const batch = await BatchEvaluation.create({
    batchName: 'Provider-Stress',
    assignmentId: asg._id,
    createdBy: fac._id,
    status: 'processing',
    submissionIds: [sub._id],
    items: [{ submissionId: sub._id, aiStatus: 'pending' }],
  })

  const r429 = await executeBatchItem({ batch, submissionId: sub._id, deps: makeMockDeps({ delayMs: 2, failMode: 'rate_limit_429' }) })
  const rDaily = await executeBatchItem({ batch, submissionId: sub._id, deps: makeMockDeps({ delayMs: 2, failMode: 'daily_quota' }) })
  const r504 = await executeBatchItem({ batch, submissionId: sub._id, deps: makeMockDeps({ delayMs: 2, failMode: 'timeout_504' }) })
  const r401 = await executeBatchItem({ batch, submissionId: sub._id, deps: makeMockDeps({ delayMs: 2, failMode: 'invalid_key_401' }) })

  // Concurrent pause/resume multi-worker check on 6 subs
  const multiSubs = seed.subDocs.slice(1, 7)
  await Evaluation.deleteMany({ submissionId: { $in: multiSubs.map((s) => s._id) } })
  const multiBatch = await BatchEvaluation.create({
    batchName: 'MultiWorker-PauseResume',
    assignmentId: asg._id,
    createdBy: fac._id,
    status: 'pending',
    submissionIds: multiSubs.map((s) => s._id),
    items: multiSubs.map((s) => ({ submissionId: s._id, aiStatus: 'pending' })),
  })
  await startBatch({ params: { id: String(multiBatch._id) }, body: {}, user: { userId: String(fac._id), role: 'facilitator' } }, makeMockRes())
  await pauseBatch({ params: { id: String(multiBatch._id) }, user: { userId: String(fac._id), role: 'facilitator' } }, makeMockRes())
  await resumeBatch({ params: { id: String(multiBatch._id) }, user: { userId: String(fac._id), role: 'facilitator' } }, makeMockRes())

  const tracker = { calls: new Map() }
  const w1 = createBatchWorker({ workerId: 'stress-w1', concurrency: 2, pollIntervalMs: 30, deps: makeMockDeps({ delayMs: 10, tracker }) })
  const w2 = createBatchWorker({ workerId: 'stress-w2', concurrency: 2, pollIntervalMs: 30, deps: makeMockDeps({ delayMs: 10, tracker }) })
  w1.start()
  w2.start()
  const tStart = performance.now()
  while (performance.now() - tStart < 15000) {
    const rem = await BatchJob.countDocuments({ batchId: multiBatch._id, state: { $in: ['queued', 'processing', 'deferred'] } })
    if (rem === 0) break
    await new Promise((r) => setTimeout(r, 40))
  }
  await Promise.all([w1.stop(), w2.stop()])

  const dupMultiCalls = Array.from(tracker.calls.values()).filter((c) => c > 1).length
  const completedJobs = await BatchJob.countDocuments({ batchId: multiBatch._id, state: 'completed' })
  await BatchJob.deleteMany({ batchId: multiBatch._id })

  return {
    rateLimit429: { retryEligible: r429.retryEligible, deferMs: r429.deferMs, category: r429.errorCategory },
    dailyQuota: { retryEligible: rDaily.retryEligible, category: rDaily.errorCategory },
    timeout504: { retryEligible: r504.retryEligible, category: r504.errorCategory },
    invalidKey401: { retryEligible: r401.retryEligible, sanitized: !String(r401.error || '').includes('AIzaSySecret') },
    multiWorkerPauseResume: { total: multiSubs.length, completedJobs, dupCalls: dupMultiCalls },
  }
}

async function main() {
  assert.ok(process.env.MONGODB_URI, 'MONGODB_URI is required')
  assert.notEqual(ISOLATED_DB_NAME, 'test', 'Isolated DB must never equal live DB')
  assert.notEqual(TEST_PORT, 5000, 'Isolated server must never use live port 5000')

  await mongoose.connect(process.env.MONGODB_URI, { dbName: ISOLATED_DB_NAME, autoIndex: false, serverSelectionTimeoutMS: 8000 })
  assert.equal(mongoose.connection.db.databaseName, ISOLATED_DB_NAME)

  let server = null
  try {
    await Promise.all([
      User.syncIndexes(),
      Rubric.syncIndexes(),
      Assignment.syncIndexes(),
      Submission.syncIndexes(),
      Evaluation.syncIndexes(),
      ReevaluationRequest.syncIndexes(),
      BatchEvaluation.syncIndexes(),
      BatchJob.syncIndexes(),
      ProcessingLease.syncIndexes(),
    ])
    // Also apply exact Phase 4C/4D migration indexes on isolated DB
    const db = mongoose.connection.db
    await db.collection('submissions').createIndex({ studentId: 1, submittedAt: -1 }, { name: 'idx_sub_student_submittedAt' })
    await db.collection('submissions').createIndex({ assignmentId: 1, status: 1, submittedAt: -1 }, { name: 'idx_sub_assignment_status_submittedAt' })
    await db.collection('evaluations').createIndex({ assignmentId: 1, status: 1, updatedAt: -1 }, { name: 'idx_eval_assignment_status_updatedAt' })
    await db.collection('evaluations').createIndex({ studentId: 1, status: 1, updatedAt: -1 }, { name: 'idx_eval_student_status_updatedAt' })
    await db.collection('batchevaluations').createIndex({ createdBy: 1, batchMode: 1, status: 1, createdAt: -1 }, { name: 'idx_batch_mode_status_createdAt' })
    await db.collection('reevaluationrequests').createIndex({ assignmentId: 1, createdAt: -1 }, { name: 'idx_reeval_assignment_createdAt' })

    const apiOnly = process.argv.includes('--api-and-plans-only')
    const dataset100 = apiOnly ? null : await seedSyntheticDataset(100)
    const dataset500 = apiOnly ? null : await seedSyntheticDataset(500)
    const seed1000 = await seedSyntheticDataset(1000)

    const queryPlans1000 = await runQueryPlanAnalysis(seed1000)

    const app = createIsolatedTestApp({ rateLimitMax: 100000 })
    await new Promise((resolve) => {
      server = app.listen(TEST_PORT, resolve)
    })

    const facTokens = seed1000.facDocs.map((f) =>
      jwt.sign({ userId: String(f._id), role: 'facilitator', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '15m' }),
    )
    const stuTokens = seed1000.stuDocs.slice(0, 20).map((s) =>
      jwt.sign({ userId: String(s._id), role: 'student', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '15m' }),
    )

    const requestsList = [
      { url: '/api/submissions/student/mine', token: stuTokens[0] },
      { url: '/api/submissions/student/mine', token: stuTokens[1] },
      { url: `/api/batches`, token: facTokens[0] },
      { url: `/api/evaluations/${seed1000.evalDocs[0]._id}`, token: facTokens[0] },
      { url: '/api/assignments', token: facTokens[0] },
      { url: '/api/batches', token: facTokens[0] },
      { url: `/api/batches/${seed1000.batchDocs[0]._id}/progress`, token: facTokens[0] },
      { url: '/api/re-evaluations', token: facTokens[0] },
      { url: `/api/submissions/${seed1000.subDocs[0]._id}`, token: facTokens[0] },
      { url: '/api/batches', token: stuTokens[0] }, // intentional 403 authorization mix
    ]

    const apiLoad = []
    for (const c of [10, 25, 50, 100]) {
      apiLoad.push(await runConcurrentHttpLoad({ port: TEST_PORT, requestsList, concurrency: c, totalRequests: Math.max(100, c * 4) }))
    }

    const compression = await runCompressionChecks(TEST_PORT, facTokens[0], seed1000)

    // Explicit default production rate-limit check (max=100) to verify 429 behavior without errors
    let prodLimitServer = null
    let prodRateLimitCheck = null
    try {
      const prodApp = createIsolatedTestApp({ rateLimitMax: 100 })
      await new Promise((resolve) => {
        prodLimitServer = prodApp.listen(5002, resolve)
      })
      prodRateLimitCheck = await runConcurrentHttpLoad({
        port: 5002,
        requestsList: [{ url: '/api/assignments', token: facTokens[0] }],
        concurrency: 25,
        totalRequests: 140,
      })
    } finally {
      if (prodLimitServer) await new Promise((r) => prodLimitServer.close(r))
    }

    const workerScale = apiOnly ? [] : await runBatchWorkerScalability(seed1000)
    const providerAndCrash = apiOnly ? null : await runProviderAndCrashStress(seed1000)

    const postMem = process.memoryUsage()
    const cacheStats = figmaEvidenceCache.getMemoryCacheStats()

    console.log(
      JSON.stringify(
        {
          isolatedDb: mongoose.connection.db.databaseName,
          port: TEST_PORT,
          datasets: apiOnly
            ? { n1000: { seedDurationMs: seed1000.seedDurationMs, counts: seed1000.counts, dataBytes: seed1000.dbDataBytes } }
            : {
                n100: { seedDurationMs: dataset100.seedDurationMs, counts: dataset100.counts, dataBytes: dataset100.dbDataBytes },
                n500: { seedDurationMs: dataset500.seedDurationMs, counts: dataset500.counts, dataBytes: dataset500.dbDataBytes },
                n1000: { seedDurationMs: seed1000.seedDurationMs, counts: seed1000.counts, dataBytes: seed1000.dbDataBytes },
              },
          apiLoadCapacityMode: apiLoad,
          prodRateLimitBurstCheck: prodRateLimitCheck,
          compression,
          queryPlans1000,
          workerScale,
          providerAndCrash,
          postRunState: {
            rssMb: Number((postMem.rss / 1048576).toFixed(1)),
            heapUsedMb: Number((postMem.heapUsed / 1048576).toFixed(1)),
            externalMb: Number((postMem.external / 1048576).toFixed(1)),
            evidenceCacheStats: cacheStats,
          },
        },
        null,
        2,
      ),
    )
  } finally {
    if (server) await new Promise((r) => server.close(r))
    if (mongoose.connection.readyState === 1 && mongoose.connection.db.databaseName === ISOLATED_DB_NAME) {
      await mongoose.connection.db.dropDatabase()
    }
    await mongoose.disconnect()
  }
}

main().catch((err) => {
  console.error('Phase 4E load test failed:', err)
  process.exit(1)
})
