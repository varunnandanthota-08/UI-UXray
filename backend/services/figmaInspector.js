/**
 * Figma & FigJam Design Inspection Service
 *
 * Securely retrieves accessible Figma Design and FigJam board structure + optional rendered
 * snapshots via the official Figma REST API. Extracts domain-specific evidence (frames,
 * auto-layout, components, styles, prototype connections, sticky notes, shapes with text,
 * connectors, diagrams) and reliably distinguishes meaningful content from blank templates,
 * inaccessible files, and server configuration errors without logging or exposing tokens.
 */

const { validateFigmaUrl, isCanvaUrl, CANVA_GUIDANCE_MESSAGE } = require('./designUrlValidator')
const figmaEvidenceCache = require('./figmaEvidenceCache')

const inFlightInspections = new Map()

const FIGMA_API_BASE = 'https://api.figma.com/v1/files'
const FIGMA_IMAGES_API_BASE = 'https://api.figma.com/v1/images'
const FIGMA_ME_API_URL = 'https://api.figma.com/v1/me'
const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAX_DEPTH = 4
const DEFAULT_MAX_ITEMS = 200
const DEFAULT_MAX_TEXT_LENGTH = 200
const DEFAULT_MAX_NAME_LENGTH = 100
const MAX_RENDER_CANDIDATES = 4
const MAX_RENDERED_IMAGES = 4
const MAX_IMAGE_BYTES = 2400000
const MAX_PROTOTYPE_SAMPLES = 25

const ARTIFACT_INSPECTION_STATES = {
  VERIFIED_CONTENT: 'VERIFIED_CONTENT',
  VERIFIED_EMPTY: 'VERIFIED_EMPTY',
  PARTIAL_EVIDENCE: 'PARTIAL_EVIDENCE',
  INACCESSIBLE: 'INACCESSIBLE',
  INVALID_ARTIFACT: 'INVALID_ARTIFACT',
  INSPECTION_UNAVAILABLE: 'INSPECTION_UNAVAILABLE',
  UNSUPPORTED_ARTIFACT: 'UNSUPPORTED_ARTIFACT',
}

const DEFAULT_PLACEHOLDER_NAME_REGEX = /^(document|untitled|page\s*\d*|frame\s*\d*|section\s*\d*|sticky(\s*note)?\s*\d*|shape\s*\d*|group\s*\d*|connector\s*\d*)?$/i

function extractHexColor(paint) {
  if (!paint || typeof paint !== 'object') return null
  if (paint.type !== 'SOLID' || paint.visible === false) return null

  const c = paint.color
  if (!c || typeof c !== 'object') return null

  const r = Math.round(Math.max(0, Math.min(1, Number(c.r) || 0)) * 255)
  const g = Math.round(Math.max(0, Math.min(1, Number(c.g) || 0)) * 255)
  const b = Math.round(Math.max(0, Math.min(1, Number(c.b) || 0)) * 255)

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase()
}

function hasImageOrVectorFill(node) {
  if (!node || typeof node !== 'object') return false
  if (Array.isArray(node.fills)) {
    for (const f of node.fills) {
      if (f && f.visible !== false && f.type === 'IMAGE') return true
    }
  }
  return false
}

function extractDimensions(node) {
  const box = node.absoluteBoundingBox
  if (!box || typeof box !== 'object') return null

  const width = Number(box.width)
  const height = Number(box.height)
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null

  return {
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
    x: Number.isFinite(Number(box.x)) ? Math.round(Number(box.x) * 100) / 100 : 0,
    y: Number.isFinite(Number(box.y)) ? Math.round(Number(box.y) * 100) / 100 : 0,
  }
}

function extractLayout(node) {
  if (!node.layoutMode || node.layoutMode === 'NONE') return null

  return {
    mode: node.layoutMode,
    itemSpacing: Number.isFinite(Number(node.itemSpacing)) ? Number(node.itemSpacing) : 0,
    paddingTop: Number.isFinite(Number(node.paddingTop)) ? Number(node.paddingTop) : 0,
    paddingRight: Number.isFinite(Number(node.paddingRight)) ? Number(node.paddingRight) : 0,
    paddingBottom: Number.isFinite(Number(node.paddingBottom)) ? Number(node.paddingBottom) : 0,
    paddingLeft: Number.isFinite(Number(node.paddingLeft)) ? Number(node.paddingLeft) : 0,
    primaryAxisAlign: node.primaryAxisAlignItems || 'MIN',
    counterAxisAlign: node.counterAxisAlignItems || 'MIN',
    layoutSizingHorizontal: node.layoutSizingHorizontal || null,
    layoutSizingVertical: node.layoutSizingVertical || null,
    layoutWrap: node.layoutWrap || null,
    constraints: node.constraints ? { horizontal: node.constraints.horizontal || null, vertical: node.constraints.vertical || null } : null,
  }
}

function extractTypography(node) {
  if (node.type !== 'TEXT' || !node.style || typeof node.style !== 'object') return null

  const s = node.style
  let textColor = null
  if (Array.isArray(node.fills)) {
    for (const f of node.fills) {
      const hex = extractHexColor(f)
      if (hex) {
        textColor = hex
        break
      }
    }
  }
  return {
    fontFamily: typeof s.fontFamily === 'string' ? s.fontFamily.slice(0, 100) : null,
    fontSize: Number.isFinite(Number(s.fontSize)) ? Number(s.fontSize) : null,
    fontWeight: Number.isFinite(Number(s.fontWeight)) ? Number(s.fontWeight) : null,
    lineHeightPx: Number.isFinite(Number(s.lineHeightPx)) ? Math.round(Number(s.lineHeightPx) * 100) / 100 : null,
    letterSpacing: Number.isFinite(Number(s.letterSpacing)) ? Math.round(Number(s.letterSpacing) * 100) / 100 : null,
    textAlignHorizontal: typeof s.textAlignHorizontal === 'string' ? s.textAlignHorizontal : null,
    textCase: typeof s.textCase === 'string' ? s.textCase : null,
    textStyleId: node.styles?.text ? String(node.styles.text) : null,
    textColor,
  }
}

function extractNodeText(node, maxTextLength) {
  if (!node || typeof node !== 'object') return null
  if (typeof node.characters === 'string' && node.characters.trim()) {
    return node.characters.trim().slice(0, maxTextLength)
  }
  if (node.text && typeof node.text.characters === 'string' && node.text.characters.trim()) {
    return node.text.characters.trim().slice(0, maxTextLength)
  }
  return null
}

function extractPrototypeInteractions(node) {
  if (!node || typeof node !== 'object') return []
  const interactions = []
  if (node.transitionNodeID) {
    interactions.push({
      sourceNodeId: node.id ? String(node.id) : null,
      trigger: 'ON_CLICK',
      actionType: 'NODE',
      navigationType: 'NAVIGATE',
      destinationNodeId: String(node.transitionNodeID),
      transitionType: node.transitionDuration ? `DURATION_${node.transitionDuration}` : 'TRANSITION',
      easing: node.transitionEasing || null,
      duration: Number.isFinite(Number(node.transitionDuration)) ? Number(node.transitionDuration) : null,
    })
  }
  if (Array.isArray(node.reactions)) {
    for (const r of node.reactions) {
      if (!r || typeof r !== 'object') continue
      const act = r.action || r.actions?.[0] || {}
      const dest = act.destinationId || null
      const nav = act.navigation || null
      const trig = r.trigger?.type || 'INTERACTION'
      const trans = act.transition || {}
      if (dest || nav || trig || act.type) {
        interactions.push({
          sourceNodeId: node.id ? String(node.id) : null,
          trigger: String(trig),
          actionType: act.type ? String(act.type) : (dest ? 'NODE' : null),
          navigationType: nav ? String(nav) : null,
          destinationNodeId: dest ? String(dest) : null,
          transitionType: trans.type ? String(trans.type) : (nav ? String(nav) : null),
          easing: trans.easing?.type ? String(trans.easing.type) : null,
          duration: Number.isFinite(Number(trans.duration)) ? Math.round(Number(trans.duration) * 1000) / 1000 : null,
        })
      }
    }
  }
  return interactions
}

function isScreenLikeDimensions(dim) {
  if (!dim) return false
  const w = Number(dim.width) || 0
  const h = Number(dim.height) || 0
  const isMobileOrTablet = w >= 280 && w <= 1100 && h >= 420 && h <= 2400
  const isDesktop = w >= 960 && w <= 2560 && h >= 540 && h <= 2400
  return isMobileOrTablet || isDesktop
}

function selectPrimaryScreenCandidates({
  candidates = [],
  artifactKind = 'figma_design',
  flowStartIds = new Set(),
  protoDestIds = new Set(),
  expectedScreenNames = [],
  maxCandidates = MAX_RENDER_CANDIDATES,
} = {}) {
  if (artifactKind === 'figjam') {
    const boardCandidates = candidates.filter((c) => c.meaningful && (c.type === 'SECTION' || c.type === 'CANVAS'))
    const ordered = boardCandidates.length > 0 ? boardCandidates : candidates.filter((c) => c.meaningful)
    const deduped = []
    const seen = new Set()
    for (const c of ordered) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      deduped.push({ id: c.id, name: c.name, type: c.type, reason: 'figjam_meaningful_board_region' })
    }
    return {
      selected: deduped.slice(0, maxCandidates),
      omitted: deduped.slice(maxCandidates),
    }
  }

  const expectedLower = (Array.isArray(expectedScreenNames) ? expectedScreenNames : []).map((s) => String(s).toLowerCase())
  const hasSubstantiveFrames = candidates.some((c) => c.type === 'FRAME' && c.meaningful && !c.isEmpty)

  const scored = candidates
    .filter((c) => {
      if (!c.id || !c.visible) return false
      if (c.type === 'CANVAS') return false
      if (hasSubstantiveFrames && c.isEmpty) return false
      if (c.isComponentDefinition && hasSubstantiveFrames) return false
      return true
    })
    .map((c) => {
      let score = 0
      const reasons = []
      const isTopLevelFrame = c.type === 'FRAME' && c.depth === 2
      const isSectionChildFrame = c.type === 'FRAME' && c.depth === 3 && c.parentType === 'SECTION'
      if (isTopLevelFrame) { score += 50; reasons.push('top_level_frame') }
      else if (isSectionChildFrame) { score += 48; reasons.push('section_screen_frame') }
      else if (c.type === 'SECTION') { score -= 35; reasons.push('section_wrapper_deprioritized') }
      else if (c.depth > 3) { score -= 25; reasons.push('nested_container_deprioritized') }

      if (c.meaningful) { score += 20; reasons.push('meaningful_content') }
      if (isScreenLikeDimensions(c.dimensions)) { score += 25; reasons.push('screen_dimensions') }
      else if (c.dimensions && (c.dimensions.width < 200 || c.dimensions.height < 200)) {
        score -= 30
        reasons.push('small_component_or_card')
      }
      if (flowStartIds.has(c.id)) { score += 20; reasons.push('prototype_start') }
      if (protoDestIds.has(c.id)) { score += 15; reasons.push('prototype_destination') }
      if (c.hasAutoLayout) { score += 5 }
      if (!DEFAULT_PLACEHOLDER_NAME_REGEX.test(c.name || '')) { score += 8 }
      if (expectedLower.some((n) => (c.name || '').toLowerCase().includes(n))) {
        score += 25
        reasons.push('matches_required_screen')
      }
      return { ...c, score, reason: reasons.join(',') || 'structural_candidate' }
    })
    .sort((a, b) => b.score - a.score || a.order - b.order)

  const seen = new Set()
  const unique = []
  for (const item of scored) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    unique.push({
      id: item.id,
      name: item.name,
      type: item.type,
      dimensions: item.dimensions || null,
      reason: item.reason,
      score: item.score,
    })
  }

  return {
    selected: unique.slice(0, maxCandidates),
    omitted: unique.slice(maxCandidates),
  }
}

function nodeHasAnyMeaningfulDescendant(node) {
  if (!node || typeof node !== 'object') return false
  const t = String(node.type || '')
  if (node.visible === false) return false

  if (t === 'TEXT' && typeof node.characters === 'string' && node.characters.trim().length > 0) return true
  if (['STICKY', 'SHAPE_WITH_TEXT', 'CONNECTOR', 'CODE_BLOCK', 'TABLE', 'WIDGET', 'EMBED', 'STAMP', 'MEDIA', 'LINK_UNFURL'].includes(t)) {
    return true
  }
  if (['COMPONENT', 'COMPONENT_SET', 'INSTANCE'].includes(t)) return true
  if (hasImageOrVectorFill(node)) return true
  if (extractPrototypeInteractions(node).length > 0) return true
  if (['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON', 'LINE', 'ELLIPSE'].includes(t)) return true
  if (
    t === 'RECTANGLE' &&
    ((Array.isArray(node.fills) && node.fills.some((f) => f?.visible !== false)) ||
      (Array.isArray(node.strokes) && node.strokes.some((s) => s?.visible !== false)))
  ) {
    return true
  }

  if (Array.isArray(node.children)) {
    return node.children.some((ch) => nodeHasAnyMeaningfulDescendant(ch))
  }
  return false
}

/**
 * Normalizes Figma Design and FigJam AST trees into bounded, structured factual evidence.
 */
function normalizeFigmaTree(rootNode, options = {}) {
  const maxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : DEFAULT_MAX_DEPTH
  const maxItems = Number.isFinite(options.maxItems) ? options.maxItems : DEFAULT_MAX_ITEMS
  const maxTextLength = Number.isFinite(options.maxTextLength) ? options.maxTextLength : DEFAULT_MAX_TEXT_LENGTH
  const maxNameLength = Number.isFinite(options.maxNameLength) ? options.maxNameLength : DEFAULT_MAX_NAME_LENGTH
  const artifactKind = options.artifactKind || 'figma_design'

  const items = []
  const uniqueColors = new Set()
  const typographyMap = new Map()
  const textSamples = []
  const stickySamples = []
  const prototypeSamples = []
  const screenCandidates = []
  const flowStartIds = new Set()
  const protoDestIds = new Set()
  const spacingSet = new Set()
  const alignmentSet = new Set()
  const sizingSet = new Set()
  const paddingPatterns = new Set()
  const styleKeys = Object.keys(options.styles || {})

  let totalNodesScanned = 0
  let totalPagesCount = 0
  let nonEmptyPagesCount = 0
  let totalFramesCount = 0
  let meaningfulFramesCount = 0
  let emptyPlaceholderFramesCount = 0
  let totalSectionsCount = 0
  let autoLayoutFrameCount = 0
  let totalTextNodesCount = 0
  let nonEmptyTextCount = 0
  let totalComponentsCount = 0
  let stickyNotesCount = 0
  let nonEmptyStickyCount = 0
  let shapesWithTextCount = 0
  let connectorCount = 0
  let diagramsAndMediaCount = 0
  let prototypeConnectionCount = 0
  let graphicNodesCount = 0
  let imageFillCount = 0
  let truncated = false

  function walk(node, depth, parentId = null, parentType = null) {
    if (!node || typeof node !== 'object') return
    totalNodesScanned += 1

    if (items.length >= maxItems) {
      truncated = true
      return
    }

    const type = typeof node.type === 'string' ? node.type : 'UNKNOWN'
    const nameStr = typeof node.name === 'string' ? node.name.trim() : ''
    const isVisible = node.visible !== false
    const children = Array.isArray(node.children) ? node.children : []

    if (type === 'CANVAS') {
      totalPagesCount += 1
      if (Array.isArray(node.flowStartingPoints)) {
        for (const fsp of node.flowStartingPoints) {
          if (fsp?.nodeId) flowStartIds.add(String(fsp.nodeId))
        }
      }
      if (nodeHasAnyMeaningfulDescendant(node)) {
        nonEmptyPagesCount += 1
        if (node.id) {
          screenCandidates.push({
            id: String(node.id),
            name: nameStr || 'Page',
            type,
            depth,
            parentType,
            visible: isVisible,
            meaningful: true,
            isEmpty: false,
            dimensions: extractDimensions(node),
            order: screenCandidates.length,
          })
        }
      }
    } else if (type === 'FRAME') {
      totalFramesCount += 1
      if (node.layoutMode && node.layoutMode !== 'NONE') {
        autoLayoutFrameCount += 1
      }
      const meaningful = isVisible && (nodeHasAnyMeaningfulDescendant(node) || hasImageOrVectorFill(node))
      if (meaningful) {
        meaningfulFramesCount += 1
      } else {
        emptyPlaceholderFramesCount += 1
      }
      if (node.id) {
        screenCandidates.push({
          id: String(node.id),
          name: nameStr || 'Frame',
          type,
          depth,
          parentType,
          visible: isVisible,
          meaningful,
          isEmpty: !meaningful,
          hasAutoLayout: Boolean(node.layoutMode && node.layoutMode !== 'NONE'),
          dimensions: extractDimensions(node),
          order: screenCandidates.length,
        })
      }
    } else if (type === 'SECTION') {
      totalSectionsCount += 1
      const secMeaningful = nodeHasAnyMeaningfulDescendant(node)
      if (secMeaningful) {
        meaningfulFramesCount += 1
      }
      if (node.id) {
        screenCandidates.push({
          id: String(node.id),
          name: nameStr || 'Section',
          type,
          depth,
          parentType,
          visible: isVisible,
          meaningful: secMeaningful,
          isEmpty: !secMeaningful,
          dimensions: extractDimensions(node),
          order: screenCandidates.length,
        })
      }
    } else if (type === 'TEXT') {
      totalTextNodesCount += 1
    } else if (type === 'COMPONENT' || type === 'INSTANCE' || type === 'COMPONENT_SET') {
      totalComponentsCount += 1
      if ((type === 'COMPONENT' || type === 'COMPONENT_SET') && node.id) {
        screenCandidates.push({
          id: String(node.id),
          name: nameStr || type,
          type,
          depth,
          parentType,
          visible: isVisible,
          meaningful: true,
          isEmpty: false,
          isComponentDefinition: true,
          dimensions: extractDimensions(node),
          order: screenCandidates.length,
        })
      }
    } else if (type === 'STICKY') {
      stickyNotesCount += 1
    } else if (type === 'SHAPE_WITH_TEXT') {
      shapesWithTextCount += 1
    } else if (type === 'CONNECTOR') {
      connectorCount += 1
    } else if (['CODE_BLOCK', 'TABLE', 'WIDGET', 'EMBED', 'STAMP', 'MEDIA', 'LINK_UNFURL'].includes(type)) {
      diagramsAndMediaCount += 1
    } else if (['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON', 'LINE', 'ELLIPSE', 'RECTANGLE'].includes(type)) {
      if (
        isVisible &&
        (hasImageOrVectorFill(node) ||
          (Array.isArray(node.fills) && node.fills.some((f) => f?.visible !== false)) ||
          (Array.isArray(node.strokes) && node.strokes.some((s) => s?.visible !== false)))
      ) {
        graphicNodesCount += 1
      }
    }

    if (hasImageOrVectorFill(node)) {
      imageFillCount += 1
    }

    const interactions = extractPrototypeInteractions(node)
    if (interactions.length > 0) {
      prototypeConnectionCount += interactions.length
      for (const inter of interactions) {
        if (inter.destinationNodeId) protoDestIds.add(inter.destinationNodeId)
        if (prototypeSamples.length < MAX_PROTOTYPE_SAMPLES) {
          prototypeSamples.push({
            sourceNodeId: inter.sourceNodeId,
            sourceName: nameStr.slice(0, 60) || type,
            trigger: inter.trigger,
            actionType: inter.actionType,
            navigationType: inter.navigationType,
            destinationNodeId: inter.destinationNodeId,
            transitionType: inter.transitionType,
            easing: inter.easing,
            duration: inter.duration,
          })
        }
      }
    }

    const nodeColors = []
    if (Array.isArray(node.fills)) {
      for (const fill of node.fills) {
        const hex = extractHexColor(fill)
        if (hex) {
          nodeColors.push(hex)
          if (uniqueColors.size < 50) uniqueColors.add(hex)
        }
      }
    }
    if (Array.isArray(node.strokes)) {
      for (const stroke of node.strokes) {
        const hex = extractHexColor(stroke)
        if (hex) {
          nodeColors.push(hex)
          if (uniqueColors.size < 50) uniqueColors.add(hex)
        }
      }
    }

    const typo = extractTypography(node)
    if (typo && typo.fontFamily) {
      const key = `${typo.fontFamily}-${typo.fontSize}-${typo.fontWeight}`
      if (!typographyMap.has(key) && typographyMap.size < 30) {
        typographyMap.set(key, typo)
      }
    }

    const textContent = extractNodeText(node, maxTextLength)
    if (type === 'TEXT' && textContent) {
      nonEmptyTextCount += 1
      if (textSamples.length < 25) textSamples.push(textContent)
    } else if (type === 'STICKY') {
      if (textContent && !DEFAULT_PLACEHOLDER_NAME_REGEX.test(textContent)) {
        nonEmptyStickyCount += 1
        if (stickySamples.length < 25) stickySamples.push(textContent)
      } else if (!textContent && nameStr && !DEFAULT_PLACEHOLDER_NAME_REGEX.test(nameStr)) {
        nonEmptyStickyCount += 1
        if (stickySamples.length < 25) stickySamples.push(nameStr.slice(0, maxTextLength))
      }
    } else if (type === 'SHAPE_WITH_TEXT' && textContent) {
      nonEmptyTextCount += 1
      if (textSamples.length < 25) textSamples.push(textContent)
    }

    const nodeLayout = extractLayout(node)
    if (nodeLayout) {
      spacingSet.add(nodeLayout.itemSpacing)
      alignmentSet.add(`${nodeLayout.primaryAxisAlign}/${nodeLayout.counterAxisAlign}`)
      if (nodeLayout.layoutSizingHorizontal || nodeLayout.layoutSizingVertical) {
        sizingSet.add(`${nodeLayout.layoutSizingHorizontal || 'FIXED'}x${nodeLayout.layoutSizingVertical || 'FIXED'}`)
      }
      paddingPatterns.add(`${nodeLayout.paddingTop}-${nodeLayout.paddingRight}-${nodeLayout.paddingBottom}-${nodeLayout.paddingLeft}`)
    }

    const entry = {
      id: String(node.id || `node-${items.length + 1}`),
      name: typeof node.name === 'string' ? node.name.slice(0, maxNameLength) : '',
      type,
      depth,
      parentId,
      visible: isVisible,
      dimensions: extractDimensions(node),
      layout: nodeLayout,
      colors: nodeColors,
    }

    if (textContent !== null) {
      entry.text = textContent
    }
    if (typo) {
      entry.typography = typo
    }
    if (interactions.length > 0) {
      entry.interactions = interactions
    }
    if (type === 'CONNECTOR') {
      entry.connector = {
        start: node.connectorStart?.endpointNodeId || null,
        end: node.connectorEnd?.endpointNodeId || null,
      }
    }

    items.push(entry)

    if (depth < maxDepth && children.length > 0) {
      for (let idx = 0; idx < children.length; idx += 1) {
        if (items.length >= maxItems) {
          truncated = true
          totalNodesScanned += children.length - idx
          break
        }
        walk(children[idx], depth + 1, entry.id, type)
      }
    } else if (depth >= maxDepth && children.length > 0) {
      truncated = true
      totalNodesScanned += children.length
    }
  }

  walk(rootNode, 0)

  const placeholderTextSamples = (textSamples || []).filter((t) =>
    /lorem ipsum|link\d+\.com|\[name\]|“archetype”|^archetype$|^bio$|^personality$|^interests$|^goals$|^motivations$|^influences$|^needs and expectations$|^pain points/i.test(
      t
    )
  )
  const substantiveTextCount = Math.max(0, nonEmptyTextCount - placeholderTextSamples.length)

  const meaningfulBoardSignals =
    nonEmptyStickyCount +
    shapesWithTextCount +
    connectorCount +
    nonEmptyTextCount +
    diagramsAndMediaCount +
    meaningfulFramesCount +
    graphicNodesCount

  const meaningfulDesignSignals =
    meaningfulFramesCount +
    totalComponentsCount +
    nonEmptyTextCount +
    prototypeConnectionCount +
    graphicNodesCount

  const meaningfulSignalCount =
    artifactKind === 'figjam' ? meaningfulBoardSignals : meaningfulDesignSignals

  const isTemplateBoilerplate =
    artifactKind === 'figjam' &&
    nonEmptyStickyCount === 0 &&
    totalFramesCount === 0 &&
    prototypeConnectionCount === 0 &&
    placeholderTextSamples.length >= 3

  const isEmptyArtifact = meaningfulSignalCount === 0

  const { selected: selectedScreens, omitted: omittedScreens } = selectPrimaryScreenCandidates({
    candidates: screenCandidates,
    artifactKind,
    flowStartIds,
    protoDestIds,
    expectedScreenNames: options.expectedScreenNames || [],
    maxCandidates: MAX_RENDER_CANDIDATES,
  })
  const renderCandidateIds = selectedScreens.map((s) => s.id)

  const typoEntries = Array.from(typographyMap.values())
  const observedSizes = Array.from(new Set(typoEntries.map((t) => t.fontSize).filter((s) => Number.isFinite(s)))).sort((a, b) => b - a)
  const unstyledTextCount = typoEntries.filter((t) => !t.textStyleId).length
  const maxDepthReached = items.reduce((max, i) => Math.max(max, i.depth), 0)
  const omittedNodesCount = Math.max(0, totalNodesScanned - items.length)
  const truncatedPrototypeConnections = Math.max(0, prototypeConnectionCount - prototypeSamples.length)

  return {
    nodes: items,
    renderCandidateIds,
    selectedScreenCandidates: selectedScreens,
    omittedScreenCandidates: omittedScreens,
    summary: {
      artifactKind,
      totalNodesScanned,
      nodesRetained: items.length,
      omittedNodesCount,
      totalPagesCount,
      nonEmptyPagesCount,
      totalFramesCount,
      meaningfulFramesCount,
      emptyPlaceholderFramesCount,
      totalSectionsCount,
      autoLayoutFrameCount,
      layoutSummary: {
        autoLayoutFrameCount,
        observedSpacingValues: Array.from(spacingSet).slice(0, 15),
        observedPaddingPatterns: Array.from(paddingPatterns).slice(0, 15),
        observedAlignments: Array.from(alignmentSet).slice(0, 10),
        observedSizingModes: Array.from(sizingSet).slice(0, 10),
      },
      totalTextNodesCount,
      nonEmptyTextCount,
      substantiveTextCount,
      placeholderTextCount: placeholderTextSamples.length,
      isTemplateBoilerplate,
      textSamples,
      totalComponentsCount,
      stickyNotesCount,
      nonEmptyStickyCount,
      stickySamples,
      shapesWithTextCount,
      connectorCount,
      diagramsAndMediaCount,
      prototypeConnectionCount,
      prototypeSamples,
      truncatedPrototypeConnections,
      flowStartingPointIds: Array.from(flowStartIds),
      graphicNodesCount,
      imageFillCount,
      stylesCount: styleKeys.length,
      uniqueColorCount: uniqueColors.size,
      colors: Array.from(uniqueColors),
      typography: typoEntries,
      typographySummary: {
        uniqueStylesCount: typoEntries.length,
        observedSizes,
        hasHeadingBodyHierarchy: observedSizes.length >= 2,
        unstyledEntriesCount: unstyledTextCount,
      },
      meaningfulSignalCount,
      isEmptyArtifact,
      maxDepthReached,
      truncated,
      coverageTelemetry: {
        totalNodesScanned,
        nodesRetained: items.length,
        omittedNodesCount,
        maxDepthReached,
        truncated,
        primaryScreenCandidatesCount: selectedScreens.length + omittedScreens.length,
        selectedScreenCandidates: selectedScreens,
        omittedScreenCandidates: omittedScreens,
        visualCoveragePartial: omittedScreens.length > 0,
        extractedPrototypeConnections: prototypeSamples.length,
        truncatedPrototypeConnections,
      },
    },
  }
}

async function fetchRenderedArtifactImages(fileKey, nodeIds, token, { fetchImpl, timeoutMs = 8000 } = {}) {
  if (!fileKey || !Array.isArray(nodeIds) || nodeIds.length === 0 || !token) return []
  const fetchFn = fetchImpl || globalThis.fetch
  if (typeof fetchFn !== 'function') return []

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const imgApiUrl = new URL(`${FIGMA_IMAGES_API_BASE}/${encodeURIComponent(fileKey)}`)
    imgApiUrl.searchParams.set('ids', nodeIds.slice(0, MAX_RENDER_CANDIDATES).join(','))
    imgApiUrl.searchParams.set('format', 'png')
    imgApiUrl.searchParams.set('scale', '1')

    const res = await fetchFn(imgApiUrl.toString(), {
      method: 'GET',
      headers: {
        'X-Figma-Token': token.trim(),
        Accept: 'application/json',
      },
      signal: controller.signal,
    })

    if (!res?.ok) return []
    const json = await res.json()
    const imagesMap = json?.images && typeof json.images === 'object' ? json.images : {}

    const rendered = []
    const seenHashes = new Set()
    let totalBytes = 0

    for (const nodeId of nodeIds.slice(0, MAX_RENDER_CANDIDATES)) {
      const imageUrl = imagesMap[nodeId]
      if (!imageUrl || typeof imageUrl !== 'string' || rendered.length >= MAX_RENDERED_IMAGES) continue
      const imgRes = await fetchFn(imageUrl, { method: 'GET', signal: controller.signal })
      if (!imgRes?.ok || typeof imgRes.arrayBuffer !== 'function') continue
      const buf = Buffer.from(await imgRes.arrayBuffer())
      if (buf.length === 0 || totalBytes + buf.length > MAX_IMAGE_BYTES) continue
      const sig = `${buf.length}:${buf.subarray(0, 64).toString('base64')}`
      if (seenHashes.has(sig)) continue
      seenHashes.add(sig)
      totalBytes += buf.length
      rendered.push({
        nodeId,
        mimeType: 'image/png',
        base64Data: buf.toString('base64'),
        byteLength: buf.length,
      })
    }

    return rendered
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

function parseRetryAfterSeconds(rawRetryAfter) {
  if (!rawRetryAfter) return undefined
  const num = Number(rawRetryAfter)
  if (Number.isFinite(num) && num > 0) return Math.ceil(num)
  const dateMs = Date.parse(rawRetryAfter)
  if (Number.isFinite(dateMs)) {
    const diff = Math.ceil((dateMs - Date.now()) / 1000)
    return diff > 0 ? diff : undefined
  }
  return undefined
}

async function inspectFigmaDesign(designUrl, options = {}) {
  if (isCanvaUrl(designUrl)) {
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.UNSUPPORTED_ARTIFACT,
      error: CANVA_GUIDANCE_MESSAGE,
      statusCode: 400,
    }
  }

  const validation = validateFigmaUrl(designUrl)
  if (!validation.isValid) {
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INVALID_ARTIFACT,
      error: validation.error || 'Invalid Figma URL format',
      statusCode: 400,
    }
  }

  const fileKey = validation.fileKey
  const nodeScope = figmaEvidenceCache.normalizeNodeScope(validation.nodeId)
  const cacheEnabled = options.useCache === true || (options.useCache !== false && !options.fetchImpl)

  // 1. Check compatible fresh cache / persisted submission evidence BEFORE checking token or hitting Figma API
  if (cacheEnabled) {
    const cached = await figmaEvidenceCache.lookupCachedEvidence({
      fileKey,
      nodeId: nodeScope,
      studentId: options.studentId,
      ownerScope: options.ownerScope,
      expectedVersion: options.expectedVersion,
      submissionSubmittedAt: options.submissionSubmittedAt,
      forceRefresh: Boolean(options.forceRefresh),
      ttlMs: options.cacheTtlMs,
    })
    if (cached.hit && cached.result) {
      return cached.result
    }
  }

  // 2. Respect persisted / in-memory Figma API 429 rate-limit cooldown
  if (cacheEnabled && !options.bypassCooldown) {
    const cooldown = await figmaEvidenceCache.getActiveCooldown()
    if (cooldown.active) {
      return {
        ok: false,
        inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
        error: cooldown.error,
        statusCode: 429,
        retryAfter: cooldown.remainingSeconds,
        cooldownActive: true,
        blockedUntil: cooldown.blockedUntil,
      }
    }
  }

  const token = options.accessToken !== undefined ? options.accessToken : process.env.FIGMA_ACCESS_TOKEN
  if (!token || typeof token !== 'string' || !token.trim()) {
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: 'FIGMA_ACCESS_TOKEN is not configured on the server. Please set the environment variable.',
      statusCode: 500,
    }
  }

  const dedupeKey = cacheEnabled
    ? figmaEvidenceCache.buildCacheKey({
        fileKey,
        nodeId: nodeScope,
        studentId: options.studentId,
        ownerScope: options.ownerScope,
      })
    : null

  if (dedupeKey && inFlightInspections.has(dedupeKey)) {
    return inFlightInspections.get(dedupeKey)
  }

  const runLiveInspection = async () => {
  const queryDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : DEFAULT_MAX_DEPTH
  const apiUrl = new URL(`${FIGMA_API_BASE}/${encodeURIComponent(fileKey)}`)
  apiUrl.searchParams.set('depth', String(queryDepth))

  if (validation.nodeId && validation.nodeId !== '0:1') {
    apiUrl.searchParams.set('ids', validation.nodeId)
  }

  const fetchFn = options.fetchImpl || globalThis.fetch
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let response
  try {
    response = await fetchFn(apiUrl.toString(), {
      method: 'GET',
      headers: {
        'X-Figma-Token': token.trim(),
        Accept: 'application/json',
        'User-Agent': 'Barabari-UI-UXray-Inspector/2.0',
      },
      signal: controller.signal,
    })
  } catch (err) {
    clearTimeout(timer)
    if (err.name === 'AbortError' || controller.signal.aborted) {
      return {
        ok: false,
        inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
        error: `Figma API request timed out after ${timeoutMs}ms.`,
        statusCode: 504,
      }
    }
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: 'Failed to establish connection to Figma API.',
      statusCode: 502,
    }
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    const status = response.status
    if (status === 401 || status === 403) {
      return {
        ok: false,
        inspectionState: ARTIFACT_INSPECTION_STATES.INACCESSIBLE,
        error: 'Figma file is private or access is restricted. Ensure file sharing is set to "Anyone with the link can view" and the token has read access.',
        statusCode: status,
      }
    }
    if (status === 404) {
      return {
        ok: false,
        inspectionState: ARTIFACT_INSPECTION_STATES.INACCESSIBLE,
        error: 'Figma file not found. Please verify the URL or file permissions.',
        statusCode: 404,
      }
    }
    if (status === 429) {
      const rawRetryAfter = response.headers ? response.headers.get('retry-after') : null
      const retryAfterSeconds = parseRetryAfterSeconds(rawRetryAfter)
      const rateLimitError = `Figma API rate limit exceeded.${retryAfterSeconds ? ` Retry after ${retryAfterSeconds} seconds.` : ' Please try again later.'}`
      if (cacheEnabled) {
        await figmaEvidenceCache.recordRateLimitCooldown({
          retryAfterSeconds,
          fileKey,
          error: rateLimitError,
        })
      }
      return {
        ok: false,
        inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
        error: rateLimitError,
        statusCode: 429,
        retryAfter: retryAfterSeconds,
        cooldownActive: cacheEnabled,
      }
    }
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: `Figma API returned HTTP error ${status}.`,
      statusCode: status,
    }
  }

  let data
  try {
    data = await response.json()
  } catch {
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: 'Figma API returned an unparseable response.',
      statusCode: 502,
    }
  }

  if (!data || typeof data !== 'object' || !data.document) {
    return {
      ok: false,
      inspectionState: ARTIFACT_INSPECTION_STATES.INSPECTION_UNAVAILABLE,
      error: 'Figma API response is missing document structure.',
      statusCode: 502,
    }
  }

  const editorType = typeof data.editorType === 'string' ? data.editorType.toLowerCase() : null
  const artifactKind =
    editorType === 'figjam'
      ? 'figjam'
      : validation.artifactKind || (validation.pathType === 'board' ? 'figjam' : 'figma_design')

  const normalized = normalizeFigmaTree(data.document, {
    maxDepth: options.maxDepth,
    maxItems: options.maxItems,
    maxTextLength: options.maxTextLength,
    maxNameLength: options.maxNameLength,
    artifactKind,
    styles: data.styles,
  })

  const inspectionState = normalized.summary.isEmptyArtifact
    ? ARTIFACT_INSPECTION_STATES.VERIFIED_EMPTY
    : ARTIFACT_INSPECTION_STATES.VERIFIED_CONTENT

  let renderedImages = []
  if (options.includeImages === true && !normalized.summary.isEmptyArtifact && normalized.renderCandidateIds.length > 0) {
    renderedImages = await fetchRenderedArtifactImages(fileKey, normalized.renderCandidateIds, token, {
      fetchImpl: fetchFn,
      timeoutMs: Math.min(timeoutMs, 8000),
    })
    if (normalized.summary.coverageTelemetry) {
      normalized.summary.coverageTelemetry.renderedImagesCount = renderedImages.length
      if (renderedImages.length < normalized.renderCandidateIds.length) {
        normalized.summary.coverageTelemetry.visualCoveragePartial = true
      }
    }
  }

  const liveResult = {
    ok: true,
    inspectionState,
    metadata: {
      fileKey,
      pathType: validation.pathType,
      artifactKind,
      editorType,
      documentName: typeof data.name === 'string' ? data.name.slice(0, 100) : 'Untitled',
      lastModified: typeof data.lastModified === 'string' ? data.lastModified : null,
      version: data.version !== undefined ? String(data.version) : null,
      role: typeof data.role === 'string' ? data.role : null,
    },
    evidence: {
      summary: normalized.summary,
      nodes: normalized.nodes,
      renderedImagesCount: renderedImages.length,
    },
    renderedImages,
    inspectedAt: new Date().toISOString(),
    cacheHit: false,
    evidenceSource: 'live_api',
  }

  if (cacheEnabled) {
    await figmaEvidenceCache.storeCachedEvidence({
      fileKey,
      nodeId: nodeScope,
      studentId: options.studentId,
      ownerScope: options.ownerScope,
      inspectionResult: liveResult,
      provenance: {
        source: 'live_api',
        sourceSubmissionId: options.submissionId,
        sourceAssignmentId: options.assignmentId,
      },
      ttlMs: options.cacheTtlMs,
    })
  }

  return liveResult
  }

  if (!dedupeKey) {
    return runLiveInspection()
  }

  const promise = runLiveInspection().finally(() => {
    inFlightInspections.delete(dedupeKey)
  })
  inFlightInspections.set(dedupeKey, promise)
  return promise
}

async function testFigmaConnection({ accessToken, fetchImpl, timeoutMs = 8000 } = {}) {
  const token = accessToken !== undefined ? accessToken : process.env.FIGMA_ACCESS_TOKEN
  if (!token || typeof token !== 'string' || !token.trim()) {
    return {
      ok: false,
      configured: false,
      error: 'FIGMA_ACCESS_TOKEN is not set in backend environment.',
    }
  }

  const fetchFn = fetchImpl || globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const res = await fetchFn(FIGMA_ME_API_URL, {
      method: 'GET',
      headers: { 'X-Figma-Token': token.trim(), Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) {
      if (res.status === 403) {
        return {
          ok: false,
          configured: true,
          statusCode: 403,
          error: 'Token configured, but /v1/me returned 403 (current_user:read scope not granted). File endpoints (/v1/files/:key) still work if file_content:read is granted.',
        }
      }
      return { ok: false, configured: true, statusCode: res.status, error: `Figma API returned HTTP ${res.status}` }
    }
    const me = await res.json()
    return { ok: true, configured: true, handle: me.handle || me.email || 'verified' }
  } catch (err) {
    return { ok: false, configured: true, error: err.message || 'Connection failed' }
  } finally {
    clearTimeout(timer)
  }
}

module.exports = {
  ARTIFACT_INSPECTION_STATES,
  FIGMA_API_BASE,
  FIGMA_IMAGES_API_BASE,
  extractDimensions,
  extractHexColor,
  extractLayout,
  extractTypography,
  fetchRenderedArtifactImages,
  inspectFigmaDesign,
  normalizeFigmaTree,
  selectPrimaryScreenCandidates,
  testFigmaConnection,
}
