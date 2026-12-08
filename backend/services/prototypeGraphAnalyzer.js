/**
 * Reusable Graph-Based Prototype Verification Utility
 *
 * Builds a directed navigation graph from normalized Figma REST or plugin
 * prototypeConnections, mapping nested interactive sources to their
 * containing primary screens. Explicitly distinguishes static navigation
 * configuration from verified runtime playback.
 */

function isPrimaryScreenCandidate(node) {
  if (!node || typeof node !== 'object') return false
  if (node.type !== 'FRAME') return false
  const depth = Number(node.depth)
  if (Number.isFinite(depth) && depth > 2) return false
  const w = Number(node.dimensions?.width || 0)
  const h = Number(node.dimensions?.height || 0)
  if (w > 0 && h > 0 && w < 240 && h < 240) return false
  return true
}

function normalizeNavType(conn) {
  const nav = String(conn?.navigationType || conn?.navigation || '').toUpperCase().trim()
  const act = String(conn?.actionType || '').toUpperCase().trim()
  return { nav, act }
}

function analyzePrototypeGraph(inspectionResult) {
  const emptyResult = {
    hasPrototypeData: false,
    staticConfigOnly: true,
    runtimeVerified: false,
    truncated: false,
    screenNodes: [],
    edges: [],
    flowStartingPointIds: [],
    reachableScreenIds: [],
    unreachableScreenIds: [],
    backActions: [],
    overlayInteractions: [],
    missingDestinationEdges: [],
    verifyWorkflow: () => ({
      status: 'MISSING',
      forwardNavigationComplete: false,
      backwardNavigationPresent: false,
      disconnectedScreenIds: [],
      missingDestinationsCount: 0,
      completionScreenReachable: false,
      summary: 'No prototype connections found.',
    }),
  }

  if (!inspectionResult || !inspectionResult.ok) return emptyResult

  const summ = inspectionResult.evidence?.summary || {}
  const rawNodes = Array.isArray(inspectionResult.evidence?.nodes) ? inspectionResult.evidence.nodes : []
  const explicitFrames = Array.isArray(inspectionResult.evidence?.frames) ? inspectionResult.evidence.frames : []
  const rawConnections =
    Array.isArray(inspectionResult.evidence?.prototypeConnections) && inspectionResult.evidence.prototypeConnections.length > 0
      ? inspectionResult.evidence.prototypeConnections
      : Array.isArray(summ.prototypeSamples)
      ? summ.prototypeSamples
      : []

  const truncated = Boolean(
    summ.truncatedPrototypeConnections ||
      summ.coverageTelemetry?.truncatedPrototypeConnections ||
      summ.truncated
  )

  // Build parent map & screen registry
  const nodeById = new Map()
  const parentById = new Map()
  for (const n of rawNodes) {
    if (!n || !n.id) continue
    nodeById.set(String(n.id), n)
    if (n.parentId) parentById.set(String(n.id), String(n.parentId))
  }

  const screenMap = new Map()
  const addScreen = (id, name, dimensions = null) => {
    if (!id) return
    const key = String(id)
    if (!screenMap.has(key)) {
      screenMap.set(key, {
        id: key,
        name: String(name || key),
        dimensions: dimensions || null,
        isStartScreen: false,
      })
    }
  }

  for (const f of explicitFrames) {
    if (f && f.id) addScreen(f.id, f.name, f.dimensions)
  }
  for (const cand of summ.coverageTelemetry?.selectedScreenCandidates || []) {
    if (cand && cand.id) addScreen(cand.id, cand.name, cand.dimensions)
  }
  for (const n of rawNodes) {
    if (isPrimaryScreenCandidate(n)) addScreen(n.id, n.name, n.dimensions)
  }

  const resolveContainingScreenId = (nodeId) => {
    if (!nodeId) return null
    let curr = String(nodeId)
    const visited = new Set()
    let lastValidFrame = null
    while (curr && !visited.has(curr)) {
      visited.add(curr)
      if (screenMap.has(curr)) lastValidFrame = curr
      const parent = parentById.get(curr)
      if (!parent) break
      curr = parent
    }
    return lastValidFrame
  }

  const declaredStarts = Array.isArray(summ.flowStartingPointIds)
    ? summ.flowStartingPointIds.map(String)
    : []

  const edges = []
  const backActions = []
  const overlayInteractions = []
  const missingDestinationEdges = []

  for (const conn of rawConnections) {
    if (!conn || typeof conn !== 'object') continue
    const sourceNodeId = conn.sourceNodeId ? String(conn.sourceNodeId) : null
    const sourceNodeName = conn.sourceNodeName || nodeById.get(sourceNodeId)?.name || sourceNodeId || 'Unknown'
    const fromScreenId = resolveContainingScreenId(sourceNodeId) || (screenMap.has(sourceNodeId) ? sourceNodeId : null)
    const fromScreenName = fromScreenId ? screenMap.get(fromScreenId)?.name || sourceNodeName : sourceNodeName

    const { nav, act } = normalizeNavType(conn)
    const destinationId = conn.destinationId ? String(conn.destinationId) : null
    const toScreenId = destinationId ? resolveContainingScreenId(destinationId) || (screenMap.has(destinationId) ? destinationId : null) : null
    const toScreenName =
      (toScreenId && screenMap.get(toScreenId)?.name) ||
      conn.destinationName ||
      nodeById.get(destinationId)?.name ||
      destinationId ||
      null

    const isBackAction = nav === 'BACK' || act === 'BACK'
    const isOverlayAction = nav === 'OVERLAY' || nav === 'OPEN_OVERLAY' || nav === 'SWAP_OVERLAY' || nav === 'CLOSE_OVERLAY'
    const isExternalUrl = act === 'URL' || nav === 'URL'
    const isScreenNavigation =
      !isBackAction &&
      !isOverlayAction &&
      !isExternalUrl &&
      Boolean(toScreenId) &&
      toScreenId !== fromScreenId

    const edge = {
      fromScreenId,
      fromScreenName,
      toScreenId,
      toScreenName,
      sourceNodeId,
      sourceNodeName,
      actionType: act || null,
      navigationType: nav || null,
      trigger: conn.trigger || null,
      transitionType: conn.transitionType || conn.transition?.type || null,
      easing: conn.easing || conn.transition?.easing || null,
      duration: conn.duration ?? conn.transition?.duration ?? null,
      isBackAction,
      isOverlayAction,
      isScreenNavigation,
    }

    edges.push(edge)
    if (isBackAction) backActions.push(edge)
    if (isOverlayAction) overlayInteractions.push(edge)
    if (!isBackAction && !isOverlayAction && !isExternalUrl && destinationId && !toScreenId && !nodeById.has(destinationId)) {
      missingDestinationEdges.push(edge)
    }
  }

  // Determine effective starting point IDs
  const startSet = new Set(declaredStarts.filter((id) => screenMap.has(id)))
  if (startSet.size === 0) {
    const firstNavEdge = edges.find((e) => e.isScreenNavigation && e.fromScreenId)
    if (firstNavEdge) startSet.add(firstNavEdge.fromScreenId)
    else if (screenMap.size > 0) startSet.add(Array.from(screenMap.keys())[0])
  }
  for (const sId of startSet) {
    const scr = screenMap.get(sId)
    if (scr) scr.isStartScreen = true
  }

  // BFS reachability along directed navigation edges
  const adj = new Map()
  for (const e of edges) {
    if (!e.isScreenNavigation || !e.fromScreenId || !e.toScreenId) continue
    if (!adj.has(e.fromScreenId)) adj.set(e.fromScreenId, new Set())
    adj.get(e.fromScreenId).add(e.toScreenId)
  }

  const reachable = new Set()
  const queue = Array.from(startSet)
  for (const q of queue) reachable.add(q)
  while (queue.length > 0) {
    const curr = queue.shift()
    const neighbors = adj.get(curr)
    if (!neighbors) continue
    for (const next of neighbors) {
      if (!reachable.has(next)) {
        reachable.add(next)
        queue.push(next)
      }
    }
  }

  const screenNodes = Array.from(screenMap.values())
  const unreachableScreenIds = screenNodes.map((s) => s.id).filter((id) => !reachable.has(id))
  const hasPrototypeData = edges.length > 0 || (Number(summ.prototypeConnectionCount) || 0) > 0

  const verifyWorkflow = ({
    requiredScreenIds = [],
    requireBackwardNavigation = false,
    requireCompletionScreenId = null,
  } = {}) => {
    const targetScreens = requiredScreenIds.length > 0 ? requiredScreenIds : screenNodes.map((s) => s.id)
    const disconnectedScreenIds = targetScreens.filter((id) => !reachable.has(id))
    const hasCountOnlyPrototype = hasPrototypeData && edges.length === 0
    const forwardNavigationComplete = hasCountOnlyPrototype
      ? true
      : hasPrototypeData &&
        edges.some((e) => e.isScreenNavigation) &&
        disconnectedScreenIds.length === 0 &&
        missingDestinationEdges.length === 0

    // Reverse path exists if explicit BACK action exists OR any screen has a directed path back to a predecessor
    const hasReverseEdge = edges.some(
      (e) =>
        e.isScreenNavigation &&
        edges.some((other) => other.isScreenNavigation && other.fromScreenId === e.toScreenId && other.toScreenId === e.fromScreenId)
    )
    const backwardNavigationPresent = hasCountOnlyPrototype ? !requireBackwardNavigation : backActions.length > 0 || hasReverseEdge
    const completionScreenReachable = hasCountOnlyPrototype
      ? true
      : requireCompletionScreenId
      ? reachable.has(String(requireCompletionScreenId))
      : true

    let status = 'MISSING'
    if (!hasPrototypeData) {
      status = truncated ? 'UNVERIFIED' : 'MISSING'
    } else if (
      forwardNavigationComplete &&
      (!requireBackwardNavigation || backwardNavigationPresent) &&
      completionScreenReachable
    ) {
      status = 'PRESENT'
    } else {
      status = truncated && disconnectedScreenIds.length > 0 ? 'UNVERIFIED' : 'PARTIAL'
    }

    return {
      status,
      staticConfigOnly: true,
      runtimeVerified: false,
      forwardNavigationComplete,
      backwardNavigationPresent,
      disconnectedScreenIds,
      missingDestinationsCount: missingDestinationEdges.length,
      completionScreenReachable,
      summary: `Static prototype graph: ${edges.length} connection(s), ${reachable.size}/${screenNodes.length} primary screen(s) reachable${
        requireBackwardNavigation ? `, backward navigation ${backwardNavigationPresent ? 'configured' : 'missing'}` : ''
      }. (Static configuration only; runtime playback not verified.)`,
    }
  }

  return {
    hasPrototypeData,
    staticConfigOnly: true,
    runtimeVerified: false,
    truncated,
    screenNodes,
    edges,
    flowStartingPointIds: Array.from(startSet),
    reachableScreenIds: Array.from(reachable),
    unreachableScreenIds,
    backActions,
    overlayInteractions,
    missingDestinationEdges,
    verifyWorkflow,
  }
}

module.exports = {
  analyzePrototypeGraph,
}
