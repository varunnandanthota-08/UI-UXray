const test = require('node:test')
const assert = require('node:assert/strict')
const {
  prepareEvaluationDraft,
  verifyAssignmentRelevance,
} = require('../services/evaluationPreparer')
const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')
const Evaluation = require('../models/Evaluation')

const asg3Rubric = [
  {
    _id: '6b129f7fd6fea4c10b8dad73',
    name: 'Core Workflow & Functional Execution',
    description: 'Completeness of primary deliverables with proper visual hierarchy.',
    maxMarks: 10,
    weightage: 50,
  },
  {
    _id: '6b129f7fd6fea4c10b8dad74',
    name: 'Visual Rigor & Auto-Layout Discipline',
    description: 'Design token structure, spacing consistency, and responsive auto-layout.',
    maxMarks: 10,
    weightage: 50,
  },
]

test('verifyAssignmentRelevance classifies all 4 states and never marks inaccessible artifacts as UNRELATED', () => {
  const unavailable = verifyAssignmentRelevance({
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentRequirements: ['Primary Flow Screens Frame: At least 4 screens', 'Interactive Prototype Connections'],
    inspectionResult: {
      ok: false,
      statusCode: 403,
      inspectionState: ARTIFACT_INSPECTION_STATES.INACCESSIBLE,
      error: 'Forbidden',
    },
  })
  assert.equal(unavailable.relevanceStatus, 'UNABLE_TO_DETERMINE')
  assert.equal(unavailable.isPotentiallyUnrelated, false)

  const empty = verifyAssignmentRelevance({
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentRequirements: ['Primary Flow Screens Frame: At least 4 screens'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY,
      metadata: { artifactKind: 'figjam', documentName: 'Untitled' },
      evidence: { summary: { isEmptyArtifact: true } },
    },
  })
  assert.equal(empty.relevanceStatus, 'UNABLE_TO_DETERMINE')

  const unrelated = verifyAssignmentRelevance({
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentDescription: 'Build 4 Auto-Layout UI screens with interactive Smart-animate prototypes',
    assignmentRequirements: ['Primary Flow Screens Frame: At least 4 screens', 'Interactive Prototype Connections'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { artifactKind: 'figjam', documentName: 'Untitled' },
      evidence: {
        summary: {
          isTemplateBoilerplate: true,
          totalFramesCount: 0,
          autoLayoutFrameCount: 0,
          prototypeConnectionCount: 0,
          nonEmptyStickyCount: 0,
          stickyNotesCount: 18,
          textSamples: ['Archetype', 'Bio', 'Lorem ipsum dolor sit amet', 'More about [Name]'],
        },
        nodes: [],
      },
    },
  })
  assert.equal(unrelated.relevanceStatus, 'UNRELATED')
  assert.equal(unrelated.isPotentiallyUnrelated, true)

  const partial = verifyAssignmentRelevance({
    assignmentTitle: 'Checkout Flow Wireframes',
    assignmentDescription: 'Design 4 checkout screens with auto-layout and interactive prototype',
    assignmentRequirements: ['Auto-Layout screens', 'Interactive prototype connections'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { artifactKind: 'figjam', documentName: 'Checkout Brainstorm' },
      evidence: {
        summary: {
          isTemplateBoilerplate: false,
          totalFramesCount: 0,
          autoLayoutFrameCount: 0,
          prototypeConnectionCount: 0,
          nonEmptyStickyCount: 4,
          textSamples: ['Checkout cart step', 'Payment confirmation'],
        },
        nodes: [],
      },
    },
  })
  assert.equal(partial.relevanceStatus, 'PARTIALLY_RELEVANT')

  const relevant = verifyAssignmentRelevance({
    assignmentTitle: 'Checkout Flow Wireframes',
    assignmentDescription: 'Design 4 checkout screens with auto-layout and interactive prototype',
    assignmentRequirements: ['Checkout screens', 'Interactive prototype connections'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { artifactKind: 'figma_design', documentName: 'Checkout Flow Wireframes' },
      evidence: {
        summary: {
          isTemplateBoilerplate: false,
          totalFramesCount: 5,
          meaningfulFramesCount: 5,
          autoLayoutFrameCount: 5,
          prototypeConnectionCount: 6,
          textSamples: ['Checkout Flow', 'Cart', 'Payment'],
        },
        nodes: [],
      },
    },
  })
  assert.equal(relevant.relevanceStatus, 'RELEVANT')
})

test('unavailable Figma inspection abstains cleanly and never produces legacy 8/20 (4/10 + 4/10) scores', async () => {
  const mockGemini = {
    DEFAULT_MODEL: 'gemini-2.5-flash',
    evaluateWithGemini: async () => ({
      ok: true,
      model: 'gemini-2.5-flash',
      data: {
        criteriaEvaluations: [
          { criterionName: 'Core Workflow & Functional Execution', ratio: 0.4, status: 'PARTIAL', notes: 'Fallback guess', evidenceRefs: [] },
          { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.4, status: 'PARTIAL', notes: 'Fallback guess', evidenceRefs: [] },
        ],
        strengths: ['Submitted URL'],
        missingRequirements: [],
        improvements: [],
      },
    }),
  }

  const draft = await prepareEvaluationDraft({
    criteria: asg3Rubric,
    submission: {
      figmaUrl: 'https://www.figma.com/board/oeA9EbsbPhRPLsV6fiXrqX/Untitled',
      additionalNotes: 'Completed: Primary Flow Screens Frame, Interactive Prototype Connections',
    },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentDescription: 'asg-03',
    assignmentRequirements: ['Primary Flow Screens Frame: At least 4 screens', 'Interactive Prototype Connections'],
    inspectionResult: {
      ok: false,
      statusCode: 500,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: 'FIGMA_ACCESS_TOKEN is not configured on the server.',
    },
    geminiService: mockGemini,
  })

  assert.equal(draft.aiSuggestedMarks, null)
  assert.equal(draft.pipelineVersion, 2)
  assert.equal(draft.aiFeedback.coverageSummary.status, 'UNABLE_TO_ASSESS')
  assert.equal(draft.aiFeedback.relevanceAssessment.relevanceStatus, 'UNABLE_TO_DETERMINE')
  for (const cr of draft.criteriaResults) {
    assert.equal(cr.assessable, false)
    assert.equal(cr.awardedMarks, null)
    assert.equal(cr.automatedStatus, 'INSUFFICIENT_EVIDENCE')
  }
})

test('unrelated FigJam persona template submitted for asg3 receives 0 marks with zero arbitrary penalty caps', async () => {
  const mockGemini = {
    DEFAULT_MODEL: 'gemini-2.5-flash',
    evaluateWithGemini: async () => ({
      ok: true,
      model: 'gemini-2.5-flash',
      data: {
        criteriaEvaluations: [
          { criterionName: 'Core Workflow & Functional Execution', ratio: 0.35, status: 'PARTIAL', notes: 'Template present', evidenceRefs: ['E1'] },
          { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.35, status: 'PARTIAL', notes: 'Template present', evidenceRefs: ['E1'] },
        ],
        strengths: ['Nice persona headings'],
        missingRequirements: ['4 UI workflow screens', 'Auto-layout frames', 'Prototype connections'],
        improvements: ['Submit a Figma Design file with 4 screens'],
      },
    }),
  }

  const draft = await prepareEvaluationDraft({
    criteria: asg3Rubric,
    submission: {
      figmaUrl: 'https://www.figma.com/board/oeA9EbsbPhRPLsV6fiXrqX/Untitled',
      additionalNotes: 'Completed: Primary Flow Screens Frame, Interactive Prototype Connections',
    },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Visual Design Rigor & Pixel Recreation',
    assignmentDescription: 'asg-03',
    assignmentRequirements: [
      'Primary Flow Screens Frame: At least 4 screens organized into a clean Auto-Layout flow.',
      'Interactive Prototype Connections: Smart-animate easing applied between interactive states.',
    ],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: {
        artifactKind: 'figjam',
        fileKey: 'oeA9EbsbPhRPLsV6fiXrqX',
        documentName: 'Untitled',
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
          textSamples: ['Archetype', 'Bio', 'Lorem ipsum dolor sit amet', 'More about [Name]'],
        },
        nodes: [],
      },
    },
    geminiService: mockGemini,
  })

  assert.equal(draft.aiSuggestedMarks, 0)
  assert.equal(draft.pipelineVersion, 2)
  assert.deepEqual(draft.aiFeedback.strengths, [])
  assert.equal(draft.aiFeedback.relevanceAssessment.relevanceStatus, 'UNRELATED')
  for (const cr of draft.criteriaResults) {
    assert.equal(cr.assessable, true)
    assert.equal(cr.awardedMarks, 0)
    assert.equal(cr.automatedStatus, 'MISSING')
  }
})

test('Evaluation schema supports pipelineVersion and relevanceAssessment for legacy-draft detection', () => {
  const legacyDoc = new Evaluation({
    submissionId: '6b12a043d6fea4c10b8dae5a',
    status: 'ai_review_complete',
    aiSuggestedMarks: 8,
  })
  assert.equal(legacyDoc.pipelineVersion, 1)
  assert.equal(Boolean(legacyDoc.aiFeedback?.coverageSummary), false)

  const upgradedDoc = new Evaluation({
    submissionId: '6b12a043d6fea4c10b8dae5a',
    status: 'ai_review_complete',
    pipelineVersion: 2,
    aiSuggestedMarks: 0,
    aiFeedback: {
      relevanceAssessment: { relevanceStatus: 'UNRELATED', reason: 'Mismatch' },
      coverageSummary: { status: 'COMPLETE' },
    },
  })
  assert.equal(upgradedDoc.pipelineVersion, 2)
  assert.equal(upgradedDoc.aiFeedback.relevanceAssessment.relevanceStatus, 'UNRELATED')
})
