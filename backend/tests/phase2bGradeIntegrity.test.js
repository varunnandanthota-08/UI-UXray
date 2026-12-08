const test = require('node:test')
const assert = require('node:assert')
const mongoose = require('mongoose')

const {
  buildAuthoritativeCriteria,
  resolveHistoricalSnapshotCriteria,
  validateAndApplyReevaluationRevision,
  validateAndNormalizeEvaluationCriteria,
} = require('../services/gradeValidationService')
const evaluationController = require('../controllers/evaluationController')
const reevaluationController = require('../controllers/reevaluationController')
const assignmentController = require('../controllers/assignmentController')
const rubricController = require('../controllers/rubricController')

const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')

function mockRes() {
  const res = { statusCode: 200, body: null }
  res.status = (code) => {
    res.statusCode = code
    return {
      json(payload) {
        res.body = payload
        return res
      },
    }
  }
  res.json = (payload) => {
    res.body = payload
    return res
  }
  return res
}

function makeQuery(doc) {
  return {
    select() { return this },
    populate() { return this },
    sort() { return this },
    session() { return this },
    lean() { return Promise.resolve(doc) },
    then(resolve, reject) {
      return Promise.resolve(doc).then(resolve, reject)
    },
  }
}

test('Phase 2B — Academic Record & Grade Integrity Suite', async (t) => {
  const authRubric50 = {
    criteria: [
      { _id: '507f1f77bcf86cd799439101', name: 'Research & Synthesis', maxMarks: 20, weightage: 40 },
      { _id: '507f1f77bcf86cd799439102', name: 'Visual Craft', maxMarks: 30, weightage: 60 },
    ],
  }

  await t.test('SEC-03: validates decimal scores, overrides client maxMarks, and computes total server-side', () => {
    const authCriteria = buildAuthoritativeCriteria(authRubric50)
    const out = validateAndNormalizeEvaluationCriteria({
      authoritativeCriteria: authCriteria,
      targetStatus: 'approved',
      assignmentTotalMarks: 50,
      submittedCriteria: [
        { criterionId: '507f1f77bcf86cd799439101', maxMarks: 999, awardedMarks: 14.5 },
        { criterionId: '507f1f77bcf86cd799439102', maxMarks: 999, awardedMarks: 22.25 },
      ],
    })
    assert.strictEqual(out.finalMarks, 36.75)
    assert.strictEqual(out.criteriaResults[0].maxMarks, 20)
    assert.strictEqual(out.criteriaResults[1].maxMarks, 30)
  })

  await t.test('SEC-03: rejects negative, >maxMarks, NaN, string marks, unknown/duplicate/missing criterion IDs, and mismatched client totals', () => {
    const authCriteria = buildAuthoritativeCriteria(authRubric50)

    // Negative marks
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: -1 },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /negative/i,
    )

    // Exceeds authoritative maxMarks
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: 21 },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /cannot exceed maximum/i,
    )

    // Non-finite / numeric string
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: '15' },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /finite number/i,
    )

    // Unknown criterionId
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439999', awardedMarks: 10 },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /Unknown or invalid/i,
    )

    // Duplicate criterionId
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: 10 },
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: 10 },
          ],
        }),
      /Duplicate criterion/i,
    )

    // Missing criterion on finalization
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [{ criterionId: '507f1f77bcf86cd799439101', awardedMarks: 10 }],
        }),
      /All rubric criteria must be assessed/i,
    )

    // Mismatched client finalMarks
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          clientFinalMarks: 49,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: 10 },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /does not match authoritative criterion total/i,
    )
  })

  await t.test('SEC-03: distinguishes genuine 0 marks from null/unassessable criteria', () => {
    const authCriteria = buildAuthoritativeCriteria(authRubric50)

    // Genuine 0s finalize cleanly
    const zeroOut = validateAndNormalizeEvaluationCriteria({
      authoritativeCriteria: authCriteria,
      targetStatus: 'approved',
      assignmentTotalMarks: 50,
      submittedCriteria: [
        { criterionId: '507f1f77bcf86cd799439101', awardedMarks: 0 },
        { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 0 },
      ],
    })
    assert.strictEqual(zeroOut.finalMarks, 0)
    assert.strictEqual(zeroOut.criteriaResults[0].assessable, true)

    // Null / unassessable blocked on finalization, allowed in draft
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          assignmentTotalMarks: 50,
          submittedCriteria: [
            { criterionId: '507f1f77bcf86cd799439101', awardedMarks: null, assessable: false },
            { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
          ],
        }),
      /unassessable/i,
    )

    const draftOut = validateAndNormalizeEvaluationCriteria({
      authoritativeCriteria: authCriteria,
      targetStatus: 'draft',
      assignmentTotalMarks: 50,
      submittedCriteria: [
        { criterionId: '507f1f77bcf86cd799439101', awardedMarks: null, assessable: false },
        { criterionId: '507f1f77bcf86cd799439102', awardedMarks: 20 },
      ],
    })
    assert.strictEqual(draftOut.finalMarks, undefined)
    assert.strictEqual(draftOut.hasUnassessable, true)
    assert.strictEqual(draftOut.criteriaResults[0].awardedMarks, null)
  })

  await t.test('SEC-03: re-evaluation uses historical finalized rubric snapshot even if current rubric changed', () => {
    const finalizedEval = {
      finalMarks: 15,
      criteriaResults: [
        { criterionId: 'c1', criterionName: 'Old Crit A', maxMarks: 10, weightage: 50, awardedMarks: 7 },
        { criterionId: 'c2', criterionName: 'Old Crit B', maxMarks: 10, weightage: 50, awardedMarks: 8 },
      ],
      versions: [
        {
          versionNumber: 1,
          finalMarks: 15,
          criteriaResults: [
            { criterionId: 'c1', criterionName: 'Old Crit A', maxMarks: 10, weightage: 50, awardedMarks: 7 },
            { criterionId: 'c2', criterionName: 'Old Crit B', maxMarks: 10, weightage: 50, awardedMarks: 8 },
          ],
        },
      ],
    }
    const mutatedCurrentRubric = {
      criteria: [{ _id: 'c99', name: 'Completely New Criterion', maxMarks: 100, weightage: 100 }],
    }

    const hist = resolveHistoricalSnapshotCriteria(finalizedEval, mutatedCurrentRubric)
    assert.strictEqual(hist.length, 2)
    assert.strictEqual(hist[0].criterionName, 'Old Crit A')
    assert.strictEqual(hist[0].maxMarks, 10)

    const rev = validateAndApplyReevaluationRevision({
      evaluation: finalizedEval,
      historicalCriteria: hist,
      revisedScores: { c1: 9 },
      clientRevisedTotalScore: 17,
      assignmentTotalMarks: 20,
    })
    assert.strictEqual(rev.revisedTotalScore, 17)
  })

  await t.test('SEC-02: blocks assignment totalMarks/rubricId mutation and rubric edit/delete when approved evaluations exist', async () => {
    const origAsgFindById = Assignment.findById
    const origAsgFind = Assignment.find
    const origEvalExists = Evaluation.exists
    const origRubFindById = Rubric.findById
    const origRubFindOne = Rubric.findOne

    const asgId = '507f1f77bcf86cd799439201'
    const rubId = '507f1f77bcf86cd799439202'

    try {
      Assignment.findById = async () => ({
        _id: asgId,
        createdBy: 'fac-1',
        totalMarks: 20,
        rubricId: rubId,
        courseId: 'course-uiux-101',
        unitId: 'unit-4',
        save: async () => {},
      })
      Assignment.find = () => makeQuery([{ _id: asgId }])
      Evaluation.exists = async () => true
      Rubric.findById = () => makeQuery({ _id: rubId, createdBy: 'fac-1', assignmentId: asgId, totalMarks: 20, criteria: [] })
      Rubric.findOne = () => makeQuery(null)

      const asgRes = mockRes()
      await assignmentController.updateAssignment(
        { params: { id: asgId }, user: { userId: 'fac-1', role: 'facilitator' }, body: { totalMarks: 50 } },
        asgRes,
      )
      assert.strictEqual(asgRes.statusCode, 409)

      const rubEditRes = mockRes()
      await rubricController.updateRubricById(
        {
          params: { id: rubId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { criteria: [{ name: 'C1', maxMarks: 10, weightage: 100 }] },
        },
        rubEditRes,
      )
      assert.strictEqual(rubEditRes.statusCode, 409)

      const rubDelRes = mockRes()
      await rubricController.deleteRubricById(
        { params: { id: rubId }, user: { userId: 'fac-1', role: 'facilitator' } },
        rubDelRes,
      )
      assert.strictEqual(rubDelRes.statusCode, 409)
    } finally {
      Assignment.findById = origAsgFindById
      Assignment.find = origAsgFind
      Evaluation.exists = origEvalExists
      Rubric.findById = origRubFindById
      Rubric.findOne = origRubFindOne
    }
  })

  await t.test('SEC-04: concurrent appeal resolution allows only one decision and transaction rollback preserves original grade', async () => {
    const origReqFindById = ReevaluationRequest.findById
    const origReqFindOne = ReevaluationRequest.findOne
    const origReqFindOneAndUpdate = ReevaluationRequest.findOneAndUpdate
    const origAsgFindById = Assignment.findById
    const origEvalFindById = Evaluation.findById
    const origRubFindById = Rubric.findById
    const origRubFindOne = Rubric.findOne
    const origSubUpdateOne = Submission.updateOne
    const origStartSession = mongoose.startSession
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

    const reqId = '507f1f77bcf86cd799439301'
    const evalId = '507f1f77bcf86cd799439302'
    const asgId = '507f1f77bcf86cd799439303'
    const subId = '507f1f77bcf86cd799439304'

    try {
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true })

      let requestStatus = 'under_review'
      let evalState = {
        _id: evalId,
        submissionId: subId,
        status: 'approved',
        finalMarks: 14,
        facilitatorComments: 'Original verdict',
        reviewedBy: 'fac-1',
        reviewedAt: new Date('2026-01-01T00:00:00Z'),
        criteriaResults: [{ criterionId: 'c1', criterionName: 'Flow', maxMarks: 20, weightage: 100, awardedMarks: 14 }],
        versions: [],
      }

      ReevaluationRequest.findById = () =>
        makeQuery({
          _id: reqId,
          evaluationId: evalId,
          assignmentId: asgId,
          submissionId: subId,
          status: requestStatus,
        })
      ReevaluationRequest.findOne = () => makeQuery(null)
      Assignment.findById = async () => ({ _id: asgId, createdBy: 'fac-1', totalMarks: 20, rubricId: null })
      Rubric.findById = () => makeQuery(null)
      Rubric.findOne = () => makeQuery(null)
      Submission.updateOne = async () => ({ acknowledged: true })

      let simulateEvalSaveFailure = false
      mongoose.startSession = async () => ({
        async withTransaction(fn) {
          const snapshotBeforeTx = JSON.parse(JSON.stringify(evalState))
          const statusBeforeTx = requestStatus
          try {
            await fn({ id: 'mock-session' })
          } catch (err) {
            evalState = snapshotBeforeTx
            requestStatus = statusBeforeTx
            throw err
          }
        },
        async endSession() {},
      })

      ReevaluationRequest.findOneAndUpdate = async (filter, update) => {
        if (filter.status.$in && !filter.status.$in.includes(requestStatus)) {
          return null
        }
        const prev = { _id: reqId, status: requestStatus }
        requestStatus = update.$set.status
        return prev
      }

      Evaluation.findById = () =>
        makeQuery({
          ...evalState,
          versions: [...evalState.versions],
          criteriaResults: [...evalState.criteriaResults],
          async save() {
            if (simulateEvalSaveFailure) {
              throw new Error('Simulated intermediate write failure')
            }
            evalState = {
              ...evalState,
              finalMarks: this.finalMarks,
              facilitatorMarks: this.facilitatorMarks,
              facilitatorComments: this.facilitatorComments,
              versions: this.versions,
              criteriaResults: this.criteriaResults,
            }
            return evalState
          },
        })

      // 1. Intermediate DB failure rolls back transaction and preserves original evaluation & appeal status
      simulateEvalSaveFailure = true
      const failedRes = mockRes()
      await reevaluationController.finalizeReevaluationRequest(
        {
          params: { id: reqId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { reEvaluationResolutionNotes: 'Bump to 18', revisedScores: { c1: 18 }, revisedTotalScore: 18 },
        },
        failedRes,
      )
      assert.strictEqual(failedRes.statusCode, 500)
      assert.strictEqual(evalState.finalMarks, 14)
      assert.strictEqual(evalState.versions.length, 0)
      assert.strictEqual(requestStatus, 'under_review')

      // 2. Concurrent finalize + reject -> finalize wins (200), reject fails (409) without appending version
      simulateEvalSaveFailure = false
      const [finRes, rejRes] = await Promise.all([
        (async () => {
          const r = mockRes()
          await reevaluationController.finalizeReevaluationRequest(
            {
              params: { id: reqId },
              user: { userId: 'fac-1', role: 'facilitator' },
              body: { reEvaluationResolutionNotes: 'Bump to 18', revisedScores: { c1: 18 }, revisedTotalScore: 18 },
            },
            r,
          )
          return r
        })(),
        (async () => {
          const r = mockRes()
          await reevaluationController.rejectReevaluationRequest(
            {
              params: { id: reqId },
              user: { userId: 'fac-1', role: 'facilitator' },
              body: { declineReason: 'No change' },
            },
            r,
          )
          return r
        })(),
      ])

      const outcomes = [finRes.statusCode, rejRes.statusCode].sort((a, b) => a - b)
      assert.deepStrictEqual(outcomes, [200, 409])
      if (finRes.statusCode === 200) {
        assert.strictEqual(evalState.finalMarks, 18)
        assert.strictEqual(evalState.versions.length, 1)
        assert.strictEqual(evalState.versions[0].finalMarks, 14)
      } else {
        assert.strictEqual(evalState.finalMarks, 14)
        assert.strictEqual(evalState.versions.length, 0)
      }
    } finally {
      if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState)
      else delete mongoose.connection.readyState
      ReevaluationRequest.findById = origReqFindById
      ReevaluationRequest.findOne = origReqFindOne
      ReevaluationRequest.findOneAndUpdate = origReqFindOneAndUpdate
      Assignment.findById = origAsgFindById
      Evaluation.findById = origEvalFindById
      Rubric.findById = origRubFindById
      Rubric.findOne = origRubFindOne
      Submission.updateOne = origSubUpdateOne
      mongoose.startSession = origStartSession
    }
  })

  await t.test('SEC-05: schema constraints define unique/partial-unique indexes and BatchEvaluation rejects duplicate items', async () => {
    const evalIdx = Evaluation.schema.indexes().find(([k]) => k.submissionId === 1)
    assert.ok(evalIdx && evalIdx[1]?.unique === true)

    const reevalIdx = ReevaluationRequest.schema
      .indexes()
      .find(([k, opts]) => k.evaluationId === 1 && opts?.unique === true)
    assert.ok(reevalIdx)
    assert.deepStrictEqual(reevalIdx[1].partialFilterExpression, {
      status: { $in: ['pending', 'under_review'] },
    })

    const rubIdx = Rubric.schema.indexes().find(([k, opts]) => k.assignmentId === 1 && opts?.unique === true)
    assert.ok(rubIdx)
    assert.deepStrictEqual(rubIdx[1].partialFilterExpression, {
      assignmentId: { $type: 'objectId' },
    })

    const dupBatch = new BatchEvaluation({
      assignmentId: '507f1f77bcf86cd799439401',
      createdBy: '507f1f77bcf86cd799439402',
      items: [
        { submissionId: '507f1f77bcf86cd799439403' },
        { submissionId: '507f1f77bcf86cd799439403' },
      ],
    })
    await assert.rejects(() => dupBatch.validate(), /Duplicate submission/i)
  })

  await t.test('SEC-05: duplicate-key 11000 errors map cleanly to HTTP 409', async () => {
    const origAsgFindById = Assignment.findById
    const origSubFindById = Submission.findById
    const origEvalExists = Evaluation.exists
    const origEvalCreate = Evaluation.create
    const origRubFindById = Rubric.findById
    const origRubFindOne = Rubric.findOne

    try {
      Submission.findById = async () => ({ _id: '507f1f77bcf86cd799439501', assignmentId: '507f1f77bcf86cd799439502', studentId: 'stu-1' })
      Assignment.findById = async () => ({ _id: '507f1f77bcf86cd799439502', createdBy: 'fac-1', totalMarks: 20 })
      Evaluation.exists = async () => false
      Rubric.findById = () => makeQuery(null)
      Rubric.findOne = () => makeQuery({ criteria: [{ _id: 'c1', name: 'Flow', maxMarks: 20, weightage: 100 }] })
      Evaluation.create = async () => {
        const err = new Error('E11000 duplicate key error')
        err.code = 11000
        throw err
      }

      const res = mockRes()
      await evaluationController.createEvaluation(
        {
          params: { submissionId: '507f1f77bcf86cd799439501' },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { status: 'draft', criteriaResults: [{ criterionName: 'Flow', awardedMarks: 10 }] },
        },
        res,
      )
      assert.strictEqual(res.statusCode, 409)
    } finally {
      Assignment.findById = origAsgFindById
      Submission.findById = origSubFindById
      Evaluation.exists = origEvalExists
      Evaluation.create = origEvalCreate
      Rubric.findById = origRubFindById
      Rubric.findOne = origRubFindOne
    }
  })

  await t.test('SEC-04 & Batch: rejects stale-version appeals (409) and prevents reopening completed batches (409)', async () => {
    const batchController = require('../controllers/batchController')
    const origBatchFindById = BatchEvaluation.findById
    const origReqFindById = ReevaluationRequest.findById
    const origAsgFindById = Assignment.findById
    const origEvalFindById = Evaluation.findById
    const origStartSession = mongoose.startSession
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

    try {
      // 1. Completed batch cannot be reopened
      BatchEvaluation.findById = async () => ({
        _id: '507f1f77bcf86cd799439601',
        createdBy: 'fac-1',
        status: 'completed',
        save: async () => {},
      })
      const batchRes = mockRes()
      await batchController.updateBatch(
        { params: { id: '507f1f77bcf86cd799439601' }, user: { userId: 'fac-1', role: 'facilitator' }, body: { status: 'processing' } },
        batchRes,
      )
      assert.strictEqual(batchRes.statusCode, 409)

      // 2. Appeal bound to version 1 cannot overwrite version 2 evaluation
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true })
      mongoose.startSession = async () => ({
        async withTransaction(fn) {
          await fn({ id: 'mock-session' })
        },
        async endSession() {},
      })
      ReevaluationRequest.findById = () =>
        makeQuery({
          _id: '507f1f77bcf86cd799439602',
          evaluationId: '507f1f77bcf86cd799439603',
          assignmentId: '507f1f77bcf86cd799439604',
          status: 'under_review',
          evaluationVersionReviewed: 1,
        })
      Assignment.findById = async () => ({ _id: '507f1f77bcf86cd799439604', createdBy: 'fac-1', totalMarks: 20 })
      Evaluation.findById = () =>
        makeQuery({
          _id: '507f1f77bcf86cd799439603',
          status: 'approved',
          finalMarks: 18,
          criteriaResults: [{ criterionId: 'c1', criterionName: 'Flow', maxMarks: 20, weightage: 100, awardedMarks: 18 }],
          versions: [{ versionNumber: 1, finalMarks: 14, criteriaResults: [{ criterionId: 'c1', criterionName: 'Flow', maxMarks: 20, weightage: 100, awardedMarks: 14 }] }],
        })
      ReevaluationRequest.findOneAndUpdate = async () => ({ _id: '507f1f77bcf86cd799439602', status: 'under_review' })

      const staleAppealRes = mockRes()
      await reevaluationController.finalizeReevaluationRequest(
        {
          params: { id: '507f1f77bcf86cd799439602' },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { reEvaluationResolutionNotes: 'Stale override', revisedScores: { c1: 12 }, revisedTotalScore: 12 },
        },
        staleAppealRes,
      )
      assert.strictEqual(staleAppealRes.statusCode, 409)
    } finally {
      if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState)
      else delete mongoose.connection.readyState
      mongoose.startSession = origStartSession
      BatchEvaluation.findById = origBatchFindById
      ReevaluationRequest.findById = origReqFindById
      Assignment.findById = origAsgFindById
      Evaluation.findById = origEvalFindById
    }
  })
})
