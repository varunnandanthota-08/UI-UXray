const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const { calculateRubricScore, roundToScoringPrecision } = require('../services/rubricScorer')
const { validateAndNormalizeEvaluationCriteria } = require('../services/gradeValidationService')
const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')
const { buildEvaluationPrompt } = require('../services/geminiEvaluator')
const {
  prepareEvaluationDraft,
  prepareReevaluationAdvisory,
  validateCriterionEvidenceGrounding,
  verifyAssignmentRelevance,
} = require('../services/evaluationPreparer')
const {
  EVALUATOR_FINGERPRINT,
  PROMPT_VERSION,
  runBenchmarkSuite,
} = require('../services/benchmarkHarness')

describe('Phase 3D — Rubric Scoring Precision, Evidence Grounding & Appeal Calibration', () => {
  it('1. enforces integer default and supports half/decimal scoringPrecision with zero vs null distinction', () => {
    const criteria = [
      { _id: 'c1', name: 'Workflow', maxMarks: 5, weightage: 50 },
      { _id: 'c2', name: 'Visual Rigor', maxMarks: 5, weightage: 50 },
    ]

    const intRes = calculateRubricScore({ criteria, performanceRatios: [0.5, 0.7], assignmentTotalMarks: 10 })
    assert.equal(intRes.scoringPrecision, 'integer')
    assert.equal(intRes.criteriaResults[0].awardedMarks, 3)
    assert.equal(intRes.criteriaResults[1].awardedMarks, 4)

    const halfRes = calculateRubricScore({
      criteria,
      performanceRatios: [0.5, 0.7],
      assignmentTotalMarks: 10,
      scoringPrecision: 'half',
    })
    assert.equal(halfRes.scoringPrecision, 'half')
    assert.equal(halfRes.criteriaResults[0].awardedMarks, 2.5)
    assert.equal(halfRes.criteriaResults[1].awardedMarks, 3.5)
    assert.equal(halfRes.totalSuggestedMarks, 6)

    const decRes = calculateRubricScore({
      criteria,
      performanceRatios: [0.333, 0.666],
      assignmentTotalMarks: 10,
      scoringPrecision: 'decimal',
    })
    assert.equal(decRes.criteriaResults[0].awardedMarks, 1.67)
    assert.equal(decRes.criteriaResults[1].awardedMarks, 3.33)
    assert.equal(decRes.totalSuggestedMarks, 5)
    assert.equal(roundToScoringPrecision(0.1 + 0.2, 'decimal'), 0.3)

    // Unassessable criterion preserves null; zero remains 0
    const unassessableRes = calculateRubricScore({
      criteria,
      performanceRatios: [{ assessable: false, ratio: null }, { assessable: true, ratio: 0 }],
      assignmentTotalMarks: 10,
      scoringPrecision: 'half',
    })
    assert.equal(unassessableRes.criteriaResults[0].awardedMarks, null)
    assert.equal(unassessableRes.criteriaResults[1].awardedMarks, 0)
    assert.equal(unassessableRes.totalSuggestedMarks, null)

    // gradeValidationService enforces precision when configured
    const authCriteria = [
      { criterionId: 'c1', criterionName: 'Workflow', maxMarks: 5, weightage: 50 },
      { criterionId: 'c2', criterionName: 'Visual Rigor', maxMarks: 5, weightage: 50 },
    ]
    assert.throws(
      () =>
        validateAndNormalizeEvaluationCriteria({
          submittedCriteria: [
            { criterionId: 'c1', awardedMarks: 2.5 },
            { criterionId: 'c2', awardedMarks: 3 },
          ],
          authoritativeCriteria: authCriteria,
          targetStatus: 'approved',
          scoringPrecision: 'integer',
        }),
      /requires integer marks/i
    )
    const validHalf = validateAndNormalizeEvaluationCriteria({
      submittedCriteria: [
        { criterionId: 'c1', awardedMarks: 2.5 },
        { criterionId: 'c2', awardedMarks: 3.5 },
      ],
      authoritativeCriteria: authCriteria,
      targetStatus: 'approved',
      scoringPrecision: 'half',
    })
    assert.equal(validHalf.finalMarks, 6)
  })

  it('2. keyword absence alone does not force UNRELATED, and no arbitrary 0.2 craft cap applies', async () => {
    const inspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Atelier Noir', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          totalFramesCount: 4,
          meaningfulFramesCount: 4,
          autoLayoutFrameCount: 4,
          typography: [{ fontFamily: 'Inter', fontSize: 16 }],
          textSamples: ['Velvet Espresso', 'Roastery Blend', 'Tasting Notes', 'Brew Guide', 'Artisan'],
          isEmptyArtifact: false,
        },
        nodes: [{ id: '1:1', name: 'Hero Showcase', type: 'FRAME', depth: 1 }],
      },
    }

    const rel = verifyAssignmentRelevance({
      assignmentTitle: 'Banking KYC Verification Flow',
      assignmentDescription: 'Identity document upload and verification steps.',
      sub: { figmaUrl: 'https://www.figma.com/design/TEST123/Atelier' },
      inspectionResult: inspection,
    })
    assert.notEqual(rel.relevanceStatus, 'UNRELATED')
    assert.equal(rel.needsSemanticCheck, true)

    // When AI confirms UNRELATED, independent craft criteria with verified evidence are not arbitrarily capped at 0.2
    const draft = await prepareEvaluationDraft({
      criteria: [
        { name: 'Core Workflow & Functional Execution', maxMarks: 10 },
        { name: 'Visual Rigor & Auto-Layout Discipline', maxMarks: 10 },
      ],
      submission: { figmaUrl: 'https://www.figma.com/design/TEST123/Atelier' },
      assignmentTotalMarks: 20,
      assignmentTitle: 'Banking KYC Verification Flow',
      assignmentDescription: 'Identity document upload and verification steps.',
      inspectionResult: inspection,
      geminiService: {
        DEFAULT_MODEL: 'gemini-2.5-flash',
        evaluateWithGemini: async () => ({
          ok: true,
          model: 'gemini-2.5-flash',
          data: {
            criteriaEvaluations: [
              { criterionName: 'Core Workflow & Functional Execution', ratio: 0.9, status: 'PASS', notes: 'Good.', evidenceRefs: ['E1'] },
              { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.8, status: 'PASS', notes: 'Strong auto-layout.', evidenceRefs: ['E1'] },
            ],
            strengths: ['Consistent spacing'],
            missingRequirements: [],
            improvements: [],
            relevanceAssessment: { status: 'UNRELATED', rationale: 'Coffee roastery showcase does not address KYC.' },
          },
        }),
      },
    })
    assert.equal(draft.criteriaResults[0].awardedMarks, 0)
    assert.equal(draft.criteriaResults[1].awardedMarks, 8)
  })

  it('3. ACC-06 rejects contradicted structural claims and flags unsupported typography/runtime claims', async () => {
    const noAutoLayoutInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Static Mock', artifactKind: 'figma_design' },
      evidence: {
        summary: { totalFramesCount: 2, meaningfulFramesCount: 2, autoLayoutFrameCount: 0, totalComponentsCount: 0, typography: [], colors: ['#111'], isEmptyArtifact: false },
        nodes: [{ id: '1:1', name: 'Screen 1', type: 'FRAME', depth: 1 }],
      },
    }

    const grounding = validateCriterionEvidenceGrounding({
      criterion: { name: 'Auto-Layout & Components' },
      matched: {
        notes: 'Uses auto-layout consistently with reusable component library and runs smoothly at runtime.',
        observations: ['Typography hierarchy is crisp.'],
      },
      mapping: { requiresVisualArtifact: true },
      validRefs: ['E1'],
      inspectionResult: noAutoLayoutInspection,
    })
    assert.equal(grounding.grounded, false)
    assert.ok(grounding.contradictedClaims.length >= 2)
    assert.ok(grounding.unsupportedClaims.some((u) => /Typography/i.test(u)))
    assert.ok(grounding.limitations.some((l) => /Static prototype graph/i.test(l)))

    const draft = await prepareEvaluationDraft({
      criteria: [{ name: 'Auto-Layout Discipline', maxMarks: 10 }],
      submission: { figmaUrl: 'https://www.figma.com/design/NOAL123/Static' },
      assignmentTotalMarks: 10,
      assignmentTitle: 'Responsive Flow',
      inspectionResult: noAutoLayoutInspection,
      geminiService: {
        DEFAULT_MODEL: 'gemini-2.5-flash',
        evaluateWithGemini: async () => ({
          ok: true,
          model: 'gemini-2.5-flash',
          data: {
            criteriaEvaluations: [
              { criterionName: 'Auto-Layout Discipline', ratio: 0.9, status: 'PASS', notes: 'Uses auto-layout cleanly.', evidenceRefs: ['E1'] },
            ],
            strengths: [],
            missingRequirements: [],
            improvements: [],
          },
        }),
      },
    })
    assert.equal(draft.criteriaResults[0].awardedMarks, 0)
    assert.match(draft.criteriaResults[0].automatedNotes, /Contradicted Claim/i)
    assert.ok(draft.aiFeedback.structuredFeedback)
  })

  it('4. outbound Gemini prompt includes Phase 3B/3C structured evidence and withholds original marks during appeals', async () => {
    const promptInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Checkout', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          totalFramesCount: 2,
          meaningfulFramesCount: 2,
          layoutSummary: { autoLayoutFrameCount: 2 },
          typographySummary: { uniqueStylesCount: 2 },
          coverageTelemetry: { selectedScreenCandidates: [{ id: '1:1', name: 'Home' }] },
        },
        nodes: [{ id: '1:1', name: 'Home', type: 'FRAME', depth: 1 }],
      },
      renderedImages: [],
    }

    const { userPrompt, systemInstruction } = buildEvaluationPrompt({
      criteria: [{ name: 'Workflow', maxMarks: 10 }],
      submission: { figmaUrl: 'https://www.figma.com/design/PROMPT1/Checkout' },
      assignment: { title: 'Checkout UI', description: 'Checkout', requirements: [], totalMarks: 10 },
      inspectionResult: promptInspection,
      evidenceContext: {
        inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
        evidenceLedger: [{ id: 'E1', summary: 'Inspected Figma file' }],
        systemLimitations: [],
        relevanceAssessment: { relevanceStatus: 'RELEVANT', needsSemanticCheck: true },
        mandatoryDeliverables: [{ requirementId: 'DELIV-1', status: 'PRESENT' }],
        prototypeGraph: { staticConfigOnly: true, runtimeVerified: false, screenCount: 2, edgeCount: 1 },
      },
      appealContext: {
        appealReason: 'Please review my Checkout screen again.',
        requestedAt: '2026-12-07T00:00:00Z',
        originalTotalMaxMarks: 10,
        rubricCriterionNames: ['Workflow'],
      },
    })

    assert.match(systemInstruction, /SEMANTIC RELEVANCE FALLBACK/)
    assert.match(userPrompt, /layoutSummary/)
    assert.match(userPrompt, /typographySummary/)
    assert.match(userPrompt, /coverageTelemetry/)
    assert.match(userPrompt, /mandatoryDeliverables/)
    assert.match(userPrompt, /prototypeGraphSummary/)
    assert.doesNotMatch(userPrompt, /originalTotalMarks/)
    assert.doesNotMatch(userPrompt, /marksAwarded/)
  })

  it('5. ACC-07 appeal provenance uses actual reassessment source without anchoring, and benchmark harness reports fingerprints', async () => {
    let capturedAppealContext = null
    const liveInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      evidenceSource: 'live_api',
      metadata: { documentName: 'Live File', artifactKind: 'figma_design', lastModified: '2026-12-06T10:00:00Z' },
      evidence: { summary: { totalFramesCount: 2, meaningfulFramesCount: 2, textSamples: ['Checkout'] }, nodes: [] },
      renderedImages: [],
    }

    const adv = await prepareReevaluationAdvisory({
      criteria: [{ name: 'Interactive Prototype Workflow', maxMarks: 10 }],
      submission: {
        figmaUrl: 'https://www.figma.com/design/APP1234567890/Flow',
        alternativeEvidence: { filename: 'stale-old-plugin.zip', uploadedAt: '2026-11-01T00:00:00Z' },
      },
      assignmentTitle: 'Checkout Flow',
      assignmentTotalMarks: 10,
      inspectionResult: liveInspection,
      originalEvaluation: {
        finalMarks: 4,
        criteriaResults: [{ criterionName: 'Interactive Prototype Workflow', maxMarks: 10, awardedMarks: 4 }],
      },
      appealReason: 'I updated the Checkout flow.',
      evidenceProvenance: {
        evidenceSource: 'live_api',
        inspectionSource: 'live_api',
        cacheHit: false,
        evidenceRevision: 'rev-appeal-123',
      },
      geminiService: {
        DEFAULT_MODEL: 'gemini-2.5-flash',
        evaluateWithGemini: async (args) => {
          capturedAppealContext = args.appealContext
          return {
            ok: true,
            model: 'gemini-2.5-flash',
            data: {
              criteriaEvaluations: [
                { criterionName: 'Interactive Prototype Workflow', ratio: 0.8, status: 'PASS', notes: 'Updated flow verified.', evidenceRefs: ['E1'] },
              ],
              strengths: ['Clear flow'],
              missingRequirements: [],
              improvements: [],
              appealAssessment: 'SUPPORTED',
              appealSummary: 'Updated live artifact supports higher score.',
            },
          }
        },
      },
    })

    assert.equal(adv.ok, true)
    assert.equal(capturedAppealContext.originalTotalMarks, undefined)
    assert.equal(adv.aiAdvisory.originalTotalMarks, 4)
    assert.equal(adv.aiAdvisory.suggestedTotalMarks, 8)
    assert.equal(adv.aiAdvisory.markDifference, 4)
    assert.equal(adv.aiAdvisory.evidenceProvenance.evidenceSource, 'live_api')
    assert.equal(adv.aiAdvisory.evidenceProvenance.pluginFilename, null)
    assert.equal(adv.aiAdvisory.evidenceProvenance.evidenceRevision, 'rev-appeal-123')
    assert.equal(adv.aiAdvisory.evidenceProvenance.trustLevel, 'server_verified')

    const suite = await runBenchmarkSuite()
    assert.equal(suite.promptVersion, PROMPT_VERSION)
    assert.equal(suite.evaluatorFingerprint, EVALUATOR_FINGERPRINT)
    assert.equal(suite.humanLabelledCount, 0)
    assert.equal(suite.manifestAvailableCount, 4)
    assert.equal(suite.supplementaryFixturesCount, 3)
  })
})
