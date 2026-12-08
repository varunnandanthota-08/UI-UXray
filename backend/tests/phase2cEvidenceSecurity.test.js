const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const zlib = require('node:zlib')
const express = require('express')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')

const db = require('../config/db')
const submissionRoutes = require('../routes/submissionRoutes')
const evaluationController = require('../controllers/evaluationController')
const reevaluationController = require('../controllers/reevaluationController')
const submissionController = require('../controllers/submissionController')

const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const RevokedToken = require('../models/RevokedToken')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const User = require('../models/User')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const geminiEvaluator = require('../services/geminiEvaluator')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')

const {
  MAX_COMPRESSION_RATIO,
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  computeCrc32,
  parseZipBuffer,
} = require('../services/zipReader')
const {
  MAX_BSON_SUBMISSION_BYTES,
  parseAndNormalizeAlternativeEvidence,
  validateAndParsePng,
} = require('../services/alternativeEvidenceService')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

function buildPngWithDimensions(width, height) {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

function buildZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const method = entry.method ?? 0
    const compressedBuf = entry.compressedData
      ? entry.compressedData
      : method === 8
      ? zlib.deflateRawSync(rawBuf)
      : rawBuf
    const declaredSize = entry.declaredUncompressedSize ?? rawBuf.length
    const declaredCompressedSize = entry.declaredCompressedSize ?? compressedBuf.length
    const crc = entry.crc ?? computeCrc32(rawBuf)
    const flags = entry.flags ?? 0

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(declaredCompressedSize, 18)
    local.writeUInt32LE(declaredSize, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    localParts.push(local, compressedBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(declaredCompressedSize, 20)
    central.writeUInt32LE(declaredSize, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length + compressedBuf.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

function makePluginManifest({
  fileKey = 'abcFile1234',
  documentName = 'Checkout Flow Design',
  totalFramesCount = 4,
  isEmptyArtifact = false,
  screenshotsMeta = [],
  extra = {},
} = {}) {
  return {
    schemaVersion: '1.0',
    source: 'figma-evidence-plugin',
    pluginVersion: '1.0.0',
    extractedAt: '2026-12-06T00:00:00.000Z',
    metadata: {
      fileKey,
      documentName,
      editorType: 'figma',
      pageCount: 1,
    },
    evidence: {
      summary: {
        totalNodesScanned: 45,
        nodesRetained: 45,
        totalFramesCount,
        meaningfulFramesCount: totalFramesCount,
        autoLayoutFrameCount: 2,
        totalComponentsCount: 4,
        totalInstancesCount: 8,
        totalTextNodesCount: 14,
        nonEmptyTextCount: 12,
        prototypeConnectionCount: 2,
        uniqueColorCount: 3,
        colors: ['#111827', '#2563EB', '#FFFFFF'],
        typography: [{ fontFamily: 'Inter', fontSize: 16 }],
        textSamples: ['Checkout', 'Pay Now'],
        isEmptyArtifact,
        truncated: false,
      },
      frames: [],
      components: [],
      prototypeConnections: [],
      nodes: [],
      screenshots: screenshotsMeta,
    },
    limitations: [],
    unsupportedProperties: [],
    ...extra,
  }
}

function makeQuery(doc) {
  return {
    select() { return this },
    populate() { return this },
    sort() { return this },
    limit() { return this },
    session() { return this },
    lean() { return Promise.resolve(doc) },
    then(resolve, reject) {
      return Promise.resolve(doc).then(resolve, reject)
    },
  }
}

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

function mockTx() {
  const origReadyState = mongoose.connection.readyState
  const origStartSession = mongoose.startSession
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true, writable: true })
  mongoose.startSession = async () => ({
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  })
  return () => {
    Object.defineProperty(mongoose.connection, 'readyState', { value: origReadyState, configurable: true, writable: true })
    mongoose.startSession = origStartSession
  }
}

function sendHttp(port, method, reqPath, bodyObj, token) {
  return new Promise((resolve, reject) => {
    const payload = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj)
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    }
    if (token) headers.Authorization = `Bearer ${token}`
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        let parsed = null
        try { parsed = JSON.parse(data) } catch { parsed = data }
        resolve({ status: res.statusCode, body: parsed })
      })
    })
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

test('Phase 2C — SEC-06 Bounded ZIP processing', async (t) => {
  await t.test('accepts valid STORE and DEFLATE ZIP with CRC-32 verification', () => {
    const zip = buildZip([
      { name: 'evidence.json', data: '{"ok":true}', method: 8 },
      { name: 'images/frame-1.png', data: TINY_PNG, method: 0 },
    ])
    const result = parseZipBuffer(zip)
    assert.equal(result.files.size, 2)
    assert.equal(result.files.get('evidence.json').toString('utf8'), '{"ok":true}')
  })

  await t.test('rejects ZIP bomb with spoofed uncompressed header size', () => {
    const huge = Buffer.alloc(MAX_ENTRY_UNCOMPRESSED_BYTES + 1024, 0x41)
    const compressed = zlib.deflateRawSync(huge)
    const zip = buildZip([
      {
        name: 'evidence.json',
        data: huge,
        compressedData: compressed,
        method: 8,
        declaredUncompressedSize: 100,
      },
    ])
    assert.throws(() => parseZipBuffer(zip), /exceeds|mismatch/i)
  })

  await t.test('rejects ZIP exceeding cumulative uncompressed limit (15 MB)', () => {
    const chunk = Buffer.alloc(8 * 1024 * 1024, 0x42)
    const zip = buildZip([
      { name: 'images/a.png', data: chunk, method: 8 },
      { name: 'images/b.png', data: chunk, method: 8 },
    ])
    assert.throws(() => parseZipBuffer(zip), /total uncompressed|exceeds/i)
  })

  await t.test('rejects ZIP with excessive compression ratio', () => {
    const zeros = Buffer.alloc(2 * 1024 * 1024, 0)
    const compressed = zlib.deflateRawSync(zeros)
    assert.ok(zeros.length / compressed.length > MAX_COMPRESSION_RATIO)
    const zip = buildZip([{ name: 'evidence.json', data: zeros, compressedData: compressed, method: 8 }])
    assert.throws(() => parseZipBuffer(zip), /compression ratio/i)
  })

  await t.test('rejects ZIP with > MAX_ZIP_ENTRIES entries', () => {
    const entries = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({
      name: `images/f-${i}.png`,
      data: TINY_PNG,
      method: 0,
    }))
    const zip = buildZip(entries)
    assert.throws(() => parseZipBuffer(zip), /maximum allowed entries/i)
  })

  await t.test('rejects duplicate filenames, traversal paths, nested archives, and bad CRC', () => {
    assert.throws(
      () => parseZipBuffer(buildZip([
        { name: 'evidence.json', data: '{}' },
        { name: 'evidence.json', data: '{}' },
      ])),
      /duplicate/i
    )
    assert.throws(
      () => parseZipBuffer(buildZip([{ name: '../evil.json', data: '{}' }])),
      /unsafe/i
    )
    assert.throws(
      () => parseZipBuffer(buildZip([{ name: 'nested.zip', data: 'PK' }])),
      /nested archive/i
    )
    assert.throws(
      () => parseZipBuffer(buildZip([{ name: 'evidence.json', data: '{"a":1}', crc: 0xdeadbeef }])),
      /crc-32/i
    )
    assert.throws(
      () => parseZipBuffer(buildZip([{ name: 'evidence.json', data: '{}', method: 99 }])),
      /unsupported zip compression method/i
    )
    assert.throws(
      () => parseZipBuffer(buildZip([{ name: 'evidence.json', data: '{}', flags: 0x0001 }])),
      /encrypted/i
    )
    assert.throws(() => parseZipBuffer(Buffer.from('not-a-zip')), /Invalid or corrupted ZIP/i)
  })
})

test('Phase 2C — SEC-07 Auth -> Role -> Ownership -> 22MB JSON parser ordering', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase2c-test-secret-0123456789'
  const origIsDb = db.isDatabaseConnected
  const restoreTx = mockTx()
  const origRevoked = RevokedToken.exists
  const origUserFind = User.findById
  const origSubFind = Submission.findById
  const origSubFindList = Submission.find
  const origAssignFind = Assignment.findById
  const origEvalFindOne = Evaluation.findOne
  const origEvalUpdateOne = Evaluation.updateOne
  const origReevalUpdateMany = ReevaluationRequest.updateMany

  const facilitatorId = '507f1f77bcf86cd799439301'
  const otherFacilitatorId = '507f1f77bcf86cd799439302'
  const studentId = '507f1f77bcf86cd799439303'
  const submissionId = '507f1f77bcf86cd799439311'
  const assignmentId = '507f1f77bcf86cd799439321'

  const facilitatorToken = jwt.sign({ id: facilitatorId, role: 'facilitator', tokenVersion: 0, jti: 'jti-fac' }, process.env.JWT_SECRET)
  const otherFacToken = jwt.sign({ id: otherFacilitatorId, role: 'facilitator', tokenVersion: 0, jti: 'jti-other' }, process.env.JWT_SECRET)
  const studentToken = jwt.sign({ id: studentId, role: 'student', tokenVersion: 0, jti: 'jti-stu' }, process.env.JWT_SECRET)

  const manifest = makePluginManifest({ fileKey: 'abcFile1234' })
  const zip = buildZip([
    { name: 'evidence.json', data: JSON.stringify(manifest) },
    { name: 'images/frame-1.png', data: TINY_PNG },
  ])
  const padding = 'x'.repeat(160 * 1024)

  const subDoc = {
    _id: submissionId,
    studentId,
    assignmentId,
    figmaUrl: 'https://www.figma.com/design/abcFile1234/Checkout',
    screenshots: [],
    version: 1,
    save: async function () { return this },
  }

  db.isDatabaseConnected = () => true
  RevokedToken.exists = async () => null
  User.findById = (id) => {
    if (String(id) === facilitatorId) return makeQuery({ _id: facilitatorId, role: 'facilitator', isActive: true, tokenVersion: 0 })
    if (String(id) === otherFacilitatorId) return makeQuery({ _id: otherFacilitatorId, role: 'facilitator', isActive: true, tokenVersion: 0 })
    if (String(id) === studentId) return makeQuery({ _id: studentId, role: 'student', isActive: true, tokenVersion: 0 })
    return makeQuery(null)
  }
  Submission.findById = () => makeQuery(subDoc)
  Submission.find = () => makeQuery([])
  Assignment.findById = () => makeQuery({ _id: assignmentId, createdBy: facilitatorId })
  Evaluation.findOne = () => makeQuery(null)
  Evaluation.updateOne = async () => ({ modifiedCount: 0 })
  ReevaluationRequest.updateMany = async () => ({ modifiedCount: 0 })

  const app = express()
  const defaultJson = express.json()
  app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/api\/submissions\/[^/]+\/alternative-evidence\/?$/.test(req.path)) {
      return next()
    }
    return defaultJson(req, res, next)
  })
  app.use('/api/submissions', submissionRoutes)

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const { port } = server.address()

  try {
    const largeBody = {
      fileName: 'evidence.zip',
      contentType: 'application/zip',
      base64Data: zip.toString('base64'),
      note: padding,
    }

    const unauth = await sendHttp(port, 'POST', `/api/submissions/${submissionId}/alternative-evidence`, largeBody, null)
    assert.equal(unauth.status, 401, 'unauthenticated >100KB request must fail with 401 before 22MB parsing')

    const studentRes = await sendHttp(port, 'POST', `/api/submissions/${submissionId}/alternative-evidence`, largeBody, studentToken)
    assert.equal(studentRes.status, 403, 'student >100KB request must fail with 403 before 22MB parsing')

    const unrelatedRes = await sendHttp(port, 'POST', `/api/submissions/${submissionId}/alternative-evidence`, largeBody, otherFacToken)
    assert.equal(unrelatedRes.status, 403, 'unrelated facilitator >100KB request must fail with 403 before 22MB parsing')

    const okRes = await sendHttp(port, 'POST', `/api/submissions/${submissionId}/alternative-evidence`, largeBody, facilitatorToken)
    assert.equal(okRes.status, 200, `authorized facilitator >100KB upload should succeed: ${JSON.stringify(okRes.body)}`)

    // Normal route still capped at 100KB
    const normalLarge = await sendHttp(port, 'POST', '/api/submissions', { note: padding }, studentToken)
    assert.equal(normalLarge.status, 413, 'normal submission route must remain capped at 100KB')

    // >22MB upload rejected with 413 even for authorized facilitator
    const over22Mb = JSON.stringify({ base64Data: 'A'.repeat(23 * 1024 * 1024) })
    const tooBigRes = await sendHttp(port, 'POST', `/api/submissions/${submissionId}/alternative-evidence`, over22Mb, facilitatorToken)
    assert.equal(tooBigRes.status, 413)
  } finally {
    server.close()
    db.isDatabaseConnected = origIsDb
    restoreTx()
    RevokedToken.exists = origRevoked
    User.findById = origUserFind
    Submission.findById = origSubFind
    Submission.find = origSubFindList
    Assignment.findById = origAssignFind
    Evaluation.findOne = origEvalFindOne
    Evaluation.updateOne = origEvalUpdateOne
    ReevaluationRequest.updateMany = origReevalUpdateMany
  }
})

test('Phase 2C — SEC-15 Evidence binding, PNG IHDR bounds, deduplication & BSON guard', async (t) => {
  await t.test('rejects fileKey mismatch against submission Figma URL', () => {
    const manifest = makePluginManifest({ fileKey: 'otherKey999' })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])

    assert.throws(
      () => parseAndNormalizeAlternativeEvidence({
        fileName: 'evidence.zip',
        base64Data: zip.toString('base64'),
        submission: { figmaUrl: 'https://www.figma.com/design/expectedKey123/Flow' },
      }),
      /does not match submission file/i
    )
  })

  await t.test('flags unverified_missing_file_key when submission URL lacks Figma fileKey', () => {
    const manifest = makePluginManifest({ fileKey: null })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])
    const parsed = parseAndNormalizeAlternativeEvidence({
      fileName: 'evidence.zip',
      base64Data: zip.toString('base64'),
      submission: {
        _id: 'sub-1',
        studentId: 'stu-1',
        assignmentId: 'asg-1',
        figmaUrl: 'https://example.com/prototype-share',
      },
    })
    assert.equal(parsed.provenance.bindingStatus, 'unverified_missing_file_key')
    assert.ok(parsed.provenance.limitations.some((l) => /fileKey was unavailable/i.test(l)))
  })

  await t.test('validates PNG IHDR bounds and rejects oversized or invalid PNGs', () => {
    assert.throws(() => validateAndParsePng(Buffer.from('not-png'), 'bad.png'), /invalid PNG/i)
    assert.throws(() => validateAndParsePng(buildPngWithDimensions(9000, 100), 'wide.png'), /dimensions out of allowed bounds/i)
    assert.throws(() => validateAndParsePng(buildPngWithDimensions(6000, 6000), 'huge.png'), /pixel count exceeds/i)
    const info = validateAndParsePng(TINY_PNG, 'ok.png')
    assert.equal(info.width, 1)
    assert.equal(info.height, 1)
  })

  await t.test('deduplicates renderedImages vs submission.screenshots and rejects >10 nesting depth', () => {
    const imgs = [1, 2, 3, 4].map((i) => ({
      fileName: `frame-${i}.png`,
      nodeId: `1:${i}`,
      nodeName: `Screen ${i}`,
    }))
    const manifest = makePluginManifest({ fileKey: 'abcFile1234', screenshotsMeta: imgs })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      ...imgs.map((img) => ({ name: `images/${img.fileName}`, data: TINY_PNG })),
    ])
    const parsed = parseAndNormalizeAlternativeEvidence({
      fileName: 'evidence.zip',
      base64Data: zip.toString('base64'),
      submission: { _id: 's1', studentId: 'u1', assignmentId: 'a1', figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow' },
    })
    assert.equal(parsed.normalized.renderedImages.length, 4)
    assert.ok(parsed.normalized.renderedImages[0].base64Data.length > 0)
    assert.equal(parsed.screenshots.length, 4)
    assert.equal(parsed.screenshots[0].dataUrl, undefined, 'screenshots metadata must NOT duplicate base64 dataUrl')
    assert.equal(parsed.screenshots[0].source, 'figma_plugin_upload')

    let deep = { a: 1 }
    for (let i = 0; i < 12; i += 1) deep = { nested: deep }
    const deepZip = buildZip([
      { name: 'evidence.json', data: JSON.stringify({ ...manifest, extraDeep: deep }) },
      ...imgs.map((img) => ({ name: `images/${img.fileName}`, data: TINY_PNG })),
    ])
    assert.throws(
      () => parseAndNormalizeAlternativeEvidence({
        fileName: 'evidence.zip',
        base64Data: deepZip.toString('base64'),
      }),
      /nesting depth/i
    )
  })

  await t.test('uploadAlternativeEvidence enforces idempotency, replay detection, and BSON 14 MiB guard', async () => {
    const origIsDb = db.isDatabaseConnected
    const restoreTx = mockTx()
    const origSubFind = Submission.findById
    const origSubFindList = Submission.find
    const origAssignFind = Assignment.findById
    const origEvalFindOne = Evaluation.findOne
    const origEvalUpdateOne = Evaluation.updateOne
    const origReevalUpdateMany = ReevaluationRequest.updateMany

    const manifest = makePluginManifest({ fileKey: 'abcFile1234' })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])

    const preParsed = parseAndNormalizeAlternativeEvidence({
      fileName: 'evidence.zip',
      base64Data: zip.toString('base64'),
      submission: { figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow' },
    })

    const sub = {
      _id: '507f1f77bcf86cd799439401',
      studentId: '507f1f77bcf86cd799439402',
      assignmentId: '507f1f77bcf86cd799439403',
      figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow',
      alternativeEvidence: { provenance: { packageSha256: preParsed.provenance.packageSha256 } },
      screenshots: [],
      evidenceRevision: 'rev-existing',
      save: async function () { return this },
    }

    db.isDatabaseConnected = () => true
    Submission.findById = () => makeQuery(sub)
    Submission.find = () => makeQuery([])
    Assignment.findById = () => makeQuery({ _id: sub.assignmentId, createdBy: 'fac-1' })
    Evaluation.findOne = () => makeQuery(null)
    Evaluation.updateOne = async () => ({ modifiedCount: 0 })
    ReevaluationRequest.updateMany = async () => ({ modifiedCount: 0 })

    try {
      // Idempotent upload on same submission
      const resIdem = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'evidence.zip', base64Data: zip.toString('base64') },
        },
        resIdem
      )
      assert.equal(resIdem.statusCode, 200)
      assert.equal(resIdem.body.data.provenance.isIdempotentReplay, true)

      // Cross-submission replay detection
      sub.alternativeEvidence = null
      Submission.find = () => makeQuery([{ _id: '507f1f77bcf86cd799439999', studentId: 'other-student', figmaUrl: 'https://www.figma.com/design/other/File' }])
      const resReplay = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'evidence.zip', base64Data: zip.toString('base64') },
        },
        resReplay
      )
      assert.equal(resReplay.statusCode, 200)
      assert.equal(resReplay.body.data.provenance.crossSubmissionReplayDetected, true)

      // BSON 14 MiB guard
      sub.alternativeEvidence = null
      sub.legacyLargeField = 'A'.repeat(MAX_BSON_SUBMISSION_BYTES + 1024)
      Submission.find = () => makeQuery([])
      const resBson = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'evidence.zip', base64Data: zip.toString('base64') },
        },
        resBson
      )
      assert.equal(resBson.statusCode, 413)
    } finally {
      db.isDatabaseConnected = origIsDb
      Submission.findById = origSubFind
      Submission.find = origSubFindList
      Assignment.findById = origAssignFind
      Evaluation.findOne = origEvalFindOne
      Evaluation.updateOne = origEvalUpdateOne
      ReevaluationRequest.updateMany = origReevalUpdateMany
    }
  })
})

test('Phase 2C — SEC-16 Evidence revision, stale AI drafts & atomic persistence checks', async (t) => {
  await t.test('computeEvidenceRevision is deterministic and sensitive to artifact/evidence changes', () => {
    const rev1 = computeEvidenceRevision({
      figmaUrl: 'https://www.figma.com/design/abc/Flow',
      alternativeEvidence: { ok: true, provenance: { packageSha256: 'aaa' } },
      screenshots: [{ mimeType: 'image/png', caption: 'c1', source: 'manual' }],
    })
    const rev2 = computeEvidenceRevision({
      figmaUrl: 'https://www.figma.com/design/abc/Flow',
      alternativeEvidence: { ok: true, provenance: { packageSha256: 'aaa' } },
      screenshots: [{ mimeType: 'image/png', caption: 'c1', source: 'manual' }],
    })
    const rev3 = computeEvidenceRevision({
      figmaUrl: 'https://www.figma.com/design/abc/Flow',
      alternativeEvidence: { ok: true, provenance: { packageSha256: 'bbb' } },
      screenshots: [{ mimeType: 'image/png', caption: 'c1', source: 'manual' }],
    })
    assert.equal(rev1, rev2)
    assert.notEqual(rev1, rev3)
    assert.match(rev1, /^rev-[0-9a-f]{64}$/)
  })

  await t.test('blocks finalization of stale AI draft (409) and stale re-evaluation AI advisory (409)', async () => {
    const origIsDb = db.isDatabaseConnected
    const origStartSession = mongoose.startSession
    const origEvalFind = Evaluation.findById
    const origAssignFind = Assignment.findById
    const origSubFind = Submission.findById
    const origReevalFind = ReevaluationRequest.findById
    const evalId = '507f1f77bcf86cd799439701'
    const reqId = '507f1f77bcf86cd799439702'
    const assignId = '507f1f77bcf86cd799439703'
    const subId = '507f1f77bcf86cd799439704'

    db.isDatabaseConnected = () => true
    mongoose.startSession = async () => ({
      withTransaction: async (fn) => fn(),
      endSession: async () => {},
    })

    Assignment.findById = () => makeQuery({ _id: assignId, createdBy: 'fac-1', totalMarks: 20 })
    Submission.findById = () => makeQuery({ _id: subId, figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow', evidenceRevision: 'rev-1' })

    Evaluation.findById = () => makeQuery({
      _id: evalId,
      status: 'draft',
      isStale: true,
      assignmentId: assignId,
      submissionId: subId,
    })

    ReevaluationRequest.findById = () => makeQuery({
      _id: reqId,
      evaluationId: evalId,
      status: 'pending',
      assignmentId: assignId,
      aiAdvisory: { isStale: true, suggestedTotalMarks: 15 },
    })

    try {
      const resDraft = mockRes()
      await evaluationController.updateEvaluation(
        {
          params: { id: evalId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { status: 'approved', finalMarks: 10, facilitatorMarks: 10 },
        },
        resDraft
      )
      assert.equal(resDraft.statusCode, 409, `expected 409, got ${resDraft.statusCode}: ${JSON.stringify(resDraft.body)}`)
      assert.match(resDraft.body.message, /stale/i)

      Evaluation.findById = () => makeQuery({
        _id: evalId,
        status: 'approved',
        assignmentId: assignId,
        submissionId: subId,
      })

      const resReeval = mockRes()
      await reevaluationController.finalizeReevaluationRequest(
        {
          params: { id: reqId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { applyAiAdvisory: true, revisedCriteria: [] },
        },
        resReeval
      )
      assert.equal(resReeval.statusCode, 409, `expected 409, got ${resReeval.statusCode}: ${JSON.stringify(resReeval.body)}`)
      assert.match(resReeval.body.message, /stale/i)
    } finally {
      db.isDatabaseConnected = origIsDb
      mongoose.startSession = origStartSession
      Evaluation.findById = origEvalFind
      Assignment.findById = origAssignFind
      Submission.findById = origSubFind
      ReevaluationRequest.findById = origReevalFind
    }
  })

  await t.test('uploadAlternativeEvidence marks drafts stale while leaving approved evaluations untouched', async () => {
    const origIsDb = db.isDatabaseConnected
    const restoreTx = mockTx()
    const origSubFind = Submission.findById
    const origSubFindList = Submission.find
    const origAssignFind = Assignment.findById
    const origEvalFindOne = Evaluation.findOne
    const origEvalUpdateOne = Evaluation.updateOne
    const origReevalUpdateMany = ReevaluationRequest.updateMany

    const evalFilters = []
    db.isDatabaseConnected = () => true
    Evaluation.findOne = () => makeQuery(null)
    Evaluation.updateOne = async (filter, update) => {
      evalFilters.push({ filter, update })
      return { modifiedCount: 1 }
    }
    ReevaluationRequest.updateMany = async () => ({ modifiedCount: 1 })

    const manifest = makePluginManifest({ fileKey: 'abcFile1234' })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])
    const sub = {
      _id: '507f1f77bcf86cd799439501',
      studentId: '507f1f77bcf86cd799439502',
      assignmentId: '507f1f77bcf86cd799439503',
      figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow',
      screenshots: [],
      save: async function () { return this },
    }
    Submission.findById = () => makeQuery(sub)
    Submission.find = () => makeQuery([])
    Assignment.findById = () => makeQuery({ _id: sub.assignmentId, createdBy: 'fac-1' })

    try {
      const res = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'evidence.zip', base64Data: zip.toString('base64') },
        },
        res
      )
      assert.equal(res.statusCode, 200)
      assert.equal(evalFilters.length, 1)
      assert.deepEqual(evalFilters[0].filter.status, { $ne: 'approved' }, 'must only mark non-approved evaluations stale')
      assert.equal(evalFilters[0].update.$set.isStale, true)
    } finally {
      db.isDatabaseConnected = origIsDb
      Submission.findById = origSubFind
      Submission.find = origSubFindList
      Assignment.findById = origAssignFind
      Evaluation.findOne = origEvalFindOne
      Evaluation.updateOne = origEvalUpdateOne
      ReevaluationRequest.updateMany = origReevalUpdateMany
    }
  })

  await t.test('generateAiDraft returns 409 when evidence revision changes before persistence', async () => {
    const origIsDb = db.isDatabaseConnected
    const restoreTx = mockTx()
    const origEvalFindOne = Evaluation.findOne
    const origSubFind = Submission.findById
    const origAssignFind = Assignment.findById
    const origRubricFindOne = Rubric.findOne
    const origCooldown = figmaEvidenceCache.getActiveCooldown
    const origGemini = geminiEvaluator.evaluateWithGemini

    const subId = '507f1f77bcf86cd799439601'
    const assignId = '507f1f77bcf86cd799439602'
    let readCount = 0

    db.isDatabaseConnected = () => true
    figmaEvidenceCache.getActiveCooldown = async () => ({ active: false })
    geminiEvaluator.evaluateWithGemini = async () => ({
      ok: true,
      data: {
        criteriaEvaluations: [{ criterionName: 'Visual', ratio: 0.5, status: 'EVIDENCE_FOUND', notes: 'ok', evidenceRefs: [] }],
        overallFeedback: 'ok',
      },
    })
    Evaluation.findOne = () => makeQuery(null)
    Assignment.findById = () => makeQuery({ _id: assignId, createdBy: 'fac-1', title: 'Test', totalMarks: 20, dueDate: new Date() })
    Rubric.findOne = () => makeQuery({ _id: 'rub-1', totalMarks: 20, criteria: [{ _id: 'c1', name: 'Visual', maxMarks: 20, weightage: 100 }] })
    Submission.findById = () => {
      readCount += 1
      if (readCount === 1) {
        return makeQuery({
          _id: subId,
          studentId: 'stu-1',
          assignmentId: assignId,
          figmaUrl: 'https://www.figma.com/design/abcFile1234/Old',
          evidenceRevision: 'rev-old-111111111111',
          alternativeEvidence: {
            ok: true,
            metadata: { fileKey: 'abcFile1234', documentName: 'Old' },
            evidence: { summary: { isEmptyArtifact: true, totalFramesCount: 0 } },
            renderedImages: [],
          },
          screenshots: [],
        })
      }
      return makeQuery({
        _id: subId,
        evidenceRevision: 'rev-new-222222222222',
      })
    }

    try {
      const res = mockRes()
      await evaluationController.generateAiDraft(
        {
          params: { submissionId: subId },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { preferUploadedEvidence: true },
        },
        res
      )
      assert.equal(res.statusCode, 409, `expected 409, got ${res.statusCode}: ${JSON.stringify(res.body)}`)
      assert.match(res.body.message, /evidence changed/i)
    } finally {
      db.isDatabaseConnected = origIsDb
      restoreTx()
      Evaluation.findOne = origEvalFindOne
      Submission.findById = origSubFind
      Assignment.findById = origAssignFind
      Rubric.findOne = origRubricFindOne
      figmaEvidenceCache.getActiveCooldown = origCooldown
      geminiEvaluator.evaluateWithGemini = origGemini
    }
  })
})

test('Phase 2C — SEC-17 Figma plugin ui.html uses safe DOM textContent (no innerHTML XSS)', () => {
  const uiHtml = fs.readFileSync(
    path.resolve(__dirname, '../../figma-evidence-plugin/ui.html'),
    'utf8'
  )
  assert.equal(/innerHTML\s*=/.test(uiHtml), false, 'ui.html must not assign innerHTML')
  assert.ok(uiHtml.includes('li.textContent = String(l)'), 'limitations list must render via textContent')
})

test('Phase 2C Closure — ZIP zero-CRC/header/ratio, truncated PNG, legacy draft, appeal evidence, and production CORS', async (t) => {
  await t.test('zipReader enforces zero-CRC mismatch, local/central agreement, and allows repetitive Figma JSON > 50:1', () => {
    // 1. Declared CRC=0 on non-empty entry must fail
    const zeroCrcZip = buildZip([{ name: 'evidence.json', data: '{"a":1}', crc: 0 }])
    assert.throws(() => parseZipBuffer(zeroCrcZip), /crc-32/i)

    // 2. Local header method disagreement must fail
    const mismatchZip = buildZip([{ name: 'evidence.json', data: '{"a":1}', method: 0 }])
    const localPos = mismatchZip.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    mismatchZip.writeUInt16LE(8, localPos + 8) // corrupt local compression method
    assert.throws(() => parseZipBuffer(mismatchZip), /local header disagrees/i)

    // 3. Repetitive Figma JSON compressing > 50:1 (e.g., ~100:1) succeeds
    const repetitiveFrames = Array.from({ length: 2000 }, () => ({
      id: '1:1',
      name: 'Standard Card Frame Component Layout',
      width: 320,
      height: 120,
    }))
    const bigJson = JSON.stringify(makePluginManifest({ extra: { frames: repetitiveFrames } }))
    const compressed = zlib.deflateRawSync(Buffer.from(bigJson, 'utf8'))
    assert.ok(Buffer.byteLength(bigJson) / compressed.length > 50, 'fixture should exceed 50:1 compression ratio')
    const jsonZip = buildZip([{ name: 'evidence.json', data: bigJson, method: 8 }])
    const parsed = parseZipBuffer(jsonZip)
    assert.equal(parsed.files.get('evidence.json').toString('utf8'), bigJson)
  })

  await t.test('validateAndParsePng rejects truncated PNGs with valid signature and IHDR dimensions', () => {
    const truncated = buildPngWithDimensions(800, 600) // valid signature + IHDR, missing IDAT/IEND
    assert.throws(() => validateAndParsePng(truncated, 'truncated.png'), /truncated or incomplete/i)

    const badColor = buildPngWithDimensions(100, 100)
    badColor[25] = 99 // invalid colorType
    assert.throws(() => validateAndParsePng(badColor, 'badcolor.png'), /invalid png ihdr/i)
  })

  await t.test('blocks finalization of legacy AI draft lacking evaluatedEvidenceRevision', async () => {
    const origIsDb = db.isDatabaseConnected
    const origEvalFind = Evaluation.findById
    const origAssignFind = Assignment.findById
    const origSubFind = Submission.findById

    db.isDatabaseConnected = () => true
    Assignment.findById = () => makeQuery({ _id: '507f1f77bcf86cd799439801', createdBy: 'fac-1', totalMarks: 20 })
    Submission.findById = () => makeQuery({ _id: '507f1f77bcf86cd799439802', figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow' })
    Evaluation.findById = () => makeQuery({
      _id: '507f1f77bcf86cd799439803',
      status: 'ai_review_complete',
      aiSuggestedMarks: 14,
      evaluatedEvidenceRevision: null,
      assignmentId: '507f1f77bcf86cd799439801',
      submissionId: '507f1f77bcf86cd799439802',
    })

    try {
      const res = mockRes()
      await evaluationController.updateEvaluation(
        {
          params: { id: '507f1f77bcf86cd799439803' },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { status: 'approved', finalMarks: 14, facilitatorMarks: 14 },
        },
        res
      )
      assert.equal(res.statusCode, 409)
      assert.match(res.body.message, /legacy ai draft/i)
    } finally {
      db.isDatabaseConnected = origIsDb
      Evaluation.findById = origEvalFind
      Assignment.findById = origAssignFind
      Submission.findById = origSubFind
    }
  })

  await t.test('allows appeal-scoped alternative evidence upload on approved evaluation with active appeal without mutating historical evidence', async () => {
    const origIsDb = db.isDatabaseConnected
    const origSubFind = Submission.findById
    const origSubFindList = Submission.find
    const origAssignFind = Assignment.findById
    const origEvalFindOne = Evaluation.findOne
    const origReevalFindOne = ReevaluationRequest.findOne

    const historicalAlt = { provenance: { packageSha256: 'hist-sha' }, ok: true }
    const sub = {
      _id: '507f1f77bcf86cd799439811',
      studentId: '507f1f77bcf86cd799439812',
      assignmentId: '507f1f77bcf86cd799439813',
      figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow',
      alternativeEvidence: historicalAlt,
      evidenceRevision: 'rev-historical',
      screenshots: [],
    }
    let savedAppeal = null
    const appealDoc = {
      _id: '507f1f77bcf86cd799439814',
      status: 'pending',
      aiAdvisory: { isStale: false, suggestedTotalMarks: 12 },
      save: async function () {
        savedAppeal = this
        return this
      },
    }

    db.isDatabaseConnected = () => true
    Submission.findById = () => makeQuery(sub)
    Submission.find = () => makeQuery([])
    Assignment.findById = () => makeQuery({ _id: sub.assignmentId, createdBy: 'fac-1' })
    Evaluation.findOne = () => makeQuery({ _id: '507f1f77bcf86cd799439815', status: 'approved' })
    ReevaluationRequest.findOne = () => makeQuery(appealDoc)

    const manifest = makePluginManifest({ fileKey: 'abcFile1234' })
    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])

    try {
      const res = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'appeal-evidence.zip', base64Data: zip.toString('base64') },
        },
        res
      )
      assert.equal(res.statusCode, 200)
      assert.equal(res.body.data.appealScoped, true)
      assert.ok(savedAppeal?.appealEvidence?.ok, 'appeal-scoped evidence must be stored on active appeal')
      assert.equal(savedAppeal.aiAdvisory.isStale, true, 'existing appeal AI advisory must be marked stale')
      assert.equal(sub.alternativeEvidence, historicalAlt, 'historical submission evidence must remain untouched')
      assert.equal(sub.evidenceRevision, 'rev-historical', 'historical submission revision must remain untouched')
    } finally {
      db.isDatabaseConnected = origIsDb
      Submission.findById = origSubFind
      Submission.find = origSubFindList
      Assignment.findById = origAssignFind
      Evaluation.findOne = origEvalFindOne
      ReevaluationRequest.findOne = origReevalFindOne
    }
  })

  await t.test('CORS validator enforces explicit allowlist in production and preserves localhost in development', async () => {
    const { createCorsOriginValidator } = require('../config/cors')

    const prodValidator = createCorsOriginValidator({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://lms.barabari.org',
      CORS_ALLOWED_ORIGINS: 'https://admin.barabari.org, *',
    })
    const checkOrigin = (fn, origin) => new Promise((resolve) => fn(origin, (err, ok) => resolve({ err, ok })))

    assert.equal((await checkOrigin(prodValidator, 'https://lms.barabari.org')).ok, true)
    assert.equal((await checkOrigin(prodValidator, 'https://admin.barabari.org')).ok, true)
    assert.ok((await checkOrigin(prodValidator, 'http://localhost:5173')).err, 'localhost must be rejected in production')
    assert.ok((await checkOrigin(prodValidator, 'https://evil.example.com')).err, 'arbitrary origin must be rejected in production')

    const devValidator = createCorsOriginValidator({ NODE_ENV: 'development' })
    assert.equal((await checkOrigin(devValidator, 'http://localhost:5173')).ok, true)
    assert.equal((await checkOrigin(devValidator, 'http://localhost:9999')).ok, true)
    assert.ok((await checkOrigin(devValidator, 'https://evil.example.com')).err)
  })

  await t.test('Figma plugin ui.html ZIP output (0x0800 UTF-8 + STORE + CRC32) works with 4-image Gemini preparation', async () => {
    const imgs = [1, 2, 3, 4].map((i) => ({
      fileName: `frame-${i}.png`,
      nodeId: `1:${i}`,
      nodeName: `Screen ${i}`,
    }))
    const manifest = makePluginManifest({ fileKey: 'abcFile1234', screenshotsMeta: imgs })
    // Match figma-evidence-plugin/ui.html exact flags (0x0800), method (0), and CRC-32
    const pluginZip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(manifest), flags: 0x0800, method: 0 },
      ...imgs.map((img) => ({ name: `screenshots/${img.fileName}`, data: TINY_PNG, flags: 0x0800, method: 0 })),
    ])
    const parsed = parseAndNormalizeAlternativeEvidence({
      fileName: 'figma-evidence.zip',
      contentType: 'application/zip',
      base64Data: pluginZip.toString('base64'),
      submission: { _id: 's1', studentId: 'u1', assignmentId: 'a1', figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow' },
    })
    assert.equal(parsed.normalized.renderedImages.length, 4)
    assert.equal(parsed.screenshots.length, 4)
    assert.equal(parsed.screenshots[0].dataUrl, undefined)

    let capturedMediaCount = 0
    const mockGemini = {
      evaluateWithGemini: async ({ mediaParts }) => {
        capturedMediaCount = Array.isArray(mediaParts) ? mediaParts.length : 0
        return {
          ok: true,
          data: {
            criteriaEvaluations: [{ criterionName: 'Visual', ratio: 0.8, status: 'EVIDENCE_FOUND', notes: 'ok', evidenceRefs: [] }],
            overallFeedback: 'ok',
          },
        }
      },
    }
    const draft = await prepareEvaluationDraft({
      criteria: [{ _id: 'c1', name: 'Visual', maxMarks: 20, weightage: 100 }],
      submission: {
        figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow',
        screenshots: parsed.screenshots,
        alternativeEvidence: parsed.normalized,
      },
      assignmentTotalMarks: 20,
      assignmentTitle: 'Checkout',
      inspectionResult: parsed.normalized,
      geminiService: mockGemini,
    })
    assert.equal(draft.error, undefined)
    assert.equal(capturedMediaCount, 4, 'all 4 screenshots from renderedImages must reach Gemini multimodal input')
  })

  await t.test('appealEvidence enforces BSON 14 MiB guard and distinguishes manual revision from stale AI apply', async () => {
    const origIsDb = db.isDatabaseConnected
    const origSubFind = Submission.findById
    const origSubFindList = Submission.find
    const origAssignFind = Assignment.findById
    const origEvalFindOne = Evaluation.findOne
    const origReevalFindOne = ReevaluationRequest.findOne

    db.isDatabaseConnected = () => true
    const sub = {
      _id: '507f1f77bcf86cd799439821',
      studentId: '507f1f77bcf86cd799439822',
      assignmentId: '507f1f77bcf86cd799439823',
      figmaUrl: 'https://www.figma.com/design/abcFile1234/Flow',
      screenshots: [],
    }
    const oversizedAppeal = {
      _id: '507f1f77bcf86cd799439824',
      status: 'pending',
      legacyPad: 'A'.repeat(MAX_BSON_SUBMISSION_BYTES + 1024),
      save: async () => {},
    }
    Submission.findById = () => makeQuery(sub)
    Submission.find = () => makeQuery([])
    Assignment.findById = () => makeQuery({ _id: sub.assignmentId, createdBy: 'fac-1' })
    Evaluation.findOne = () => makeQuery({ _id: '507f1f77bcf86cd799439825', status: 'approved' })
    ReevaluationRequest.findOne = () => makeQuery(oversizedAppeal)

    const zip = buildZip([
      { name: 'evidence.json', data: JSON.stringify(makePluginManifest({ fileKey: 'abcFile1234' })) },
      { name: 'images/frame-1.png', data: TINY_PNG },
    ])
    try {
      const res = mockRes()
      await submissionController.uploadAlternativeEvidence(
        {
          params: { id: sub._id },
          user: { userId: 'fac-1', role: 'facilitator' },
          body: { fileName: 'appeal.zip', base64Data: zip.toString('base64') },
        },
        res
      )
      assert.equal(res.statusCode, 413, 'oversized appealEvidence must be rejected with 413 BSON guard')
    } finally {
      db.isDatabaseConnected = origIsDb
      Submission.findById = origSubFind
      Submission.find = origSubFindList
      Assignment.findById = origAssignFind
      Evaluation.findOne = origEvalFindOne
      ReevaluationRequest.findOne = origReevalFindOne
    }

    const reevalUi = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/src/pages/facilitator/FacilitatorReEvaluation.jsx'),
      'utf8'
    )
    assert.ok(reevalUi.includes('applyAiAdvisory: true'), 'Apply AI Suggestions must send applyAiAdvisory: true')
    assert.ok(reevalUi.includes('aiAdvisoryRevision: appliedAiAdvisoryRevision'), 'Apply AI Suggestions must send aiAdvisoryRevision')
  })
})
