const test = require('node:test')
const assert = require('node:assert/strict')
const {
  assessMandatoryDeliverables,
  buildEvidenceLedger,
  buildMediaParts,
  prepareEvaluationDraft,
  verifyAssignmentRelevance,
} = require('../services/evaluationPreparer')
const { parseAndNormalizeAlternativeEvidence, sha256Hex } = require('../services/alternativeEvidenceService')
const geminiEvaluator = require('../services/geminiEvaluator')
const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

const ASSIGNMENT_TITLE = 'Mobile Shopping App — Interactive Prototyping'
const ASSIGNMENT_REQS = [
  'Primary Flow Screens Frame: Design four mobile application screens — Product Listing, Product Details, Shopping Cart and Order Confirmation — using consistent components, visual hierarchy and responsive auto-layout.',
  'Interactive Prototype Connections: Create a functional interactive prototype connecting all four screens, including forward and backward navigation, Smart Animate transitions, appropriate motion easing and micro-feedback for user actions',
]
const CRITERIA = [
  { _id: 'c1', name: 'Workflow Completeness & Prototype Navigation', description: 'All 4 screens and interactive flow.', maxMarks: 10, weightage: 50 },
  { _id: 'c2', name: 'Visual Consistency, Motion & Interaction Quality', description: 'Auto-layout, components, and motion craft.', maxMarks: 10, weightage: 50 },
]

test('missing 2 of 4 mandatory screens classifies as PARTIALLY_COMPLETED even when rubric criteria are PARTIAL', async () => {
  const inspectionResult = {
    ok: true,
    evidenceSource: 'figma_plugin_upload',
    inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
    metadata: { fileKey: null, artifactKind: 'figma_design', documentName: 'p-A', evidenceSource: 'figma_plugin_upload', trustLevel: 'externally_supplied' },
    evidence: {
      summary: {
        totalFramesCount: 2,
        meaningfulFramesCount: 2,
        autoLayoutFrameCount: 24,
        totalComponentsCount: 0,
        prototypeConnectionCount: 2,
        textSamples: ['Product Listing', 'Product Details'],
      },
      frames: [
        { id: '1:1', name: 'Product Listing', hasAutoLayout: true },
        { id: '1:2', name: 'Product Details', hasAutoLayout: true },
      ],
      prototypeConnections: [
        { sourceNodeName: 'Card', trigger: 'ON_CLICK', destinationName: 'Product Details', transition: { type: 'SMART_ANIMATE', easing: 'EASE_OUT', duration: 0.3 } },
      ],
      nodes: [],
    },
    renderedImages: [],
    provenance: { source: 'figma_plugin_upload', extractedAt: '2026-12-05T06:00:00Z', packageSha256: 'abc123' },
  }

  const draft = await prepareEvaluationDraft({
    criteria: CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/design/abc123/p-A' },
    assignmentTotalMarks: 20,
    assignmentTitle: ASSIGNMENT_TITLE,
    assignmentDescription: 'Practical Assignment',
    assignmentRequirements: ASSIGNMENT_REQS,
    inspectionResult,
    geminiService: {
      DEFAULT_MODEL: 'gemini-4-hydrogen',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-4-hydrogen',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Workflow Completeness & Prototype Navigation', ratio: 0.4, status: 'PARTIAL', notes: '2 of 4 screens present', evidenceRefs: ['E1'] },
            { criterionName: 'Visual Consistency, Motion & Interaction Quality', ratio: 0.5, status: 'PARTIAL', notes: 'Auto-layout used on implemented frames', evidenceRefs: ['E1'] },
          ],
          strengths: ['24 auto-layout frames'],
          missingRequirements: ['Shopping Cart and Order Confirmation screens missing'],
          improvements: ['Add Shopping Cart and Order Confirmation screens'],
        },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'PARTIALLY_COMPLETED')
  assert.equal(draft.aiFeedback.qualityStatus, 'AVERAGE')
  assert.equal(draft.aiFeedback.relevanceAssessment.relevanceStatus, 'RELEVANT')
  assert.ok(draft.aiFeedback.mandatoryDeliverables.items.some((i) => i.name.includes('Shopping Cart') && i.status === 'MISSING'))
  assert.ok(draft.aiFeedback.mandatoryDeliverables.items.some((i) => i.name.includes('Order Confirmation') && i.status === 'MISSING'))
})

test('4 screens with incomplete mandatory navigation classifies as PARTIALLY_COMPLETED and poor craft as POOR', async () => {
  const inspectionResult = {
    ok: true,
    evidenceSource: 'figma_plugin_upload',
    inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
    metadata: { fileKey: null, artifactKind: 'figma_design', documentName: 'p-B', evidenceSource: 'figma_plugin_upload', trustLevel: 'externally_supplied' },
    evidence: {
      summary: {
        totalFramesCount: 4,
        meaningfulFramesCount: 4,
        autoLayoutFrameCount: 0,
        totalComponentsCount: 0,
        prototypeConnectionCount: 5,
        textSamples: ['Product Listing', 'Product Details', 'Shopping Cart', 'Order Confirmation'],
      },
      frames: [
        { id: '2:2', name: 'Product Listing', hasAutoLayout: false },
        { id: '2:3', name: 'Product Details', hasAutoLayout: false },
        { id: '2:4', name: 'Shopping Cart', hasAutoLayout: false },
        { id: '2:5', name: 'Order Confirmation', hasAutoLayout: false },
      ],
      prototypeConnections: [
        { sourceNodeName: 'View', trigger: 'ON_CLICK', destinationName: 'Product Details', transition: null },
        { sourceNodeName: 'Add', trigger: 'ON_CLICK', destinationName: 'Shopping Cart', transition: { type: 'SLIDE_IN', easing: 'LINEAR', duration: 0.12 } },
      ],
      nodes: [],
    },
    renderedImages: [],
    provenance: { source: 'figma_plugin_upload', extractedAt: '2026-12-05T06:00:00Z', packageSha256: 'def456' },
  }

  const draft = await prepareEvaluationDraft({
    criteria: CRITERIA,
    submission: { figmaUrl: 'https://www.figma.com/design/abc123/p-B' },
    assignmentTotalMarks: 20,
    assignmentTitle: ASSIGNMENT_TITLE,
    assignmentRequirements: ASSIGNMENT_REQS,
    inspectionResult,
    geminiService: {
      DEFAULT_MODEL: 'gemini-4-hydrogen',
      evaluateWithGemini: async () => ({
        ok: true,
        model: 'gemini-4-hydrogen',
        data: {
          criteriaEvaluations: [
            { criterionName: 'Workflow Completeness & Prototype Navigation', ratio: 0.6, status: 'PARTIAL', notes: 'Backward navigation incomplete', evidenceRefs: ['E1'], missing: ['Comprehensive backward navigation from Cart'] },
            { criterionName: 'Visual Consistency, Motion & Interaction Quality', ratio: 0.3, status: 'PARTIAL', notes: 'Zero auto-layout and zero components', evidenceRefs: ['E1'] },
          ],
          strengths: ['All 4 primary screens created'],
          missingRequirements: ['Backward navigation from Shopping Cart'],
          improvements: ['Use Auto-Layout and reusable components'],
        },
      }),
    },
  })

  assert.equal(draft.aiFeedback.completionStatus, 'PARTIALLY_COMPLETED')
  assert.equal(draft.aiFeedback.qualityStatus, 'POOR')
  assert.equal(draft.aiFeedback.relevanceAssessment.relevanceStatus, 'RELEVANT')
})

test('all 4 plugin PNG screenshots are preserved, matched to frames, and transmitted to Gemini without truncation to 3', () => {
  const manifest = {
    schemaVersion: '1.0',
    source: 'figma-evidence-plugin',
    pluginVersion: '1.0.0',
    extractedAt: '2026-12-05T06:30:00.000Z',
    metadata: { fileKey: null, documentName: 'p-C', editorType: 'figma', pageCount: 1 },
    evidence: {
      summary: {
        totalNodesScanned: 200,
        nodesRetained: 200,
        totalFramesCount: 4,
        meaningfulFramesCount: 4,
        autoLayoutFrameCount: 67,
        totalComponentsCount: 12,
        prototypeConnectionCount: 13,
        isEmptyArtifact: false,
      },
      frames: [
        { id: '1:1', name: 'Product Listing' },
        { id: '1:2', name: 'Product Details' },
        { id: '1:3', name: 'Shopping Cart' },
        { id: '1:4', name: 'Order Confirmation' },
      ],
      prototypeConnections: [
        { sourceNodeName: 'Buy', trigger: 'ON_CLICK', destinationName: 'Order Confirmation', transition: { type: 'SMART_ANIMATE', easing: 'EASE_IN_AND_OUT', duration: 0.3 } },
      ],
      screenshots: [
        { fileName: 'screen-1.png', nodeId: '1:1', nodeName: 'Product Listing' },
        { fileName: 'screen-2.png', nodeId: '1:2', nodeName: 'Product Details' },
        { fileName: 'screen-3.png', nodeId: '1:3', nodeName: 'Shopping Cart' },
        { fileName: 'screen-4.png', nodeId: '1:4', nodeName: 'Order Confirmation' },
      ],
      nodes: [],
    },
  }
  manifest.integrity = { manifestSha256: sha256Hex(Buffer.from(JSON.stringify(manifest), 'utf8')) }

  // Normalize as JSON manifest + verify 4-image buildMediaParts & prototype metadata in ledger & prompt
  const { normalized } = parseAndNormalizeAlternativeEvidence({ fileName: 'pc.json', manifestJson: manifest })
  normalized.renderedImages = manifest.evidence.screenshots.map((s) => ({
    fileName: s.fileName,
    nodeId: s.nodeId,
    nodeName: s.nodeName,
    mimeType: 'image/png',
    base64Data: TINY_PNG.toString('base64'),
  }))

  const { parts, imageTelemetry } = buildMediaParts(normalized, [
    { mimeType: 'image/png', caption: 'Figma Plugin Export: screen-1.png', dataUrl: `data:image/png;base64,${TINY_PNG.toString('base64')}` },
  ])
  assert.equal(parts.length, 4)
  assert.equal(imageTelemetry.uploadedCount, 4)
  assert.equal(imageTelemetry.selectedCount, 4)
  assert.equal(imageTelemetry.transmittedCount, 4)
  assert.equal(imageTelemetry.matchedScreens[3].nodeName, 'Order Confirmation')

  const ledger = buildEvidenceLedger({
    inspectionResult: normalized,
    inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
  })
  assert.equal(ledger.evidenceLedger[0].category, 'externally_supplied_plugin_evidence')
  assert.equal(ledger.evidenceLedger[0].source, 'figma_plugin_upload')
  assert.equal(ledger.evidenceLedger[0].details.prototypeConnections[0].transitionType, 'SMART_ANIMATE')

  const prompt = geminiEvaluator.buildEvaluationPrompt({
    criteria: CRITERIA,
    submission: {},
    assignment: { title: ASSIGNMENT_TITLE, requirements: ASSIGNMENT_REQS, totalMarks: 20 },
    inspectionResult: normalized,
    evidenceContext: { inspectionState: 'VERIFIED_CONTENT', evidenceLedger: ledger.evidenceLedger },
  })
  assert.match(prompt.userPrompt, /Order Confirmation/)
  assert.match(prompt.userPrompt, /SMART_ANIMATE/)
})
