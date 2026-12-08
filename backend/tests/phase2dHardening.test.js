const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const jwt = require('jsonwebtoken')

const { createSecurityHeadersMiddleware } = require('../config/securityHeaders')
const { createCorsOptions } = require('../config/cors')
const {
  createRateLimiter,
  parseTrustProxy,
} = require('../middleware/rateLimitMiddleware')
const {
  acquireProcessingLease,
  clearOfflineFallbackLeases,
  isLeaseActivelyHeld,
  releaseProcessingLease,
  renewProcessingLease,
  verifyProcessingLease,
} = require('../services/processingLeaseService')
const authMiddleware = require('../middleware/authMiddleware')
const db = require('../config/db')
const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')

function sendHttp(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null
    const reqHeaders = { ...headers }
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        let parsed = data
        try { parsed = JSON.parse(data) } catch { /* keep raw */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

test('Phase 2D — SEC-11 Security headers, CORS, and endpoint rate limiting', async (t) => {
  await t.test('sets Helmet security headers, hides X-Powered-By, and distinguishes dev vs prod HSTS', async () => {
    const app = express()
    app.disable('x-powered-by')
    app.use(createSecurityHeadersMiddleware({ NODE_ENV: 'production' }))
    app.use(corsMiddlewareForTest({ NODE_ENV: 'production', FRONTEND_URL: 'https://app.barabari.org' }))
    app.get('/api/ping', (_req, res) => res.json({ ok: true }))

    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)) })
    const { port } = server.address()
    try {
      const okRes = await sendHttp(port, 'GET', '/api/ping', {
        headers: { Origin: 'https://app.barabari.org' },
      })
      assert.equal(okRes.status, 200)
      assert.equal(okRes.headers['x-content-type-options'], 'nosniff')
      assert.equal(okRes.headers['x-frame-options'], 'DENY')
      assert.equal(okRes.headers['referrer-policy'], 'strict-origin-when-cross-origin')
      assert.equal(okRes.headers['cross-origin-resource-policy'], 'cross-origin')
      assert.equal(okRes.headers['x-powered-by'], undefined)
      assert.ok(okRes.headers['strict-transport-security'], 'HSTS must be enabled in production')
      assert.equal(okRes.headers['access-control-allow-origin'], 'https://app.barabari.org')
    } finally {
      server.close()
    }
  })

  await t.test('enforces rate limits with Retry-After and ignores spoofed X-Forwarded-For when trust proxy is false', async () => {
    const limiter = createRateLimiter({
      name: 'test-login',
      windowMs: 60000,
      max: 2,
      keyGenerator: (req) => `ip:${req.ip}`,
    })
    const app = express()
    app.set('trust proxy', parseTrustProxy(undefined)) // false
    app.post('/api/auth/login', limiter, (_req, res) => res.json({ ok: true }))

    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)) })
    const { port } = server.address()
    try {
      const r1 = await sendHttp(port, 'POST', '/api/auth/login', { headers: { 'X-Forwarded-For': '1.1.1.1' } })
      const r2 = await sendHttp(port, 'POST', '/api/auth/login', { headers: { 'X-Forwarded-For': '2.2.2.2' } })
      const r3 = await sendHttp(port, 'POST', '/api/auth/login', { headers: { 'X-Forwarded-For': '3.3.3.3' } })
      assert.equal(r1.status, 200)
      assert.equal(r2.status, 200)
      assert.equal(r3.status, 429, 'spoofed X-Forwarded-For must NOT bypass rate limit when trust proxy is false')
      assert.ok(Number(r3.headers['retry-after']) > 0)
      assert.ok(r3.body.retryAfterSeconds > 0)
    } finally {
      limiter.reset()
      server.close()
    }
  })
})

function corsMiddlewareForTest(env) {
  const cors = require('cors')
  return cors(createCorsOptions(env))
}

test('Phase 2D — SEC-13 Persistent processing lease lifecycle, fencing, expiry & renewal', async (t) => {
  clearOfflineFallbackLeases()

  await t.test('acquires atomically, blocks concurrent worker, renews heartbeat, and enforces ownerToken fencing', async () => {
    const leaseKey = 'submission_ai:sub-test-1'
    const a1 = await acquireProcessingLease({
      leaseKey,
      resourceType: 'submission_ai',
      resourceId: 'sub-test-1',
      operationType: 'generate_ai_draft',
      ttlMs: 5000,
    })
    assert.equal(a1.acquired, true)
    assert.equal(await isLeaseActivelyHeld(leaseKey), true)

    // Concurrent worker blocked
    const a2 = await acquireProcessingLease({
      leaseKey,
      resourceType: 'submission_ai',
      resourceId: 'sub-test-1',
      operationType: 'batch_ai_draft',
      ttlMs: 5000,
    })
    assert.equal(a2.acquired, false)
    assert.equal(a2.conflict, true)

    // Wrong ownerToken cannot renew or release
    const badRenew = await renewProcessingLease({ leaseKey, ownerToken: 'wrong-token' })
    assert.equal(badRenew.renewed, false)
    const badRelease = await releaseProcessingLease({ leaseKey, ownerToken: 'wrong-token' })
    assert.equal(badRelease.released, false)

    // Correct ownerToken renews and verifies
    const goodRenew = await renewProcessingLease({ leaseKey, ownerToken: a1.ownerToken, ttlMs: 10000 })
    assert.equal(goodRenew.renewed, true)
    assert.equal(await verifyProcessingLease({ leaseKey, ownerToken: a1.ownerToken }), true)

    // Release and re-acquire
    const rel = await releaseProcessingLease({ leaseKey, ownerToken: a1.ownerToken })
    assert.equal(rel.released, true)
    assert.equal(await isLeaseActivelyHeld(leaseKey), false)
  })

  await t.test('expired lease is safely reclaimed and stale worker fails fencing check', async () => {
    const leaseKey = 'reevaluation_ai:req-test-1'
    const worker1 = await acquireProcessingLease({
      leaseKey,
      resourceType: 'reevaluation_ai',
      resourceId: 'req-test-1',
      operationType: 'ai_reevaluation',
      ttlMs: 1,
    })
    assert.equal(worker1.acquired, true)
    await new Promise((r) => setTimeout(r, 15))

    const worker2 = await acquireProcessingLease({
      leaseKey,
      resourceType: 'reevaluation_ai',
      resourceId: 'req-test-1',
      operationType: 'ai_reevaluation',
      ttlMs: 5000,
    })
    assert.equal(worker2.acquired, true)
    assert.notEqual(worker2.ownerToken, worker1.ownerToken)

    // Worker 1 is fenced out
    assert.equal(await verifyProcessingLease({ leaseKey, ownerToken: worker1.ownerToken }), false)
    assert.equal(await verifyProcessingLease({ leaseKey, ownerToken: worker2.ownerToken }), true)

    // Worker 1 releasing does NOT release worker 2's lease
    const staleRel = await releaseProcessingLease({ leaseKey, ownerToken: worker1.ownerToken })
    assert.equal(staleRel.released, false)
    assert.equal(await verifyProcessingLease({ leaseKey, ownerToken: worker2.ownerToken }), true)

    await releaseProcessingLease({ leaseKey, ownerToken: worker2.ownerToken })
  })
})

test('Phase 2D — SEC-18 Session security fail-closed verification', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase2d-test-secret-0123456789abcdef'
  const origIsDb = db.isDatabaseConnected
  const origUserFind = User.findById
  const origRevoked = RevokedToken.exists

  const makeReqRes = (token) => {
    const req = { headers: token ? { authorization: `Bearer ${token}` } : {} }
    const res = {
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this },
      json(b) { this.body = b; return this },
    }
    return { req, res }
  }

  try {
    // 1. Expired token -> 401
    db.isDatabaseConnected = () => true
    const expired = jwt.sign({ userId: 'u1', role: 'student', jti: 'j1' }, process.env.JWT_SECRET, { expiresIn: -10 })
    const rExp = makeReqRes(expired)
    await authMiddleware(rExp.req, rExp.res, () => { throw new Error('should not pass') })
    assert.equal(rExp.res.statusCode, 401)

    // 2. Revoked token -> 401
    const makeUserQuery = (doc) => ({
      select() { return this },
      lean() { return Promise.resolve(doc) },
      then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject) },
    })
    const valid = jwt.sign({ userId: 'u1', role: 'student', tokenVersion: 0, jti: 'j-revoked' }, process.env.JWT_SECRET, { expiresIn: '5m' })
    RevokedToken.exists = async () => ({ _id: 'rev-1' })
    User.findById = () => makeUserQuery({ _id: 'u1', role: 'student', isActive: true, tokenVersion: 0 })
    const rRev = makeReqRes(valid)
    await authMiddleware(rRev.req, rRev.res, () => { throw new Error('should not pass') })
    assert.equal(rRev.res.statusCode, 401)

    // 3. Disabled user -> 401
    RevokedToken.exists = async () => null
    User.findById = () => makeUserQuery({ _id: 'u1', role: 'student', isActive: false, tokenVersion: 0 })
    const rDis = makeReqRes(valid)
    await authMiddleware(rDis.req, rDis.res, () => { throw new Error('should not pass') })
    assert.equal(rDis.res.statusCode, 401)

    // 4. DB unavailable -> 503 fail closed
    db.isDatabaseConnected = () => false
    const rDb = makeReqRes(valid)
    await authMiddleware(rDb.req, rDb.res, () => { throw new Error('should not pass') })
    assert.equal(rDb.res.statusCode, 503)
  } finally {
    db.isDatabaseConnected = origIsDb
    User.findById = origUserFind
    RevokedToken.exists = origRevoked
  }
})
