const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const zlib = require('node:zlib')

const {
  LIST_SUBMISSION_EXCLUDE_FIELDS,
  stripBinaryFieldsFromSubmission,
} = require('../controllers/submissionController')
const { createCompressionMiddleware } = require('../middleware/compressionMiddleware')
const authMiddleware = require('../middleware/authMiddleware')
const db = require('../config/db')
const { signAuthToken } = require('../config/jwt')
const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')
const figmaCache = require('../services/figmaEvidenceCache')

function makeSyntheticSubmission(idx, imageBytes = 4096) {
  const b64 = Buffer.alloc(imageBytes, 65 + (idx % 20)).toString('base64')
  return {
    _id: `sub-${idx}`,
    studentId: { _id: `stu-${idx}`, name: `Student ${idx}`, email: `s${idx}@test.local` },
    assignmentId: { _id: 'asg-1', title: 'Checkout Flow', totalMarks: 20 },
    status: 'submitted',
    evidenceRevision: `rev-${idx}`,
    screenshots: [
      { caption: 'Home', mimeType: 'image/png', source: 'student_upload', dataUrl: `data:image/png;base64,${b64}` },
    ],
    alternativeEvidence: {
      ok: true,
      filename: `export-${idx}.zip`,
      uploadedAt: '2026-12-07T00:00:00Z',
      metadata: { documentName: 'Checkout', fileKey: `KEY${idx}` },
      provenance: { evidenceSource: 'figma_plugin_upload', packageSha256: `sha-${idx}` },
      evidence: { summary: { totalFramesCount: 4, meaningfulFramesCount: 4 }, renderedImagesCount: 4 },
      renderedImages: [
        { nodeId: '1:1', mimeType: 'image/png', base64Data: b64 },
        { nodeId: '1:2', mimeType: 'image/png', base64Data: b64 },
      ],
    },
  }
}

describe('Phase 4B — Performance & Scalability Optimization Suite', () => {
  it('1. excludes base64 binary images from submission list payloads while preserving metadata', () => {
    assert.match(LIST_SUBMISSION_EXCLUDE_FIELDS, /-alternativeEvidence\.renderedImages/)
    assert.match(LIST_SUBMISSION_EXCLUDE_FIELDS, /-screenshots\.dataUrl/)

    const raw10 = Array.from({ length: 10 }, (_, i) => makeSyntheticSubmission(i, 4096))
    const stripped10 = raw10.map(stripBinaryFieldsFromSubmission)

    const beforeBytes = Buffer.byteLength(JSON.stringify(raw10), 'utf8')
    const afterBytes = Buffer.byteLength(JSON.stringify(stripped10), 'utf8')
    assert.ok(afterBytes < beforeBytes * 0.1, `Expected >90% reduction (${afterBytes} vs ${beforeBytes})`)

    assert.equal(stripped10[0].screenshotCount, 1)
    assert.equal(stripped10[0].screenshots[0].dataUrl, undefined)
    assert.equal(stripped10[0].screenshots[0].caption, 'Home')
    assert.equal(stripped10[0].alternativeEvidence.renderedImages, undefined)
    assert.equal(stripped10[0].alternativeEvidence.filename, 'export-0.zip')
    assert.equal(stripped10[0].alternativeEvidence.evidence.renderedImagesCount, 4)
  })

  it('2. authMiddleware runs User + RevokedToken concurrently and fails closed on revocation or DB error', async () => {
    const prevSecret = process.env.JWT_SECRET
    process.env.JWT_SECRET = 'test-secret-phase4b-32-chars-minimum'
    const origIsDbConnected = db.isDatabaseConnected
    const origFindById = User.findById
    const origRevokedExists = RevokedToken.exists

    try {
      db.isDatabaseConnected = () => true
      const token = signAuthToken({ userId: 'u-1', role: 'student', tokenVersion: 0, jti: 'jti-1' })

      // 1) Revoked token rejected
      User.findById = () => ({
        select: () => ({
          lean: async () => ({ _id: 'u-1', role: 'student', isActive: true, tokenVersion: 0 }),
        }),
      })
      RevokedToken.exists = async () => ({ _id: 'rev-1' })

      let resStatus = null
      let nextCalled = false
      await authMiddleware(
        { headers: { authorization: `Bearer ${token}` } },
        { status: (s) => ({ json: () => { resStatus = s } }) },
        () => { nextCalled = true }
      )
      assert.equal(resStatus, 401)
      assert.equal(nextCalled, false)

      // 2) Fail-closed 503 if RevokedToken.exists rejects
      RevokedToken.exists = async () => {
        throw new Error('DB timeout')
      }
      resStatus = null
      await authMiddleware(
        { headers: { authorization: `Bearer ${token}` } },
        { status: (s) => ({ json: () => { resStatus = s } }) },
        () => { nextCalled = true }
      )
      assert.equal(resStatus, 503)
      assert.equal(nextCalled, false)

      // 3) Valid non-revoked session passes
      RevokedToken.exists = async () => false
      const req = { headers: { authorization: `Bearer ${token}` } }
      await authMiddleware(
        req,
        { status: (s) => ({ json: () => { resStatus = s } }) },
        () => { nextCalled = true }
      )
      assert.equal(nextCalled, true)
      assert.equal(req.user.userId, 'u-1')
    } finally {
      process.env.JWT_SECRET = prevSecret
      db.isDatabaseConnected = origIsDbConnected
      User.findById = origFindById
      RevokedToken.exists = origRevokedExists
    }
  })

  it('3. compression middleware compresses eligible JSON responses >= 1024 bytes and skips auth routes', async () => {
    const app = express()
    app.use(createCompressionMiddleware())
    app.get('/api/data', (_req, res) => {
      res.json({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, label: `Item ${i} payload data` })) })
    })
    app.post('/api/auth/login', (_req, res) => {
      res.json({ token: 'secret-jwt-token', padding: 'x'.repeat(1500) })
    })

    const server = http.createServer(app)
    await new Promise((resolve) => server.listen(0, resolve))
    const port = server.address().port

    try {
      // Compressed GET /api/data
      const dataRes = await new Promise((resolve, reject) => {
        http.get({ port, path: '/api/data', headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
        }).on('error', reject)
      })
      assert.equal(dataRes.headers['content-encoding'], 'gzip')
      assert.match(String(dataRes.headers.vary), /Accept-Encoding/i)
      const parsed = JSON.parse(zlib.gunzipSync(dataRes.body).toString('utf8'))
      assert.equal(parsed.items.length, 80)

      // Uncompressed /api/auth/login
      const authRes = await new Promise((resolve, reject) => {
        const req = http.request(
          { port, path: '/api/auth/login', method: 'POST', headers: { 'Accept-Encoding': 'gzip' } },
          (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
          }
        )
        req.on('error', reject)
        req.end()
      })
      assert.equal(authRes.headers['content-encoding'], undefined)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('4. preserves 4-image Figma cache coverage, detects legacy 3-image partial coverage, and bounds memory cache', async () => {
    assert.equal(figmaCache.MAX_CACHED_IMAGES, 4)
    figmaCache.clearMemoryCaches()

    const fourImages = [1, 2, 3, 4].map((n) => ({
      nodeId: `1:${n}`,
      mimeType: 'image/png',
      base64Data: `IMG${n}`,
    }))

    await figmaCache.storeCachedEvidence({
      fileKey: 'CACHE4KEY1234',
      nodeId: '0:1',
      studentId: 'stu-cache-1',
      inspectionResult: {
        ok: true,
        inspectionState: 'VERIFIED_CONTENT',
        metadata: { version: '10', artifactKind: 'figma_design' },
        evidence: {
          summary: {
            coverageTelemetry: { primaryScreenCandidatesCount: 4, visualCoveragePartial: false },
          },
        },
        renderedImages: fourImages,
      },
    })

    const hit4 = await figmaCache.lookupCachedEvidence({
      fileKey: 'CACHE4KEY1234',
      nodeId: '0:1',
      studentId: 'stu-cache-1',
    })
    assert.equal(hit4.hit, true)
    assert.equal(hit4.result.renderedImages.length, 4)
    assert.equal(hit4.result.evidence.summary.coverageTelemetry.visualCoveragePartial, false)

    // Legacy 3-image cache entry for a 4-screen file must report visualCoveragePartial: true
    await figmaCache.storeCachedEvidence({
      fileKey: 'LEGACY3KEY123',
      nodeId: '0:1',
      studentId: 'stu-cache-2',
      inspectionResult: {
        ok: true,
        inspectionState: 'VERIFIED_CONTENT',
        metadata: { version: '9', artifactKind: 'figma_design' },
        evidence: {
          summary: {
            coverageTelemetry: { primaryScreenCandidatesCount: 4, visualCoveragePartial: false },
          },
        },
        renderedImages: fourImages.slice(0, 3),
      },
    })
    const hit3 = await figmaCache.lookupCachedEvidence({
      fileKey: 'LEGACY3KEY123',
      nodeId: '0:1',
      studentId: 'stu-cache-2',
    })
    assert.equal(hit3.result.renderedImages.length, 3)
    assert.equal(hit3.result.evidence.summary.coverageTelemetry.visualCoveragePartial, true)

    // Memory cache eviction respects maxEntries
    for (let i = 0; i < 6; i += 1) {
      figmaCache.setMemoryCacheEntry(`evict-${i}`, { payload: 'x'.repeat(100), expiresAt: Date.now() + 60000 }, { maxEntries: 3, maxBytes: 100000 })
    }
    assert.ok(figmaCache.getMemoryCacheStats().entries <= 3)
    figmaCache.clearMemoryCaches()
  })
})
