const db = require('../config/db')
const FigmaEvidenceCache = require('../models/FigmaEvidenceCache')
const FigmaRateLimitState = require('../models/FigmaRateLimitState')
const Evaluation = require('../models/Evaluation')
const Submission = require('../models/Submission')
const { validateFigmaUrl } = require('./designUrlValidator')

const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours
const DEFAULT_COOLDOWN_SECONDS = 60
const MAX_CACHED_IMAGES = 4
const MAX_MEMORY_CACHE_ENTRIES = 50
const MAX_MEMORY_CACHE_BYTES = 25 * 1024 * 1024 // 25 MB

const memoryEvidenceCache = new Map()
let memoryCacheBytes = 0
let memoryCooldown = null

function estimateEntryBytes(entry) {
  try {
    return Buffer.byteLength(JSON.stringify(entry), 'utf8')
  } catch {
    return 0
  }
}

function evictMemoryEntry(key) {
  const existing = memoryEvidenceCache.get(key)
  if (!existing) return
  memoryCacheBytes = Math.max(0, memoryCacheBytes - (existing._approxBytes || 0))
  memoryEvidenceCache.delete(key)
}

function setMemoryCacheEntry(key, value, { maxEntries = MAX_MEMORY_CACHE_ENTRIES, maxBytes = MAX_MEMORY_CACHE_BYTES } = {}) {
  if (memoryEvidenceCache.has(key)) {
    evictMemoryEntry(key)
  }
  const approxBytes = estimateEntryBytes(value)
  if (approxBytes > maxBytes) return false

  // Evict expired entries first, then oldest (FIFO/LRU-touch order)
  const now = Date.now()
  for (const [k, v] of memoryEvidenceCache.entries()) {
    if (v.expiresAt && new Date(v.expiresAt).getTime() <= now) {
      evictMemoryEntry(k)
    }
  }
  while (
    (memoryEvidenceCache.size >= maxEntries || memoryCacheBytes + approxBytes > maxBytes) &&
    memoryEvidenceCache.size > 0
  ) {
    const oldestKey = memoryEvidenceCache.keys().next().value
    if (oldestKey === undefined) break
    evictMemoryEntry(oldestKey)
  }

  memoryEvidenceCache.set(key, { ...value, _approxBytes: approxBytes })
  memoryCacheBytes += approxBytes
  return true
}

function getMemoryCacheStats() {
  return {
    entries: memoryEvidenceCache.size,
    approxBytes: memoryCacheBytes,
    maxEntries: MAX_MEMORY_CACHE_ENTRIES,
    maxBytes: MAX_MEMORY_CACHE_BYTES,
  }
}

function getCacheTtlMs(overrideTtlMs) {
  if (overrideTtlMs !== undefined && Number.isFinite(Number(overrideTtlMs))) {
    return Math.max(0, Number(overrideTtlMs))
  }
  const envVal = process.env.FIGMA_CACHE_TTL_MS
  if (envVal !== undefined && envVal !== '' && Number.isFinite(Number(envVal))) {
    return Math.max(0, Number(envVal))
  }
  return DEFAULT_CACHE_TTL_MS
}

function normalizeNodeScope(nodeId) {
  if (!nodeId || typeof nodeId !== 'string') return '0:1'
  const cleaned = nodeId.trim().replace(/-/g, ':')
  return cleaned || '0:1'
}

function buildOwnerScope({ studentId, ownerScope } = {}) {
  if (ownerScope && typeof ownerScope === 'string' && ownerScope.trim()) {
    return ownerScope.trim()
  }
  if (studentId) {
    return `student:${String(studentId)}`
  }
  return 'unscoped'
}

function buildCacheKey({ fileKey, nodeId, studentId, ownerScope } = {}) {
  return `${String(fileKey || '').trim()}::${normalizeNodeScope(nodeId)}::${buildOwnerScope({ studentId, ownerScope })}`
}

function isDbActive() {
  return Boolean(db.isDatabaseConnected && db.isDatabaseConnected())
}

async function getActiveCooldown({ now = Date.now() } = {}) {
  if (memoryCooldown && memoryCooldown.blockedUntil > now) {
    const remainingSeconds = Math.max(1, Math.ceil((memoryCooldown.blockedUntil - now) / 1000))
    return {
      active: true,
      blockedUntil: new Date(memoryCooldown.blockedUntil).toISOString(),
      remainingSeconds,
      retryAfterSeconds: memoryCooldown.retryAfterSeconds,
      error: `Figma API rate limit cooldown active. Retry after ${remainingSeconds} seconds.`,
      lastFileKey: memoryCooldown.lastFileKey || '',
    }
  }

  if (memoryCooldown && memoryCooldown.blockedUntil <= now) {
    memoryCooldown = null
  }

  if (isDbActive()) {
    try {
      const doc = await FigmaRateLimitState.findOne({ key: 'figma_api_global' }).lean()
      if (doc && doc.blockedUntil) {
        const blockedUntilMs = new Date(doc.blockedUntil).getTime()
        if (blockedUntilMs > now) {
          memoryCooldown = {
            blockedUntil: blockedUntilMs,
            retryAfterSeconds: doc.retryAfterSeconds,
            lastFileKey: doc.lastFileKey || '',
          }
          const remainingSeconds = Math.max(1, Math.ceil((blockedUntilMs - now) / 1000))
          return {
            active: true,
            blockedUntil: new Date(blockedUntilMs).toISOString(),
            remainingSeconds,
            retryAfterSeconds: doc.retryAfterSeconds,
            error: `Figma API rate limit cooldown active. Retry after ${remainingSeconds} seconds.`,
            lastFileKey: doc.lastFileKey || '',
          }
        }
      }
    } catch {
      // Fall back safely if cooldown lookup fails
    }
  }

  return { active: false, remainingSeconds: 0 }
}

async function recordRateLimitCooldown({ retryAfterSeconds, fileKey = '', error = '', now = Date.now() } = {}) {
  const seconds =
    Number.isFinite(Number(retryAfterSeconds)) && Number(retryAfterSeconds) > 0
      ? Math.ceil(Number(retryAfterSeconds))
      : DEFAULT_COOLDOWN_SECONDS
  const blockedUntilMs = now + seconds * 1000

  memoryCooldown = {
    blockedUntil: blockedUntilMs,
    retryAfterSeconds: seconds,
    lastFileKey: fileKey || '',
  }

  if (isDbActive()) {
    try {
      await FigmaRateLimitState.findOneAndUpdate(
        { key: 'figma_api_global' },
        {
          $set: {
            blockedUntil: new Date(blockedUntilMs),
            retryAfterSeconds: seconds,
            statusCode: 429,
            lastError: String(error || '').slice(0, 500),
            lastFileKey: String(fileKey || ''),
          },
        },
        { upsert: true, new: true },
      )
    } catch {
      // Non-fatal if DB write fails
    }
  }

  return {
    blockedUntil: new Date(blockedUntilMs).toISOString(),
    retryAfterSeconds: seconds,
  }
}

async function clearRateLimitCooldown() {
  memoryCooldown = null
  if (isDbActive()) {
    try {
      await FigmaRateLimitState.deleteOne({ key: 'figma_api_global' })
    } catch {
      // Non-fatal
    }
  }
}

function validateCacheEntryFreshness(entry, { expectedOwnerScope, expectedVersion, submissionSubmittedAt, ttlMs, now = Date.now() }) {
  if (!entry) return { valid: false, reason: 'miss' }

  // Strict student / owner scope isolation
  if (entry.ownerScope !== expectedOwnerScope) {
    return { valid: false, reason: 'scope_mismatch' }
  }

  if (expectedVersion && entry.artifactVersion && String(entry.artifactVersion) !== String(expectedVersion)) {
    return { valid: false, reason: 'version_mismatch' }
  }

  const inspectedAtMs = entry.inspectedAt ? new Date(entry.inspectedAt).getTime() : 0
  const expiresAtMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() : inspectedAtMs + ttlMs

  if (!inspectedAtMs || expiresAtMs <= now || (now - inspectedAtMs) > ttlMs) {
    return { valid: false, stale: true, reason: 'expired' }
  }

  if (submissionSubmittedAt) {
    const submittedMs = new Date(submissionSubmittedAt).getTime()
    if (Number.isFinite(submittedMs) && inspectedAtMs < submittedMs) {
      return { valid: false, stale: true, reason: 'older_than_submission' }
    }
  }

  return { valid: true }
}

function toInspectionResultFromCache(entry, evidenceSourceOverride) {
  const inspectedAtIso = entry.inspectedAt ? new Date(entry.inspectedAt).toISOString() : new Date().toISOString()
  const source = evidenceSourceOverride || entry.provenance?.source || 'cache'
  const renderedImages = Array.isArray(entry.renderedImages) ? entry.renderedImages : []
  const rawEvidence = entry.evidence && typeof entry.evidence === 'object' ? { ...entry.evidence } : {}
  if (rawEvidence.summary && typeof rawEvidence.summary === 'object') {
    const summaryCopy = { ...rawEvidence.summary }
    if (summaryCopy.coverageTelemetry && typeof summaryCopy.coverageTelemetry === 'object') {
      const expectedCandidates = Number(summaryCopy.coverageTelemetry.primaryScreenCandidatesCount || 0)
      const isLegacyPartial =
        Boolean(summaryCopy.coverageTelemetry.visualCoveragePartial) ||
        (expectedCandidates > renderedImages.length)
      summaryCopy.coverageTelemetry = {
        ...summaryCopy.coverageTelemetry,
        renderedImagesCount: renderedImages.length,
        visualCoveragePartial: isLegacyPartial,
      }
    }
    rawEvidence.summary = summaryCopy
  }

  return {
    ok: true,
    inspectionState: entry.inspectionState,
    metadata: {
      ...(entry.metadata || {}),
      fileKey: entry.fileKey,
      artifactKind: entry.artifactKind || entry.metadata?.artifactKind || 'figma_design',
      version: entry.artifactVersion || entry.metadata?.version || null,
      lastModified: entry.lastModified || entry.metadata?.lastModified || null,
    },
    evidence: rawEvidence,
    renderedImages,
    inspectedAt: inspectedAtIso,
    cacheHit: true,
    evidenceSource: source === 'live_api' ? 'cache' : source,
    provenance: {
      ...(entry.provenance || {}),
      cacheKey: entry.cacheKey,
      originalInspectedAt: inspectedAtIso,
      artifactVersion: entry.artifactVersion || null,
      lastModified: entry.lastModified || null,
    },
  }
}

async function storeCachedEvidence({
  fileKey,
  nodeId,
  studentId,
  ownerScope,
  inspectionResult,
  provenance = {},
  ttlMs,
  now = Date.now(),
} = {}) {
  if (!inspectionResult || !inspectionResult.ok || !fileKey) return null
  const effectiveTtl = getCacheTtlMs(ttlMs)
  if (effectiveTtl <= 0) return null

  const nodeScope = normalizeNodeScope(nodeId)
  const resolvedOwnerScope = buildOwnerScope({ studentId, ownerScope })
  const cacheKey = buildCacheKey({ fileKey, nodeId: nodeScope, ownerScope: resolvedOwnerScope })

  const inspectedAt = inspectionResult.inspectedAt ? new Date(inspectionResult.inspectedAt) : new Date(now)
  const expiresAt = new Date(Math.max(now, inspectedAt.getTime()) + effectiveTtl)
  const rawImages = Array.isArray(inspectionResult.renderedImages) ? inspectionResult.renderedImages : []
  const boundedImages = rawImages.slice(0, MAX_CACHED_IMAGES)
  const evidenceCopy =
    inspectionResult.evidence && typeof inspectionResult.evidence === 'object'
      ? { ...inspectionResult.evidence }
      : {}
  if (rawImages.length > boundedImages.length && evidenceCopy.summary?.coverageTelemetry) {
    evidenceCopy.summary = {
      ...evidenceCopy.summary,
      coverageTelemetry: {
        ...evidenceCopy.summary.coverageTelemetry,
        renderedImagesCount: boundedImages.length,
        visualCoveragePartial: true,
      },
    }
  }

  const payload = {
    cacheKey,
    fileKey: String(fileKey).trim(),
    nodeScope,
    ownerScope: resolvedOwnerScope,
    ...(studentId ? { studentId } : {}),
    artifactVersion: inspectionResult.metadata?.version ? String(inspectionResult.metadata.version) : null,
    lastModified: inspectionResult.metadata?.lastModified || null,
    artifactKind: inspectionResult.metadata?.artifactKind || 'figma_design',
    inspectionState: inspectionResult.inspectionState,
    metadata: inspectionResult.metadata || {},
    evidence: evidenceCopy,
    renderedImages: boundedImages,
    provenance: {
      source: provenance.source || 'live_api',
      ...(provenance.sourceSubmissionId ? { sourceSubmissionId: String(provenance.sourceSubmissionId) } : {}),
      ...(provenance.sourceEvaluationId ? { sourceEvaluationId: String(provenance.sourceEvaluationId) } : {}),
      ...(provenance.sourceAssignmentId ? { sourceAssignmentId: String(provenance.sourceAssignmentId) } : {}),
      originalInspectedAt: inspectedAt,
    },
    inspectedAt,
    expiresAt,
  }

  setMemoryCacheEntry(cacheKey, { ...payload, hitCount: 0 })

  if (isDbActive()) {
    try {
      await FigmaEvidenceCache.findOneAndUpdate(
        { cacheKey },
        { $set: payload },
        { upsert: true, new: true },
      )
    } catch {
      // Non-fatal if cache persistence fails
    }
  }

  return payload
}

async function findCompatiblePersistedEvaluationEvidence({
  fileKey,
  nodeId,
  studentId,
  expectedVersion,
  submissionSubmittedAt,
  ttlMs,
  now = Date.now(),
} = {}) {
  if (!isDbActive() || !studentId || !fileKey) return null
  const effectiveTtl = getCacheTtlMs(ttlMs)
  if (effectiveTtl <= 0) return null

  const requestedNodeScope = normalizeNodeScope(nodeId)

  const candidates = await Evaluation.find({
    studentId,
    'inspectionMetadata.fileKey': fileKey,
    'inspectionMetadata.status': 'success',
  })
    .sort({ 'inspectionMetadata.inspectedAt': -1, updatedAt: -1 })
    .limit(5)
    .lean()

  for (const ev of candidates) {
    if (String(ev.studentId) !== String(studentId)) continue
    const meta = ev.inspectionMetadata || {}
    const inspectedAtMs = meta.inspectedAt ? new Date(meta.inspectedAt).getTime() : 0
    if (!inspectedAtMs || (now - inspectedAtMs) > effectiveTtl) continue

    if (submissionSubmittedAt) {
      const submittedMs = new Date(submissionSubmittedAt).getTime()
      if (Number.isFinite(submittedMs) && inspectedAtMs < submittedMs) continue
    }

    if (expectedVersion && meta.version && String(meta.version) !== String(expectedVersion)) {
      continue
    }

    // Verify source submission URL node scope matches requested node scope
    const sourceSub = ev.submissionId ? await Submission.findById(ev.submissionId).lean() : null
    const sourceUrl = sourceSub?.figmaUrl || sourceSub?.figjamUrl || ''
    const sourceValidation = validateFigmaUrl(sourceUrl, { optional: true })
    const sourceNodeScope = normalizeNodeScope(sourceValidation.nodeId)
    if (sourceNodeScope !== requestedNodeScope) continue

    const summ = ev.evidenceSummary || {}
    const obsText = (ev.aiFeedback?.criterionObservations || [])
      .flatMap((co) => (Array.isArray(co.observations) ? co.observations : []))
      .join(' ')
    const isTemplateBoilerplate =
      meta.artifactKind === 'figjam' &&
      (summ.totalFramesCount || 0) === 0 &&
      /template boilerplate|placeholder/i.test(obsText)

    const reconstructed = {
      ok: true,
      inspectionState: meta.inspectionState || 'VERIFIED_CONTENT',
      metadata: {
        fileKey,
        artifactKind: meta.artifactKind || 'figma_design',
        documentName: meta.documentName || 'Untitled',
        lastModified: meta.lastModified || null,
        version: meta.version || null,
      },
      evidence: {
        summary: {
          ...summ,
          meaningfulFramesCount: summ.meaningfulFramesCount ?? summ.totalFramesCount ?? 0,
          autoLayoutFrameCount: summ.autoLayoutFrameCount ?? 0,
          nonEmptyStickyCount: isTemplateBoilerplate ? 0 : (summ.nonEmptyStickyCount ?? summ.stickyNotesCount ?? 0),
          isTemplateBoilerplate,
          isEmptyArtifact: meta.inspectionState === 'VERIFIED_EMPTY',
        },
        nodes: [],
        renderedImagesCount: 0,
      },
      renderedImages: [],
      inspectedAt: new Date(inspectedAtMs).toISOString(),
      cacheHit: true,
      evidenceSource: 'persisted_submission_evidence',
      reconstructedFromPersistedEvaluation: true,
      provenance: {
        source: 'persisted_submission_evidence',
        sourceEvaluationId: String(ev._id),
        sourceSubmissionId: ev.submissionId ? String(ev.submissionId) : undefined,
        sourceAssignmentId: ev.assignmentId ? String(ev.assignmentId) : undefined,
        originalInspectedAt: new Date(inspectedAtMs).toISOString(),
        artifactVersion: meta.version || null,
        lastModified: meta.lastModified || null,
      },
    }

    // Promote into dedicated FigmaEvidenceCache for faster subsequent lookups
    await storeCachedEvidence({
      fileKey,
      nodeId: requestedNodeScope,
      studentId,
      inspectionResult: reconstructed,
      provenance: reconstructed.provenance,
      ttlMs: effectiveTtl,
      now,
    })

    return reconstructed
  }

  return null
}

async function lookupCachedEvidence({
  fileKey,
  nodeId,
  studentId,
  ownerScope,
  expectedVersion,
  submissionSubmittedAt,
  forceRefresh = false,
  ttlMs,
  now = Date.now(),
} = {}) {
  const effectiveTtl = getCacheTtlMs(ttlMs)
  if (forceRefresh || effectiveTtl <= 0 || !fileKey) {
    return { hit: false, reason: forceRefresh ? 'force_refresh' : 'disabled' }
  }

  const nodeScope = normalizeNodeScope(nodeId)
  const expectedOwnerScope = buildOwnerScope({ studentId, ownerScope })
  const cacheKey = buildCacheKey({ fileKey, nodeId: nodeScope, ownerScope: expectedOwnerScope })

  let entry = memoryEvidenceCache.get(cacheKey) || null
  if (!entry && isDbActive()) {
    try {
      entry = await FigmaEvidenceCache.findOne({ cacheKey }).lean()
      if (entry) {
        memoryEvidenceCache.set(cacheKey, entry)
      }
    } catch {
      entry = null
    }
  }

  if (entry) {
    const check = validateCacheEntryFreshness(entry, {
      expectedOwnerScope,
      expectedVersion,
      submissionSubmittedAt,
      ttlMs: effectiveTtl,
      now,
    })

    if (check.valid) {
      entry.hitCount = (entry.hitCount || 0) + 1
      entry.lastHitAt = new Date(now)
      if (isDbActive()) {
        FigmaEvidenceCache.updateOne(
          { cacheKey },
          { $inc: { hitCount: 1 }, $set: { lastHitAt: new Date(now) } },
        ).catch(() => {})
      }
      return {
        hit: true,
        result: toInspectionResultFromCache(entry),
      }
    }

    if (check.stale) {
      return { hit: false, stale: true, reason: check.reason }
    }
    return { hit: false, reason: check.reason }
  }

  // Fallback: check compatible persisted Evaluation evidence for the same student & file
  if (studentId) {
    const persistedResult = await findCompatiblePersistedEvaluationEvidence({
      fileKey,
      nodeId: nodeScope,
      studentId,
      expectedVersion,
      submissionSubmittedAt,
      ttlMs: effectiveTtl,
      now,
    })
    if (persistedResult) {
      return { hit: true, result: persistedResult }
    }
  }

  return { hit: false, reason: 'miss' }
}

async function invalidateCachedEvidence({ fileKey, nodeId, studentId, ownerScope } = {}) {
  const nodeScope = normalizeNodeScope(nodeId)
  const resolvedOwnerScope = buildOwnerScope({ studentId, ownerScope })
  const cacheKey = buildCacheKey({ fileKey, nodeId: nodeScope, ownerScope: resolvedOwnerScope })
  memoryEvidenceCache.delete(cacheKey)
  if (isDbActive()) {
    try {
      await FigmaEvidenceCache.deleteOne({ cacheKey })
    } catch {
      // Non-fatal
    }
  }
}

function clearMemoryCaches() {
  memoryEvidenceCache.clear()
  memoryCacheBytes = 0
  memoryCooldown = null
}

let cleanupInProgress = false

/**
 * Safely cleans up ONLY expired FigmaEvidenceCache entries in bounded batches.
 * Preserves unexpired caches, FigmaRateLimitState cooldowns, Submissions, Evaluations, and Appeals.
 */
async function cleanupExpiredEvidenceCache({ dryRun = true, batchSize = 100, now = Date.now() } = {}) {
  if (cleanupInProgress) {
    return { ok: false, skipped: true, reason: 'Cleanup already in progress.' }
  }
  cleanupInProgress = true
  try {
    const safeBatchSize = Math.min(500, Math.max(1, Number(batchSize) || 100))
    const cutoff = new Date(now)

    let memoryExpiredCount = 0
    for (const [k, v] of memoryEvidenceCache.entries()) {
      if (v.expiresAt && new Date(v.expiresAt).getTime() <= now) {
        memoryExpiredCount += 1
        if (!dryRun) evictMemoryEntry(k)
      }
    }

    if (!isDbActive()) {
      return {
        ok: true,
        dryRun: Boolean(dryRun),
        cutoff: cutoff.toISOString(),
        memoryExpiredCount,
        persistentExpiredMatched: 0,
        persistentDeletedCount: 0,
        note: 'Database inactive; only in-memory cache evaluated.',
      }
    }

    const expiredDocs = await FigmaEvidenceCache.find({ expiresAt: { $lte: cutoff } })
      .select('_id')
      .limit(safeBatchSize)
      .lean()

    const targetIds = expiredDocs.map((d) => d._id)
    let deletedCount = 0
    if (!dryRun && targetIds.length > 0) {
      const delRes = await FigmaEvidenceCache.deleteMany({ _id: { $in: targetIds } })
      deletedCount = Number(delRes?.deletedCount || 0)
    }

    return {
      ok: true,
      dryRun: Boolean(dryRun),
      cutoff: cutoff.toISOString(),
      batchSize: safeBatchSize,
      memoryExpiredCount,
      persistentExpiredMatched: targetIds.length,
      persistentDeletedCount: deletedCount,
    }
  } finally {
    cleanupInProgress = false
  }
}

module.exports = {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_COOLDOWN_SECONDS,
  MAX_CACHED_IMAGES,
  MAX_MEMORY_CACHE_BYTES,
  MAX_MEMORY_CACHE_ENTRIES,
  buildCacheKey,
  buildOwnerScope,
  cleanupExpiredEvidenceCache,
  clearMemoryCaches,
  clearRateLimitCooldown,
  findCompatiblePersistedEvaluationEvidence,
  getActiveCooldown,
  getCacheTtlMs,
  getMemoryCacheStats,
  invalidateCachedEvidence,
  lookupCachedEvidence,
  normalizeNodeScope,
  recordRateLimitCooldown,
  setMemoryCacheEntry,
  storeCachedEvidence,
}
