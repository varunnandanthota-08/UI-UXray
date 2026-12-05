const test = require('node:test')
const assert = require('node:assert/strict')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')
const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')
const Evaluation = require('../models/Evaluation')

const DESIGN_CRITERIA = [
  {
    _id: 'c-flow',
    name: 'Core Workflow & Functional Execution',
    description: 'Primary UI screens and interactive flow.',
    maxMarks: 10,
    weightage: 50,
  },
  {
    _id: 'c-rigor',
    name: 'Visual Rigor & Auto-Layout Discipline',
    description: 'Auto-layout discipline and visual hierarchy.',
    maxMarks: 10,
    weightage: 50,
  },
]

test('inaccessible Figma artifact classifies as UNABLE_TO_ASSESS for both completion and quality (never POOR)', async () => {
  const draft = await prepareEvaluationDraft({
    criteria: DESIGN_CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/design/private123/App' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout UI Design',
    inspectionResult: {
      ok: false,
      statusCode: 403,
      inspectionState: ARTIFACT_INSPECTION_STATES.INACCESSIBLE,
      error: 'Forbidden',
    },
    geminiService: {
      DEFAULT_MODEL: 'gemini-2.5-flash',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-2.5-flash',
        data: { criteriaEvaluations: [], strengths: [], missingRequirements: [], improvements: [] },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'UNABLE_TO_ASSESS')
  assert.equal(draft.aiFeedback.qualityStatus, 'UNABLE_TO_ASSESS')
  assert.equal(draft.aiSuggestedMarks, null)
})

test('verified empty board classifies as NOT_STARTED and POOR', async () => {
  const draft = await prepareEvaluationDraft({
    criteria: DESIGN_CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/board/empty123/Blank' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout UI Design',
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY,
      metadata: { artifactKind: 'figjam', documentName: 'Blank', fileKey: 'empty123' },
      evidence: { summary: { isEmptyArtifact: true }, nodes: [] },
    },
    geminiService: {
      DEFAULT_MODEL: 'gemini-2.5-flash',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-2.5-flash',
        data: { criteriaEvaluations: [], strengths: [], missingRequirements: ['Screens'], improvements: [] },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'NOT_STARTED')
  assert.equal(draft.aiFeedback.qualityStatus, 'POOR')
  assert.equal(draft.aiSuggestedMarks, 0)
})

test('complete design with low rubric quality classifies as COMPLETED + POOR independently', async () => {
  const draft = await prepareEvaluationDraft({
    criteria: DESIGN_CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/design/compPoor123/Checkout' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout UI Design',
    assignmentDescription: 'Checkout screens with auto-layout and interactive prototype',
    assignmentRequirements: ['Checkout screens', 'Interactive prototype'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { artifactKind: 'figma_design', documentName: 'Checkout UI Design', fileKey: 'compPoor123' },
      evidence: {
        summary: {
          isEmptyArtifact: false,
          totalFramesCount: 4,
          meaningfulFramesCount: 4,
          autoLayoutFrameCount: 4,
          prototypeConnectionCount: 3,
          textSamples: ['Checkout', 'UI', 'Prototype'],
        },
        nodes: [{ id: '1:1', name: 'Checkout Screen' }],
      },
    },
    geminiService: {
      DEFAULT_MODEL: 'gemini-2.5-flash',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-2.5-flash',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Core Workflow & Functional Execution', ratio: 0.35, status: 'PARTIAL', notes: 'Weak contrast and misaligned elements', evidenceRefs: ['E1'] },
            { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.35, status: 'PARTIAL', notes: 'Inconsistent spacing and typography', evidenceRefs: ['E1'] },
          ],
          strengths: [],
          missingRequirements: [],
          improvements: ['Fix spacing scale and contrast ratios'],
        },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'COMPLETED')
  assert.equal(draft.aiFeedback.qualityStatus, 'POOR')
  assert.equal(draft.aiSuggestedMarks, 8)
})

test('incomplete design with high-quality implemented components classifies as PARTIALLY_COMPLETED + HIGH_QUALITY', async () => {
  const draft = await prepareEvaluationDraft({
    criteria: DESIGN_CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/design/incHigh123/Checkout' },
    assignmentTotalMarks: 20,
    assignmentTitle: 'Checkout UI Design',
    assignmentDescription: 'Checkout screens with auto-layout and interactive prototype',
    assignmentRequirements: ['Checkout screens', 'Interactive prototype'],
    inspectionResult: {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { artifactKind: 'figma_design', documentName: 'Checkout UI Design', fileKey: 'incHigh123' },
      evidence: {
        summary: {
          isEmptyArtifact: false,
          totalFramesCount: 2,
          meaningfulFramesCount: 2,
          autoLayoutFrameCount: 2,
          prototypeConnectionCount: 0,
          textSamples: ['Checkout', 'Cart'],
        },
        nodes: [{ id: '1:1', name: 'Checkout Screen' }],
      },
    },
    geminiService: {
      DEFAULT_MODEL: 'gemini-2.5-flash',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-2.5-flash',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Core Workflow & Functional Execution', ratio: 0, status: 'MISSING', notes: 'Prototype links missing', evidenceRefs: ['E1'] },
            { criterionName: 'Visual Rigor & Auto-Layout Discipline', ratio: 0.9, status: 'PASS', notes: 'Exemplary auto-layout token structure on implemented screens', evidenceRefs: ['E1'] },
          ],
          strengths: ['Exemplary auto-layout structure on implemented screens'],
          missingRequirements: ['Interactive prototype connections'],
          improvements: ['Wire remaining screens in prototype mode'],
        },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'PARTIALLY_COMPLETED')
  assert.equal(draft.aiFeedback.qualityStatus, 'HIGH_QUALITY')
  assert.equal(draft.aiSuggestedMarks, 9)
})

test('Evaluation schema persists completionStatus, qualityStatus, and separate aiSuggestedMarks vs facilitatorMarks', () => {
  const doc = new Evaluation({
    submissionId: '6b12a043d6fea4c10b8dae5a',
    status: 'approved',
    aiSuggestedMarks: 9,
    facilitatorMarks: 12,
    finalMarks: 12,
    aiFeedback: {
      completionStatus: 'PARTIALLY_COMPLETED',
      qualityStatus: 'HIGH_QUALITY',
    },
  })

  assert.equal(doc.aiSuggestedMarks, 9)
  assert.equal(doc.facilitatorMarks, 12)
  assert.equal(doc.finalMarks, 12)
  assert.equal(doc.aiFeedback.completionStatus, 'PARTIALLY_COMPLETED')
  assert.equal(doc.aiFeedback.qualityStatus, 'HIGH_QUALITY')
})
