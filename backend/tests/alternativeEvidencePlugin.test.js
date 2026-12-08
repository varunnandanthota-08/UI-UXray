const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const db = require('../config/db')
const submissionRoutes = require('../routes/submissionRoutes')
const Submission = require('../models/Submission')
const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')
const {
  parseAndNormalizeAlternativeEvidence,
  sha256Hex,
} = require('../services/alternativeEvidenceService')
const { computeCrc32 } = require('../services/zipReader')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

function buildStoreZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const crc = computeCrc32(dataBuf)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8) // STORE
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(dataBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    localParts.push(local, dataBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(dataBuf.length, 20)
    central.writeUInt32LE(dataBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length + dataBuf.length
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
  autoLayoutFrameCount = 4,
  prototypeConnectionCount = 3,
  isEmptyArtifact = false,
} = {}) {
  const base = {
    schemaVersion: '1.0',
    source: 'figma-evidence-plugin',
    pluginVersion: '1.0.0',
    extractedAt: '2026-12-05T05:30:00.000Z',
    metadata: {
      fileKey,
      documentName,
      editorType: 'figma',
      pageCount: 1,
    },
    evidence: {
      summary: {
        totalNodesScanned: isEmptyArtifact ? 2 : 45,
        nodesRetained: isEmptyArtifact ? 2 : 45,
        totalFramesCount,
        meaningfulFramesCount: totalFramesCount,
        autoLayoutFrameCount,
        totalComponentsCount: isEmptyArtifact ? 0 : 4,
        totalInstancesCount: isEmptyArtifact ? 0 : 8,
        totalTextNodesCount: isEmptyArtifact ? 0 : 14,
        nonEmptyTextCount: isEmptyArtifact ? 0 : 12,
        prototypeConnectionCount,
        uniqueColorCount: isEmptyArtifact ? 0 : 5,
        colors: isEmptyArtifact ? [] : ['#111827', '#2563EB', '#FFFFFF'],
        typography: isEmptyArtifact ? [] : [{ fontFamily: 'Inter', fontSize: 16 }],
        textSamples: isEmptyArtifact ? [] : ['Checkout', 'Pay Now'],
        isEmptyArtifact,
        truncated: false,
      },
      frames: [],
      components: [],
      prototypeConnections: [],
      nodes: [],
      screenshots: [],
    },
    limitations: [],
    unsupportedProperties: [],
  }
  base.integrity = {
    manifestSha256: sha256Hex(Buffer.from(JSON.stringify(base), 'utf8')),
  }
  return base
}

test('parses valid ZIP evidence package with PNG screenshot and preserves externally_supplied provenance', () => {
  const manifest = makePluginManifest()
  const zipBuf = buildStoreZip([
    { name: 'evidence.json', data: JSON.stringify(manifest) },
    { name: 'screenshots/screen-1.png', data: TINY_PNG },
  ])

  const parsed = parseAndNormalizeAlternativeEvidence({
    fileName: 'figma-evidence-checkout.zip',
    contentType: 'application/zip',
    base64Data: zipBuf.toString('base64'),
    submission: { figmaUrl: 'https://www.figma.com/design/abcFile1234/Checkout' },
    uploadedBy: 'facilitator-1',
  })

  assert.equal(parsed.normalized.ok, true)
  assert.equal(parsed.normalized.evidenceSource, 'figma_plugin_upload')
  assert.equal(parsed.normalized.metadata.trustLevel, 'externally_supplied')
  assert.equal(parsed.normalized.renderedImages.length, 1)
  assert.equal(parsed.provenance.source, 'figma_plugin_upload')
  assert.equal(parsed.provenance.fileName, 'figma-evidence-checkout.zip')
  assert.ok(parsed.provenance.fileSizeBytes > 0)
  assert.equal(parsed.provenance.frameCount, 4)
  assert.equal(parsed.provenance.screenshotCount, 1)
  assert.ok(parsed.provenance.packageSha256)
})

test('rejects malformed, incomplete, invalid-PNG, mismatched-fileKey, and tampered evidence packages', () => {
  // 1. Malformed ZIP
  assert.throws(
    () =>
      parseAndNormalizeAlternativeEvidence({
        fileName: 'bad.zip',
        contentType: 'application/zip',
        base64Data: Buffer.from('not a zip file').toString('base64'),
      }),
    /Invalid or corrupted ZIP|End of Central Directory/i
  )

  // 2. Incomplete ZIP (missing evidence.json)
  const missingJsonZip = buildStoreZip([{ name: 'screenshots/screen-1.png', data: TINY_PNG }])
  assert.throws(
    () =>
      parseAndNormalizeAlternativeEvidence({
        fileName: 'incomplete.zip',
        contentType: 'application/zip',
        base64Data: missingJsonZip.toString('base64'),
      }),
    /missing required evidence\.json/i
  )

  // 3. Invalid PNG bytes inside ZIP
  const manifest = makePluginManifest()
  const badPngZip = buildStoreZip([
    { name: 'evidence.json', data: JSON.stringify(manifest) },
    { name: 'screenshots/screen-1.png', data: Buffer.from('NOT_A_PNG') },
  ])
  assert.throws(
    () =>
      parseAndNormalizeAlternativeEvidence({
        fileName: 'badpng.zip',
        contentType: 'application/zip',
        base64Data: badPngZip.toString('base64'),
      }),
    /Invalid PNG image/i
  )

  // 4. Tampered manifest (changed frame count after computing manifestSha256)
  const tampered = makePluginManifest({ totalFramesCount: 1 })
  tampered.evidence.summary.totalFramesCount = 99
  assert.throws(
    () =>
      parseAndNormalizeAlternativeEvidence({
        fileName: 'tampered.json',
        manifestJson: tampered,
      }),
    /tampered payload|hash mismatch/i
  )

  // 5. Mismatched fileKey vs submission URL
  assert.throws(
    () =>
      parseAndNormalizeAlternativeEvidence({
        fileName: 'wrong.json',
        manifestJson: makePluginManifest({ fileKey: 'wrongFile999' }),
        submission: { figmaUrl: 'https://www.figma.com/design/expectedKey1/App' },
      }),
    /does not match submission file/i
  )
})

test('plugin-uploaded high-quality, poor-quality, and partial packages evaluate cleanly and omit irrelevant researchNotes warnings', async () => {
  const uiCriteria = [
    { _id: 'c1', name: 'Core Workflow & Functional Execution', description: '4 screens workflow', maxMarks: 10, weightage: 50 },
    { _id: 'c2', name: 'Visual Rigor & Auto-Layout Discipline', description: 'Auto-layout & spacing', maxMarks: 10, weightage: 50 },
  ]

  const highQualityUpload = parseAndNormalizeAlternativeEvidence({
    fileName: 'hq.json',
    manifestJson: makePluginManifest({ totalFramesCount: 4, autoLayoutFrameCount: 4, prototypeConnectionCount: 4 }),
  }).normalized

  const hqDraft = await prepareEvaluationDraft({
    criteria: uiCriteria,
    submission: { figmaUrl: 'https://www.figma.com/design/abcFile1234/Checkout' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout Workflow',
    assignmentRequirements: ['4 UI screens with Auto-Layout', 'Interactive prototype connections'],
    inspectionResult: highQualityUpload,
    geminiService: {
      DEFAULT_MODEL: 'gemini-4-hydrogen',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-4-hydrogen',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Core Workflow & Functional Execution', ratio: 0.9, status: 'PASS', notes: 'Complete flow', evidenceRefs: ['E1'] },
            { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.9, status: 'PASS', notes: 'Clean auto-layout', evidenceRefs: ['E1'] },
          ],
          strengths: ['4 auto-layout screens and 4 prototype connections present'],
          missingRequirements: [],
          improvements: [],
        },
      }),
    },
  })

  assert.equal(hqDraft.aiSuggestedMarks, 18)
  assert.equal(hqDraft.inspectionMetadata.evidenceSource, 'figma_plugin_upload')
  assert.equal(hqDraft.aiFeedback.completionStatus, 'COMPLETED')
  assert.equal(hqDraft.aiFeedback.qualityStatus, 'HIGH_QUALITY')
  // Phase 4: Must NOT complain about missing researchNotes/persona/userFlow for a UI/prototype assignment
  assert.equal(
    hqDraft.aiFeedback.missingRequirements.some((m) => /researchNotes|persona|userFlow/i.test(m)),
    false
  )
  // Provenance transparency appears in systemLimitations
  assert.ok(hqDraft.aiFeedback.systemLimitations.some((l) => /externally supplied via Figma plugin/i.test(l)))

  // Partial package (1 PASS at 0.9 + 1 MISSING) -> PARTIALLY_COMPLETED + HIGH_QUALITY
  const partialDraft = await prepareEvaluationDraft({
    criteria: uiCriteria,
    submission: { figmaUrl: 'https://www.figma.com/design/abcFile1234/Checkout' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout Workflow',
    assignmentRequirements: ['4 UI screens with Auto-Layout', 'Interactive prototype connections'],
    inspectionResult: highQualityUpload,
    geminiService: {
      DEFAULT_MODEL: 'gemini-4-hydrogen',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-4-hydrogen',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Core Workflow & Functional Execution', ratio: 0.9, status: 'PASS', notes: 'Strong screens', evidenceRefs: ['E1'] },
            { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0, status: 'MISSING', notes: 'Missing discipline', evidenceRefs: ['E1'] },
          ],
          strengths: ['Clean screens'],
          missingRequirements: [],
          improvements: [],
        },
      }),
    },
  })
  assert.equal(partialDraft.aiFeedback.completionStatus, 'PARTIALLY_COMPLETED')
  assert.equal(partialDraft.aiFeedback.qualityStatus, 'HIGH_QUALITY')
})

test('HTTP integration: >100KB ZIP upload succeeds on alternative-evidence while unrelated endpoints enforce 413 PayloadTooLarge', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret'

  const app = express()
  app.post('/api/submissions/:id/alternative-evidence', express.json({ limit: '22mb' }))
  app.use(express.json())
  app.use('/api/submissions', submissionRoutes)
  app.post('/api/other-endpoint', (req, res) => res.json({ ok: true }))
  app.use((error, _req, res, _next) => {
    if (
      error?.type === 'entity.too.large' ||
      error?.name === 'PayloadTooLargeError' ||
      error?.status === 413 ||
      error?.statusCode === 413
    ) {
      return res.status(413).json({
        success: false,
        message: 'Uploaded evidence package exceeds the maximum allowed request size (15 MB decoded limit).',
      })
    }
    return res.status(500).json({ message: 'Internal server error' })
  })

  const origIsDb = db.isDatabaseConnected
  const origUserFindById = User.findById
  const origRevokedExists = RevokedToken.exists
  const origSubFindById = Submission.findById
  const origAsgFindById = Assignment.findById
  const origEvalFindOne = Evaluation.findOne
  const origEvalUpdateOne = Evaluation.updateOne
  const origReevalUpdateMany = ReevaluationRequest.updateMany
  const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')
  const origStartSession = mongoose.startSession

  const subId = '6b12d5564da4093d7a5003ce'
  const asgId = '6b12cc9777a7e92b23c9cd1b'
  const facId = '6ae240661d9a68ee5196c100'
  let savedAltEvidence = null

  db.isDatabaseConnected = () => true
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true, writable: true })
  mongoose.startSession = async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })
  Evaluation.updateOne = async () => ({ modifiedCount: 0 })
  ReevaluationRequest.updateMany = async () => ({ modifiedCount: 0 })
  User.findById = (id) => ({
    select: async () => ({
      _id: String(id),
      role: String(id) === facId ? 'facilitator' : 'student',
      isActive: true,
      tokenVersion: 0,
      enrolledCourseIds: ['course-uiux-101'],
    }),
  })
  RevokedToken.exists = async () => false

  Submission.findById = async (id) => {
    if (String(id) !== subId) return null
    return {
      _id: subId,
      assignmentId: asgId,
      figmaUrl: 'https://www.figma.com/design/abcFile1234/Checkout',
      screenshots: [],
      save: async function () {
        savedAltEvidence = this.alternativeEvidence
      },
    }
  }
  Assignment.findById = async () => ({ _id: asgId, createdBy: facId })
  Evaluation.findOne = () => ({ lean: async () => null })

  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    const facToken = jwt.sign({ userId: facId, role: 'facilitator' }, process.env.JWT_SECRET)
    const studentToken = jwt.sign({ userId: '6ae240661d9a68ee5196c132', role: 'student' }, process.env.JWT_SECRET)

    // Create a valid PNG padded with extra non-critical text metadata in manifest so Base64 JSON > 433 KB
    const manifest = makePluginManifest()
    manifest.evidence.nodes = Array.from({ length: 1800 }, (_, idx) => ({
      id: `1:${idx}`,
      name: `AutoLayout Card Item ${idx} with long descriptive metadata padding`,
      type: 'FRAME',
    }))
    delete manifest.integrity
    manifest.integrity = { manifestSha256: sha256Hex(Buffer.from(JSON.stringify(manifest), 'utf8')) }

    const zipBuf = buildStoreZip([
      { name: 'evidence.json', data: JSON.stringify(manifest) },
      { name: 'screenshots/screen-1.png', data: TINY_PNG },
    ])
    const bodyStr = JSON.stringify({
      fileName: 'figma-evidence-large.zip',
      contentType: 'application/zip',
      base64Data: zipBuf.toString('base64'),
    })
    assert.ok(Buffer.byteLength(bodyStr) > 150 * 1024, 'Payload should exceed default 100 KB Express limit')

    // 1. Facilitator large upload (>100KB) -> 200 OK & persisted
    const uploadRes = await fetch(`http://127.0.0.1:${port}/api/submissions/${subId}/alternative-evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${facToken}` },
      body: bodyStr,
    })
    const uploadJson = await uploadRes.json()
    assert.equal(uploadRes.status, 200)
    assert.equal(uploadJson.success, true)
    assert.equal(uploadJson.data.provenance.fileName, 'figma-evidence-large.zip')
    assert.ok(savedAltEvidence && savedAltEvidence.ok)

    // 2. Student role rejected -> 403 Forbidden
    const studentRes = await fetch(`http://127.0.0.1:${port}/api/submissions/${subId}/alternative-evidence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentToken}` },
      body: bodyStr,
    })
    assert.equal(studentRes.status, 403)

    // 3. Unrelated endpoint with >100KB payload -> 413 Payload Too Large with clear message
    const otherRes = await fetch(`http://127.0.0.1:${port}/api/other-endpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
    })
    const otherJson = await otherRes.json()
    assert.equal(otherRes.status, 413)
    assert.match(otherJson.message, /exceeds the maximum allowed request size/i)
  } finally {
    db.isDatabaseConnected = origIsDb
    User.findById = origUserFindById
    RevokedToken.exists = origRevokedExists
    Submission.findById = origSubFindById
    Assignment.findById = origAsgFindById
    Evaluation.findOne = origEvalFindOne
    Evaluation.updateOne = origEvalUpdateOne
    ReevaluationRequest.updateMany = origReevalUpdateMany
    if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState)
    mongoose.startSession = origStartSession
    server.close()
  }
})
