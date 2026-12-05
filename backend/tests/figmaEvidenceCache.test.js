const test = require('node:test')
const assert = require('node:assert/strict')

const figmaInspector = require('../services/figmaInspector')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')

function makeFigmaApiResponse({ name = 'Design File', version = '100', editorType = 'figma', withFrames = true } = {}) {
  const document = {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '0:1',
        name: 'Page 1',
        type: 'CANVAS',
        children: withFrames
          ? [
              {
                id: '1:1',
                name: 'Checkout Screen 1',
                type: 'FRAME',
                layoutMode: 'VERTICAL',
                absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 844 },
                children: [{ id: '1:2', name: 'Heading', type: 'TEXT', characters: 'Checkout Flow' }],
              },
            ]
          : [
              {
                id: '2:1',
                name: 'Persona',
                type: 'STICKY',
                characters: '',
              },
            ],
      },
    ],
  }

  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({
      name,
      lastModified: '2026-12-04T12:00:00Z',
      version,
      editorType,
      document,
    }),
  }
}

test('Figma evidence cache: hit, miss, node scope, and access isolation across students', async () => {
  figmaEvidenceCache.clearMemoryCaches()
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls += 1
    return makeFigmaApiResponse({ name: 'Checkout Screens', version: 'v1' })
  }

  const url = 'https://www.figma.com/design/cacheKeyTest123/Checkout?node-id=0-1'

  // 1. First call -> live API fetch
  const first = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-alpha',
    submissionId: 'sub-1',
    fetchImpl,
  })
  assert.equal(first.ok, true)
  assert.equal(first.cacheHit, false)
  assert.equal(first.evidenceSource, 'live_api')
  assert.equal(fetchCalls, 1)

  // 2. Second call for SAME student, fileKey, nodeScope -> cache hit (0 extra fetches)
  const second = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-alpha',
    submissionId: 'sub-2',
    fetchImpl,
  })
  assert.equal(second.ok, true)
  assert.equal(second.cacheHit, true)
  assert.equal(second.evidenceSource, 'cache')
  assert.equal(fetchCalls, 1)

  // 3. Different node scope -> cache miss
  const diffNode = await figmaInspector.inspectFigmaDesign('https://www.figma.com/design/cacheKeyTest123/Checkout?node-id=10-20', {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-alpha',
    fetchImpl,
  })
  assert.equal(diffNode.cacheHit, false)
  assert.equal(fetchCalls, 2)

  // 4. Different student -> strict access isolation (never reuses student-alpha's cache)
  const otherStudent = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-beta',
    fetchImpl,
  })
  assert.equal(otherStudent.cacheHit, false)
  assert.equal(fetchCalls, 3)
})

test('Figma evidence cache: version changes and stale/older-than-submission entries are never silently reused', async () => {
  figmaEvidenceCache.clearMemoryCaches()
  let versionCounter = 1
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls += 1
    return makeFigmaApiResponse({ version: `v${versionCounter++}` })
  }

  const url = 'https://www.figma.com/design/verTest456/App'
  const first = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-ver',
    cacheTtlMs: 60000,
    fetchImpl,
  })
  assert.equal(first.metadata.version, 'v1')
  assert.equal(fetchCalls, 1)

  // Version mismatch -> cache miss
  const versionChanged = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-ver',
    expectedVersion: 'v2',
    cacheTtlMs: 60000,
    fetchImpl,
  })
  assert.equal(versionChanged.cacheHit, false)
  assert.equal(versionChanged.metadata.version, 'v2')
  assert.equal(fetchCalls, 2)

  // Stale because submissionSubmittedAt is AFTER cached inspectedAt
  const futureSubmittedAt = new Date(Date.now() + 60000).toISOString()
  const staleCheck = await figmaEvidenceCache.lookupCachedEvidence({
    fileKey: 'verTest456',
    nodeId: '0:1',
    studentId: 'student-ver',
    submissionSubmittedAt: futureSubmittedAt,
    ttlMs: 60000,
  })
  assert.equal(staleCheck.hit, false)
  assert.equal(staleCheck.stale, true)
  assert.equal(staleCheck.reason, 'older_than_submission')

  // Stale because TTL expired
  const expiredCheck = await figmaEvidenceCache.lookupCachedEvidence({
    fileKey: 'verTest456',
    nodeId: '0:1',
    studentId: 'student-ver',
    ttlMs: 1000,
    now: Date.now() + 5000,
  })
  assert.equal(expiredCheck.hit, false)
  assert.equal(expiredCheck.stale, true)
  assert.equal(expiredCheck.reason, 'expired')
})

test('Figma inspector deduplicates concurrent requests for the same artifact', async () => {
  figmaEvidenceCache.clearMemoryCaches()
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls += 1
    await new Promise((r) => setTimeout(r, 30))
    return makeFigmaApiResponse({ name: 'Concurrent Board', version: 'v9' })
  }

  const url = 'https://www.figma.com/design/concurrentKey789/Flow'
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      figmaInspector.inspectFigmaDesign(url, {
        useCache: true,
        accessToken: 'test-token',
        studentId: 'student-conc',
        fetchImpl,
      }),
    ),
  )

  assert.equal(fetchCalls, 1)
  for (const res of results) {
    assert.equal(res.ok, true)
    assert.equal(res.metadata.version, 'v9')
  }
})

test('HTTP 429 records Retry-After cooldown and blocks repeated Retry AI calls from hitting Figma API', async () => {
  figmaEvidenceCache.clearMemoryCaches()
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls += 1
    return {
      ok: false,
      status: 429,
      headers: {
        get: (h) => (String(h).toLowerCase() === 'retry-after' ? '398236' : null),
      },
    }
  }

  const url = 'https://www.figma.com/board/rateLimitKey999/Board'

  // 1st call hits API and receives 429 -> persists cooldown
  const first = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-rl',
    fetchImpl,
  })
  assert.equal(first.ok, false)
  assert.equal(first.statusCode, 429)
  assert.equal(first.retryAfter, 398236)
  assert.equal(fetchCalls, 1)

  // Repeated Retry AI calls during cooldown -> blocked locally, ZERO Figma API calls
  const retry1 = await figmaInspector.inspectFigmaDesign(url, {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-rl',
    fetchImpl,
  })
  const retry2 = await figmaInspector.inspectFigmaDesign('https://www.figma.com/design/otherFile111/Test', {
    useCache: true,
    accessToken: 'test-token',
    studentId: 'student-other',
    fetchImpl,
  })
  assert.equal(retry1.ok, false)
  assert.equal(retry1.statusCode, 429)
  assert.equal(retry1.cooldownActive, true)
  assert.equal(retry2.ok, false)
  assert.equal(retry2.cooldownActive, true)
  assert.equal(fetchCalls, 1)

  await figmaEvidenceCache.clearRateLimitCooldown()
})

test('Same cached Figma evidence scores independently against different rubrics (cache evidence, not marks)', async () => {
  const cachedFigjamInspection = {
    ok: true,
    cacheHit: true,
    evidenceSource: 'cache',
    inspectionState: figmaInspector.ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
    metadata: {
      fileKey: 'oeA9EbsbPhRPLsV6fiXrqX',
      artifactKind: 'figjam',
      documentName: 'Untitled',
      version: '2429099818002546690',
    },
    evidence: {
      summary: {
        isEmptyArtifact: false,
        isTemplateBoilerplate: true,
        stickyNotesCount: 18,
        nonEmptyStickyCount: 0,
        totalFramesCount: 0,
        meaningfulFramesCount: 0,
        autoLayoutFrameCount: 0,
        prototypeConnectionCount: 0,
        textSamples: ['Archetype', 'Bio', 'Lorem ipsum'],
      },
      nodes: [],
    },
    inspectedAt: new Date().toISOString(),
  }

  const mockGemini = {
    DEFAULT_MODEL: 'gemini-2.5-flash',
    evaluateWithGemini: async () => ({
      ok: true,
      model: 'gemini-2.5-flash',
      data: {
        criteriaEvaluations: [
          { criterionName: 'Written User Research Notes', ratio: 0.8, status: 'PASS', notes: 'Good written notes', evidenceRefs: ['E1'] },
        ],
        strengths: ['Clear research synthesis'],
        missingRequirements: [],
        improvements: [],
      },
    }),
  }

  // Same cached artifact + written researchNotes scored against Written Research rubric -> positive marks
  const researchDraft = await prepareEvaluationDraft({
    criteria: [
      { _id: 'r-doc', name: 'Written User Research Notes', description: 'Quality of written user research notes', maxMarks: 10, weightage: 100 },
    ],
    submission: {
      figmaUrl: 'https://www.figma.com/board/oeA9EbsbPhRPLsV6fiXrqX/Untitled',
      researchNotes: 'Conducted 5 user interviews about checkout friction and mapped 3 key pain points.',
    },
    assignmentTotalMarks: 10,
    assignmentTitle: 'User Research Synthesis',
    inspectionResult: cachedFigjamInspection,
    geminiService: mockGemini,
  })
  assert.equal(researchDraft.aiSuggestedMarks, 8)
  assert.equal(researchDraft.inspectionMetadata.cacheHit, true)

  // Same cached artifact scored against Visual UI / Auto-Layout rubric -> 0 marks
  const visualDraft = await prepareEvaluationDraft({
    criteria: [
      { _id: 'r-ui', name: 'Visual Rigor & Auto-Layout Discipline', description: 'Auto-layout frames and interactive prototypes', maxMarks: 10, weightage: 100 },
    ],
    submission: {
      figmaUrl: 'https://www.figma.com/board/oeA9EbsbPhRPLsV6fiXrqX/Untitled',
    },
    assignmentTotalMarks: 10,
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentRequirements: ['At least 4 Auto-Layout UI screens', 'Interactive prototype connections'],
    inspectionResult: cachedFigjamInspection,
    geminiService: mockGemini,
  })
  assert.equal(visualDraft.aiSuggestedMarks, 0)
  assert.equal(visualDraft.aiFeedback.relevanceAssessment.relevanceStatus, 'UNRELATED')
})
