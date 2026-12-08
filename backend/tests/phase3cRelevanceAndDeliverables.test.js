const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const { ARTIFACT_INSPECTION_STATES } = require('../services/figmaInspector')
const { analyzePrototypeGraph } = require('../services/prototypeGraphAnalyzer')
const {
  assessMandatoryDeliverables,
  buildEvidenceLedger,
  classifySubmissionCompletion,
  classifySubmissionQuality,
  detectScreenPresence,
  extractAssignmentRequirements,
  prepareEvaluationDraft,
  prepareReevaluationAdvisory,
  verifyAssignmentRelevance,
} = require('../services/evaluationPreparer')
const { runBenchmarkSuite } = require('../services/benchmarkHarness')

function makeMockGemini(criteriaEvaluations, extra = {}) {
  return {
    DEFAULT_MODEL: 'gemini-2.5-flash',
    evaluateWithGemini: async () => ({
      ok: true,
      model: 'gemini-2.5-flash',
      data: {
        criteriaEvaluations,
        strengths: extra.strengths || [],
        missingRequirements: extra.missingRequirements || [],
        improvements: extra.improvements || [],
        ...(extra.relevanceAssessment ? { relevanceAssessment: extra.relevanceAssessment } : {}),
      },
    }),
  }
}

describe('Phase 3C — Relevance, Deliverable Detection & Prototype Graph Suite', () => {
  it('1. zero English keyword overlap cannot independently force UNRELATED or zero marks on valid generic/multilingual screens', async () => {
    const multilingualInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { fileKey: 'MULTI123', documentName: 'Tienda Móvil', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          totalFramesCount: 3,
          meaningfulFramesCount: 3,
          autoLayoutFrameCount: 3,
          textSamples: ['Catálogo', 'Carrito', 'Pago'],
          isEmptyArtifact: false,
          coverageTelemetry: {
            selectedScreenCandidates: [
              { id: '1:1', name: 'Pantalla 1', dimensions: { width: 375, height: 812 } },
              { id: '1:2', name: 'Carrito', dimensions: { width: 375, height: 812 } },
            ],
          },
        },
        nodes: [
          { id: '1:1', name: 'Pantalla 1', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:2', name: 'Carrito', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
        ],
      },
    }

    const rel = verifyAssignmentRelevance({
      assignmentTitle: 'E-Commerce Checkout Application',
      assignmentDescription: 'Create four screens: Product Listing, Product Details, Shopping Cart, and Order Confirmation.',
      sub: { figmaUrl: 'https://www.figma.com/design/MULTI123/Tienda' },
      inspectionResult: multilingualInspection,
    })
    assert.notEqual(rel.relevanceStatus, 'UNRELATED')

    const genericInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { fileKey: 'GEN123', documentName: 'Untitled', artifactKind: 'figma_design' },
      evidence: {
        summary: { totalFramesCount: 4, meaningfulFramesCount: 4, autoLayoutFrameCount: 4, textSamples: [], isEmptyArtifact: false },
        nodes: [
          { id: '1:1', name: 'Screen 1', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:2', name: 'Screen 2', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
        ],
      },
    }
    const genRel = verifyAssignmentRelevance({
      assignmentTitle: 'Healthcare Appointment Portal',
      assignmentDescription: 'Design patient intake and doctor scheduling views with responsive spacing.',
      sub: { figmaUrl: 'https://www.figma.com/design/GEN123/Flow' },
      inspectionResult: genericInspection,
    })
    assert.equal(genRel.relevanceStatus, 'RELEVANT')

    const draft = await prepareEvaluationDraft({
      criteria: [{ name: 'Visual Rigor & Auto-Layout', maxMarks: 10 }],
      submission: { figmaUrl: 'https://www.figma.com/design/GEN123/Flow' },
      assignmentTotalMarks: 10,
      assignmentTitle: 'Healthcare Appointment Portal',
      assignmentDescription: 'Design patient intake and doctor scheduling views with responsive spacing.',
      inspectionResult: genericInspection,
      geminiService: makeMockGemini([
        { criterionName: 'Visual Rigor & Auto-Layout', ratio: 0.8, status: 'PASS', notes: 'Strong auto-layout.', evidenceRefs: ['E1'] },
      ]),
    })
    assert.equal(draft.aiSuggestedMarks, 8)
  })

  it('2. synonymous screen names (Catalog/PLP, PDP, Bag, Thank You) match mandatory screens without button-text false positives', () => {
    const inspectionWithButtonOnly = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Incomplete Shop', artifactKind: 'figma_design' },
      evidence: {
        summary: { totalFramesCount: 1, meaningfulFramesCount: 1, textSamples: ['Add to Shopping Cart', 'View Cart'], isEmptyArtifact: false },
        nodes: [
          { id: '1:1', name: 'Product Listing', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:2', name: 'Shopping Cart', type: 'RECTANGLE', depth: 2, parentId: '1:1', dimensions: { width: 140, height: 44 } },
          { id: '1:3', name: 'Shopping Cart', type: 'TEXT', depth: 3, parentId: '1:2' },
        ],
      },
    }

    const graph = analyzePrototypeGraph(inspectionWithButtonOnly)
    const cartMatch = detectScreenPresence('Shopping Cart', inspectionWithButtonOnly, graph)
    assert.equal(cartMatch.status, 'MISSING')

    const synonymInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Shop Synonyms', artifactKind: 'figma_design' },
      evidence: {
        summary: { totalFramesCount: 4, meaningfulFramesCount: 4, isEmptyArtifact: false },
        nodes: [
          { id: '1:1', name: 'Catalog (PLP)', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:2', name: 'PDP View', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:3', name: 'Bag', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: '1:4', name: 'Thank You', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
        ],
      },
    }
    const deliv = assessMandatoryDeliverables({
      assignmentTitle: 'Shopping App',
      assignmentDescription: 'Create 4 screens — Product Listing, Product Details, Shopping Cart and Order Confirmation.',
      inspectionResult: synonymInspection,
    })
    assert.equal(deliv.hasMissing, false)
    assert.equal(deliv.items.filter((i) => i.status === 'PRESENT').length, 4)
  })

  it('3. truncated evidence yields UNVERIFIED rather than MISSING, and optional requirements are not marked missing', () => {
    const truncatedInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Truncated Flow', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          totalFramesCount: 1,
          meaningfulFramesCount: 1,
          truncated: true,
          truncatedPrototypeConnections: true,
          coverageTelemetry: { truncated: true, omittedNodesCount: 45, visualCoveragePartial: true },
        },
        nodes: [{ id: '1:1', name: 'Product Listing', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } }],
      },
    }

    const deliv = assessMandatoryDeliverables({
      assignmentTitle: 'Shopping Flow',
      assignmentDescription: '- Required screens: Product Listing, Shopping Cart\n- Optional: Auto-layout spacing tokens',
      inspectionResult: truncatedInspection,
    })
    const cartItem = deliv.items.find((i) => i.name.includes('Shopping Cart'))
    assert.equal(cartItem.status, 'UNVERIFIED')
    assert.equal(deliv.hasMissing, false)
    assert.ok(!deliv.items.some((i) => i.name.includes('Auto-Layout')))

    const reqs = extractAssignmentRequirements(
      'Flow',
      '1. Must include Login screen;\n2. Optional bonus: dark mode toggle\n3. General creative polish appreciated'
    )
    assert.equal(reqs.parsedRequirements.some((r) => r.optional && /dark mode/i.test(r.originalText)), true)
    assert.equal(reqs.parsedRequirements.some((r) => r.uncertain && /creative polish/i.test(r.originalText)), true)
  })

  it('4. prototypeGraphAnalyzer maps nested interaction sources to containing screens, tracks BACK actions & disconnected screens', () => {
    const protoInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { documentName: 'Checkout Flow', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          flowStartingPointIds: ['s1'],
          prototypeConnectionCount: 3,
          prototypeSamples: [
            { sourceNodeId: 'btn-next-1', destinationId: 's2', actionType: 'NODE', navigationType: 'NAVIGATE', transitionType: 'SMART_ANIMATE' },
            { sourceNodeId: 'btn-back-2', destinationId: null, actionType: 'BACK', navigationType: 'BACK' },
            { sourceNodeId: 'btn-overlay', destinationId: 'ov1', actionType: 'NODE', navigationType: 'OPEN_OVERLAY' },
          ],
        },
        nodes: [
          { id: 's1', name: 'Home', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: 'btn-next-1', name: 'Next Button', type: 'INSTANCE', depth: 2, parentId: 's1' },
          { id: 's2', name: 'Details', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
          { id: 'btn-back-2', name: 'Back Icon', type: 'FRAME', depth: 2, parentId: 's2', dimensions: { width: 24, height: 24 } },
          { id: 'btn-overlay', name: 'Info', type: 'INSTANCE', depth: 2, parentId: 's2' },
          { id: 's3', name: 'Orphan Screen', type: 'FRAME', depth: 1, dimensions: { width: 375, height: 812 } },
        ],
      },
    }

    const graph = analyzePrototypeGraph(protoInspection)
    assert.equal(graph.staticConfigOnly, true)
    assert.equal(graph.runtimeVerified, false)
    assert.equal(graph.edges[0].fromScreenId, 's1')
    assert.equal(graph.edges[0].toScreenId, 's2')
    assert.equal(graph.backActions.length, 1)
    assert.equal(graph.overlayInteractions.length, 1)
    assert.deepEqual(graph.unreachableScreenIds, ['s3'])

    const wfWithOrphan = graph.verifyWorkflow({ requiredScreenIds: ['s1', 's2', 's3'], requireBackwardNavigation: true })
    assert.equal(wfWithOrphan.status, 'PARTIAL')
    assert.deepEqual(wfWithOrphan.disconnectedScreenIds, ['s3'])

    const wfConnected = graph.verifyWorkflow({ requiredScreenIds: ['s1', 's2'], requireBackwardNavigation: true })
    assert.equal(wfConnected.status, 'PRESENT')
    assert.equal(wfConnected.backwardNavigationPresent, true)
  })

  it('5. preserves independent completion vs quality dimensions, buildEvidenceLedger Phase 3B fields, and offline benchmark execution', async () => {
    const richInspection = {
      ok: true,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      metadata: { fileKey: 'LEDGER1', documentName: 'Checkout', artifactKind: 'figma_design' },
      evidence: {
        summary: {
          totalFramesCount: 2,
          meaningfulFramesCount: 2,
          autoLayoutFrameCount: 2,
          layoutSummary: { autoLayoutFrameCount: 2, observedSpacingValues: [16] },
          typographySummary: { uniqueStylesCount: 2, hasHeadingBodyHierarchy: true },
          coverageTelemetry: { selectedScreenCandidates: [{ id: '1:1', name: 'Home' }] },
          flowStartingPointIds: ['1:1'],
          truncatedPrototypeConnections: false,
          prototypeSamples: [{ sourceNodeId: '1:1', destinationId: '1:2', actionType: 'NODE', navigationType: 'NAVIGATE' }],
        },
        nodes: [{ id: '1:1', name: 'Home', type: 'FRAME', depth: 1 }],
      },
      renderedImages: [{ nodeId: '1:1', nodeName: 'Home', mimeType: 'image/png', base64Data: 'AA==' }],
    }

    const ledger = buildEvidenceLedger({
      sub: { figmaUrl: 'https://www.figma.com/design/LEDGER1/Checkout' },
      inspectionResult: richInspection,
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
    })
    assert.ok(ledger.evidenceLedger[0].details.layoutSummary)
    assert.ok(ledger.evidenceLedger[0].details.typographySummary)
    assert.ok(ledger.evidenceLedger[0].details.coverageTelemetry)
    assert.deepEqual(ledger.evidenceLedger[0].details.flowStartingPointIds, ['1:1'])

    // Verify appeal workflow shares exact prepareEvaluationDraft / relevance logic without external calls
    const appealAdvisory = await prepareReevaluationAdvisory({
      criteria: [{ name: 'Visual Rigor', maxMarks: 10 }],
      originalEvaluation: { totalMarks: 4, criteriaBreakdown: [{ name: 'Visual Rigor', marks: 4 }] },
      submission: { figmaUrl: 'https://www.figma.com/design/LEDGER1/Checkout' },
      assignmentTitle: 'Checkout UI',
      assignmentTotalMarks: 10,
      inspectionResult: richInspection,
      geminiService: makeMockGemini([{ criterionName: 'Visual Rigor', ratio: 0.8, status: 'PASS', notes: 'Clean layout', evidenceRefs: ['E1'] }]),
    })
    assert.equal(appealAdvisory.ok, true)
    assert.equal(appealAdvisory.aiAdvisory.suggestedTotalMarks, 8)

    // Independent quality vs completion check
    const comp = classifySubmissionCompletion({
      inspectionState: ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT,
      criteriaResults: [{ assessable: true, automatedStatus: 'PASS' }],
      coverageSummary: { status: 'COMPLETE', isPartial: false },
      mandatoryDeliverables: { items: [], hasMissing: false, hasPartial: false, hasUnverified: false },
    })
    assert.equal(comp.completionStatus, 'COMPLETED')
    const qual = classifySubmissionQuality({
      completionStatus: 'COMPLETED',
      criteriaResults: [{ assessable: true, automatedStatus: 'PASS', criterionName: 'Visual Rigor' }],
      performanceRatios: [{ assessable: true, ratio: 0.25 }],
      criteriaList: [{ name: 'Visual Rigor' }],
    })
    assert.equal(qual.qualityStatus, 'POOR')

    const suite = await runBenchmarkSuite()
    assert.equal(suite.offlineOnly, true)
    assert.ok(suite.executedCount >= 5)
  })
})
