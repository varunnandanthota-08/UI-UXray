/**
 * Evidence-First Evaluation Preparer Service
 *
 * Orchestrates the 8-stage evaluation pipeline:
 * 1. Artifact validation
 * 2. Artifact content extraction
 * 3. Evidence classification (verified artifact vs written docs vs untrusted student claims vs system limitations)
 * 4. Assignment relevance verification
 * 5. Criterion-level evidence mapping
 * 6. Gemini qualitative & multimodal analysis
 * 7. Deterministic score & evidence-reference validation via rubricScorer.js
 * 8. Structured facilitator advisory output
 */

const { calculateRubricScore } = require('./rubricScorer')
const { CANVA_GUIDANCE_MESSAGE, isCanvaUrl, validateFigmaUrl } = require('./designUrlValidator')
const { ARTIFACT_INSPECTION_STATES } = require('./figmaInspector')
const { analyzePrototypeGraph } = require('./prototypeGraphAnalyzer')
const geminiEvaluator = require('./geminiEvaluator')

const DEFAULT_MAX_MEDIA_PARTS = 4

function extractScreenshots(sub = {}) {
  if (!Array.isArray(sub.screenshots)) return []
  return sub.screenshots.filter((s) => s && typeof s === 'object' && (s.url || s.dataUrl))
}

function buildMediaParts(inspectionResult, screenshots = [], maxParts = DEFAULT_MAX_MEDIA_PARTS) {
  const parts = []
  const matchedScreens = []
  const seenBase64Prefixes = new Set()
  const rendered = Array.isArray(inspectionResult?.renderedImages) ? inspectionResult.renderedImages : []

  for (const img of rendered) {
    if (parts.length >= maxParts) break
    if (img?.base64Data && img?.mimeType) {
      const prefix = img.base64Data.slice(0, 96)
      seenBase64Prefixes.add(prefix)
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64Data,
        },
      })
      matchedScreens.push({
        fileName: img.fileName || null,
        nodeId: img.nodeId || null,
        nodeName: img.nodeName || img.fileName || 'Screen',
        source: inspectionResult?.evidenceSource === 'figma_plugin_upload' ? 'figma_plugin_upload' : 'rendered_image',
      })
    }
  }

  for (const sc of screenshots) {
    if (parts.length >= maxParts) break
    if (typeof sc.dataUrl === 'string') {
      const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(sc.dataUrl.trim())
      if (m) {
        const prefix = m[2].slice(0, 96)
        if (seenBase64Prefixes.has(prefix)) continue
        seenBase64Prefixes.add(prefix)
        parts.push({
          inlineData: {
            mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
            data: m[2],
          },
        })
        matchedScreens.push({
          fileName: sc.caption || null,
          nodeId: null,
          nodeName: sc.caption || 'Uploaded screenshot',
          source: 'student_upload',
        })
      }
    }
  }

  const uploadedCount = rendered.length || screenshots.length
  const selectedCount = Math.min(uploadedCount, maxParts)
  return {
    parts,
    imageTelemetry: {
      uploadedCount,
      selectedCount,
      transmittedCount: parts.length,
      inspectedCount: parts.length,
      maxMediaParts: maxParts,
      matchedScreens,
    },
  }
}

/**
 * Extracts and normalizes Stage 1-3 artifact inspection state and metadata.
 */
function extractInspectionState(sub = {}, inspectionResult = null) {
  const primaryDesignUrl = sub.figmaUrl || sub.figjamUrl || ''
  const figmaValidation = validateFigmaUrl(primaryDesignUrl, { optional: true })
  const prototypeValidation = validateFigmaUrl(sub.prototypeUrl, { optional: true })
  const screenshots = extractScreenshots(sub)
  const hasScreenshots = screenshots.length > 0

  const isFigmaProvided = Boolean(primaryDesignUrl)
  const isCanvaLink =
    Boolean(sub.canvaUrl) ||
    figmaValidation.isCanva ||
    prototypeValidation.isCanva ||
    isCanvaUrl(sub.figmaUrl) ||
    isCanvaUrl(sub.figjamUrl) ||
    isCanvaUrl(sub.prototypeUrl)

  const inspectionSucceeded = Boolean(inspectionResult && inspectionResult.ok)
  let inspectionState = ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE
  let metadataStatus = 'not_applicable'

  if (inspectionResult) {
    if (inspectionSucceeded) {
      inspectionState =
        inspectionResult.inspectionState ||
        (inspectionResult.evidence?.summary?.isEmptyArtifact
          ? ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY
          : ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT)
      metadataStatus =
        inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY ? 'empty' : 'success'
    } else {
      inspectionState =
        inspectionResult.inspectionState ||
        (inspectionResult.statusCode === 401 || inspectionResult.statusCode === 403 || inspectionResult.statusCode === 404
          ? ARTIFACT_INSPECTION_STATES.INACCESSIBLE
          : inspectionResult.statusCode === 400
          ? ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT
          : ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE)

      if (hasScreenshots && inspectionState === ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE) {
        inspectionState = ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE
        metadataStatus = 'partial'
      } else if (inspectionState === ARTIFACT_INSPECTION_STATES.INACCESSIBLE) {
        metadataStatus = 'inaccessible'
      } else if (inspectionState === ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT) {
        metadataStatus = 'invalid'
      } else if (inspectionState === ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT) {
        metadataStatus = 'unsupported'
      } else {
        metadataStatus = 'failed'
      }
    }
  } else if (isCanvaLink) {
    inspectionState = hasScreenshots
      ? ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE
      : ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT
    metadataStatus = hasScreenshots ? 'partial' : 'unsupported'
  } else if (isFigmaProvided && !figmaValidation.isValid) {
    inspectionState = ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT
    metadataStatus = 'invalid'
  } else if (isFigmaProvided) {
    inspectionState = hasScreenshots
      ? ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE
      : ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE
    metadataStatus = hasScreenshots ? 'partial' : 'unavailable'
  } else if (hasScreenshots) {
    inspectionState = ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE
    metadataStatus = 'partial'
  } else {
    inspectionState = 'not_applicable'
    metadataStatus = 'not_applicable'
  }

  const inspectionMetadata = inspectionResult
    ? {
        provider: 'figma',
        status: metadataStatus,
        inspectionState,
        artifactKind: inspectionResult.metadata?.artifactKind || figmaValidation.artifactKind || null,
        fileKey: inspectionResult.metadata?.fileKey || figmaValidation.fileKey || null,
        documentName: inspectionResult.metadata?.documentName || null,
        lastModified: inspectionResult.metadata?.lastModified || null,
        version: inspectionResult.metadata?.version || null,
        error: inspectionSucceeded ? null : (inspectionResult.error || 'Inspection failed'),
        inspectedAt: inspectionResult.inspectedAt ? new Date(inspectionResult.inspectedAt) : new Date(),
        cacheHit: Boolean(inspectionResult.cacheHit),
        evidenceSource: inspectionResult.evidenceSource || (inspectionSucceeded ? 'live_api' : null),
        provenance: inspectionResult.provenance || null,
        cooldownActive: Boolean(inspectionResult.cooldownActive),
        retryAfterSeconds: Number.isFinite(Number(inspectionResult.retryAfter)) ? Number(inspectionResult.retryAfter) : undefined,
      }
    : isFigmaProvided && !figmaValidation.isValid
    ? {
        provider: 'figma',
        status: metadataStatus,
        inspectionState,
        error: figmaValidation.error,
        inspectedAt: new Date(),
      }
    : {
        provider: isFigmaProvided ? 'figma' : hasScreenshots ? 'screenshots' : 'none',
        status: metadataStatus,
        inspectionState,
        artifactKind: figmaValidation.artifactKind || null,
        fileKey: figmaValidation.fileKey || null,
        error: isFigmaProvided && !hasScreenshots ? 'Automated Figma inspection was not performed.' : null,
        inspectedAt: new Date(),
      }

  const evidenceSummary = inspectionSucceeded && inspectionResult.evidence?.summary
    ? inspectionResult.evidence.summary
    : null

  return {
    inspectionMetadata,
    evidenceSummary,
    inspectionState,
    isCanvaLink,
    figmaValidation,
    prototypeValidation,
    screenshots,
  }
}

/**
 * Determines whether a rubric criterion requires Figma/FigJam/visual artifact evidence
 * vs written documentation only.
 */
function isFigmaDependentCriterion(name = '', description = '', checks = []) {
  const combined = `${name || ''} ${description || ''} ${Array.isArray(checks) ? checks.join(' ') : ''}`.toLowerCase()
  const isDocOnly =
    /\b(research|interview|persona|empathy|problem statement|written rationale|documentation|user flow|journey mapping)\b/.test(combined) &&
    !/\b(figma|figjam|prototype|ui\/ux|visual|screen|motion|layout|auto-layout|interface|design system|component|wireframe|hierarchy|functional execution)\b/.test(
      combined
    )
  if (isDocOnly) return false

  return /\b(figma|figjam|prototype|ui\/ux|visual|screen|motion|layout|auto-layout|interface|design system|component|wireframe|board|hierarchy|functional execution|diagram|sticky|connector)\b/.test(
    combined
  )
}

function classifyCriterionRequirement(criterion = {}) {
  const name = criterion?.name || ''
  const desc = criterion?.description || ''
  const checks = Array.isArray(criterion?.checks) ? criterion.checks : []
  const combined = `${name} ${desc} ${checks.join(' ')}`.toLowerCase()

  const requiresVisualArtifact = isFigmaDependentCriterion(name, desc, checks)
  const supportsWrittenDocs = /\b(research|interview|persona|empathy|user flow|journey|rationale|notes|documentation|problem)\b/.test(
    combined
  )

  if (requiresVisualArtifact && supportsWrittenDocs) {
    return { requiredEvidenceType: 'hybrid', requiresVisualArtifact: true, supportsWrittenDocs: true }
  }
  if (requiresVisualArtifact) {
    return { requiredEvidenceType: 'visual_artifact', requiresVisualArtifact: true, supportsWrittenDocs: false }
  }
  return { requiredEvidenceType: 'documentation_research', requiresVisualArtifact: false, supportsWrittenDocs: true }
}

/**
 * Stage 3: Builds an explicit, verifiable evidence ledger separating verified facts
 * from untrusted student claims and server/integration limitations.
 */
function buildEvidenceLedger({
  sub = {},
  inspectionResult = null,
  inspectionState,
  screenshots = [],
  requiresWrittenDocs = false,
}) {
  const evidenceLedger = []
  let seq = 1
  const addEvidence = (category, source, summary, details = null) => {
    const id = `E${seq++}`
    evidenceLedger.push({ id, category, source, summary, details })
    return id
  }

  const summ = inspectionResult?.ok ? inspectionResult.evidence?.summary || {} : null
  const meta = inspectionResult?.ok ? inspectionResult.metadata || {} : null
  const isPluginUpload =
    inspectionResult?.evidenceSource === 'figma_plugin_upload' ||
    meta?.evidenceSource === 'figma_plugin_upload'

  if (inspectionResult?.ok && summ) {
    const artifactSource = isPluginUpload
      ? 'figma_plugin_upload'
      : meta?.artifactKind === 'figjam'
      ? 'figjam_api'
      : 'figma_api'
    const evidenceCategory = isPluginUpload ? 'externally_supplied_plugin_evidence' : 'verified_artifact'
    const prefix = isPluginUpload ? 'Externally supplied Figma plugin export for' : 'Inspected'

    if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
      addEvidence(
        'verified_absence',
        artifactSource,
        `${prefix} ${meta?.artifactKind === 'figjam' ? 'FigJam board' : 'Figma file'} "${meta?.documentName || 'Untitled'}" contains zero meaningful content (0 non-empty stickies, 0 meaningful frames, 0 text nodes, 0 components, 0 connectors).`,
        { totalNodesScanned: summ.totalNodesScanned || 0 }
      )
    } else {
      if (meta?.artifactKind === 'figjam') {
        addEvidence(
          evidenceCategory,
          artifactSource,
          `${isPluginUpload ? 'Plugin-exported ' : ''}FigJam board "${meta.documentName || 'Untitled'}": ${summ.nonEmptyStickyCount || 0} non-empty sticky note(s), ${summ.shapesWithTextCount || 0} shape(s), ${summ.connectorCount || 0} connector(s), ${summ.nonEmptyTextCount || 0} text node(s).`,
          { stickySamples: summ.stickySamples || [], textSamples: summ.textSamples || [] }
        )
      } else {
        const rawNodes = Array.isArray(inspectionResult.evidence?.nodes) ? inspectionResult.evidence.nodes : []
        const framesList =
          Array.isArray(inspectionResult.evidence?.frames) && inspectionResult.evidence.frames.length > 0
            ? inspectionResult.evidence.frames
            : rawNodes.filter((n) => n && n.type === 'FRAME' && Number(n.depth) <= 2)
        const protoList =
          Array.isArray(inspectionResult.evidence?.prototypeConnections) && inspectionResult.evidence.prototypeConnections.length > 0
            ? inspectionResult.evidence.prototypeConnections
            : Array.isArray(summ.prototypeSamples)
            ? summ.prototypeSamples
            : []
        const selectedCandidates = Array.isArray(summ.coverageTelemetry?.selectedScreenCandidates)
          ? summ.coverageTelemetry.selectedScreenCandidates
          : []
        addEvidence(
          evidenceCategory,
          artifactSource,
          `${isPluginUpload ? 'Plugin-exported ' : ''}Figma file "${meta?.documentName || 'Untitled'}": ${summ.meaningfulFramesCount || 0} meaningful frame(s), ${summ.totalComponentsCount || 0} component(s), ${summ.autoLayoutFrameCount || 0} auto-layout frame(s), ${summ.prototypeConnectionCount || 0} prototype connection(s), ${summ.nonEmptyTextCount || 0} text node(s).`,
          {
            colors: summ.colors || [],
            typography: summ.typography || [],
            layoutSummary: summ.layoutSummary || null,
            typographySummary: summ.typographySummary || null,
            coverageTelemetry: summ.coverageTelemetry || null,
            flowStartingPointIds: Array.isArray(summ.flowStartingPointIds) ? summ.flowStartingPointIds : [],
            truncatedPrototypeConnections: Boolean(summ.truncatedPrototypeConnections),
            primaryScreenCandidates: selectedCandidates,
            topFrames: framesList.slice(0, 15).map((f) => ({
              id: f.id,
              name: f.name,
              dimensions: f.dimensions || null,
              hasAutoLayout: Boolean(f.hasAutoLayout || f.layout),
            })),
            prototypeConnections: protoList.slice(0, 30).map((p) => ({
              sourceNodeId: p.sourceNodeId || null,
              sourceNodeName: p.sourceNodeName || p.sourceNodeId || null,
              actionType: p.actionType || null,
              trigger: p.trigger || null,
              navigation: p.navigation || p.navigationType || null,
              destinationId: p.destinationId || null,
              destinationName: p.destinationName || p.destinationId || null,
              transitionType: p.transitionType || p.transition?.type || null,
              easing: p.easing || p.transition?.easing || null,
              duration: p.duration ?? p.transition?.duration ?? null,
            })),
          }
        )
      }
      if (Array.isArray(inspectionResult.renderedImages) && inspectionResult.renderedImages.length > 0) {
        const screenLabels = inspectionResult.renderedImages
          .map((img) => img.nodeName || img.fileName || img.nodeId)
          .filter(Boolean)
          .join(', ')
        addEvidence(
          isPluginUpload ? 'externally_supplied_visual_render' : 'verified_visual_render',
          isPluginUpload ? 'figma_plugin_upload_png' : 'figma_images_api',
          `${inspectionResult.renderedImages.length} PNG screen snapshot(s) ${isPluginUpload ? 'exported by Figma plugin' : 'retrieved from Figma Images API'} (${screenLabels || 'screens'}).`,
          {
            screenshotCount: inspectionResult.renderedImages.length,
            renderedNodeIds: inspectionResult.renderedImages.map((img) => img.nodeId).filter(Boolean),
            visualCoveragePartial: Boolean(summ.coverageTelemetry?.visualCoveragePartial),
          }
        )
      }
    }
  }

  if (screenshots.length > 0) {
    addEvidence(
      'verified_uploaded_screenshot',
      'student_upload',
      `${screenshots.length} supporting visual screenshot(s) uploaded by student.`
    )
  }

  if (typeof sub.researchNotes === 'string' && sub.researchNotes.trim()) {
    addEvidence('verified_written_doc', 'researchNotes', `Student supplied written research notes (${sub.researchNotes.trim().length} chars).`)
  }
  if (typeof sub.persona === 'string' && sub.persona.trim()) {
    addEvidence('verified_written_doc', 'persona', `Student supplied persona documentation (${sub.persona.trim().length} chars).`)
  }
  if (typeof sub.userFlow === 'string' && sub.userFlow.trim()) {
    addEvidence('verified_written_doc', 'userFlow', `Student supplied user flow documentation (${sub.userFlow.trim().length} chars).`)
  }

  const studentClaims = []
  if (typeof sub.additionalNotes === 'string' && sub.additionalNotes.trim()) {
    studentClaims.push(`Unverified student note claim: "${sub.additionalNotes.trim().slice(0, 250)}"`)
  }
  if (sub.figmaUrl) {
    studentClaims.push(`Submitted design link (URL presence alone does not prove completed work): ${sub.figmaUrl}`)
  }
  if (sub.figjamUrl && sub.figjamUrl !== sub.figmaUrl) {
    studentClaims.push(`Submitted FigJam link: ${sub.figjamUrl}`)
  }

  const systemLimitations = []
  if (inspectionState === ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE) {
    systemLimitations.push(
      inspectionResult?.error || 'Automated Figma/FigJam inspection is unavailable due to server configuration or API outage.'
    )
  } else if (inspectionState === ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE && inspectionResult && !inspectionResult.ok) {
    systemLimitations.push(
      `Automated Figma API inspection unavailable (${inspectionResult.error || 'server error'}); assessment relies on uploaded screenshots only.`
    )
  } else if (isPluginUpload) {
    const prov = inspectionResult?.provenance || {}
    systemLimitations.push(
      `Evidence was externally supplied via Figma plugin export${prov.extractedAt ? ` (extracted ${prov.extractedAt})` : ''}${prov.packageSha256 ? ` [SHA-256 ${prov.packageSha256.slice(0, 12)}]` : ''}, not fetched directly from Figma REST API.`
    )
    if (Array.isArray(prov.limitations)) {
      for (const l of prov.limitations.slice(0, 3)) {
        if (l) systemLimitations.push(l)
      }
    }
  }

  const missingEvidence = []
  if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
    missingEvidence.push('Verified empty Figma/FigJam artifact — no meaningful design frames, stickies, components, or diagrams found.')
  } else if (inspectionState === ARTIFACT_INSPECTION_STATES.INACCESSIBLE) {
    missingEvidence.push(`Submitted Figma/FigJam link is inaccessible (${inspectionResult?.error || 'permissions or missing file'}).`)
  } else if (inspectionState === ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT) {
    missingEvidence.push(`Submitted design URL is invalid (${inspectionResult?.error || 'malformed URL'}).`)
  } else if (inspectionState === ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT) {
    missingEvidence.push(CANVA_GUIDANCE_MESSAGE)
  } else if (inspectionState === 'not_applicable') {
    missingEvidence.push('No design link or visual screenshots submitted.')
  }

  // Only report missing written UX documentation when explicitly required by the assignment or rubric
  if (requiresWrittenDocs && !sub.researchNotes?.trim() && !sub.persona?.trim() && !sub.userFlow?.trim()) {
    missingEvidence.push('No written UX documentation (researchNotes, persona, or userFlow) provided.')
  }

  return {
    evidenceLedger,
    studentClaims,
    systemLimitations,
    missingEvidence,
  }
}

/**
 * Stage 4: Classifies semantic & deliverable relevance between assignment context and inspected artifact
 * strictly into one of four evidence-grounded states:
 * 'RELEVANT' | 'PARTIALLY_RELEVANT' | 'UNRELATED' | 'UNABLE_TO_DETERMINE'
 */
const SCREEN_ALIAS_GROUPS = [
  ['home', 'landing', 'start', 'main', 'dashboard', 'inicio', 'accueil'],
  ['product listing', 'plp', 'catalog', 'catalogue', 'products', 'browse', 'shop', 'items', 'productos'],
  ['product details', 'product detail', 'pdp', 'item detail', 'details', 'detalle', 'detalles'],
  ['shopping cart', 'cart', 'bag', 'basket', 'trolley', 'carrito', 'panier'],
  ['checkout', 'payment', 'pay', 'billing', 'pago', 'paiement'],
  ['order confirmation', 'confirmation', 'order confirmed', 'confirmed', 'thank you', 'success', 'confirmacion'],
  ['persona', 'user persona', 'empathy map', 'affinity', 'research'],
  ['login', 'sign in', 'auth', 'signup', 'register', 'onboarding'],
]

function expandScreenAliases(screenName) {
  const norm = String(screenName || '').toLowerCase().trim()
  if (!norm) return []
  const aliases = new Set([norm])
  for (const group of SCREEN_ALIAS_GROUPS) {
    const matchesGroup = group.some((term) => {
      if (norm === term) return true
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`\\b${escaped}\\b`, 'i').test(norm)
    })
    if (matchesGroup) {
      for (const term of group) aliases.add(term)
    }
  }
  return Array.from(aliases)
}

function isGenericOrMultilingualName(name) {
  const s = String(name || '').trim()
  if (!s) return false
  if (/^(frame|screen|page|view|artboard|ekran|pantalla|ecran)\s*#?\d*$/i.test(s)) return true
  if (/[^\x00-\x7F]/.test(s)) return true
  return false
}

function verifyAssignmentRelevance({
  assignmentTitle = '',
  assignmentDescription = '',
  assignmentRequirements = [],
  criteria = [],
  sub = {},
  inspectionResult = null,
}) {
  // Never classify inaccessible, failed, invalid, or uninspected artifacts as UNRELATED.
  if (!inspectionResult || !inspectionResult.ok) {
    return {
      relevanceStatus: 'UNABLE_TO_DETERMINE',
      status: 'unable_to_determine',
      isPotentiallyUnrelated: false,
      needsSemanticCheck: false,
      matchedKeywords: [],
      matchedScreens: [],
      missingExpectedDeliverables: [],
      matchedEvidenceRefs: [],
      rationale: 'Artifact could not be inspected; assignment relevance cannot be determined automatically.',
      reason: 'Artifact could not be inspected; assignment relevance cannot be determined automatically.',
    }
  }

  if (inspectionResult.inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
    return {
      relevanceStatus: 'UNABLE_TO_DETERMINE',
      status: 'unable_to_determine',
      isPotentiallyUnrelated: false,
      needsSemanticCheck: false,
      matchedKeywords: [],
      matchedScreens: [],
      missingExpectedDeliverables: [],
      matchedEvidenceRefs: ['E1'],
      rationale: 'Inspected artifact is empty; topic relevance cannot be verified until design content is added.',
      reason: 'Inspected artifact is empty; topic relevance cannot be verified until design content is added.',
    }
  }

  const reqText = Array.isArray(assignmentRequirements) ? assignmentRequirements.join(' ') : ''
  const critText = Array.isArray(criteria) ? criteria.map((c) => `${c?.name || ''} ${c?.description || ''}`).join(' ') : ''
  const contextText = `${assignmentTitle} ${assignmentDescription} ${reqText} ${critText}`.toLowerCase()
  const stopWords = new Set([
    'with', 'from', 'that', 'this', 'your', 'into', 'have', 'using', 'design',
    'flow', 'figma', 'frame', 'screens', 'project', 'assignment', 'create',
    'clean', 'at', 'least', 'provide', 'view', 'edit', 'unit', 'between', 'applied',
    'students', 'should', 'must', 'include', 'including', 'based',
  ])
  const keywords = Array.from(new Set(contextText.match(/[a-z]{4,}/g) || [])).filter((w) => !stopWords.has(w))

  const summ = inspectionResult.evidence?.summary || {}
  const docName = inspectionResult.metadata?.documentName || 'Untitled'
  const artifactKind = inspectionResult.metadata?.artifactKind || 'figma_design'
  const isTemplate = Boolean(summ.isTemplateBoilerplate)

  const expectsUiScreens = /\b(screen|auto-layout|auto layout|prototype|smart-animate|wireframe|component|pixel|ui)\b/i.test(contextText)
  const expectsResearchBoard = /\b(figjam|affinity|empathy|research board|sticky|brainstorm|journey map)\b/i.test(contextText)
  const hasUiScreens = (summ.totalFramesCount || 0) > 0 || (summ.meaningfulFramesCount || 0) > 0 || (summ.autoLayoutFrameCount || 0) > 0
  const hasPrototypeLinks = (summ.prototypeConnectionCount || 0) > 0
  const hasStickies = (summ.nonEmptyStickyCount || 0) > 0 || (summ.shapesWithTextCount || 0) > 0

  const missingExpectedDeliverables = []
  if (expectsUiScreens && !hasUiScreens && !expectsResearchBoard) {
    missingExpectedDeliverables.push('UI screen frames / Auto-Layout containers')
  }
  if (/\b(prototype|smart-animate|interactive)\b/i.test(contextText) && !hasPrototypeLinks) {
    missingExpectedDeliverables.push('Interactive prototype connections')
  }

  const rawFrames = Array.isArray(inspectionResult.evidence?.frames) ? inspectionResult.evidence.frames : []
  const rawNodes = Array.isArray(inspectionResult.evidence?.nodes) ? inspectionResult.evidence.nodes : []
  const primaryCandidateNames = (summ.coverageTelemetry?.selectedScreenCandidates || []).map((c) => c.name || '')
  const frameNames = [
    ...primaryCandidateNames,
    ...rawFrames.slice(0, 30).map((f) => f.name || ''),
    ...rawNodes.filter((n) => n.type === 'FRAME' && Number(n.depth) <= 2).slice(0, 30).map((n) => n.name || ''),
  ].filter(Boolean)

  const artifactCorpus = [
    docName,
    ...(summ.textSamples || []),
    ...(summ.stickySamples || []),
    ...frameNames,
    ...rawNodes.slice(0, 30).map((n) => n.name || ''),
    sub.researchNotes || '',
    sub.userFlow || '',
    sub.persona || '',
  ]
    .join(' ')
    .toLowerCase()

  const hasVisualRenders = Array.isArray(inspectionResult.renderedImages) && inspectionResult.renderedImages.length > 0
  const hasWrittenDocs = Boolean(sub.researchNotes?.trim() || sub.userFlow?.trim() || sub.persona?.trim())
  const hasSubstantiveArtifactSignals = hasUiScreens || hasPrototypeLinks || hasStickies || hasVisualRenders || hasWrittenDocs

  if (!artifactCorpus.trim() && !hasSubstantiveArtifactSignals) {
    return {
      relevanceStatus: 'UNABLE_TO_DETERMINE',
      status: 'unable_to_determine',
      isPotentiallyUnrelated: false,
      needsSemanticCheck: true,
      matchedKeywords: [],
      matchedScreens: [],
      missingExpectedDeliverables: [],
      matchedEvidenceRefs: [],
      rationale: 'Insufficient extracted text or node metadata to verify topic relevance automatically.',
      reason: 'Insufficient extracted text or node metadata to verify topic relevance automatically.',
    }
  }

  const matched = keywords.filter((kw) => artifactCorpus.includes(kw))
  const namedScreens = extractNamedScreens(contextText)
  const matchedScreens = namedScreens.filter((scr) => {
    const aliases = expandScreenAliases(scr)
    return frameNames.some((fn) => aliases.some((a) => fn.toLowerCase().includes(a))) || aliases.some((a) => artifactCorpus.includes(a))
  })

  const overlapRatio = keywords.length > 0 ? matched.length / keywords.length : 1
  const severeArtifactKindMismatch =
    artifactKind === 'figjam' &&
    expectsUiScreens &&
    !expectsResearchBoard &&
    !hasUiScreens &&
    !hasPrototypeLinks &&
    (isTemplate || (summ.nonEmptyStickyCount || 0) === 0)

  // 1. Positive structural mismatch: template/boilerplate FigJam board submitted when UI design screens are required
  if (severeArtifactKindMismatch) {
    const reasonParts = []
    if (isTemplate) {
      reasonParts.push(`Inspected FigJam board "${docName}" contains persona/template boilerplate`)
    } else {
      reasonParts.push(`Inspected FigJam board "${docName}"`)
    }
    if (missingExpectedDeliverables.length > 0) {
      reasonParts.push(`and is missing required ${missingExpectedDeliverables.join(' and ')}`)
    }
    return {
      relevanceStatus: 'UNRELATED',
      status: 'unrelated',
      isPotentiallyUnrelated: true,
      needsSemanticCheck: false,
      matchedKeywords: matched.slice(0, 6),
      matchedScreens,
      overlapRatio: Number(overlapRatio.toFixed(2)),
      missingExpectedDeliverables,
      matchedEvidenceRefs: ['E1'],
      rationale: `${reasonParts.join(' ')}.`,
      reason: `${reasonParts.join(' ')}.`,
    }
  }

  // 2. Strong positive alignment via primary screen names/aliases or keyword overlap
  if (matchedScreens.length > 0 || matched.length >= 2 || (expectsResearchBoard && artifactKind === 'figjam' && hasStickies)) {
    const partial = namedScreens.length > 0 && matchedScreens.length > 0 && matchedScreens.length < namedScreens.length && missingExpectedDeliverables.length > 0
    return {
      relevanceStatus: partial ? 'PARTIALLY_RELEVANT' : 'RELEVANT',
      status: partial ? 'partially_relevant' : 'relevant',
      isPotentiallyUnrelated: false,
      needsSemanticCheck: false,
      matchedKeywords: matched.slice(0, 6),
      matchedScreens,
      overlapRatio: Number(overlapRatio.toFixed(2)),
      missingExpectedDeliverables,
      matchedEvidenceRefs: ['E1'],
      rationale:
        matchedScreens.length > 0
          ? `Artifact aligns with assignment screens/aliases (${matchedScreens.join(', ')}).`
          : `Artifact aligns with assignment topic signals (${matched.slice(0, 4).join(', ')}).`,
      reason:
        matchedScreens.length > 0
          ? `Artifact aligns with assignment screens (${matchedScreens.join(', ')}).`
          : `Artifact aligns with assignment requirements.`,
    }
  }

  // 3. Zero English keyword overlap: keyword absence alone (even with substantive domain tokens)
  // must NEVER independently establish UNRELATED; defer to bounded Gemini semantic assessment.
  const hasGenericOrMultilingual =
    frameNames.some((fn) => isGenericOrMultilingualName(fn)) ||
    /[^\x00-\x7F]/.test(artifactCorpus)
  const hasAssignmentTopic = Boolean(String(assignmentTitle || '').trim() || String(assignmentDescription || '').trim())

  if (matched.length === 1 || (hasSubstantiveArtifactSignals && (hasGenericOrMultilingual || missingExpectedDeliverables.length === 0))) {
    return {
      relevanceStatus: hasGenericOrMultilingual && hasUiScreens ? 'RELEVANT' : 'PARTIALLY_RELEVANT',
      status: hasGenericOrMultilingual && hasUiScreens ? 'relevant' : 'partially_relevant',
      isPotentiallyUnrelated: false,
      needsSemanticCheck: true,
      matchedKeywords: matched.slice(0, 6),
      matchedScreens,
      overlapRatio: Number(overlapRatio.toFixed(2)),
      missingExpectedDeliverables,
      matchedEvidenceRefs: ['E1'],
      rationale: hasGenericOrMultilingual
        ? 'Artifact uses generic or non-English screen naming with valid structural signals; semantic review preserves relevance.'
        : 'Limited keyword overlap detected; structural artifact signals present without positive mismatch evidence.',
      reason: hasGenericOrMultilingual
        ? 'Valid structural design detected with generic or multilingual naming.'
        : 'Partial structural alignment detected; semantic check recommended.',
    }
  }

  return {
    relevanceStatus: 'UNABLE_TO_DETERMINE',
    status: 'unable_to_determine',
    isPotentiallyUnrelated: false,
    needsSemanticCheck: hasAssignmentTopic,
    matchedKeywords: matched.slice(0, 6),
    matchedScreens,
    overlapRatio: Number(overlapRatio.toFixed(2)),
    missingExpectedDeliverables,
    matchedEvidenceRefs: hasSubstantiveArtifactSignals ? ['E1'] : [],
    rationale: 'Insufficient semantic alignment evidence from structural rules alone; deferring to bounded semantic evaluation.',
    reason: 'Semantic relevance could not be confirmed from structural keywords alone.',
  }
}

/**
 * Baseline heuristic evaluation (used ONLY when explicitly requested via mode='heuristic').
 */
function prepareBaselineHeuristicDraft({
  criteria = [],
  submission = {},
  assignmentTotalMarks = 100,
  inspectionResult = null,
  fallbackReason = null,
  scoringPrecision = 'integer',
}) {
  const criteriaList = Array.isArray(criteria) ? criteria : []
  const sub = submission || {}

  const {
    inspectionMetadata,
    evidenceSummary,
    inspectionState,
    isCanvaLink,
    figmaValidation,
    screenshots,
  } = extractInspectionState(sub, inspectionResult)

  const ledgerInfo = buildEvidenceLedger({ sub, inspectionResult, inspectionState, screenshots })

  const tagPrefix = fallbackReason
    ? `[Fallback Heuristic - AI Unavailable: ${fallbackReason}]`
    : '[Temporary Baseline Heuristic]'

  const performanceRatios = criteriaList.map((c) => {
    const req = classifyCriterionRequirement(c)
    if (req.requiresVisualArtifact) {
      if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT) {
        return {
          assessable: true,
          ratio: 0.75,
          status: 'PASS',
          notes: `${tagPrefix} Verified Figma/FigJam structure "${inspectionMetadata.documentName || 'Design'}" contains meaningful artifacts.`,
        }
      }
      if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
        return {
          assessable: true,
          ratio: 0,
          status: 'MISSING',
          notes: `${tagPrefix} Verified empty Figma/FigJam artifact: no meaningful frames, sticky notes, components, or diagrams found.`,
        }
      }
      if (inspectionState === ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE) {
        return {
          assessable: true,
          ratio: 0.5,
          status: 'PARTIAL',
          notes: `${tagPrefix} Assessed from uploaded screenshots; automated Figma inspection unavailable.`,
        }
      }
      return {
        assessable: false,
        ratio: null,
        status: 'INSUFFICIENT_EVIDENCE',
        notes: `${tagPrefix} Unable to assess — manual verification required.`,
      }
    }

    const hasWrittenDocs = Boolean(sub.researchNotes?.trim() || sub.persona?.trim() || sub.userFlow?.trim())
    return hasWrittenDocs
      ? { assessable: true, ratio: 0.75, status: 'PASS', notes: `${tagPrefix} Written research/documentation supplied.` }
      : { assessable: true, ratio: 0, status: 'MISSING', notes: `${tagPrefix} Required written documentation missing.` }
  })

  const scoreResult = calculateRubricScore({
    criteria: criteriaList,
    performanceRatios,
    assignmentTotalMarks,
    scoringPrecision,
  })

  const missingWithFallback = [...ledgerInfo.missingEvidence]
  if (fallbackReason) {
    missingWithFallback.push(`Gemini AI evaluation unavailable: ${fallbackReason}`)
  }

  return {
    criteriaResults: scoreResult.criteriaResults.map((cr, idx) => ({
      ...cr,
      description: criteriaList[idx]?.description || '',
      checks: Array.isArray(criteriaList[idx]?.checks) ? criteriaList[idx].checks : [],
      evidenceRefs: [],
      missingRequirements: cr.assessable === false ? ledgerInfo.systemLimitations : [],
    })),
    aiFeedback: {
      strengths: [],
      missingRequirements: missingWithFallback,
      improvements: ['Review criterion alignment during facilitator critique.'],
      studentClaims: ledgerInfo.studentClaims,
      systemLimitations: ledgerInfo.systemLimitations,
      verificationActions: ['Inspect submitted artifacts manually before finalizing marks.'],
      inspectionState,
      coverageSummary: {
        assessedCriteriaCount: scoreResult.assessedCriteriaCount,
        totalCriteriaCount: criteriaList.length,
        assessedMarks: scoreResult.assessedMarks,
        assessedPossibleMarks: scoreResult.assessedPossibleMarks,
        isPartial: scoreResult.isPartial,
      },
      criterionObservations: [],
    },
    aiSuggestedMarks: scoreResult.totalSuggestedMarks,
    status: 'ai_review_complete',
    inspectionMetadata,
    evidenceSummary,
    scoringMode: fallbackReason ? 'FALLBACK_HEURISTIC' : 'TEMPORARY_HEURISTIC_BASELINE',
  }
}

/**
 * Main Stage 1-8 Evidence-First Evaluation Pipeline.
 */
async function prepareEvaluationDraft({
  criteria = [],
  submission = {},
  assignmentTotalMarks = 100,
  assignmentTitle = '',
  assignmentDescription = '',
  assignmentRequirements = [],
  inspectionResult = null,
  geminiService = null,
  allowFallback = false,
  mode = null,
  appealContext = null,
  scoringPrecision = 'integer',
}) {
  const criteriaList = Array.isArray(criteria) ? criteria : []
  const sub = submission || {}

  if (mode === 'heuristic') {
    return prepareBaselineHeuristicDraft({
      criteria: criteriaList,
      submission: sub,
      assignmentTotalMarks,
      inspectionResult,
    })
  }

  // Stage 1 & 2: Artifact validation + extraction state
  const {
    inspectionMetadata,
    evidenceSummary,
    inspectionState,
    isCanvaLink,
    figmaValidation,
    screenshots,
  } = extractInspectionState(sub, inspectionResult)

  // Determine whether assignment or rubric explicitly requires written UX documentation
  const criterionMappingsPreview = criteriaList.map((c) => classifyCriterionRequirement(c))
  const assignmentContextText = `${assignmentTitle} ${assignmentDescription} ${Array.isArray(assignmentRequirements) ? assignmentRequirements.join(' ') : ''}`
  const requiresWrittenDocs =
    criterionMappingsPreview.some((m) => !m.requiresVisualArtifact || m.requiredEvidenceType === 'hybrid') ||
    /\b(research\s*notes|user\s*research|interview|persona|user\s*flow|case\s*study|written\s*rationale)\b/i.test(assignmentContextText)

  // Stage 3: Evidence classification
  const ledgerInfo = buildEvidenceLedger({
    sub,
    inspectionResult,
    inspectionState,
    screenshots,
    requiresWrittenDocs,
  })
  const allowedEvidenceRefs = new Set(ledgerInfo.evidenceLedger.map((e) => e.id))

  // Stage 4: Assignment relevance verification
  const relevanceAssessment = verifyAssignmentRelevance({
    assignmentTitle,
    assignmentDescription,
    assignmentRequirements,
    criteria: criteriaList,
    sub,
    inspectionResult,
  })

  // Stage 5: Criterion-level evidence mapping
  const hasWrittenDocs = Boolean(sub.researchNotes?.trim() || sub.persona?.trim() || sub.userFlow?.trim())
  const visualEvidenceUnavailable = [
    ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
    ARTIFACT_INSPECTION_STATES.INACCESSIBLE,
    ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT,
    ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT,
  ].includes(inspectionState)

  const criterionMappings = criteriaList.map((c) => {
    const req = classifyCriterionRequirement(c)
    let assessable = true
    let unavailableReason = null

    if (req.requiresVisualArtifact) {
      if (visualEvidenceUnavailable) {
        assessable = false
        unavailableReason =
          inspectionState === ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE
            ? 'Automated Figma/FigJam inspection is unavailable due to server configuration or API outage — unable to assess without manual verification.'
            : inspectionState === ARTIFACT_INSPECTION_STATES.INACCESSIBLE
            ? `Submitted design file is inaccessible (${inspectionMetadata.error || 'permissions or missing file'}) — unable to assess.`
            : inspectionState === ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT
            ? CANVA_GUIDANCE_MESSAGE
            : `Submitted design URL is invalid (${inspectionMetadata.error || 'malformed URL'}) — unable to assess.`
      }
    }

    return {
      ...req,
      assessable,
      unavailableReason,
      hasWrittenDocs,
    }
  })

  // Stage 6: Gemini qualitative & multimodal analysis
  const preDeliverables = assessMandatoryDeliverables({
    assignmentTitle,
    assignmentDescription,
    assignmentRequirements,
    criteria: criteriaList,
    inspectionResult,
  })
  const { parts: mediaParts, imageTelemetry } = buildMediaParts(inspectionResult, screenshots)
  const evaluator = geminiService || geminiEvaluator
  const geminiResult = await evaluator.evaluateWithGemini({
    criteria: criteriaList,
    submission: sub,
    assignment: {
      title: assignmentTitle,
      description: assignmentDescription,
      requirements: assignmentRequirements,
      totalMarks: assignmentTotalMarks,
    },
    inspectionResult,
    evidenceContext: {
      inspectionState,
      evidenceLedger: ledgerInfo.evidenceLedger,
      systemLimitations: ledgerInfo.systemLimitations,
      relevanceAssessment,
      criterionMappings,
      mandatoryDeliverables: preDeliverables.items,
      prototypeGraph: preDeliverables.prototypeGraph
        ? {
            staticConfigOnly: true,
            runtimeVerified: false,
            screenCount: preDeliverables.prototypeGraph.screenNodes.length,
            edgeCount: preDeliverables.prototypeGraph.edges.length,
            unreachableScreenIds: preDeliverables.prototypeGraph.unreachableScreenIds,
            backActionsCount: preDeliverables.prototypeGraph.backActions.length,
          }
        : null,
    },
    mediaParts,
    appealContext,
  })

  if (!geminiResult || !geminiResult.ok) {
    if (allowFallback) {
      return prepareBaselineHeuristicDraft({
        criteria: criteriaList,
        submission: sub,
        assignmentTotalMarks,
        inspectionResult,
        fallbackReason: geminiResult?.error || 'Gemini service unreachable',
      })
    }

    return {
      error: geminiResult?.error || 'Gemini evaluation service failed.',
      errorDetails: geminiResult?.errorDetails || '',
      errorCategory: geminiResult?.errorCategory || 'provider_error',
      statusCode: geminiResult?.statusCode || 502,
    }
  }

  // Stage 7: Deterministic Server-Side Validation + rubricScorer Aggregation
  const geminiData = geminiResult.data

  // Validate optional AI semantic relevance only when structural rules requested semantic verification
  const aiRelevanceStatus = String(geminiData?.relevanceAssessment?.status || '').toUpperCase().trim()
  const validAiRelevance = ['RELEVANT', 'PARTIALLY_RELEVANT', 'UNRELATED', 'UNABLE_TO_DETERMINE'].includes(aiRelevanceStatus)
  if (relevanceAssessment.needsSemanticCheck && validAiRelevance) {
    const canAcceptAiUnrelated =
      aiRelevanceStatus === 'UNRELATED' &&
      inspectionResult?.ok &&
      inspectionState !== ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY &&
      (relevanceAssessment.matchedScreens?.length || 0) === 0
    if (aiRelevanceStatus !== 'UNRELATED' || canAcceptAiUnrelated) {
      relevanceAssessment.relevanceStatus = aiRelevanceStatus
      relevanceAssessment.status = aiRelevanceStatus.toLowerCase()
      relevanceAssessment.isPotentiallyUnrelated = aiRelevanceStatus === 'UNRELATED'
      if (geminiData.relevanceAssessment.rationale) {
        relevanceAssessment.rationale = String(geminiData.relevanceAssessment.rationale).slice(0, 300)
        relevanceAssessment.reason = relevanceAssessment.rationale
      }
    }
  }

  const performanceRatios = criteriaList.map((c, index) => {
    const mapping = criterionMappings[index]
    const rubricNameLower = (c.name || '').trim().toLowerCase()
    const matched =
      geminiData.criteriaEvaluations[index] &&
      typeof geminiData.criteriaEvaluations[index].criterionName === 'string' &&
      geminiData.criteriaEvaluations[index].criterionName.trim().toLowerCase() === rubricNameLower
        ? geminiData.criteriaEvaluations[index]
        : geminiData.criteriaEvaluations.find(
            (ce) => ce && typeof ce.criterionName === 'string' && ce.criterionName.trim().toLowerCase() === rubricNameLower
          ) || geminiData.criteriaEvaluations[index]

    let ratio = matched && Number.isFinite(matched.ratio) ? matched.ratio : 0
    let status = matched?.status || 'INSUFFICIENT_EVIDENCE'
    let notes = matched?.notes || 'Evaluated against rubric criteria.'
    let assessable = mapping.assessable

    const rawRefs = Array.isArray(matched?.evidenceRefs) ? matched.evidenceRefs : []
    const validRefs = rawRefs.filter((r) => allowedEvidenceRefs.has(r))
    const groundingCheck = validateCriterionEvidenceGrounding({
      criterion: c,
      matched,
      mapping,
      validRefs,
      inspectionResult,
      screenshots,
      hasWrittenDocs,
    })

    // Enforce deterministic evidence boundaries (never let Gemini award unbacked marks!)
    if (!mapping.assessable) {
      assessable = false
      ratio = null
      status = 'INSUFFICIENT_EVIDENCE'
      notes = `Unable to assess — manual verification required. ${mapping.unavailableReason}`
    } else if (mapping.requiresVisualArtifact && inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
      assessable = true
      ratio = 0
      status = 'MISSING'
      notes = 'Verified empty Figma/FigJam board: zero meaningful frames, sticky notes, components, or connectors were found. Link presence and student notes alone cannot earn design marks.'
    } else if (
      mapping.requiresVisualArtifact &&
      inspectionResult?.ok &&
      inspectionResult.metadata?.artifactKind === 'figjam' &&
      (inspectionResult.evidence?.summary?.totalFramesCount || 0) === 0 &&
      (inspectionResult.evidence?.summary?.autoLayoutFrameCount || 0) === 0 &&
      (inspectionResult.evidence?.summary?.prototypeConnectionCount || 0) === 0 &&
      (inspectionResult.evidence?.summary?.nonEmptyStickyCount || 0) === 0 &&
      /\b(auto-layout|layout|screen|prototype|visual rigor|design token|component|functional execution)\b/i.test(
        `${c.name || ''} ${c.description || ''}`
      )
    ) {
      assessable = true
      ratio = 0
      status = 'MISSING'
      notes = `Inspected FigJam board "${inspectionResult.metadata?.documentName || 'Untitled'}" contains ${inspectionResult.evidence?.summary?.stickyNotesCount || 0} empty sticky note(s), 0 UI frames, 0 auto-layout containers, and 0 prototype connections (template/persona placeholders only). Required UI design & workflow deliverables are absent.`
    } else if (mapping.requiresVisualArtifact && inspectionState === 'not_applicable') {
      assessable = true
      ratio = 0
      status = 'MISSING'
      notes = 'No Figma/FigJam link or visual screenshots were submitted for this design criterion.'
    } else if (mapping.requiresVisualArtifact && isCanvaLink && screenshots.length === 0) {
      assessable = false
      ratio = null
      status = 'INSUFFICIENT_EVIDENCE'
      notes = `${CANVA_GUIDANCE_MESSAGE} Manual verification required.`
    } else if (mapping.requiresVisualArtifact && Boolean(sub.figmaUrl) && !figmaValidation.isValid && screenshots.length === 0) {
      assessable = false
      ratio = null
      status = 'INSUFFICIENT_EVIDENCE'
      notes = `Invalid design URL (${figmaValidation.error || 'Invalid link'}) — unable to assess.`
    } else if (
      mapping.requiresVisualArtifact &&
      relevanceAssessment.relevanceStatus === 'UNRELATED' &&
      (inspectionResult?.evidence?.summary?.totalFramesCount || 0) === 0 &&
      (inspectionResult?.evidence?.summary?.meaningfulFramesCount || 0) === 0 &&
      (inspectionResult?.evidence?.summary?.autoLayoutFrameCount || 0) === 0 &&
      (inspectionResult?.evidence?.summary?.prototypeConnectionCount || 0) === 0
    ) {
      assessable = true
      ratio = 0
      status = 'MISSING'
      notes = `[Relevance Warning: ${relevanceAssessment.reason || 'Submitted artifact is unrelated to the required design deliverables.'}] Required UI design, layout, or prototype deliverables are demonstrably absent.`
    } else if (relevanceAssessment.relevanceStatus === 'UNRELATED') {
      // Zero assignment-specific criteria when required deliverables are absent;
      // independently assessable craft criteria follow their actual rubric descriptors (no arbitrary 0.2 cap).
      const requiresAssignmentDomain = /\b(workflow|functional|topic|research|user|execution|requirement|persona|journey)\b/i.test(
        `${c.name || ''} ${c.description || ''}`
      )
      if (requiresAssignmentDomain || validRefs.length === 0) {
        ratio = 0
        status = 'MISSING'
      }
      notes = `[Relevance Warning: ${relevanceAssessment.reason || 'Submitted artifact does not address the assignment requirements.'}] ${notes}`.trim()
    } else if (!mapping.requiresVisualArtifact && !hasWrittenDocs) {
      // Written documentation criterion with zero written artifacts -> cannot earn positive marks from empty notes
      ratio = 0
      status = 'MISSING'
      notes = 'Required written research/documentation artifacts (researchNotes, persona, userFlow) were not submitted.'
    }

    if (assessable && groundingCheck.contradictedClaims.length > 0) {
      const isPureStructuralCriterion = /^(auto[\s-]*layout|component|prototype|navigation)/i.test(String(c.name || '').trim())
      if (isPureStructuralCriterion || !groundingCheck.hasIndependentCriterionSupport) {
        if (isPureStructuralCriterion || validRefs.length > 0) {
          ratio = 0
          status = 'MISSING'
        } else {
          assessable = false
          ratio = null
          status = 'INSUFFICIENT_EVIDENCE'
        }
      }
      notes = `${notes} [Contradicted Claim: ${groundingCheck.contradictedClaims[0]}]`.trim()
    } else if (assessable && validRefs.length === 0 && ratio > 0 && groundingCheck.unsupportedClaims.length > 0) {
      notes = `${notes} [Requires Facilitator Verification: ${groundingCheck.unsupportedClaims[0]}]`.trim()
    }
    if (groundingCheck.limitations.length > 0) {
      notes = `${notes} (${groundingCheck.limitations[0]})`.trim()
    }

    return {
      assessable,
      ratio,
      status,
      notes,
      evidenceRefs: assessable ? validRefs : [],
      evidenceGrounding: groundingCheck,
      confidence: assessable ? (matched?.confidence || 'MEDIUM') : 'ABSTAIN',
      requiredEvidence:
        mapping.requiredEvidenceType === 'visual_artifact'
          ? 'Verified Figma/FigJam board content or visual screenshots'
          : mapping.requiredEvidenceType === 'hybrid'
          ? 'Verified design artifact + written UX documentation'
          : 'Written UX research/persona/flow documentation',
      availableEvidence:
        validRefs.length > 0
          ? validRefs
              .map((id) => ledgerInfo.evidenceLedger.find((e) => e.id === id)?.summary)
              .filter(Boolean)
              .join(' | ')
          : assessable && inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY
          ? 'Verified empty artifact (0 meaningful nodes)'
          : 'No verified evidence available',
      missingRequirements: Array.isArray(matched?.missing) ? matched.missing : [],
    }
  })

  const scoreResult = calculateRubricScore({
    criteria: criteriaList,
    performanceRatios,
    assignmentTotalMarks,
    scoringPrecision,
  })

  const criteriaResults = scoreResult.criteriaResults.map((cr, idx) => {
    const orig = criteriaList[idx] || {}
    const pr = performanceRatios[idx] || {}
    return {
      ...cr,
      description: orig.description || '',
      checks: Array.isArray(orig.checks) ? orig.checks : [],
      assessable: cr.assessable,
      awardedMarks: cr.awardedMarks,
      requiredEvidence: pr.requiredEvidence || '',
      availableEvidence: pr.availableEvidence || '',
      evidenceRefs: pr.evidenceRefs || [],
      missingRequirements: pr.missingRequirements || [],
      confidence: pr.confidence || 'MEDIUM',
    }
  })

  const criterionObservations = criteriaList.map((c, idx) => {
    const cr = criteriaResults[idx]
    const matched = geminiData.criteriaEvaluations[idx]
    const pr = performanceRatios[idx]
    let observations = Array.isArray(matched?.observations) ? matched.observations : [cr.automatedNotes]
    if (!cr.assessable) {
      observations = [pr.unavailableReason || 'Unable to assess — manual verification required.']
    } else if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY && criterionMappings[idx].requiresVisualArtifact) {
      observations = ['Inspected Figma/FigJam file contains zero meaningful student content.']
    }

    return {
      criterionName: c.name,
      status: cr.automatedStatus,
      observations,
      checks: cr.checks,
      description: cr.description,
      missing: Array.isArray(matched?.missing) ? matched.missing : [],
      suggestions: Array.isArray(matched?.suggestions) ? matched.suggestions : [],
    }
  })

  // Filter strengths strictly: never report strengths when artifact is empty or zero criteria are assessable
  const isTemplateOnly = Boolean(inspectionResult?.evidence?.summary?.isTemplateBoilerplate)
  const hasAnyVerifiedPositiveEvidence =
    ((inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT && !isTemplateOnly) ||
      inspectionState === ARTIFACT_INSPECTION_STATES.PARTIAL_EVIDENCE ||
      hasWrittenDocs)

  const strengths = hasAnyVerifiedPositiveEvidence && scoreResult.assessedCriteriaCount > 0
    ? (Array.isArray(geminiData.strengths) ? geminiData.strengths : []).filter(
        (s) => !/working figma link|provided.*link|submitted.*url/i.test(s)
      )
    : []

  const verificationActions = []
  if (scoreResult.unassessableCriteriaCount > 0) {
    verificationActions.push('Open the submitted Figma/FigJam link directly and perform manual rubric scoring.')
  }
  if (inspectionState === ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE) {
    if (inspectionResult?.statusCode === 429 || inspectionResult?.cooldownActive) {
      verificationActions.push('Figma API rate limit cooldown is active. Upload supporting screenshots or perform manual rubric verification directly.')
    } else if (/FIGMA_ACCESS_TOKEN/i.test(inspectionResult?.error || '')) {
      verificationActions.push('Configure FIGMA_ACCESS_TOKEN in backend/.env to enable automated Figma & FigJam inspection.')
    }
  }
  if (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY) {
    verificationActions.push('Confirm with student whether the correct non-empty Figma/FigJam URL was submitted.')
  }
  if (relevanceAssessment.isPotentiallyUnrelated) {
    verificationActions.push(relevanceAssessment.reason)
  }

  const missingSet = new Set([
    ...ledgerInfo.missingEvidence,
    ...(Array.isArray(geminiData.missingRequirements) ? geminiData.missingRequirements : []),
  ])

  const coverageSummary = {
    assessedCriteriaCount: scoreResult.assessedCriteriaCount,
    totalCriteriaCount: criteriaList.length,
    unassessableCriteriaCount: scoreResult.unassessableCriteriaCount,
    assessedMarks: scoreResult.assessedMarks,
    assessedPossibleMarks: scoreResult.assessedPossibleMarks,
    isPartial: scoreResult.isPartial,
    status:
      scoreResult.unassessableCriteriaCount === criteriaList.length
        ? 'UNABLE_TO_ASSESS'
        : scoreResult.isPartial
        ? 'PARTIAL_ASSESSMENT'
        : 'COMPLETE',
  }

  const mandatoryDeliverables = assessMandatoryDeliverables({
    assignmentTitle,
    assignmentDescription,
    assignmentRequirements,
    inspectionResult,
    criterionObservations,
    missingRequirements: Array.from(missingSet),
  })

  const completionAssessment = classifySubmissionCompletion({
    inspectionState,
    relevanceAssessment,
    criteriaResults,
    coverageSummary,
    mandatoryDeliverables,
    hasWrittenDocs,
  })

  const qualityAssessment = classifySubmissionQuality({
    completionStatus: completionAssessment.completionStatus,
    criteriaResults,
    performanceRatios,
    criteriaList,
  })

  const aiFeedback = {
    strengths,
    missingRequirements: Array.from(missingSet),
    improvements: Array.isArray(geminiData.improvements) ? geminiData.improvements : [],
    studentClaims: ledgerInfo.studentClaims,
    systemLimitations: ledgerInfo.systemLimitations,
    verificationActions,
    inspectionState,
    completionStatus: completionAssessment.completionStatus,
    qualityStatus: qualityAssessment.qualityStatus,
    completionAssessment,
    qualityAssessment,
    mandatoryDeliverables,
    screenshotCoverage: imageTelemetry,
    structuredFeedback: {
      verifiedStrengths: strengths,
      evidenceSupportedDeficiencies: criterionObservations.flatMap((c) => (Array.isArray(c.missing) ? c.missing : [])),
      actionableImprovements: Array.isArray(geminiData.improvements) ? geminiData.improvements : [],
      missingMandatoryRequirements: Array.from(missingSet),
      inspectionLimitations: ledgerInfo.systemLimitations,
      itemsRequiringFacilitatorReview: verificationActions,
    },
    relevanceAssessment: {
      relevanceStatus: relevanceAssessment.relevanceStatus,
      reason: relevanceAssessment.reason || null,
      matchedKeywords: relevanceAssessment.matchedKeywords || [],
      missingExpectedDeliverables: relevanceAssessment.missingExpectedDeliverables || [],
    },
    coverageSummary,
    criterionObservations,
    ...(appealContext
      ? {
          appealAssessment: geminiData.appealAssessment || 'UNABLE_TO_ASSESS',
          appealSummary: geminiData.appealSummary || '',
        }
      : {}),
  }

  return {
    criteriaResults,
    aiFeedback,
    aiSuggestedMarks: scoreResult.totalSuggestedMarks,
    status: 'ai_review_complete',
    inspectionMetadata,
    evidenceSummary,
    scoringMode: 'GEMINI_AI_EVALUATION',
    model: geminiResult.model || geminiEvaluator.DEFAULT_MODEL,
    pipelineVersion: 2,
  }
}

function validateCriterionEvidenceGrounding({
  criterion = {},
  matched = {},
  mapping = {},
  validRefs = [],
  inspectionResult = null,
  screenshots = [],
  hasWrittenDocs = false,
}) {
  const summ = inspectionResult?.evidence?.summary || {}
  const renderedImages = Array.isArray(inspectionResult?.renderedImages) ? inspectionResult.renderedImages : []
  const hasVisualRenders = renderedImages.length > 0 || screenshots.length > 0
  const protos =
    Array.isArray(inspectionResult?.evidence?.prototypeConnections) && inspectionResult.evidence.prototypeConnections.length > 0
      ? inspectionResult.evidence.prototypeConnections
      : Array.isArray(summ.prototypeSamples)
      ? summ.prototypeSamples
      : []

  const claimText = [
    criterion.name || '',
    criterion.description || '',
    matched.notes || '',
    ...(Array.isArray(matched.observations) ? matched.observations : []),
  ]
    .join(' ')
    .toLowerCase()

  const unsupportedClaims = []
  const contradictedClaims = []
  const limitations = []

  const isTruncated = Boolean(summ.truncated || summ.coverageTelemetry?.truncated)
  const knownAutoLayoutCount = Number.isFinite(Number(summ.autoLayoutFrameCount))
    ? Number(summ.autoLayoutFrameCount)
    : Number.isFinite(Number(summ.layoutSummary?.autoLayoutFrameCount))
    ? Number(summ.layoutSummary.autoLayoutFrameCount)
    : null
  const knownComponentCount =
    Number.isFinite(Number(summ.totalComponentsCount)) || Number.isFinite(Number(summ.totalInstancesCount))
      ? (Number(summ.totalComponentsCount) || 0) + (Number(summ.totalInstancesCount) || 0)
      : null
  const knownPrototypeCount = Number.isFinite(Number(summ.prototypeConnectionCount))
    ? Number(summ.prototypeConnectionCount)
    : protos.length > 0
    ? protos.length
    : null

  const hasAutoLayoutEvidence = (knownAutoLayoutCount || 0) > 0
  const hasComponentEvidence = (knownComponentCount || 0) > 0
  const hasTypographyEvidence =
    (Array.isArray(summ.typography) && summ.typography.length > 0) ||
    (summ.typographySummary?.uniqueStylesCount || 0) > 0 ||
    hasVisualRenders
  const hasPrototypeEvidence = (knownPrototypeCount || 0) > 0 || protos.length > 0
  const hasMotionEvidence = protos.some((p) => Boolean(p?.transitionType || p?.transition?.type || p?.easing || p?.duration))
  const hasResearchEvidence = hasWrittenDocs || (summ.nonEmptyStickyCount || 0) > 0 || (summ.shapesWithTextCount || 0) > 0
  const hasVisualEvidence = hasVisualRenders || (Array.isArray(summ.colors) && summ.colors.length > 0) || hasAutoLayoutEvidence
  const hasIndependentCriterionSupport =
    hasVisualRenders ||
    hasTypographyEvidence ||
    hasResearchEvidence ||
    (Array.isArray(summ.colors) && summ.colors.length > 0)

  if (/\b(auto[\s-]*layout|padding|itemspacing)\b/i.test(claimText) && !hasAutoLayoutEvidence) {
    if (knownAutoLayoutCount === 0 && !isTruncated && /\b(uses|has|well[\s-]*structured|consistent|applied)\s+auto[\s-]*layout\b/i.test(claimText)) {
      contradictedClaims.push('Claimed auto-layout usage, but 0 auto-layout frames were detected in complete artifact metadata.')
    } else {
      unsupportedClaims.push('Auto-layout claim lacks verified auto-layout frame metadata.')
    }
  }

  if (/\b(reusable\s+component|component\s+library|component\s+instance|design\s+system)\b/i.test(claimText) && !hasComponentEvidence && !hasVisualRenders) {
    if (knownComponentCount === 0 && !isTruncated) {
      contradictedClaims.push('Claimed component reuse, but 0 components or instances were detected in complete structural metadata.')
    } else {
      unsupportedClaims.push('Component reuse claim lacks structural component metadata or visual verification.')
    }
  }

  if (/\b(typography|typeface|font\s+hierarchy|letter[\s-]*spacing)\b/i.test(claimText) && !hasTypographyEvidence) {
    unsupportedClaims.push('Typography claim lacks text-style metadata or visual screenshot evidence.')
  }

  if (/\b(prototype\s+navigation|wired\s+screens|interactive\s+flow)\b/i.test(claimText) && !hasPrototypeEvidence) {
    if (knownPrototypeCount === 0 && !isTruncated) {
      contradictedClaims.push('Claimed interactive prototype navigation, but 0 prototype connections were detected in complete metadata.')
    } else {
      unsupportedClaims.push('Prototype navigation claim lacks verified reaction metadata.')
    }
  }

  if (/\b(verified\s+runtime|tested\s+playback|runs\s+smoothly\s+at\s+runtime)\b/i.test(claimText)) {
    limitations.push('Static prototype graph metadata does not verify runtime playback behaviour.')
  }

  if (/\b(smart[\s-]*animate|motion\s+easing|transition\s+duration)\b/i.test(claimText) && !hasMotionEvidence) {
    unsupportedClaims.push('Motion/easing claim lacks verified transition metadata.')
  }

  if (/\b(user\s+research|interview|persona|affinity)\b/i.test(claimText) && !mapping.requiresVisualArtifact && !hasResearchEvidence) {
    unsupportedClaims.push('Research claim lacks written documentation or FigJam sticky-note evidence.')
  }

  if (/\b(visual\s+hierarchy|color\s+contrast|visual\s+polish|aesthetics)\b/i.test(claimText) && !hasVisualEvidence) {
    unsupportedClaims.push('Visual quality claim lacks rendered screenshots or style metadata.')
  }

  const grounded = validRefs.length > 0 && contradictedClaims.length === 0 && unsupportedClaims.length === 0
  return {
    grounded,
    hasVisualEvidence,
    hasIndependentCriterionSupport,
    validRefs,
    unsupportedClaims,
    contradictedClaims,
    limitations,
  }
}

function extractNamedScreens(text = '') {
  if (!text || typeof text !== 'string') return []
  const screens = []
  // Match em-dash, colon, or parens lists like: "screens — Product Listing, Product Details, Shopping Cart and Order Confirmation"
  const listRegex = /(?:screens?|pages?|views?)\s*(?:—|--|:|-|\()\s*([^—.\n;)]+)/gi
  let match
  while ((match = listRegex.exec(text)) !== null) {
    if (match[1]) {
      const rawParts = match[1].split(/,|\band\b/i)
      for (const part of rawParts) {
        const cleaned = part.trim().replace(/^[-–—:*•\s]+|[-–—:\s]+$/g, '')
        if (cleaned && cleaned.length >= 3 && cleaned.length <= 50 && !/\b(required|optional|mobile|flow)\b/i.test(cleaned)) {
          screens.push(cleaned)
        }
      }
    }
  }
  return Array.from(new Set(screens))
}

function extractAssignmentRequirements(assignmentTitle = '', assignmentDescription = '', assignmentRequirements = [], criteria = []) {
  const reqArray = Array.isArray(assignmentRequirements) ? assignmentRequirements : []
  const combinedLines = [
    ...reqArray.map((r) => String(r || '')),
    ...String(assignmentDescription || '').split(/\r?\n|;/),
  ]
  const parsed = []
  let seq = 1
  for (const rawLine of combinedLines) {
    const trimmed = rawLine.trim().replace(/^[-*•\d.)#\s]+/, '').trim()
    if (!trimmed || trimmed.length < 4) continue
    const optional = /\b(optional|bonus|nice to have|if applicable|stretch goal)\b/i.test(trimmed)
    let category = 'uncertain'
    if (/\b(screen|page|view|wireframe)\b/i.test(trimmed)) category = 'screen'
    else if (/\b(prototype|navigation|forward|backward|flow|smart[\s-]*animate)\b/i.test(trimmed)) category = 'navigation'
    else if (/\b(auto[\s-]*layout|spacing|padding|component|grid|typography|hierarchy)\b/i.test(trimmed)) category = 'quality_or_layout'
    else if (/\b(research|persona|user flow|interview|sticky|figjam|notes|documentation)\b/i.test(trimmed)) category = 'documentation'
    parsed.push({
      requirementId: `REQ-${seq++}`,
      originalText: trimmed,
      optional,
      category,
      uncertain: category === 'uncertain',
    })
  }
  return {
    namedScreens: extractNamedScreens(`${assignmentTitle} ${assignmentDescription} ${reqArray.join(' ')} ${criteria.map((c) => c?.description || '').join(' ')}`),
    parsedRequirements: parsed,
  }
}

function parseExpectedScreenCount(text = '') {
  if (!text || typeof text !== 'string') return null
  const numMatch = /\b(\d+)\s+(?:mobile\s+|application\s+|primary\s+|ui\s+)?(?:flow\s+)?screens?\b/i.exec(text)
  if (numMatch) return Number(numMatch[1])
  const wordNums = { two: 2, three: 3, four: 4, five: 5, six: 6 }
  const wordMatch = /\b(two|three|four|five|six)\s+(?:mobile\s+|application\s+|primary\s+|ui\s+)?(?:flow\s+)?screens?\b/i.exec(text)
  if (wordMatch) return wordNums[wordMatch[1].toLowerCase()] || null
  return null
}

function detectScreenPresence(screenName, inspectionResult, graphAnalysis) {
  const summ = inspectionResult?.evidence?.summary || {}
  const rawNodes = Array.isArray(inspectionResult?.evidence?.nodes) ? inspectionResult.evidence.nodes : []
  const explicitFrames = Array.isArray(inspectionResult?.evidence?.frames) ? inspectionResult.evidence.frames : []
  const selectedCandidates = Array.isArray(summ.coverageTelemetry?.selectedScreenCandidates)
    ? summ.coverageTelemetry.selectedScreenCandidates
    : []
  const renderedImages = Array.isArray(inspectionResult?.renderedImages) ? inspectionResult.renderedImages : []

  // Collect ONLY structural primary screens (exclude buttons, product cards, text layers, components, empty placeholders)
  const screenMap = new Map()
  const addScreenRecord = (id, name, dimensions, childCount) => {
    if (!id && !name) return
    const w = Number(dimensions?.width || 0)
    const h = Number(dimensions?.height || 0)
    if (w > 0 && h > 0 && w < 200 && h < 200) return
    const key = String(id || name)
    if (!screenMap.has(key)) {
      screenMap.set(key, { id: id ? String(id) : null, name: String(name || ''), childCount: childCount ?? null })
    }
  }

  for (const s of selectedCandidates) addScreenRecord(s.id, s.name, s.dimensions, s.childCount)
  for (const f of explicitFrames) addScreenRecord(f.id, f.name, f.dimensions, f.childCount)
  for (const n of rawNodes) {
    if (n && n.type === 'FRAME' && Number(n.depth) <= 2) {
      addScreenRecord(n.id, n.name, n.dimensions, n.childCount)
    }
  }

  const primaryScreens = Array.from(screenMap.values())
  const aliases = expandScreenAliases(screenName)

  const matchedScreens = primaryScreens.filter((scr) => {
    const lower = scr.name.toLowerCase()
    return aliases.some((a) => lower.includes(a))
  })

  // Also check rendered screenshots nodeName
  const matchedRenders = renderedImages.filter((img) => {
    const lower = String(img.nodeName || '').toLowerCase()
    return aliases.some((a) => lower.includes(a))
  })

  // Also check prototype destinations targeting a primary screen
  const matchedDestinations = (graphAnalysis?.edges || []).filter((e) => {
    const lower = String(e.toScreenName || '').toLowerCase()
    return e.toScreenId && aliases.some((a) => lower.includes(a))
  })

  if (matchedScreens.length > 0 || matchedRenders.length > 0 || matchedDestinations.length > 0) {
    const nodeIds = Array.from(
      new Set([
        ...matchedScreens.map((s) => s.id).filter(Boolean),
        ...matchedRenders.map((r) => r.nodeId).filter(Boolean),
        ...matchedDestinations.map((d) => d.toScreenId).filter(Boolean),
      ])
    )
    return {
      status: 'PRESENT',
      matchedNodeIds: nodeIds,
      matchedEvidenceRefs: ['E1', ...(matchedRenders.length > 0 ? ['E2'] : [])],
      confidence: 'HIGH',
      rationale: `Primary screen or destination matching "${screenName}" detected (${matchedScreens.map((s) => s.name).join(', ') || matchedDestinations[0]?.toScreenName || 'rendered screen'}).`,
      limitations: [],
    }
  }

  // Handle generic/multilingual screen naming or truncated evidence -> never falsely mark MISSING
  const hasGenericOrMultilingualScreens = primaryScreens.some((s) => isGenericOrMultilingualName(s.name))
  const isTruncated = Boolean(summ.truncated || summ.coverageTelemetry?.truncated || summ.coverageTelemetry?.visualCoveragePartial)

  if (isTruncated || hasGenericOrMultilingualScreens) {
    return {
      status: 'UNVERIFIED',
      matchedNodeIds: [],
      matchedEvidenceRefs: [],
      confidence: 'LOW',
      rationale: isTruncated
        ? `Screen "${screenName}" was not confirmed because extracted artifact coverage is truncated/partial.`
        : `Artifact uses generic or non-English screen titles (${primaryScreens.slice(0, 3).map((s) => s.name).join(', ')}); exact screen "${screenName}" requires visual or semantic verification.`,
      limitations: [isTruncated ? 'Evidence traversal was truncated; absence cannot be established.' : 'Generic or non-English screen naming.'],
    }
  }

  return {
    status: 'MISSING',
    matchedNodeIds: [],
    matchedEvidenceRefs: [],
    confidence: 'HIGH',
    rationale: `No primary screen frame, destination, or screenshot matching "${screenName}" was found in complete structural inspection.`,
    limitations: [],
  }
}

function assessMandatoryDeliverables({
  assignmentTitle = '',
  assignmentDescription = '',
  assignmentRequirements = [],
  criteria = [],
  inspectionResult = null,
  criterionObservations = [],
  missingRequirements = [],
} = {}) {
  const reqText = Array.isArray(assignmentRequirements) ? assignmentRequirements.join(' ') : ''
  const contextText = `${assignmentTitle} ${assignmentDescription} ${reqText}`
  const items = []

  if (!inspectionResult || !inspectionResult.ok) {
    items.push({
      requirementId: 'DELIV-ARTIFACT',
      requirementText: 'Primary Design Artifact',
      name: 'Primary Design Artifact',
      status: 'UNVERIFIED',
      matchedEvidenceRefs: [],
      matchedNodeIds: [],
      rationale: inspectionResult?.error || 'Artifact inspection unavailable',
      evidence: inspectionResult?.error || 'Artifact inspection unavailable',
      limitations: ['Automated inspection did not succeed.'],
      confidence: 'ABSTAIN',
    })
    return { items, hasMissing: false, hasPartial: false, hasUnverified: true, prototypeGraph: null }
  }

  const summ = inspectionResult.evidence?.summary || {}
  const frames = Array.isArray(inspectionResult.evidence?.frames) ? inspectionResult.evidence.frames : []
  const protos =
    Array.isArray(inspectionResult.evidence?.prototypeConnections) && inspectionResult.evidence.prototypeConnections.length > 0
      ? inspectionResult.evidence.prototypeConnections
      : Array.isArray(summ.prototypeSamples)
      ? summ.prototypeSamples
      : []
  const graphAnalysis = analyzePrototypeGraph(inspectionResult)
  const { namedScreens, parsedRequirements } = extractAssignmentRequirements(
    assignmentTitle,
    assignmentDescription,
    assignmentRequirements,
    criteria
  )

  let reqIdx = 1
  const nextReqId = () => `DELIV-${reqIdx++}`

  // 1. Named mandatory screens (evidence-supported screen detection, excluding button/text false positives)
  if (namedScreens.length > 0) {
    const matchedIdsForProto = []
    for (const screenName of namedScreens) {
      const detection = detectScreenPresence(screenName, inspectionResult, graphAnalysis)
      matchedIdsForProto.push(...detection.matchedNodeIds)
      items.push({
        requirementId: nextReqId(),
        requirementText: `Required screen: ${screenName}`,
        name: `Screen: ${screenName}`,
        status: detection.status,
        matchedEvidenceRefs: detection.matchedEvidenceRefs,
        matchedNodeIds: detection.matchedNodeIds,
        rationale: detection.rationale,
        evidence: detection.rationale,
        limitations: detection.limitations,
        confidence: detection.confidence,
      })
    }
    graphAnalysis._requiredScreenIds = Array.from(new Set(matchedIdsForProto))
  } else {
    const expectedCount = parseExpectedScreenCount(contextText)
    if (expectedCount) {
      const actualFrames = Math.max(
        graphAnalysis.screenNodes.length,
        frames.length,
        summ.meaningfulFramesCount || 0
      )
      const isTruncated = Boolean(summ.truncated || summ.coverageTelemetry?.truncated)
      const status =
        actualFrames >= expectedCount ? 'PRESENT' : isTruncated ? 'UNVERIFIED' : actualFrames > 0 ? 'PARTIAL' : 'MISSING'
      items.push({
        requirementId: nextReqId(),
        requirementText: `${expectedCount} primary screens required`,
        name: `Primary Screens (${expectedCount} required)`,
        status,
        matchedEvidenceRefs: actualFrames > 0 ? ['E1'] : [],
        matchedNodeIds: graphAnalysis.screenNodes.map((s) => s.id),
        rationale: `${actualFrames} primary screen frame(s) detected against ${expectedCount} required.`,
        evidence: `${actualFrames} frame(s) detected against ${expectedCount} required.`,
        limitations: isTruncated && actualFrames < expectedCount ? ['Traversal truncated; remaining screens unverified.'] : [],
        confidence: status === 'UNVERIFIED' ? 'LOW' : 'HIGH',
      })
    }
  }

  // 2. Interactive Prototype & Bidirectional Navigation (graph-based verification)
  const navExplicitlyRequired = /\b(interactive prototype|prototype connections|forward and backward|navigation|wire.*screen)\b/i.test(
    contextText
  )
  const navOptional = parsedRequirements.some((r) => r.category === 'navigation' && r.optional)
  if (navExplicitlyRequired && !navOptional) {
    const requireBackward = /\b(backward navigation|bidirectional|back button|back action|return to)\b/i.test(contextText)
    const graphResult = graphAnalysis.verifyWorkflow({
      requiredScreenIds: graphAnalysis._requiredScreenIds || [],
      requireBackwardNavigation: requireBackward,
    })

    const missingNavText = [
      ...(missingRequirements || []),
      ...criterionObservations.flatMap((c) => (Array.isArray(c.missing) ? c.missing : [])),
    ].join(' ')
    const aiFlagsIncompleteNav =
      /\b(backward navigation|bidirectional|missing.*navigation|unwired|only \d+ prototype|order confirmation.*not wired|incomplete.*navigation)\b/i.test(
        missingNavText
      )

    let navStatus = graphResult.status
    if (navStatus === 'PRESENT' && aiFlagsIncompleteNav) navStatus = 'PARTIAL'

    items.push({
      requirementId: nextReqId(),
      requirementText: requireBackward ? 'Interactive prototype with forward and backward navigation' : 'Interactive prototype navigation',
      name: 'Interactive Prototype & Navigation',
      status: navStatus,
      matchedEvidenceRefs: graphAnalysis.hasPrototypeData ? ['E1'] : [],
      matchedNodeIds: graphAnalysis.edges.map((e) => e.sourceNodeId).filter(Boolean).slice(0, 12),
      rationale: graphResult.summary,
      evidence: graphResult.summary,
      limitations: [
        ...(graphAnalysis.truncated ? ['Prototype connections truncated; missing edges may exist beyond limit.'] : []),
        'Graph metadata verifies static configuration only, not runtime playback.',
      ],
      confidence: graphAnalysis.truncated ? 'LOW' : 'HIGH',
    })
  }

  // 3. Smart Animate / Motion Easing (when explicitly required and non-optional)
  if (/\bsmart[\s-]*animate\b/i.test(contextText) && protos.length > 0) {
    const hasSmartAnimate = protos.some(
      (p) =>
        /smart_animate|smart animate/i.test(String(p?.transitionType || p?.transition?.type || ''))
    )
    items.push({
      requirementId: nextReqId(),
      requirementText: 'Smart Animate transitions',
      name: 'Smart Animate Transitions',
      status: hasSmartAnimate ? 'PRESENT' : graphAnalysis.truncated ? 'UNVERIFIED' : 'PARTIAL',
      matchedEvidenceRefs: hasSmartAnimate ? ['E1'] : [],
      matchedNodeIds: [],
      rationale: hasSmartAnimate
        ? 'Smart Animate transition detected in prototype connections.'
        : 'Prototype connections present, but Smart Animate transition type was not detected.',
      evidence: hasSmartAnimate
        ? 'Smart Animate transition detected in prototype connections.'
        : 'Prototype connections present, but Smart Animate transition type was not detected.',
      limitations: [],
      confidence: 'HIGH',
    })
  }

  // 4. Auto-Layout & Components (when explicitly required and non-optional)
  const autoLayoutOptional = /\boptional[^.\n]*auto[\s-]*layout\b/i.test(contextText)
  if (/\bauto[\s-]*layout\b/i.test(contextText) && !autoLayoutOptional) {
    const autoCount = summ.autoLayoutFrameCount || 0
    items.push({
      requirementId: nextReqId(),
      requirementText: 'Responsive Auto-Layout',
      name: 'Responsive Auto-Layout',
      status: autoCount > 0 ? 'PRESENT' : 'MISSING',
      matchedEvidenceRefs: autoCount > 0 ? ['E1'] : [],
      matchedNodeIds: [],
      rationale: `${autoCount} auto-layout frame(s) detected.`,
      evidence: `${autoCount} auto-layout frame(s) detected.`,
      limitations: [],
      confidence: 'HIGH',
    })
  }

  return {
    items,
    hasMissing: items.some((i) => i.status === 'MISSING'),
    hasPartial: items.some((i) => i.status === 'PARTIAL'),
    hasUnverified: items.some((i) => i.status === 'UNVERIFIED'),
    prototypeGraph: graphAnalysis,
  }
}

function classifySubmissionCompletion({
  inspectionState,
  relevanceAssessment = {},
  criteriaResults = [],
  coverageSummary = {},
  mandatoryDeliverables = { items: [], hasMissing: false, hasPartial: false, hasUnverified: false },
  hasWrittenDocs = false,
} = {}) {
  const assessableCriteria = criteriaResults.filter((c) => c.assessable !== false)
  if (coverageSummary.status === 'UNABLE_TO_ASSESS' || assessableCriteria.length === 0 || mandatoryDeliverables.hasUnverified) {
    return {
      completionStatus: 'UNABLE_TO_ASSESS',
      reason: 'Artifact evidence could not be verified automatically; completion status cannot be determined.',
    }
  }

  const allMissing = assessableCriteria.every((c) => c.automatedStatus === 'MISSING')
  if (
    (inspectionState === ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY && !hasWrittenDocs) ||
    (inspectionState === 'not_applicable' && !hasWrittenDocs) ||
    (relevanceAssessment.relevanceStatus === 'UNRELATED' && allMissing)
  ) {
    return {
      completionStatus: 'NOT_STARTED',
      reason: 'Required assignment deliverables are absent or unstarted in the verified submission.',
    }
  }

  const hasMissingCriterion = assessableCriteria.some((c) => c.automatedStatus === 'MISSING')
  const hasMissingDeliverables =
    Array.isArray(relevanceAssessment.missingExpectedDeliverables) &&
    relevanceAssessment.missingExpectedDeliverables.length > 0

  if (
    mandatoryDeliverables.hasMissing ||
    mandatoryDeliverables.hasPartial ||
    coverageSummary.isPartial ||
    hasMissingCriterion ||
    hasMissingDeliverables
  ) {
    return {
      completionStatus: 'PARTIALLY_COMPLETED',
      reason: 'Some deliverables are implemented, while one or more mandatory screens or functional requirements remain incomplete or missing.',
    }
  }

  return {
    completionStatus: 'COMPLETED',
    reason: 'All mandatory assignment deliverables and functional requirements are present in the inspected submission.',
  }
}

function classifySubmissionQuality({
  completionStatus,
  criteriaResults = [],
  performanceRatios = [],
  criteriaList = [],
} = {}) {
  const assessableEntries = performanceRatios
    .map((pr, idx) => ({ pr, cr: criteriaResults[idx], crit: criteriaList[idx] }))
    .filter((entry) => entry.pr && entry.pr.assessable !== false && entry.cr && entry.cr.assessable !== false)

  if (completionStatus === 'UNABLE_TO_ASSESS' || assessableEntries.length === 0) {
    return {
      qualityStatus: 'UNABLE_TO_ASSESS',
      assessedImplementedCount: 0,
      averageImplementedRatio: null,
      reason: 'Artifact evidence is unavailable; quality cannot be assessed without manual verification.',
    }
  }

  if (completionStatus === 'NOT_STARTED') {
    return {
      qualityStatus: 'POOR',
      assessedImplementedCount: 0,
      averageImplementedRatio: 0,
      reason: 'No substantive required deliverables were implemented in the verified artifact.',
    }
  }

  // Evaluate quality independently from deliverable completeness: prioritize craft/visual/interaction
  // criteria when present so missing-screen completeness in Workflow criteria is not double-penalized.
  const implementedEntries = assessableEntries.filter((entry) => entry.cr.automatedStatus !== 'MISSING')
  if (implementedEntries.length === 0) {
    return {
      qualityStatus: 'POOR',
      assessedImplementedCount: 0,
      averageImplementedRatio: 0,
      reason: 'Implemented deliverables did not meet minimum rubric quality standards.',
    }
  }

  const craftEntries = implementedEntries.filter((entry) =>
    /\b(visual|rigor|auto-layout|layout|motion|interaction|component|hierarchy|consistency|quality|craft)\b/i.test(
      `${entry.cr?.criterionName || ''} ${entry.crit?.description || ''}`
    )
  )
  const targetEntries =
    completionStatus === 'PARTIALLY_COMPLETED' && craftEntries.length > 0
      ? craftEntries
      : implementedEntries

  const avgRatio =
    targetEntries.reduce((sum, entry) => sum + (Number(entry.pr.ratio) || 0), 0) /
    targetEntries.length
  const roundedRatio = Number(avgRatio.toFixed(2))

  let qualityStatus = 'POOR'
  if (avgRatio >= 0.85) {
    qualityStatus = 'HIGH_QUALITY'
  } else if (avgRatio >= 0.7) {
    qualityStatus = 'GOOD'
  } else if (avgRatio >= 0.45) {
    qualityStatus = 'AVERAGE'
  }

  return {
    qualityStatus,
    assessedImplementedCount: targetEntries.length,
    averageImplementedRatio: roundedRatio,
    reason: `Evaluated across ${targetEntries.length} implemented quality criterion/criteria (average craft score ${Math.round(roundedRatio * 100)}%).`,
  }
}

/**
 * Runs an independent, evidence-grounded AI advisory reassessment for a student appeal.
 * Never mutates the original finalized Evaluation or facilitator-entered marks.
 */
async function prepareReevaluationAdvisory({
  criteria = [],
  submission = {},
  assignmentTotalMarks = 100,
  assignmentTitle = '',
  assignmentDescription = '',
  assignmentRequirements = [],
  inspectionResult = null,
  geminiService = null,
  originalEvaluation = null,
  appealReason = '',
  requestedAt = null,
  evidenceProvenance = {},
} = {}) {
  const originalCriteria = Array.isArray(originalEvaluation?.criteriaResults)
    ? originalEvaluation.criteriaResults
    : []

  const normalizedCriteria =
    Array.isArray(criteria) && criteria.length > 0
      ? criteria
      : originalCriteria.map((cr, idx) => ({
          _id: cr.criterionId,
          name: cr.criterionName || `Criterion ${idx + 1}`,
          description: '',
          maxMarks: cr.maxMarks,
          weightage: 0,
        }))

  const originalTotalMarks = Number(originalEvaluation?.finalMarks ?? originalEvaluation?.aiSuggestedMarks ?? 0)
  const originalTotalMaxMarks = normalizedCriteria.reduce((sum, c, idx) => {
    const fallbackMax = originalCriteria[idx]?.maxMarks
    const m = Number(c?.maxMarks ?? fallbackMax)
    return Number.isFinite(m) && m > 0 ? sum + m : sum
  }, 0)

  const draft = await prepareEvaluationDraft({
    criteria: normalizedCriteria,
    submission,
    assignmentTotalMarks: originalTotalMaxMarks || assignmentTotalMarks,
    assignmentTitle,
    assignmentDescription,
    assignmentRequirements,
    inspectionResult,
    geminiService,
    allowFallback: false,
    appealContext: {
      appealReason,
      requestedAt,
      originalTotalMaxMarks: originalTotalMaxMarks || assignmentTotalMarks,
      rubricCriterionNames: normalizedCriteria.map((c, idx) => c.name || `Criterion ${idx + 1}`),
      antiAnchoringMode: 'evidence_first_independent',
    },
  })

  if (draft?.error) {
    return draft
  }

  const suggestedTotalMarks = Number(draft.aiSuggestedMarks ?? 0)
  const markDifference = Number((suggestedTotalMarks - originalTotalMarks).toFixed(2))
  const criteriaComparisons = (draft.criteriaResults || []).map((suggested, idx) => {
    const orig =
      originalCriteria.find(
        (c) =>
          String(c.criterionName || '').trim().toLowerCase() ===
          String(suggested.criterionName || '').trim().toLowerCase()
      ) || originalCriteria[idx] || {}

    const maxMarks = Number(suggested.maxMarks ?? orig.maxMarks ?? 0)
    const rawOriginalMarks = orig.awardedMarks ?? orig.marksAwarded
    const originalMarks = Number.isFinite(Number(rawOriginalMarks)) ? Number(rawOriginalMarks) : 0
    const rawSuggestedMarks = suggested.awardedMarks ?? suggested.marksAwarded ?? suggested.aiSuggestedMarks ?? 0
    const suggestedMarks = Number.isFinite(Number(rawSuggestedMarks)) ? Number(rawSuggestedMarks) : 0

    const obs = Array.isArray(draft.aiFeedback?.criterionObservations)
      ? draft.aiFeedback.criterionObservations[idx]
      : null

    return {
      criterionId: suggested.criterionId || orig.criterionId || null,
      criterionName: suggested.criterionName,
      maxMarks,
      originalMarks,
      suggestedMarks,
      markDelta: Number((suggestedMarks - originalMarks).toFixed(2)),
      originalRemarks: orig.facilitatorComment || orig.remarks || orig.automatedNotes || '',
      suggestedJustification: suggested.automatedNotes || suggested.remarks || obs?.notes || '',
      status: suggested.automatedStatus || 'INSUFFICIENT_EVIDENCE',
      assessable: suggested.assessable !== false,
      confidence: obs?.confidence || (suggested.assessable === false ? 'ABSTAIN' : 'MEDIUM'),
      evidenceRefs: Array.isArray(obs?.evidenceRefs) ? obs.evidenceRefs : [],
      observations: Array.isArray(obs?.observations) ? obs.observations : [],
      missing: Array.isArray(obs?.missing) ? obs.missing : [],
      suggestions: Array.isArray(obs?.suggestions) ? obs.suggestions : [],
    }
  })

  const isUnassessable =
    draft.aiFeedback?.inspectionState === ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE ||
    criteriaComparisons.every((c) => c.assessable === false)

  let appealAssessment = draft.aiFeedback?.appealAssessment || 'UNABLE_TO_ASSESS'
  if (isUnassessable) {
    appealAssessment = 'UNABLE_TO_ASSESS'
  }

  return {
    ok: true,
    aiAdvisory: {
      appealAssessment,
      appealSummary:
        draft.aiFeedback?.appealSummary ||
        (isUnassessable
          ? 'Artifact evidence is unavailable; AI cannot verify the student appeal.'
          : 'AI advisory reassessment completed against verified submission evidence.'),
      originalTotalMarks,
      suggestedTotalMarks,
      markDifference,
      totalMaxMarks: originalTotalMaxMarks || Number(assignmentTotalMarks || 0),
      criteriaComparisons,
      strengths: draft.aiFeedback?.strengths || [],
      missingRequirements: draft.aiFeedback?.missingRequirements || [],
      improvements: draft.aiFeedback?.improvements || [],
      systemLimitations: draft.aiFeedback?.systemLimitations || [],
      verificationActions: draft.aiFeedback?.verificationActions || [],
      completionStatus: draft.aiFeedback?.completionStatus || 'UNABLE_TO_ASSESS',
      qualityStatus: draft.aiFeedback?.qualityStatus || 'UNABLE_TO_ASSESS',
      completionAssessment: draft.aiFeedback?.completionAssessment || null,
      qualityAssessment: draft.aiFeedback?.qualityAssessment || null,
      relevanceAssessment: draft.aiFeedback?.relevanceAssessment || null,
      screenshotCoverage: draft.aiFeedback?.screenshotCoverage || null,
      evidenceProvenance: (() => {
        const isPluginEvidence =
          inspectionResult?.evidenceSource === 'figma_plugin_upload' ||
          inspectionResult?.metadata?.evidenceSource === 'figma_plugin_upload' ||
          evidenceProvenance.evidenceSource === 'figma_plugin_upload'
        const actualProv = isPluginEvidence ? inspectionResult?.provenance || {} : {}
        return {
          inspectionState: draft.aiFeedback?.inspectionState || 'not_applicable',
          evidenceSource: evidenceProvenance.evidenceSource || draft.inspectionMetadata?.evidenceSource || null,
          inspectionSource: evidenceProvenance.inspectionSource || null,
          cacheHit: Boolean(evidenceProvenance.cacheHit),
          renderedImagesAttached: Number(draft.aiFeedback?.screenshotCoverage?.attachedToGeminiCount || 0),
          uploadedScreenshotsCount: Array.isArray(submission?.screenshots) ? submission.screenshots.length : 0,
          pluginFilename: isPluginEvidence ? (actualProv.filename || submission?.alternativeEvidence?.filename || null) : null,
          pluginUploadedAt: isPluginEvidence ? (actualProv.uploadedAt || submission?.alternativeEvidence?.uploadedAt || null) : null,
          extractedAt: inspectionResult?.metadata?.lastModified || actualProv.extractedAt || inspectionResult?.inspectedAt || null,
          packageSha256: isPluginEvidence ? (actualProv.packageSha256 || null) : null,
          evidenceRevision: evidenceProvenance.evidenceRevision || null,
          trustLevel: inspectionResult?.metadata?.trustLevel || (isPluginEvidence ? 'externally_supplied' : 'server_verified'),
          bindingStatus: inspectionResult?.metadata?.bindingStatus || null,
          screenshotCoverage: draft.aiFeedback?.screenshotCoverage || null,
        }
      })(),
      model: draft.model || geminiEvaluator.DEFAULT_MODEL,
      scoringMode: draft.scoringMode || 'GEMINI_AI_EVALUATION',
      evaluatedAt: new Date().toISOString(),
    },
  }
}

module.exports = {
  assessMandatoryDeliverables,
  buildEvidenceLedger,
  buildMediaParts,
  classifyCriterionRequirement,
  classifySubmissionCompletion,
  classifySubmissionQuality,
  detectScreenPresence,
  extractAssignmentRequirements,
  extractInspectionState,
  extractNamedScreens,
  isFigmaDependentCriterion,
  prepareBaselineHeuristicDraft,
  prepareEvaluationDraft,
  prepareReevaluationAdvisory,
  validateCriterionEvidenceGrounding,
  verifyAssignmentRelevance,
}
