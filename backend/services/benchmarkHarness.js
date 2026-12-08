const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { prepareEvaluationDraft } = require('./evaluationPreparer')
const { computeEvidenceRevision } = require('./evidenceRevisionService')
const geminiEvaluator = require('./geminiEvaluator')

const PROMPT_VERSION = 'phase3d-calibrated-v1'
const EVIDENCE_SCHEMA_VERSION = 'phase3d-v1'
const RUBRIC_SCORING_POLICY = 'integer-default-configurable-half-decimal'

const BENCHMARKS_DIR = path.join(__dirname, '..', 'benchmarks')
const DEFAULT_BASELINE_PATH = path.join(BENCHMARKS_DIR, 'baseline-v1.json')
const DEFAULT_MANIFEST_PATH = path.join(BENCHMARKS_DIR, 'manifest.json')
const DEFAULT_FIXTURES_PATH = path.join(BENCHMARKS_DIR, 'fixtures', 'sample-fixtures.json')
const SERVICES_DIR = __dirname

function readJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw)
}

function computeEvaluatorFingerprints(overrides = {}) {
  const geminiSource = fs.readFileSync(path.join(SERVICES_DIR, 'geminiEvaluator.js'), 'utf8')
  const preparerSource = fs.readFileSync(path.join(SERVICES_DIR, 'evaluationPreparer.js'), 'utf8')
  const scorerSource = fs.readFileSync(path.join(SERVICES_DIR, 'rubricScorer.js'), 'utf8')

  const promptContentHash = crypto
    .createHash('sha256')
    .update(geminiSource)
    .digest('hex')
    .slice(0, 16)

  const evaluatorFingerprint = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        promptVersion: overrides.promptVersion || PROMPT_VERSION,
        model: overrides.model || geminiEvaluator.DEFAULT_MODEL,
        fallbackModel: overrides.fallbackModel || geminiEvaluator.DEFAULT_FALLBACK_MODEL,
        rubricScoringPolicy: RUBRIC_SCORING_POLICY,
        evidenceSchemaVersion: EVIDENCE_SCHEMA_VERSION,
        promptContentHash,
        preparerHash: crypto.createHash('sha256').update(preparerSource).digest('hex').slice(0, 16),
        scorerHash: crypto.createHash('sha256').update(scorerSource).digest('hex').slice(0, 16),
      })
    )
    .digest('hex')
    .slice(0, 16)

  return { promptContentHash, evaluatorFingerprint }
}

function loadBaselineConfig(filePath = DEFAULT_BASELINE_PATH) {
  return readJsonFile(filePath)
}

function loadBenchmarkManifest(filePath = DEFAULT_MANIFEST_PATH) {
  return readJsonFile(filePath)
}

function loadBenchmarkFixtures(filePath = DEFAULT_FIXTURES_PATH) {
  return readJsonFile(filePath)
}

function reconcileBenchmarkCatalog(manifest, fixtures) {
  const manifestSamples = Array.isArray(manifest?.samples) ? manifest.samples : []
  const fixtureList = Array.isArray(fixtures) ? fixtures : []

  const seenFixtureIds = new Set()
  const duplicateFixtureIds = []
  const fixtureById = new Map()
  for (const f of fixtureList) {
    if (!f?.id) continue
    if (seenFixtureIds.has(f.id)) duplicateFixtureIds.push(f.id)
    seenFixtureIds.add(f.id)
    fixtureById.set(f.id, f)
  }

  const manifestIds = new Set()
  const availableManifestIds = []
  const missingManifestIds = []
  const staleManifestAvailableIds = []

  for (const s of manifestSamples) {
    manifestIds.add(s.id)
    if (fixtureById.has(s.id)) {
      availableManifestIds.push(s.id)
    } else {
      missingManifestIds.push(s.id)
      if (s.status === 'available') staleManifestAvailableIds.push(s.id)
    }
  }

  const supplementaryFixtureIds = fixtureList.filter((f) => f?.id && !manifestIds.has(f.id)).map((f) => f.id)

  return {
    manifestTotalPlanned: manifestSamples.length,
    actualAvailableInManifestCount: availableManifestIds.length,
    availableManifestIds,
    missingManifestIds,
    staleManifestAvailableIds,
    supplementaryFixtureIds,
    duplicateFixtureIds,
    totalExecutableFixtures: fixtureList.length,
  }
}

function createOfflineMockGeminiService() {
  return {
    DEFAULT_MODEL: 'offline-deterministic-stub',
    evaluateWithGemini: async ({ criteria = [] } = {}) => ({
      ok: true,
      model: 'offline-deterministic-stub',
      data: {
        criteriaEvaluations: criteria.map((c, idx) => ({
          criterionIndex: idx,
          criterionName: c.name || `Criterion ${idx + 1}`,
          ratio: 0,
          status: 'INSUFFICIENT_EVIDENCE',
          assessable: false,
          confidence: 'ABSTAIN',
          notes: 'Offline benchmark mode without live Gemini.',
          evidenceRefs: [],
          observations: [],
          missing: [],
          suggestions: [],
        })),
        strengths: [],
        missingRequirements: [],
        improvements: [],
      },
    }),
  }
}

async function runBenchmarkFixture(fixture, options = {}) {
  if (!fixture || typeof fixture !== 'object') {
    throw new Error('Benchmark fixture object is required')
  }

  const liveGemini = options.liveGemini === true
  if (liveGemini && !options.geminiService) {
    throw new Error('Live Gemini runner requires an explicit provider service or --live CLI authorization.')
  }

  const submission = fixture.submission || {}
  const assignment = fixture.assignment || {}
  const rubric = fixture.rubric || {}
  const criteria = Array.isArray(rubric.criteria) ? rubric.criteria : []
  const assignmentTotalMarks = criteria.reduce((sum, c) => sum + (Number(c.maxMarks) || 0), 0) || 10

  const evidenceRevision = computeEvidenceRevision(submission)
  const useHeuristic = !options.geminiService && !liveGemini

  const startMs = Date.now()
  const draft = await prepareEvaluationDraft({
    criteria,
    submission,
    assignmentTotalMarks,
    assignmentTitle: assignment.title || '',
    assignmentDescription: assignment.description || '',
    assignmentRequirements: Array.isArray(assignment.requiredScreens) ? assignment.requiredScreens : [],
    inspectionResult: fixture.figmaInspection || null,
    geminiService: options.geminiService || (useHeuristic ? createOfflineMockGeminiService() : null),
    allowFallback: useHeuristic,
    mode: useHeuristic ? 'heuristic' : null,
    scoringPrecision: rubric.scoringPrecision || 'integer',
  })
  const latencyMs = Date.now() - startMs

  const providerFailed = Boolean(draft?.error)
  return {
    fixtureId: fixture.id,
    category: fixture.category,
    split: fixture.split || 'dev',
    unitId: fixture.unitId || null,
    labelled: Boolean(fixture.labelled),
    groundTruthMarks: fixture.groundTruthMarks ?? null,
    promptVersion: PROMPT_VERSION,
    offlineOnly: !liveGemini,
    providerFailed,
    error: draft?.error || null,
    latencyMs,
    modelUsed: draft?.model || null,
    evidenceRevision,
    inspectionState: draft.aiFeedback?.inspectionState || null,
    scoringMode: draft.scoringMode || null,
    suggestedTotalMarks: providerFailed ? null : draft.aiSuggestedMarks ?? null,
    criteriaResults: Array.isArray(draft?.criteriaResults) ? draft.criteriaResults : [],
    relevanceStatus: draft.aiFeedback?.relevanceAssessment?.relevanceStatus || null,
    completionStatus: draft.aiFeedback?.completionStatus || null,
    qualityStatus: draft.aiFeedback?.qualityStatus || null,
    coverageTelemetry: fixture.figmaInspection?.evidence?.summary?.coverageTelemetry || null,
  }
}

async function runBenchmarkSuite(options = {}) {
  const baseline = loadBaselineConfig(options.baselinePath)
  const manifest = loadBenchmarkManifest(options.manifestPath)
  const fixtures = Array.isArray(options.fixtures) ? options.fixtures : loadBenchmarkFixtures(options.fixturesPath)
  const reconciliation = reconcileBenchmarkCatalog(manifest, fixtures)
  const { promptContentHash, evaluatorFingerprint } = computeEvaluatorFingerprints(options)

  const liveGemini = options.liveGemini === true
  const maxProviderRequests = Number(options.maxProviderRequests || 0)
  const repeatRuns = Math.max(1, Number(options.repeatRuns || 1))
  const idFilter = Array.isArray(options.fixtureIds) && options.fixtureIds.length > 0 ? new Set(options.fixtureIds) : null

  if (liveGemini && (!Number.isFinite(maxProviderRequests) || maxProviderRequests <= 0)) {
    throw new Error('Controlled live benchmark execution requires a positive maxProviderRequests budget.')
  }

  let requestsMade = 0
  let budgetStopped = false
  const results = []
  const runGroups = {}

  for (let runIdx = 0; runIdx < repeatRuns; runIdx += 1) {
    for (const fixture of fixtures) {
      if (idFilter && !idFilter.has(fixture.id)) continue
      if (options.split && fixture.split !== options.split) continue
      if (options.category && fixture.category !== options.category) continue

      if (liveGemini && requestsMade >= maxProviderRequests) {
        budgetStopped = true
        break
      }

      if (liveGemini) requestsMade += 1
      const result = await runBenchmarkFixture(fixture, {
        liveGemini,
        geminiService: options.geminiService || null,
      })
      result.runIndex = runIdx + 1
      results.push(result)
      if (!runGroups[fixture.id]) runGroups[fixture.id] = []
      runGroups[fixture.id].push(result)
    }
    if (budgetStopped) break
  }

  const humanLabelledCount = fixtures.filter((f) => f.labelled === true && f.groundTruthMarks !== null).length

  return {
    baselineId: baseline.baselineId,
    promptVersion: PROMPT_VERSION,
    promptContentHash,
    modelConfig: geminiEvaluator.DEFAULT_MODEL,
    fallbackModelConfig: geminiEvaluator.DEFAULT_FALLBACK_MODEL,
    rubricScoringPolicy: RUBRIC_SCORING_POLICY,
    evidenceSchemaVersion: EVIDENCE_SCHEMA_VERSION,
    evaluatorFingerprint,
    offlineOnly: !liveGemini,
    requestsMade,
    budgetStopped,
    repeatRuns,
    reconciliation,
    manifestTotalPlanned: reconciliation.manifestTotalPlanned,
    manifestAvailableCount: reconciliation.actualAvailableInManifestCount,
    supplementaryFixturesCount: reconciliation.supplementaryFixtureIds.length,
    humanLabelledCount,
    executedCount: results.length,
    runGroups,
    results,
  }
}

module.exports = {
  EVIDENCE_SCHEMA_VERSION,
  EVALUATOR_FINGERPRINT: computeEvaluatorFingerprints().evaluatorFingerprint,
  PROMPT_VERSION,
  RUBRIC_SCORING_POLICY,
  computeEvaluatorFingerprints,
  loadBaselineConfig,
  loadBenchmarkManifest,
  loadBenchmarkFixtures,
  reconcileBenchmarkCatalog,
  runBenchmarkFixture,
  runBenchmarkSuite,
}
