const test = require('node:test')
const assert = require('node:assert/strict')
const mongoose = require('mongoose')
const {
  buildReevaluationSummary,
  finalizeReevaluationRequest,
} = require('../controllers/reevaluationController')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const Submission = require('../models/Submission')

test('buildReevaluationSummary formats real reason and timestamp without hardcoded placeholders', () => {
  const createdAt = '2026-12-05T08:03:11.847Z'
  const summary = buildReevaluationSummary({
    _id: 'req-1',
    status: 'pending',
    reason: 'request for re evaluation of Workflow Completeness & Prototype Navigation criterion',
    createdAt,
    facilitatorResponse: '',
  })

  assert.equal(summary.isRequested, true)
  assert.equal(summary.status, 'REQUESTED')
  assert.equal(summary.reason, 'request for re evaluation of Workflow Completeness & Prototype Navigation criterion')
  assert.equal(summary.requestedAtIso, createdAt)
  assert.notEqual(summary.requestedAt, '12 Sep 2026, 11:20 AM')
  assert.match(summary.requestedAt, /Dec 5, 2026/)
})

test('finalizeReevaluationRequest validates per-criterion maxMarks, preserves Version 1, and updates Version 2 cleanly', async () => {
  const origReqFindById = ReevaluationRequest.findById
  const origReqFindOneAndUpdate = ReevaluationRequest.findOneAndUpdate
  const origAsgFindById = Assignment.findById
  const origEvalFindById = Evaluation.findById
  const origSubUpdateOne = Submission.updateOne
  const origStartSession = mongoose.startSession
  const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true })
  mongoose.startSession = async () => ({
    async withTransaction(fn) {
      await fn({ id: 'mock-session' })
    },
    async endSession() {},
  })
  Submission.updateOne = async () => ({ acknowledged: true })
  ReevaluationRequest.findOneAndUpdate = async (_filter, update) => {
    Object.assign(mockReqDoc, update.$set)
    return mockReqDoc
  }

  const facId = '6ae240ff1d9a68ee5196c139'
  const evalId = '6b13a67d2a0bb41b2c031ebd'
  const reqId = '6b13c53f6b416c858c65d6aa'

  const mockReqDoc = {
    _id: reqId,
    status: 'pending',
    assignmentId: 'asg-1',
    evaluationId: { _id: evalId },
    createdAt: new Date('2026-12-05T08:03:11.847Z'),
    save: async () => {},
  }

  const makeMockEvalDoc = () => ({
    _id: evalId,
    status: 'approved',
    finalMarks: 9,
    facilitatorMarks: 9,
    facilitatorComments: 'Initial review',
    reviewedBy: facId,
    reviewedAt: new Date('2026-12-05T07:57:08.608Z'),
    criteriaResults: [
      { criterionId: 'c1', criterionName: 'Workflow', maxMarks: 10, awardedMarks: 4, facilitatorComment: 'Orig 1' },
      { criterionId: 'c2', criterionName: 'Visual', maxMarks: 10, awardedMarks: 5, facilitatorComment: 'Orig 2' },
    ],
    versions: [],
    save: async () => {},
  })

  let activeEvalDoc = makeMockEvalDoc()

  ReevaluationRequest.findById = () => ({
    populate: function () { return this },
    then: (resolve) => resolve(mockReqDoc),
  })
  Assignment.findById = async () => ({ _id: 'asg-1', createdBy: facId, totalMarks: 20 })
  Evaluation.findById = (id) => {
    // Support both direct await, .session(), and chained .populate()
    const chain = {
      populate: () => chain,
      session: () => chain,
      then: (resolve) => resolve(activeEvalDoc),
    }
    return chain
  }
  ReevaluationRequest.findOne = () => ({
    sort: async () => mockReqDoc,
  })

  const makeRes = () => {
    const out = { statusCode: 200, body: null }
    return {
      status(code) { out.statusCode = code; return this },
      json(payload) { out.body = payload; return out },
      _out: out,
    }
  }

  try {
    // 1. Reject score exceeding criterion maxMarks (e.g., 12 > 10)
    const badRes = makeRes()
    await finalizeReevaluationRequest(
      {
        user: { userId: facId, role: 'facilitator' },
        params: { id: reqId },
        body: {
          revisedScores: { c1: 12, c2: 5 },
          revisedTotalScore: 17,
          reEvaluationResolutionNotes: 'Testing maxMarks guard',
        },
      },
      badRes
    )
    assert.equal(badRes._out.statusCode, 400)
    assert.match(badRes._out.body.message, /cannot exceed maximum|between 0 and 10/i)

    // 2. Valid revision preserves Version 1 snapshot and resolves Version 2
    activeEvalDoc = makeMockEvalDoc()
    mockReqDoc.status = 'pending'
    const okRes = makeRes()
    await finalizeReevaluationRequest(
      {
        user: { userId: facId, role: 'facilitator' },
        params: { id: reqId },
        body: {
          revisedScores: { c1: 6, c2: 5 },
          revisedCriterionFeedback: { c1: 'Updated workflow check' },
          revisedTotalScore: 11,
          reEvaluationResolutionNotes: 'Verified missing connection on page 2',
        },
      },
      okRes
    )
    assert.equal(okRes._out.statusCode, 200)
    assert.equal(activeEvalDoc.versions.length, 1)
    assert.equal(activeEvalDoc.versions[0].finalMarks, 9)
    assert.equal(activeEvalDoc.versions[0].criteriaResults[0].awardedMarks, 4)
    assert.equal(activeEvalDoc.finalMarks, 11)
    assert.equal(activeEvalDoc.criteriaResults[0].awardedMarks, 6)
    assert.equal(mockReqDoc.status, 'approved')
  } finally {
    if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState)
    mongoose.startSession = origStartSession
    Submission.updateOne = origSubUpdateOne
    ReevaluationRequest.findById = origReqFindById
    ReevaluationRequest.findOneAndUpdate = origReqFindOneAndUpdate
    Assignment.findById = origAsgFindById
    Evaluation.findById = origEvalFindById
  }
})
