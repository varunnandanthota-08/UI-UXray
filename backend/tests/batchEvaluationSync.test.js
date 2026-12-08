const test = require('node:test')
const assert = require('node:assert/strict')
const mongoose = require('mongoose')
const fs = require('node:fs')
const path = require('node:path')

const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const Evaluation = require('../models/Evaluation')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const db = require('../config/db')
const evaluationPreparer = require('../services/evaluationPreparer')
const figmaInspector = require('../services/figmaInspector')

const {
  attachEvaluationToSubmission,
  deduplicateSubmissions,
  sanitizeEvaluationForStudent,
} = require('../controllers/submissionController')
const {
  createBatch,
  getBatch,
  processBatchItem,
} = require('../controllers/batchController')
const {
  createEvaluation,
  generateAiDraft,
  getEvaluation,
  getSubmissionEvaluation,
} = require('../controllers/evaluationController')

function createMockRes() {
  return {
    statusCode: null,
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

function makeChain(result) {
  const chain = {
    sort() { return chain },
    limit() { return chain },
    select() { return chain },
    lean() { return chain },
    populate() { return chain },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject)
    },
  }
  return chain
}

test('Batch Evaluation, Deduplication & Student Sync Suite', async (t) => {
  const facilitatorId = '60b8d295f1d5a80015bc1001'
  const assignmentId = '60b8d295f1d5a80015bc1002'
  const rubricId = '60b8d295f1d5a80015bc1003'

  await t.test('1. deduplicateSubmissions keeps latest valid attempt per (studentId, assignmentId), excludes drafts, and keeps distinct assignments separate', () => {
    const subs = [
      // Draft must be excluded
      {
        _id: 'sub-draft',
        studentId: 'stu-1',
        assignmentId: 'asg-1',
        status: 'draft',
        submittedAt: '2026-12-01T12:00:00Z',
      },
      // Older attempt for stu-1 / asg-1
      {
        _id: 'sub-old',
        studentId: { _id: 'stu-1', name: 'Student 1' },
        assignmentId: { _id: 'asg-1', title: 'Asg 1' },
        status: 'submitted',
        submittedAt: '2026-12-01T09:00:00Z',
      },
      // Newer attempt for stu-1 / asg-1
      {
        _id: 'sub-new',
        studentId: { _id: 'stu-1', name: 'Student 1' },
        assignmentId: { _id: 'asg-1', title: 'Asg 1' },
        status: 'submitted',
        submittedAt: '2026-12-01T09:05:00Z',
      },
      // Same student, DIFFERENT assignment -> must be kept
      {
        _id: 'sub-other-asg',
        studentId: { _id: 'stu-1', name: 'Student 1' },
        assignmentId: { _id: 'asg-2', title: 'Asg 2' },
        status: 'submitted',
        submittedAt: '2026-12-01T08:00:00Z',
      },
      // Different student, same assignment -> must be kept
      {
        _id: 'sub-stu2',
        studentId: 'stu-2',
        assignmentId: 'asg-1',
        status: 'submitted',
        submittedAt: '2026-12-01T08:30:00Z',
      },
    ]

    const result = deduplicateSubmissions(subs)
    const ids = result.map((s) => String(s._id))
    assert.deepEqual(ids, ['sub-new', 'sub-stu2', 'sub-other-asg'])
  })

  await t.test('2. attachEvaluationToSubmission syncs approved status/marks to student & hides unpublished evaluations', () => {
    const rawSub = {
      _id: 'sub-100',
      status: 'submitted',
      toObject() {
        return { _id: this._id, status: this.status }
      },
    }

    const aiDraftEval = {
      _id: 'eval-draft',
      submissionId: 'sub-100',
      assignmentId: 'asg-1',
      status: 'ai_review_complete',
      aiSuggestedMarks: 15,
      aiFeedback: 'Private AI feedback',
      inspectionMetadata: { nodeCount: 20 },
      evidenceSummary: 'Summary',
    }

    // Student view with unpublished AI draft must NOT expose evaluationId/score/evaluation
    const studentDraftView = attachEvaluationToSubmission(rawSub, aiDraftEval, { forStudent: true })
    assert.equal(studentDraftView.status, 'submitted')
    assert.equal(studentDraftView.evaluationId, undefined)
    assert.equal(studentDraftView.score, undefined)
    assert.equal(studentDraftView.evaluation, undefined)

    // Facilitator view sees ai_review_complete & private AI details
    const facilitatorDraftView = attachEvaluationToSubmission(rawSub, aiDraftEval, { forStudent: false })
    assert.equal(facilitatorDraftView.status, 'ai_review_complete')
    assert.equal(facilitatorDraftView.evaluationId, 'eval-draft')
    assert.equal(facilitatorDraftView.evaluation.aiSuggestedMarks, 15)

    // Approved evaluation syncs student view & strips private AI fields
    const approvedEval = {
      ...aiDraftEval,
      _id: 'eval-approved',
      status: 'approved',
      finalMarks: 19,
      facilitatorMarks: 19,
      facilitatorComments: 'Strong visual hierarchy.',
      criteriaResults: [{ criterionId: 'c1', facilitatorMarks: 10 }],
      reviewedAt: '2026-12-04T10:00:00Z',
    }
    const sanitized = sanitizeEvaluationForStudent(approvedEval)
    assert.equal(sanitized.finalMarks, 19)
    assert.equal(sanitized.aiFeedback, undefined)
    assert.equal(sanitized.aiSuggestedMarks, undefined)

    const studentPublishedView = attachEvaluationToSubmission(rawSub, approvedEval, { forStudent: true })
    assert.equal(studentPublishedView.status, 'evaluated')
    assert.equal(studentPublishedView.evaluationId, 'eval-approved')
    assert.equal(studentPublishedView.score, 19)
    assert.equal(studentPublishedView.evaluation.aiFeedback, undefined)
  })

  await t.test('3. batchController persists unique 5-student batch, executes real AI preparer, handles FAILED+retry, protects FINALIZED, and survives refresh', async () => {
    const orig = {
      isDb: db.isDatabaseConnected,
      asgFindById: Assignment.findById,
      subFind: Submission.find,
      subFindById: Submission.findById,
      subUpdateOne: Submission.updateOne,
      evalFind: Evaluation.find,
      evalFindOne: Evaluation.findOne,
      evalCreate: Evaluation.create,
      rubricFindById: Rubric.findById,
      rubricFindOne: Rubric.findOne,
      batchCreate: BatchEvaluation.create,
      batchFindById: BatchEvaluation.findById,
      inspectFigma: figmaInspector.inspectFigmaDesign,
      prepareDraft: evaluationPreparer.prepareEvaluationDraft,
      readyState: Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState'),
      startSession: mongoose.startSession,
    }

    try {
      db.isDatabaseConnected = () => true
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true, writable: true })
      mongoose.startSession = async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })

      const assignmentDoc = {
        _id: assignmentId,
        title: 'Onboarding Redesign',
        assignmentType: 'Audit',
        totalMarks: 20,
        courseId: 'course-uiux-101',
        unitId: 'unit-2',
        unitTitle: 'Visual Design',
        rubricId,
        createdBy: facilitatorId,
      }

      // 5 unique students + 1 duplicate attempt for stu-3
      const sIds = [1, 2, 3, 4, 5].map((n) => `60b8d295f1d5a80015bc200${n}`)
      const dupOldId = '60b8d295f1d5a80015bc2099'
      const submissionsStore = [
        {
          _id: sIds[0],
          studentId: { _id: '60b8d295f1d5a80015bc3001', name: 'Student One', email: 's1@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'evaluated',
          submittedAt: '2026-12-04T09:00:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/One',
        },
        {
          _id: sIds[1],
          studentId: { _id: '60b8d295f1d5a80015bc3002', name: 'Student Two', email: 's2@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'submitted',
          submittedAt: '2026-12-04T09:01:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/Two',
        },
        {
          _id: dupOldId,
          studentId: { _id: '60b8d295f1d5a80015bc3003', name: 'Student Three', email: 's3@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'submitted',
          submittedAt: '2026-12-04T09:02:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/ThreeOld',
        },
        {
          _id: sIds[2],
          studentId: { _id: '60b8d295f1d5a80015bc3003', name: 'Student Three', email: 's3@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'submitted',
          submittedAt: '2026-12-04T09:05:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/ThreeNew',
        },
        {
          _id: sIds[3],
          studentId: { _id: '60b8d295f1d5a80015bc3004', name: 'Student Four', email: 's4@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'submitted',
          submittedAt: '2026-12-04T09:06:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/Four',
        },
        {
          _id: sIds[4],
          studentId: { _id: '60b8d295f1d5a80015bc3005', name: 'Student Five', email: 's5@test.com', avatar: '' },
          assignmentId: assignmentDoc,
          status: 'submitted',
          submittedAt: '2026-12-04T09:07:00Z',
          figmaUrl: 'https://www.figma.com/design/abc123/Five',
        },
      ]

      const evaluationsStore = [
        {
          _id: '60b8d295f1d5a80015bc4001',
          submissionId: sIds[0],
          assignmentId,
          studentId: '60b8d295f1d5a80015bc3001',
          status: 'approved',
          finalMarks: 18,
          facilitatorMarks: 18,
          save: async function save() { return this },
        },
      ]

      let batchRecord = null
      Assignment.findById = async () => assignmentDoc
      Rubric.findById = async () => ({
        _id: rubricId,
        criteria: [{ _id: 'c1', title: 'Clarity', maxMarks: 20 }],
      })
      Rubric.findOne = async () => null

      Submission.find = (query = {}) => {
        const idFilter = query._id?.$in ? new Set(query._id.$in.map(String)) : null
        const matched = submissionsStore.filter((s) => (!idFilter || idFilter.has(String(s._id))))
        return makeChain(matched)
      }
      Submission.findById = async (id) => submissionsStore.find((s) => String(s._id) === String(id)) || null
      Submission.updateOne = async (filter, update) => {
        const target = submissionsStore.find((s) => String(s._id) === String(filter._id))
        if (target && update?.$set?.status) target.status = update.$set.status
      }

      Evaluation.find = async (query = {}) => {
        const subFilter = query.submissionId?.$in ? new Set(query.submissionId.$in.map(String)) : null
        return evaluationsStore.filter((e) => !subFilter || subFilter.has(String(e.submissionId)))
      }
      Evaluation.findOne = async (query = {}) =>
        evaluationsStore.find((e) => String(e.submissionId) === String(query.submissionId)) || null
      Evaluation.create = async (payload) => {
        const input = Array.isArray(payload) ? payload[0] : payload
        const doc = {
          _id: `eval-${evaluationsStore.length + 1}`,
          ...input,
          save: async function save() { return this },
        }
        evaluationsStore.push(doc)
        return doc
      }

      BatchEvaluation.create = async (payload) => {
        batchRecord = {
          _id: '60b8d295f1d5a80015bc5001',
          ...payload,
          createdBy: facilitatorId,
          save: async function save() { return this },
        }
        return batchRecord
      }
      BatchEvaluation.findById = async (id) => (String(id) === '60b8d295f1d5a80015bc5001' ? batchRecord : null)

      let aiCallCount = 0
      figmaInspector.inspectFigmaDesign = async () => ({ ok: true, frames: 3 })
      evaluationPreparer.prepareEvaluationDraft = async ({ submission }) => {
        aiCallCount += 1
        if (String(submission._id) === sIds[2] && aiCallCount === 1) {
          return { error: 'Gemini quota exceeded', statusCode: 429 }
        }
        return {
          criteriaResults: [{ criterionId: 'c1', aiMarks: 16, aiReasoning: 'Clean contrast' }],
          aiFeedback: 'Solid hierarchy and spacing.',
          aiSuggestedMarks: 16,
          inspectionMetadata: { frames: 3 },
          evidenceSummary: '3 frames inspected',
        }
      }

      // Create batch with all 6 IDs (5 unique + 1 old duplicate) -> must deduplicate to 5
      const createRes = createMockRes()
      await createBatch(
        {
          user: { userId: facilitatorId },
          body: { assignmentId, submissionIds: [...sIds, dupOldId] },
        },
        createRes
      )
      assert.equal(createRes.statusCode, 201)
      assert.equal(createRes.body.data.totalSelected, 5)
      assert.equal(createRes.body.data.submissionIds.includes(dupOldId), false)
      assert.equal(createRes.body.data.finalizedCount, 1)
      assert.equal(createRes.body.data.remainingCount, 4)

      // Attempt AI on already FINALIZED sIds[0] -> must skip without calling Gemini
      const finalizedRes = createMockRes()
      await processBatchItem(
        { params: { id: batchRecord._id }, user: { userId: facilitatorId }, body: { submissionId: sIds[0] } },
        finalizedRes
      )
      assert.equal(finalizedRes.statusCode, 200, JSON.stringify(finalizedRes.body))
      assert.equal(aiCallCount, 0)
      assert.equal(finalizedRes.body.data.items.find((i) => i.submissionId === sIds[0]).derivedStatus, 'FINALIZED')

      // AI failure on sIds[2] -> marks item FAILED and preserves error message
      const failRes = createMockRes()
      await processBatchItem(
        { params: { id: batchRecord._id }, user: { userId: facilitatorId }, body: { submissionId: sIds[2] } },
        failRes
      )
      assert.equal(failRes.statusCode, 429)
      assert.equal(failRes.body.success, false)
      assert.equal(failRes.body.message, 'Gemini quota exceeded')
      assert.equal(failRes.body.data.failedCount, 1)
      assert.equal(failRes.body.data.items.find((i) => i.submissionId === sIds[2]).derivedStatus, 'FAILED')

      // Retry sIds[2] -> succeeds and moves FAILED -> REVIEW_REQUIRED
      const retryRes = createMockRes()
      await processBatchItem(
        { params: { id: batchRecord._id }, user: { userId: facilitatorId }, body: { submissionId: sIds[2] } },
        retryRes
      )
      assert.equal(retryRes.statusCode, 200)
      assert.equal(aiCallCount, 2)
      assert.equal(retryRes.body.data.failedCount, 0)
      const retriedItem = retryRes.body.data.items.find((i) => i.submissionId === sIds[2])
      assert.equal(retriedItem.derivedStatus, 'REVIEW_REQUIRED')
      assert.equal(retriedItem.evaluation.aiSuggestedMarks, 16)

      // Simulate facilitator finalizing sIds[2] & reloading batch after refresh
      evaluationsStore.find((e) => String(e.submissionId) === sIds[2]).status = 'approved'
      evaluationsStore.find((e) => String(e.submissionId) === sIds[2]).finalMarks = 17
      submissionsStore.find((s) => String(s._id) === sIds[2]).status = 'evaluated'

      const refreshRes = createMockRes()
      await getBatch({ params: { id: batchRecord._id }, user: { userId: facilitatorId } }, refreshRes)
      assert.equal(refreshRes.statusCode, 200)
      assert.equal(refreshRes.body.data.totalSelected, 5)
      assert.equal(refreshRes.body.data.finalizedCount, 2)
      assert.equal(refreshRes.body.data.remainingCount, 3)
      assert.equal(refreshRes.body.data.items.find((i) => i.submissionId === sIds[2]).derivedStatus, 'FINALIZED')
    } finally {
      db.isDatabaseConnected = orig.isDb
      Assignment.findById = orig.asgFindById
      Submission.find = orig.subFind
      Submission.findById = orig.subFindById
      Submission.updateOne = orig.subUpdateOne
      Evaluation.find = orig.evalFind
      Evaluation.findOne = orig.evalFindOne
      Evaluation.create = orig.evalCreate
      Rubric.findById = orig.rubricFindById
      Rubric.findOne = orig.rubricFindOne
      BatchEvaluation.create = orig.batchCreate
      BatchEvaluation.findById = orig.batchFindById
      figmaInspector.inspectFigmaDesign = orig.inspectFigma
      evaluationPreparer.prepareEvaluationDraft = orig.prepareDraft
      if (orig.readyState) Object.defineProperty(mongoose.connection, 'readyState', orig.readyState)
      mongoose.startSession = orig.startSession
    }
  })

  await t.test('4. evaluationController blocks overwriting approved evals, blocks student access to draft evals, and syncs Submission.status on finalize', async () => {
    const mongoose = require('mongoose')
    const orig = {
      isDb: db.isDatabaseConnected,
      readyState: Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState'),
      startSession: mongoose.startSession,
      subFindById: Submission.findById,
      subUpdateOne: Submission.updateOne,
      asgFindById: Assignment.findById,
      rubricFindOne: Rubric.findOne,
      evalFindOne: Evaluation.findOne,
      evalFindById: Evaluation.findById,
      evalExists: Evaluation.exists,
      evalCreate: Evaluation.create,
    }

    try {
      db.isDatabaseConnected = () => true
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true })
      mongoose.startSession = async () => ({
        async withTransaction(fn) {
          await fn({ id: 'mock-session' })
        },
        async endSession() {},
      })
      const subId = '60b8d295f1d5a80015bc6001'
      const studentUserId = '60b8d295f1d5a80015bc6002'
      const evalId = '60b8d295f1d5a80015bc6003'
      let syncedStatus = null

      Submission.findById = async () => ({
        _id: subId,
        studentId: studentUserId,
        assignmentId,
        status: 'submitted',
      })
      Submission.updateOne = async (_q, upd) => {
        syncedStatus = upd?.$set?.status || upd?.status || null
      }
      Assignment.findById = async () => ({
        _id: assignmentId,
        totalMarks: 20,
        createdBy: facilitatorId,
      })

      // Student requesting draft evaluation gets 404
      const draftEvalDoc = {
        _id: evalId,
        submissionId: subId,
        studentId: studentUserId,
        assignmentId,
        status: 'ai_review_complete',
        aiSuggestedMarks: 15,
        aiFeedback: 'Secret draft',
        toObject() { return { ...this } },
      }
      Evaluation.findOne = () => makeChain(draftEvalDoc)
      Evaluation.findById = () => makeChain(draftEvalDoc)

      const stuGetBySub = createMockRes()
      await getSubmissionEvaluation(
        { params: { submissionId: subId }, user: { userId: studentUserId, role: 'student' } },
        stuGetBySub
      )
      assert.equal(stuGetBySub.statusCode, 404)

      const stuGetById = createMockRes()
      await getEvaluation(
        { params: { id: evalId }, user: { userId: studentUserId, role: 'student' } },
        stuGetById
      )
      assert.equal(stuGetById.statusCode, 404)

      // Approved evaluation returns 200 to student with AI internals stripped
      draftEvalDoc.status = 'approved'
      draftEvalDoc.finalMarks = 19
      const stuApproved = createMockRes()
      await getSubmissionEvaluation(
        { params: { submissionId: subId }, user: { userId: studentUserId, role: 'student' } },
        stuApproved
      )
      assert.equal(stuApproved.statusCode, 200)
      assert.equal(stuApproved.body.data.finalMarks, 19)
      assert.equal(stuApproved.body.data.aiFeedback, undefined)
      assert.equal(stuApproved.body.data.aiSuggestedMarks, undefined)

      // generateAiDraft refuses 409 when approved
      Evaluation.findOne = async () => draftEvalDoc
      const overwriteRes = createMockRes()
      await generateAiDraft(
        { params: { submissionId: subId }, user: { userId: facilitatorId, role: 'facilitator' } },
        overwriteRes
      )
      assert.equal(overwriteRes.statusCode, 409)

      // createEvaluation approving evaluation syncs Submission.status -> evaluated
      Rubric.findOne = async () => ({ criteria: [{ _id: 'c1', name: 'Design', maxMarks: 20, weightage: 100 }] })
      Evaluation.findOne = () => makeChain(null)
      Evaluation.exists = async () => null
      Evaluation.create = async (payload) => ({ _id: evalId, ...payload })
      const createEvalRes = createMockRes()
      await createEvaluation(
        {
          params: { submissionId: subId },
          user: { userId: facilitatorId, role: 'facilitator' },
          body: {
            status: 'approved',
            finalMarks: 19,
            facilitatorComments: 'Done',
            criteriaResults: [{ criterionId: 'c1', awardedMarks: 19 }],
          },
        },
        createEvalRes
      )
      assert.equal(createEvalRes.statusCode, 201)
      assert.equal(syncedStatus, 'evaluated')
    } finally {
      db.isDatabaseConnected = orig.isDb
      if (orig.readyState) Object.defineProperty(mongoose.connection, 'readyState', orig.readyState)
      mongoose.startSession = orig.startSession
      Submission.findById = orig.subFindById
      Submission.updateOne = orig.subUpdateOne
      Assignment.findById = orig.asgFindById
      Rubric.findOne = orig.rubricFindOne
      Evaluation.findOne = orig.evalFindOne
      Evaluation.findById = orig.evalFindById
      Evaluation.exists = orig.evalExists
      Evaluation.create = orig.evalCreate
    }
  })

  await t.test('5. Frontend contracts: SubmissionReviewModal auto-closes cleanly, FacilitatorBatchEvaluation uses real batches without fake timers, StudentAvatar handles fallback', () => {
    const repoRoot = path.resolve(__dirname, '..', '..')
    const modalSrc = fs.readFileSync(
      path.join(repoRoot, 'frontend', 'src', 'components', 'facilitator', 'SubmissionReviewModal.jsx'),
      'utf8'
    )
    const batchPageSrc = fs.readFileSync(
      path.join(repoRoot, 'frontend', 'src', 'pages', 'facilitator', 'FacilitatorBatchEvaluation.jsx'),
      'utf8'
    )
    const avatarSrc = fs.readFileSync(
      path.join(repoRoot, 'frontend', 'src', 'components', 'ui', 'StudentAvatar.jsx'),
      'utf8'
    )
    const apiSrc = fs.readFileSync(
      path.join(repoRoot, 'frontend', 'src', 'api', 'facilitatorApi.js'),
      'utf8'
    )

    // Modal auto-close & duplicate submit guard
    assert.match(modalSrc, /if\s*\(\s*isFinalizing\s*\)\s*return/)
    assert.match(modalSrc, /onClose\(\)/)
    assert.match(modalSrc, /<StudentAvatar/)

    // Batch page: real backend persistence + Retry + responsive table + View Error Details + zero fake values
    assert.equal(batchPageSrc.includes('94% Evidence Match'), false)
    assert.equal(batchPageSrc.includes('generateAiPreReview'), false)
    assert.match(batchPageSrc, /batchApi\.createBatch/)
    assert.match(batchPageSrc, /batchApi\.processBatchItem/)
    assert.match(batchPageSrc, /barabari_batch_selected_assignment/)
    assert.match(batchPageSrc, /Retry AI/)
    assert.match(batchPageSrc, /View Evaluation/)
    assert.match(batchPageSrc, /View Error Details/)
    assert.match(batchPageSrc, /lg:table-fixed/)
    assert.match(batchPageSrc, /overflow-x-hidden/)
    assert.match(batchPageSrc, /<StudentAvatar/)

    // StudentAvatar: safe URL regex + onError fallback
    assert.match(avatarSrc, /onError/)
    assert.match(avatarSrc, /getInitials/)

    // facilitatorApi: returns submissionId alongside evaluationId on finalizeEvaluation & preserves fallback null for evaluationId
    assert.match(apiSrc, /evaluationId:\s*savedEval\.id/)
    assert.equal(apiSrc.includes('s.evaluationId || id'), false)
  })
})
