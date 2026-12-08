const test = require('node:test')
const assert = require('node:assert')
const crypto = require('crypto')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')

const { validateJwtConfig, signAuthToken, verifyAuthToken } = require('../config/jwt')
const db = require('../config/db')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const authMiddleware = require('../middleware/authMiddleware')
const roleMiddleware = require('../middleware/roleMiddleware')
const authController = require('../controllers/authController')
const rubricController = require('../controllers/rubricController')
const reevaluationController = require('../controllers/reevaluationController')
const evaluationController = require('../controllers/evaluationController')

const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')
const Rubric = require('../models/Rubric')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Evaluation = require('../models/Evaluation')
const Submission = require('../models/Submission')
const Assignment = require('../models/Assignment')
const { DEFAULT_COHORT, DEFAULT_COURSE_ID } = require('../config/curriculum')

const STRONG_TEST_SECRET = crypto.randomBytes(32).toString('hex')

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
    lean() { return Promise.resolve(doc) },
    then(resolve, reject) {
      return Promise.resolve(doc).then(resolve, reject)
    },
  }
}

test('Phase 2A Security & Access Control Regression Suite', async (t) => {
  const originalSecret = process.env.JWT_SECRET
  process.env.JWT_SECRET = STRONG_TEST_SECRET

  t.after(() => {
    process.env.JWT_SECRET = originalSecret
  })

  await t.test('SEC-01: rejects unauthorized facilitator registration with HTTP 403', async () => {
    const req = {
      body: {
        name: 'Attacker User',
        email: 'attacker@example.com',
        password: 'password123',
        role: 'facilitator',
      },
    }
    const res = mockRes()
    await authController.register(req, res)
    assert.strictEqual(res.statusCode, 403)
    assert.match(res.body.message, /facilitator/i)
  })

  await t.test('SEC-01: public student registration ignores client-supplied courseId, cohort, and enrolledCourseIds', async () => {
    const origFindOne = User.findOne
    const origCreate = User.create
    let createdPayload = null

    User.findOne = async () => null
    User.create = async (data) => {
      createdPayload = data
      return { _id: 'stu-new-1', ...data, createdAt: new Date() }
    }

    try {
      const req = {
        body: {
          name: 'Valid Student',
          email: '  Student.One@Example.com ',
          password: 'password123',
          role: 'student',
          courseId: 'course-admin-999',
          cohort: 'Cohort 99',
          enrolledCourseIds: ['course-admin-999', 'course-other'],
        },
      }
      const res = mockRes()
      await authController.register(req, res)

      assert.strictEqual(res.statusCode, 201)
      assert.strictEqual(createdPayload.role, 'student')
      assert.strictEqual(createdPayload.email, 'student.one@example.com')
      assert.strictEqual(createdPayload.courseId, DEFAULT_COURSE_ID)
      assert.strictEqual(createdPayload.cohort, DEFAULT_COHORT)
      assert.deepStrictEqual(createdPayload.enrolledCourseIds, [DEFAULT_COURSE_ID])
    } finally {
      User.findOne = origFindOne
      User.create = origCreate
    }
  })

  await t.test('SEC-01 & SEC-12: existing facilitator and student login works and embeds HS256 jti + tokenVersion', async () => {
    const origFindOne = User.findOne
    try {
      for (const role of ['facilitator', 'student']) {
        const fakeUser = {
          _id: `usr-${role}-1`,
          name: `${role} user`,
          email: `${role}@barabari.in`,
          role,
          courseId: DEFAULT_COURSE_ID,
          cohort: DEFAULT_COHORT,
          enrolledCourseIds: [DEFAULT_COURSE_ID],
          isActive: true,
          tokenVersion: 2,
          comparePassword: async (pw) => pw === 'correctpass',
        }
        User.findOne = () => makeQuery(fakeUser)

        const req = { body: { email: `${role}@barabari.in`, password: 'correctpass' } }
        const res = mockRes()
        await authController.login(req, res)

        assert.strictEqual(res.statusCode, 200)
        assert.strictEqual(res.body.user.role, role)
        assert.ok(res.body.token)

        const decoded = verifyAuthToken(res.body.token)
        assert.strictEqual(decoded.role, role)
        assert.strictEqual(decoded.tokenVersion, 2)
        assert.ok(typeof decoded.jti === 'string' && decoded.jti.length > 0)
      }
    } finally {
      User.findOne = origFindOne
    }
  })

  await t.test('SEC-12: rejects non-string auth inputs and >72-byte passwords cleanly without 500 TypeError', async () => {
    const payloads = [
      { email: { $ne: '' }, password: 'password123' },
      { email: ['a@b.com'], password: 'password123' },
      { email: 'a@b.com', password: { $gt: '' } },
    ]
    for (const body of payloads) {
      const loginRes = mockRes()
      await authController.login({ body }, loginRes)
      assert.strictEqual(loginRes.statusCode, 400)

      const regRes = mockRes()
      await authController.register({ body: { name: 'Test User', ...body } }, regRes)
      assert.strictEqual(regRes.statusCode, 400)
    }

    const tooLongPwRes = mockRes()
    await authController.register(
      { body: { name: 'Test User', email: 'longpw@example.com', password: 'a'.repeat(73) } },
      tooLongPwRes,
    )
    assert.strictEqual(tooLongPwRes.statusCode, 400)
    assert.match(tooLongPwRes.body.message, /72 bytes/i)
  })

  await t.test('SEC-08: rejects tampered, expired, and unexpected-algorithm (none, HS384, HS512) JWTs', () => {
    const headerNone = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ userId: 'fac-1', role: 'facilitator' })).toString('base64url')
    const unsignedToken = `${headerNone}.${payload}.`
    const hs512Token = jwt.sign({ userId: 'fac-1', role: 'facilitator' }, STRONG_TEST_SECRET, { algorithm: 'HS512' })
    const hs384Token = jwt.sign({ userId: 'fac-1', role: 'facilitator' }, STRONG_TEST_SECRET, { algorithm: 'HS384' })
    const tamperedToken = signAuthToken({ userId: 'fac-1', role: 'facilitator' }).slice(0, -4) + 'xxxx'
    const expiredToken = jwt.sign({ userId: 'fac-1', role: 'facilitator' }, STRONG_TEST_SECRET, { algorithm: 'HS256', expiresIn: '-5s' })

    for (const badToken of [unsignedToken, hs512Token, hs384Token, tamperedToken, expiredToken]) {
      const req = { headers: { authorization: `Bearer ${badToken}` } }
      const res = mockRes()
      let nextCalled = false
      authMiddleware(req, res, () => { nextCalled = true })
      assert.strictEqual(nextCalled, false)
      assert.strictEqual(res.statusCode, 401)
    }
  })

  await t.test('SEC-08: validateJwtConfig rejects placeholder/weak secrets in production without exposing secret', () => {
    assert.throws(
      () => validateJwtConfig({ env: { NODE_ENV: 'production', JWT_SECRET: 'your_secure_jwt_secret_key_here' } }),
      /placeholder/i,
    )
    assert.throws(
      () => validateJwtConfig({ env: { NODE_ENV: 'production', JWT_SECRET: 'short' } }),
      /shorter than 32 bytes/i,
    )
    const okResult = validateJwtConfig({ env: { NODE_ENV: 'production', JWT_SECRET: STRONG_TEST_SECRET } })
    assert.strictEqual(okResult.valid, true)
  })

  await t.test('SEC-14: rejects deleted or disabled accounts, revoked sessions, and overrides stale role claims', async () => {
    const token = signAuthToken({ userId: 'usr-1', role: 'facilitator', tokenVersion: 1 })
    const origIsDb = db.isDatabaseConnected
    const origFindById = User.findById
    const origRevokedExists = RevokedToken.exists

    db.isDatabaseConnected = () => true

    try {
      // 1. Deleted account
      User.findById = () => makeQuery(null)
      RevokedToken.exists = async () => false
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 401)
      }

      // 2. Disabled account
      User.findById = () => makeQuery({ _id: 'usr-1', role: 'facilitator', isActive: false, tokenVersion: 1 })
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 401)
      }

      // 3. Revoked tokenVersion (logout-all)
      User.findById = () => makeQuery({ _id: 'usr-1', role: 'facilitator', isActive: true, tokenVersion: 2 })
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 401)
      }

      // 4. Current-session jti revoked (single logout)
      User.findById = () => makeQuery({ _id: 'usr-1', role: 'facilitator', isActive: true, tokenVersion: 1 })
      RevokedToken.exists = async () => true
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 401)
      }

      // 5. Stale role claim in JWT (token says facilitator, DB says student -> overridden to student & blocked by roleMiddleware)
      User.findById = () => makeQuery({ _id: 'usr-1', role: 'student', isActive: true, tokenVersion: 1 })
      RevokedToken.exists = async () => false
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, true)
        assert.strictEqual(req.user.role, 'student')

        const facOnly = roleMiddleware('facilitator')
        const roleRes = mockRes()
        let roleNext = false
        facOnly(req, roleRes, () => { roleNext = true })
        assert.strictEqual(roleNext, false)
        assert.strictEqual(roleRes.statusCode, 403)
      }
    } finally {
      db.isDatabaseConnected = origIsDb
      User.findById = origFindById
      RevokedToken.exists = origRevokedExists
    }
  })

  await t.test('SEC-14: authMiddleware fails closed with 503 on database disconnection, failed user lookup, or failed revocation lookup', async () => {
    const token = signAuthToken({ userId: 'usr-1', role: 'student', tokenVersion: 0 })
    const origIsDb = db.isDatabaseConnected
    const origFindById = User.findById
    const origRevokedExists = RevokedToken.exists

    try {
      // 1. Database disconnected -> 503 (never falls back to JWT-only auth)
      db.isDatabaseConnected = () => false
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 503)
      }

      // 2. Failed user lookup -> 503
      db.isDatabaseConnected = () => true
      User.findById = () => ({ select: async () => { throw new Error('DB read timeout') } })
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 503)
      }

      // 3. Failed token revocation lookup -> 503
      User.findById = () => makeQuery({ _id: 'usr-1', role: 'student', isActive: true, tokenVersion: 0 })
      RevokedToken.exists = async () => { throw new Error('RevokedToken query failed') }
      {
        const req = { headers: { authorization: `Bearer ${token}` } }
        const res = mockRes()
        let nextCalled = false
        await authMiddleware(req, res, () => { nextCalled = true })
        assert.strictEqual(nextCalled, false)
        assert.strictEqual(res.statusCode, 503)
      }
    } finally {
      db.isDatabaseConnected = origIsDb
      User.findById = origFindById
      RevokedToken.exists = origRevokedExists
    }
  })

  await t.test('SEC-14: logout distinguishes single-session revocation from logout-all tokenVersion bump', async () => {
    const origRevokeUpdate = RevokedToken.findOneAndUpdate
    const origUserUpdate = User.findByIdAndUpdate
    let revokedArgs = null
    let userUpdateArgs = null

    RevokedToken.findOneAndUpdate = async (filter, update) => {
      revokedArgs = { filter, update }
      return {}
    }
    User.findByIdAndUpdate = async (id, update) => {
      userUpdateArgs = { id, update }
      return {}
    }

    try {
      const singleRes = mockRes()
      await authController.logout({ user: { userId: 'u1', jti: 'jti-123', exp: Math.floor(Date.now() / 1000) + 3600 }, body: {} }, singleRes)
      assert.strictEqual(singleRes.statusCode, 200)
      assert.strictEqual(revokedArgs.filter.jti, 'jti-123')
      assert.strictEqual(userUpdateArgs, null)

      const allRes = mockRes()
      await authController.logoutAll({ user: { userId: 'u1', jti: 'jti-123' } }, allRes)
      assert.strictEqual(allRes.statusCode, 200)
      assert.deepStrictEqual(userUpdateArgs.update, { $inc: { tokenVersion: 1 } })
    } finally {
      RevokedToken.findOneAndUpdate = origRevokeUpdate
      User.findByIdAndUpdate = origUserUpdate
    }
  })

  await t.test('SEC-10: fail-closed on null-owner rubric and cross-facilitator rubric access', async () => {
    const origFindById = Rubric.findById
    const origFindOne = Rubric.findOne

    try {
      const rubId = '507f1f77bcf86cd799439011'
      Rubric.findById = () => makeQuery({ _id: rubId, createdBy: null, assignmentId: null })
      Rubric.findOne = () => makeQuery(null)

      const nullOwnerRes = mockRes()
      await rubricController.getRubricById({ params: { id: rubId }, user: { userId: 'fac-1', role: 'facilitator' } }, nullOwnerRes)
      assert.strictEqual(nullOwnerRes.statusCode, 403)

      Rubric.findById = () => makeQuery({ _id: rubId, createdBy: 'fac-other', assignmentId: null })
      const crossRes = mockRes()
      await rubricController.getRubricById({ params: { id: rubId }, user: { userId: 'fac-1', role: 'facilitator' } }, crossRes)
      assert.strictEqual(crossRes.statusCode, 403)

      Rubric.findById = () => makeQuery({ _id: rubId, createdBy: 'fac-1', assignmentId: null, title: 'Owned Rubric' })
      const ownedRes = mockRes()
      await rubricController.getRubricById({ params: { id: rubId }, user: { userId: 'fac-1', role: 'facilitator' } }, ownedRes)
      assert.strictEqual(ownedRes.statusCode, 200)
      assert.strictEqual(ownedRes.body.data.title, 'Owned Rubric')
    } finally {
      Rubric.findById = origFindById
      Rubric.findOne = origFindOne
    }
  })

  await t.test('SEC-10: fail-closed on null-assignment appeal and cross-facilitator appeal access', async () => {
    const origFindById = ReevaluationRequest.findById
    try {
      const reqId = '507f1f77bcf86cd799439012'
      ReevaluationRequest.findById = () => makeQuery({ _id: reqId, studentId: 'stu-1', assignmentId: null })

      const nullAsgRes = mockRes()
      await reevaluationController.getReevaluationRequest({ params: { id: reqId }, user: { userId: 'fac-1', role: 'facilitator' } }, nullAsgRes)
      assert.strictEqual(nullAsgRes.statusCode, 403)

      ReevaluationRequest.findById = () => makeQuery({ _id: reqId, studentId: 'stu-1', assignmentId: { createdBy: 'fac-other' } })
      const crossAsgRes = mockRes()
      await reevaluationController.getReevaluationRequest({ params: { id: reqId }, user: { userId: 'fac-1', role: 'facilitator' } }, crossAsgRes)
      assert.strictEqual(crossAsgRes.statusCode, 403)
    } finally {
      ReevaluationRequest.findById = origFindById
    }
  })

  await t.test('SEC-02: blocks PUT /api/evaluations/:id on approved evaluations and stale concurrent updates with 409, while preserving draft updates', async () => {
    const origEvalFindById = Evaluation.findById
    const origEvalFindOneAndUpdate = Evaluation.findOneAndUpdate
    const origSubFindById = Submission.findById
    const origSubUpdateOne = Submission.updateOne
    const origAsgFindById = Assignment.findById
    const origRubFindById = Rubric.findById
    const origRubFindOne = Rubric.findOne
    const origStartSession = mongoose.startSession
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

    const evalId = '507f1f77bcf86cd799439021'
    const subId = '507f1f77bcf86cd799439022'
    const asgId = '507f1f77bcf86cd799439023'

    try {
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true })
      mongoose.startSession = async () => ({
        async withTransaction(fn) {
          await fn({ id: 'mock-session' })
        },
        async endSession() {},
      })
      const subDoc = { _id: subId, assignmentId: asgId, studentId: 'stu-1' }
      const subRev = computeEvidenceRevision(subDoc)
      Submission.findById = async () => subDoc
      Submission.updateOne = async () => ({ acknowledged: true })
      Assignment.findById = async () => ({ _id: asgId, createdBy: 'fac-1', totalMarks: 20 })

      // 1. Already approved -> 409 before write
      Rubric.findById = () => makeQuery(null)
      Rubric.findOne = () => makeQuery({ criteria: [{ _id: 'c1', name: 'Flow', maxMarks: 20, weightage: 100 }] })
      Evaluation.findById = async () => ({ _id: evalId, submissionId: subId, status: 'approved', finalMarks: 18 })
      const approvedRes = mockRes()
      await evaluationController.updateEvaluation(
        { params: { id: evalId }, user: { userId: 'fac-1', role: 'facilitator' }, body: { finalMarks: 5, status: 'draft' } },
        approvedRes,
      )
      assert.strictEqual(approvedRes.statusCode, 409)

      // 2. Stale concurrent update (read saw ai_review_complete, atomic write returns null because another request approved it) -> 409
      Evaluation.findById = async () => ({ _id: evalId, submissionId: subId, status: 'ai_review_complete', finalMarks: 15, evaluatedEvidenceRevision: subRev })
      Evaluation.findOneAndUpdate = async (filter) => {
        assert.deepStrictEqual(filter, { _id: evalId, status: { $ne: 'approved' }, isStale: { $ne: true }, evaluatedEvidenceRevision: subRev })
        return null
      }
      const staleRes = mockRes()
      await evaluationController.updateEvaluation(
        {
          params: { id: evalId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { finalMarks: 16, status: 'approved', criteriaResults: [{ criterionId: 'c1', awardedMarks: 16 }] },
        },
        staleRes,
      )
      assert.strictEqual(staleRes.statusCode, 409)

      // 3. Legitimate draft/review update succeeds
      Evaluation.findOneAndUpdate = async (_filter, update) => ({
        _id: evalId,
        submissionId: subId,
        ...update.$set,
      })
      const validRes = mockRes()
      await evaluationController.updateEvaluation(
        {
          params: { id: evalId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { finalMarks: 17, status: 'approved', criteriaResults: [{ criterionId: 'c1', awardedMarks: 17 }] },
        },
        validRes,
      )
      assert.strictEqual(validRes.statusCode, 200)
      assert.strictEqual(validRes.body.data.finalMarks, 17)
      assert.strictEqual(validRes.body.data.status, 'approved')
    } finally {
      if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState)
      mongoose.startSession = origStartSession
      Evaluation.findById = origEvalFindById
      Evaluation.findOneAndUpdate = origEvalFindOneAndUpdate
      Submission.findById = origSubFindById
      Submission.updateOne = origSubUpdateOne
      Assignment.findById = origAsgFindById
      Rubric.findById = origRubFindById
      Rubric.findOne = origRubFindOne
    }
  })
})
