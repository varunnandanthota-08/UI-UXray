/* global figma, __html__ */

const PLUGIN_VERSION = '1.0.0'
const MAX_DEPTH = 4
const MAX_NODES = 220
const MAX_TEXT_SAMPLES = 40
const MAX_EXPORT_SCREENS = 4

figma.showUI(__html__, { width: 420, height: 560, title: 'UI-UXray Evidence Extractor' })

function toHexColor(paint) {
  if (!paint || paint.type !== 'SOLID' || paint.visible === false || !paint.color) return null
  const r = Math.round(Math.max(0, Math.min(1, Number(paint.color.r) || 0)) * 255)
  const g = Math.round(Math.max(0, Math.min(1, Number(paint.color.g) || 0)) * 255)
  const b = Math.round(Math.max(0, Math.min(1, Number(paint.color.b) || 0)) * 255)
  return (
    '#' +
    r.toString(16).padStart(2, '0') +
    g.toString(16).padStart(2, '0') +
    b.toString(16).padStart(2, '0')
  ).toUpperCase()
}

function safeLineHeight(lh) {
  if (!lh || lh === figma.mixed) return null
  if (typeof lh === 'object' && lh.unit && lh.value !== undefined) {
    return `${Math.round(Number(lh.value) * 100) / 100}${lh.unit === 'PERCENT' ? '%' : 'px'}`
  }
  return null
}

function safeFontName(fn) {
  if (!fn || fn === figma.mixed) return null
  if (typeof fn === 'object') {
    return {
      family: fn.family || null,
      style: fn.style || null,
    }
  }
  return null
}

function extractReactions(node, nodeNameById, limitations) {
  const results = []
  try {
    if (!('reactions' in node) || !Array.isArray(node.reactions)) return results
    for (const r of node.reactions) {
      if (!r || !r.action) continue
      const action = r.action
      if (action.type === 'NODE' && action.destinationId) {
        results.push({
          sourceNodeId: node.id,
          sourceNodeName: node.name || node.type,
          trigger: r.trigger ? r.trigger.type : null,
          navigation: action.navigation || null,
          destinationId: action.destinationId,
          destinationName: nodeNameById.get(action.destinationId) || null,
          transition: action.transition
            ? {
                type: action.transition.type || null,
                easing: action.transition.easing ? action.transition.easing.type : null,
                duration: Number.isFinite(action.transition.duration)
                  ? Math.round(action.transition.duration * 1000) / 1000
                  : null,
              }
            : null,
        })
      } else if (action.type) {
        results.push({
          sourceNodeId: node.id,
          sourceNodeName: node.name || node.type,
          trigger: r.trigger ? r.trigger.type : null,
          actionType: action.type,
        })
      }
    }
  } catch (err) {
    limitations.push(`Prototype reaction inspection unavailable on node "${node.name || node.id}": ${err.message}`)
  }
  return results
}

function isMeaningfulName(name) {
  if (!name || typeof name !== 'string') return false
  return !/^(document|untitled|page\s*\d*|frame\s*\d*|section\s*\d*|group\s*\d*)?$/i.test(name.trim())
}

async function extractDocumentEvidence() {
  const limitations = []
  const unsupportedProperties = []

  // Ensure dynamic pages are loaded safely when supported
  try {
    if (typeof figma.loadAllPagesAsync === 'function') {
      await figma.loadAllPagesAsync()
    }
  } catch (err) {
    limitations.push(`Could not load all pages asynchronously: ${err.message}`)
  }

  const pages = Array.isArray(figma.root.children) ? figma.root.children : []
  const nodeNameById = new Map()

  for (const page of pages) {
    nodeNameById.set(page.id, page.name)
    if (Array.isArray(page.children)) {
      for (const child of page.children) {
        nodeNameById.set(child.id, child.name)
      }
    }
  }

  const colorSet = new Set()
  const typographyMap = new Map()
  const textSamples = []
  const frames = []
  const components = []
  const instances = []
  const prototypeConnections = []
  const nodes = []
  const exportCandidates = []

  let totalNodesScanned = 0
  let totalTextNodesCount = 0
  let autoLayoutFrameCount = 0
  let meaningfulFramesCount = 0
  let truncated = false
  let mixedTypographyCount = 0

  function visit(node, depth, pageName) {
    if (!node) return
    totalNodesScanned += 1
    if (nodes.length >= MAX_NODES) {
      truncated = true
      return
    }

    const nodeEntry = {
      id: node.id,
      name: (node.name || '').slice(0, 100),
      type: node.type,
      page: pageName,
      depth,
    }

    if (typeof node.width === 'number' && typeof node.height === 'number') {
      nodeEntry.dimensions = {
        width: Math.round(node.width * 100) / 100,
        height: Math.round(node.height * 100) / 100,
        x: typeof node.x === 'number' ? Math.round(node.x * 100) / 100 : 0,
        y: typeof node.y === 'number' ? Math.round(node.y * 100) / 100 : 0,
      }
    }

    if ('layoutMode' in node && node.layoutMode && node.layoutMode !== 'NONE') {
      autoLayoutFrameCount += 1
      nodeEntry.layout = {
        mode: node.layoutMode,
        itemSpacing: Number.isFinite(node.itemSpacing) ? node.itemSpacing : 0,
        paddingTop: Number.isFinite(node.paddingTop) ? node.paddingTop : 0,
        paddingRight: Number.isFinite(node.paddingRight) ? node.paddingRight : 0,
        paddingBottom: Number.isFinite(node.paddingBottom) ? node.paddingBottom : 0,
        paddingLeft: Number.isFinite(node.paddingLeft) ? node.paddingLeft : 0,
        primaryAxisAlignItems: node.primaryAxisAlignItems || null,
        counterAxisAlignItems: node.counterAxisAlignItems || null,
        layoutWrap: node.layoutWrap || null,
      }
    }

    if ('fills' in node && Array.isArray(node.fills)) {
      for (const f of node.fills) {
        const hex = toHexColor(f)
        if (hex) colorSet.add(hex)
      }
    }

    if (node.type === 'FRAME' || node.type === 'SECTION') {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0
      if (hasChildren || isMeaningfulName(node.name)) {
        meaningfulFramesCount += 1
      }
      if (depth <= 2) {
        frames.push({
          id: node.id,
          name: nodeEntry.name,
          page: pageName,
          dimensions: nodeEntry.dimensions || null,
          hasAutoLayout: Boolean(nodeEntry.layout),
          layout: nodeEntry.layout || null,
          childCount: Array.isArray(node.children) ? node.children.length : 0,
        })
      }
      if (
        depth === 1 &&
        exportCandidates.length < MAX_EXPORT_SCREENS &&
        nodeEntry.dimensions &&
        nodeEntry.dimensions.width >= 100 &&
        nodeEntry.dimensions.height >= 100
      ) {
        exportCandidates.push(node)
      }
    } else if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') {
      let variantProps = null
      try {
        if (node.type === 'COMPONENT_SET' && node.componentPropertyDefinitions) {
          variantProps = Object.keys(node.componentPropertyDefinitions)
        } else if (node.variantProperties) {
          variantProps = node.variantProperties
        }
      } catch {
        unsupportedProperties.push(`componentPropertyDefinitions on "${nodeEntry.name}"`)
      }
      components.push({
        id: node.id,
        name: nodeEntry.name,
        type: node.type,
        page: pageName,
        variantProperties: variantProps,
      })
    } else if (node.type === 'INSTANCE') {
      let mainComponentName = null
      try {
        mainComponentName = node.mainComponent ? node.mainComponent.name : null
      } catch {
        // Dynamic-page mode may require getMainComponentAsync for remote library components
        mainComponentName = null
      }
      instances.push({
        id: node.id,
        name: nodeEntry.name,
        mainComponentName,
      })
    } else if (node.type === 'TEXT') {
      totalTextNodesCount += 1
      const chars = typeof node.characters === 'string' ? node.characters.trim() : ''
      if (chars && textSamples.length < MAX_TEXT_SAMPLES) {
        textSamples.push(chars.slice(0, 180))
      }
      const fn = safeFontName(node.fontName)
      const fs = node.fontSize !== figma.mixed && Number.isFinite(node.fontSize) ? node.fontSize : null
      const lh = safeLineHeight(node.lineHeight)
      if (node.fontName === figma.mixed || node.fontSize === figma.mixed) {
        mixedTypographyCount += 1
      }
      if (fn || fs) {
        const key = `${fn ? fn.family : ''}:${fn ? fn.style : ''}:${fs || ''}`
        if (!typographyMap.has(key) && typographyMap.size < 25) {
          typographyMap.set(key, {
            fontFamily: fn ? fn.family : null,
            fontStyle: fn ? fn.style : null,
            fontSize: fs,
            lineHeight: lh,
          })
        }
      }
    }

    const reactions = extractReactions(node, nodeNameById, limitations)
    if (reactions.length > 0) {
      for (const r of reactions) {
        if (prototypeConnections.length < 80) prototypeConnections.push(r)
      }
      nodeEntry.reactionCount = reactions.length
    }

    nodes.push(nodeEntry)

    if (depth < MAX_DEPTH && 'children' in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, depth + 1, pageName)
        if (truncated) break
      }
    }
  }

  for (const page of pages) {
    const pageName = page.name || 'Page'
    if (Array.isArray(page.children)) {
      for (const child of page.children) {
        visit(child, 1, pageName)
        if (truncated) break
      }
    }
    if (truncated) break
  }

  if (mixedTypographyCount > 0) {
    unsupportedProperties.push(
      `${mixedTypographyCount} text node(s) used mixed font styles/sizes; only uniform text styles were recorded.`
    )
  }

  const fileKey = figma.fileKey || null
  if (!fileKey) {
    limitations.push('figma.fileKey is unavailable in this local/unsigned Figma development plugin context.')
  }

  // Export PNG screenshots for top-level screens
  const screenshots = []
  for (let i = 0; i < exportCandidates.length; i += 1) {
    const screenNode = exportCandidates[i]
    try {
      const bytes = await screenNode.exportAsync({
        format: 'PNG',
        constraint: { type: 'SCALE', value: 1 },
      })
      screenshots.push({
        fileName: `screen-${i + 1}.png`,
        nodeId: screenNode.id,
        nodeName: screenNode.name || `Screen ${i + 1}`,
        mimeType: 'image/png',
        bytes: Array.from(bytes),
      })
    } catch (err) {
      limitations.push(`Failed PNG export for "${screenNode.name || screenNode.id}": ${err.message}`)
    }
  }

  const isEmptyArtifact =
    meaningfulFramesCount === 0 &&
    components.length === 0 &&
    instances.length === 0 &&
    textSamples.length === 0 &&
    prototypeConnections.length === 0

  const manifest = {
    schemaVersion: '1.0',
    source: 'figma-evidence-plugin',
    pluginVersion: PLUGIN_VERSION,
    extractedAt: new Date().toISOString(),
    metadata: {
      fileKey,
      documentName: figma.root.name || 'Untitled',
      editorType: figma.editorType || 'figma',
      currentPageName: figma.currentPage ? figma.currentPage.name : null,
      pageCount: pages.length,
      pages: pages.map((p) => ({
        id: p.id,
        name: p.name,
        topLevelCount: Array.isArray(p.children) ? p.children.length : 0,
      })),
    },
    evidence: {
      summary: {
        totalNodesScanned,
        nodesRetained: nodes.length,
        totalFramesCount: frames.length,
        meaningfulFramesCount,
        autoLayoutFrameCount,
        totalComponentsCount: components.length,
        totalInstancesCount: instances.length,
        totalTextNodesCount,
        nonEmptyTextCount: textSamples.length,
        prototypeConnectionCount: prototypeConnections.length,
        uniqueColorCount: colorSet.size,
        colors: Array.from(colorSet).slice(0, 30),
        typography: Array.from(typographyMap.values()),
        textSamples,
        isEmptyArtifact,
        truncated,
      },
      frames,
      components,
      instances: instances.slice(0, 60),
      prototypeConnections,
      nodes,
      screenshots: screenshots.map((s) => ({
        fileName: s.fileName,
        nodeId: s.nodeId,
        nodeName: s.nodeName,
        mimeType: s.mimeType,
        byteLength: s.bytes.length,
      })),
    },
    limitations,
    unsupportedProperties,
  }

  return { manifest, screenshots }
}

figma.ui.onmessage = async (msg) => {
  if (!msg || msg.type !== 'EXTRACT_EVIDENCE') return
  try {
    const payload = await extractDocumentEvidence()
    figma.ui.postMessage({
      type: 'EVIDENCE_EXTRACTED',
      manifest: payload.manifest,
      screenshots: payload.screenshots,
    })
  } catch (err) {
    figma.ui.postMessage({
      type: 'EXTRACTION_ERROR',
      error: err && err.message ? err.message : 'Unexpected plugin extraction failure',
    })
  }
}
