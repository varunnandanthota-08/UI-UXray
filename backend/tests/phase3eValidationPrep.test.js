const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const {
  computeEvaluatorFingerprints,
  reconcileBenchmarkCatalog,
  runBenchmarkSuite,
} = require('../services/benchmarkHarness')
const {
  computeClassificationMetrics,
  computeConsistencyMetrics,
  computeGroundingMetrics,
  computeNumericalMetrics,
  generateBenchmarkReport,
} = require('../services/benchmarkMetrics')
const {
  computeInterReviewerAgreement,
  sanitizeSubmissionForBenchmark,
  validateHumanAnnotation,
} = require('../services/humanAnnotationService')
const { validateCriterionEvidenceGrounding } = require('../services/evaluationPreparer')
const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')

describe('Phase 3E — Independent Accuracy Validation Preparation Suite', () => {
  it('1. reconciles manifest vs fixtures dynamically, detecting missing, stale, supplementary, and duplicate IDs', () => {
    const manifest = {
      samples: [
        { id: 'a1', status: 'available' },
        { id: 'a2', status: 'available' }, // stale: fixture missing
        { id: 'a3', status: 'planned' },
      ],
    }
    const fixtures = [
      { id: 'a1' },
      { id: 'a1' }, // duplicate
      { id: 'extra-1' }, // supplementary
    ]
    const rec = reconcileBenchmarkCatalog(manifest, fixtures)
    assert.equal(rec.actualAvailableInManifestCount, 1)
    assert.deepEqual(rec.availableManifestIds, ['a1'])
    assert.deepEqual(rec.staleManifestAvailableIds, ['a2'])
    assert.deepEqual(rec.missingManifestIds, ['a2', 'a3'])
    assert.deepEqual(rec.supplementaryFixtureIds, ['extra-1'])
    assert.deepEqual(rec.duplicateFixtureIds, ['a1'])
  })

  it('2. validates human annotations (blind rule, null vs 0, precision, total sum) and dual-reviewer agreement', () => {
    const rubric = {
      scoringPrecision: 'half',
      criteria: [
        { criterionId: 'c1', name: 'Workflow', maxMarks: 5 },
        { criterionId: 'c2', name: 'Visual Rigor', maxMarks: 5 },
      ],
    }

    const validAnnotation = {
      reviewerId: 'fac-1',
      blindToAiOutput: true,
      relevanceStatus: 'RELEVANT',
      completionStatus: 'COMPLETED',
      criterionAssessments: [
        { criterionId: 'c1', criterionName: 'Workflow', assessable: true, awardedMarks: 4.5 },
        { criterionId: 'c2', criterionName: 'Visual Rigor', assessable: true, awardedMarks: 0 },
      ],
      totalMarks: 4.5,
    }
    assert.equal(validateHumanAnnotation(validAnnotation, rubric).valid, true)

    const unassessableZero = {
      reviewerId: 'fac-1',
      blindToAiOutput: true,
      criterionAssessments: [
        { criterionId: 'c1', criterionName: 'Workflow', assessable: false, awardedMarks: 0 },
      ],
      totalMarks: 0,
    }
    const invalidRes = validateHumanAnnotation(unassessableZero, rubric)
    assert.equal(invalidRes.valid, false)
    assert.ok(invalidRes.errors.some((e) => /awardedMarks: null/i.test(e)))

    const agreement = computeInterReviewerAgreement(validAnnotation, {
      reviewerId: 'fac-2',
      relevanceStatus: 'PARTIALLY_RELEVANT',
      completionStatus: 'COMPLETED',
      totalMarks: 7,
    })
    assert.equal(agreement.totalMarkDifference, 2.5)
    assert.equal(agreement.requiresAdjudication, true)
  })

  it('3. sanitizes submissions by stripping student PII and AI outputs while preserving evidence revision', () => {
    const sanitized = sanitizeSubmissionForBenchmark({
      sampleId: 'san-1',
      submission: {
        studentName: 'Varun Secret',
        studentEmail: 'varun@example.com',
        figmaUrl: 'https://www.figma.com/design/ABC1234567890/Test',
        aiSuggestedMarks: 19,
      },
      assignment: { title: 'Checkout Flow', unitId: 'unit-4' },
      rubric: { scoringPrecision: 'integer', criteria: [{ name: 'Workflow', maxMarks: 10 }] },
      inspectionResult: { ok: true, inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT, evidence: { summary: {} } },
    })

    const json = JSON.stringify(sanitized)
    assert.doesNotMatch(json, /Varun Secret/)
    assert.doesNotMatch(json, /varun@example\.com/)
    assert.doesNotMatch(json, /aiSuggestedMarks/)
    assert.ok(sanitized.originalEvidenceRevision.startsWith('rev-'))
    assert.equal(sanitized.labelled, false)
    assert.equal(sanitized.groundTruthMarks, null)
  })

  it('4. computes numerical, classification, abstention, grounding, consistency metrics and handles missing labels / failures', () => {
    const records = [
      {
        labelled: true,
        humanTotalMarks: 8,
        aiTotalMarks: 9,
        totalMaxMarks: 10,
        humanRelevance: 'RELEVANT',
        aiRelevance: 'RELEVANT',
        humanCompletion: 'COMPLETED',
        aiCompletion: 'COMPLETED',
        humanCriteria: [{ awardedMarks: 4 }, { awardedMarks: 4 }],
        aiCriteria: [{ awardedMarks: 4.5 }, { awardedMarks: 4.5 }],
        deliverablePairs: [{ humanStatus: 'PRESENT', aiStatus: 'PRESENT' }],
        renderedImagesCount: 4,
      },
      {
        labelled: true,
        humanTotalMarks: 12,
        aiTotalMarks: 10,
        totalMaxMarks: 20,
        humanRelevance: 'UNRELATED',
        aiRelevance: 'UNRELATED',
        humanCompletion: 'NOT_STARTED',
        aiCompletion: 'NOT_STARTED',
      },
      {
        labelled: true,
        humanTotalMarks: null, // unassessable
        aiTotalMarks: null,
        totalMaxMarks: 10,
      },
      {
        labelled: true,
        providerFailed: true,
        humanTotalMarks: 15,
        aiTotalMarks: null,
        totalMaxMarks: 20,
      },
    ]

    const num = computeNumericalMetrics(records)
    assert.equal(num.status, 'MEASURED')
    assert.equal(num.measuredCount, 2) // skips unassessable null & failed provider
    assert.equal(num.totalScoreMae, 1.5)
    assert.equal(num.normalizedMaePercent, 10) // (10% + 10%) / 2
    assert.equal(num.meanSignedError, -0.5) // (+1 + -2) / 2

    const cls = computeClassificationMetrics(records)
    assert.equal(cls.relevance.macroF1, 1)
    assert.equal(cls.completionAccuracyPercent, 100)
    assert.equal(cls.mandatoryDeliverableAccuracyPercent, 100)
    assert.equal(cls.abstention.correctAbstentionRatePercent, 100)
    assert.equal(cls.abstention.falseAbstentionRatePercent, 0)

    const cons = computeConsistencyMetrics({
      's-1': [
        { aiTotalMarks: 8, aiRelevance: 'RELEVANT', aiCompletion: 'COMPLETED' },
        { aiTotalMarks: 9, aiRelevance: 'RELEVANT', aiCompletion: 'COMPLETED' },
      ],
    })
    assert.equal(cons.status, 'MEASURED')
    assert.equal(cons.maxScoreRange, 1)
    assert.equal(cons.classificationDisagreements, 0)

    const emptyNum = computeNumericalMetrics([{ labelled: false, humanTotalMarks: null, aiTotalMarks: 5, totalMaxMarks: 10 }])
    assert.equal(emptyNum.status, 'NOT_MEASURED')

    const grounding = computeGroundingMetrics(records)
    assert.equal(grounding.screenshotCoverageCount, 1)

    const report = generateBenchmarkReport({ suiteResult: { offlineOnly: true, humanLabelledCount: 0 }, records: [] })
    assert.equal(report.json.numerical.status, 'NOT_MEASURED')
    assert.equal(report.json.targetComparison.normalizedMae, 'NOT_MEASURED')
  })

  it('5. enforces offline default, provider request budget, dynamic fingerprints, and Phase 3D grounding boundary', async () => {
    const fp1 = computeEvaluatorFingerprints()
    const fp2 = computeEvaluatorFingerprints({ model: 'gemini-custom-test' })
    assert.notEqual(fp1.evaluatorFingerprint, fp2.evaluatorFingerprint)

    // Missing metadata must NOT be treated as verified zero count
    const missingMetaGrounding = validateCriterionEvidenceGrounding({
      criterion: { name: 'Auto-Layout' },
      matched: { notes: 'Uses auto-layout cleanly.' },
      mapping: { requiresVisualArtifact: true },
      validRefs: ['E1'],
      inspectionResult: { ok: true, evidence: { summary: { /* autoLayoutFrameCount omitted */ } } },
    })
    assert.equal(missingMetaGrounding.contradictedClaims.length, 0)
    assert.equal(missingMetaGrounding.unsupportedClaims.length, 1)

    // Budget enforcement in controlled live mode (mocked provider, zero real HTTP)
    const originalFetch = globalThis.fetch
    let externalFetchCalls = 0
    globalThis.fetch = async () => {
      externalFetchCalls += 1
      throw new Error('Must not make real network calls')
    }
    try {
      const offlineSuite = await runBenchmarkSuite()
      assert.equal(offlineSuite.offlineOnly, true)
      assert.equal(offlineSuite.requestsMade, 0)
      assert.equal(externalFetchCalls, 0)

      await assert.rejects(() => runBenchmarkSuite({ liveGemini: true, maxProviderRequests: 0 }), /positive maxProviderRequests budget/i)

      let mockCalls = 0
      const budgeted = await runBenchmarkSuite({
        liveGemini: true,
        maxProviderRequests: 2,
        geminiService: {
          DEFAULT_MODEL: 'mock-gemini',
          evaluateWithGemini: async ({ criteria = [] }) => {
            mockCalls += 1
            return {
              ok: true,
              model: 'mock-gemini',
              data: {
                criteriaEvaluations: criteria.map((c) => ({
                  criterionName: c.name,
                  ratio: 0.5,
                  status: 'PARTIAL',
                  notes: 'Mocked.',
                  evidenceRefs: ['E1'],
                })),
                strengths: [],
                missingRequirements: [],
                improvements: [],
              },
            }
          },
        },
      })
      assert.equal(budgeted.requestsMade, 2)
      assert.equal(mockCalls, 2)
      assert.equal(budgeted.budgetStopped, true)
      assert.equal(budgeted.executedCount, 2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
