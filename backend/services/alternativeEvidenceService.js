const crypto = require('crypto')
const { parseZipBuffer } = require('./zipReader')
const { validateFigmaUrl } = require('./designUrlValidator')

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024
const MAX_SCREENSHOTS = 4
const MAX_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_IMAGES_BYTES = 10 * 1024 * 1024
const MAX_IMAGE_WIDTH = 8192
const MAX_IMAGE_HEIGHT = 8192
const MAX_IMAGE_PIXELS = 25000000
const MAX_BSON_SUBMISSION_BYTES = 14 * 1024 * 1024 // Safety margin below MongoDB 16 MiB BSON limit
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex')
}

function makeValidationError(message, statusCode = 400) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function validateAndParsePng(buf, label = 'image.png') {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw makeValidationError(`Invalid PNG image signature in ${label}`)
  }
  if (buf.length > MAX_SINGLE_IMAGE_BYTES) {
    throw makeValidationError(`PNG image ${label} exceeds per-image limit (5 MB)`)
  }
  const ihdrLen = buf.readUInt32BE(8)
  const ihdrType = buf.toString('ascii', 12, 16)
  if (ihdrType !== 'IHDR' || ihdrLen !== 13) {
    throw makeValidationError(`Malformed PNG IHDR header in ${label}`)
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const bitDepth = buf[24]
  const colorType = buf[25]
  const compressionMethod = buf[26]
  const filterMethod = buf[27]
  const interlaceMethod = buf[28]

  if (width === 0 || height === 0 || width > MAX_IMAGE_WIDTH || height > MAX_IMAGE_HEIGHT) {
    throw makeValidationError(`PNG dimensions out of allowed bounds in ${label} (${width}x${height})`)
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw makeValidationError(`PNG total pixel count exceeds limit in ${label} (${width}x${height})`)
  }
  if (
    ![1, 2, 4, 8, 16].includes(bitDepth) ||
    ![0, 2, 3, 4, 6].includes(colorType) ||
    compressionMethod !== 0 ||
    filterMethod !== 0 ||
    (interlaceMethod !== 0 && interlaceMethod !== 1)
  ) {
    throw makeValidationError(`Invalid PNG IHDR color or encoding parameters in ${label}`)
  }

  // Walk PNG chunks to reject truncated files and require IDAT + IEND termination
  let offset = 8
  let hasIdat = false
  let hasIend = false
  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset)
    const chunkType = buf.toString('ascii', offset + 4, offset + 8)
    if (!/^[A-Za-z]{4}$/.test(chunkType)) {
      throw makeValidationError(`Invalid PNG chunk type in ${label}`)
    }
    const nextOffset = offset + 12 + chunkLen
    if (chunkLen > 0x7fffffff || nextOffset > buf.length) {
      throw makeValidationError(`Truncated or malformed PNG chunk (${chunkType}) in ${label}`)
    }
    if (chunkType === 'IDAT') hasIdat = true
    if (chunkType === 'IEND') {
      if (chunkLen !== 0) {
        throw makeValidationError(`Malformed PNG IEND chunk in ${label}`)
      }
      hasIend = true
      offset = nextOffset
      break
    }
    offset = nextOffset
  }

  if (!hasIdat || !hasIend) {
    throw makeValidationError(`Truncated or incomplete PNG image (missing IDAT/IEND) in ${label}`)
  }

  return { width, height, byteLength: buf.length }
}

function getJsonDepth(obj, current = 0, limit = 10) {
  if (current > limit) return current
  if (!obj || typeof obj !== 'object') return current
  let max = current
  const values = Array.isArray(obj) ? obj : Object.values(obj)
  for (const v of values) {
    if (v && typeof v === 'object') {
      const d = getJsonDepth(v, current + 1, limit)
      if (d > max) max = d
      if (max > limit) return max
    }
  }
  return max
}

function validateManifestIntegrity(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw makeValidationError('Evidence package is missing a valid JSON manifest')
  }
  if (getJsonDepth(manifest, 0, 10) > 10) {
    throw makeValidationError('Evidence manifest exceeds maximum allowed nesting depth')
  }
  if (manifest.source !== 'figma-evidence-plugin') {
    throw makeValidationError('Unsupported evidence package source (expected figma-evidence-plugin)')
  }
  if (!manifest.extractedAt || typeof manifest.extractedAt !== 'string' || !Number.isFinite(Date.parse(manifest.extractedAt))) {
    throw makeValidationError('Evidence package is missing a valid extractedAt timestamp')
  }
  if (!manifest.metadata || typeof manifest.metadata !== 'object' || Array.isArray(manifest.metadata)) {
    throw makeValidationError('Evidence package is missing document metadata')
  }
  if (manifest.metadata.documentName !== undefined && typeof manifest.metadata.documentName !== 'string') {
    throw makeValidationError('Evidence manifest metadata.documentName must be a string')
  }
  if (manifest.metadata.fileKey !== undefined && manifest.metadata.fileKey !== null && typeof manifest.metadata.fileKey !== 'string') {
    throw makeValidationError('Evidence manifest metadata.fileKey must be a string')
  }
  if (!manifest.evidence || typeof manifest.evidence !== 'object' || !manifest.evidence.summary || typeof manifest.evidence.summary !== 'object') {
    throw makeValidationError('Evidence package is missing evidence summary data')
  }

  // Tamper check if client embedded manifestSha256 (proves transport integrity, NOT authenticity)
  if (manifest.integrity && typeof manifest.integrity.manifestSha256 === 'string') {
    const { integrity, ...manifestWithoutIntegrity } = manifest
    const computed = sha256Hex(Buffer.from(JSON.stringify(manifestWithoutIntegrity), 'utf8'))
    if (computed !== integrity.manifestSha256.trim().toLowerCase()) {
      throw makeValidationError('Evidence package integrity check failed: manifest hash mismatch (tampered payload)')
    }
  }
}

/**
 * Parses and validates an uploaded Figma plugin evidence package (.zip or .json)
 * and normalizes it into the pipeline's evidence-ledger-compatible structure.
 */
function parseAndNormalizeAlternativeEvidence({
  fileName = '',
  contentType = '',
  base64Data = '',
  manifestJson = null,
  submission = null,
  uploadedBy = null,
} = {}) {
  let manifest = null
  const screenshots = []

  if (manifestJson && typeof manifestJson === 'object') {
    manifest = manifestJson
  } else {
    if (!base64Data || typeof base64Data !== 'string') {
      throw makeValidationError('No evidence package file content provided')
    }
    const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/i, '').trim()
    const rawBuffer = Buffer.from(cleanedBase64, 'base64')
    if (rawBuffer.length === 0) {
      throw makeValidationError('Uploaded evidence package is empty')
    }
    if (rawBuffer.length > MAX_UPLOAD_BYTES) {
      throw makeValidationError('Uploaded evidence package exceeds 15 MB size limit', 413)
    }

    const isZip =
      String(fileName).toLowerCase().endsWith('.zip') ||
      String(contentType).toLowerCase().includes('zip') ||
      (rawBuffer.length >= 4 && rawBuffer.readUInt32LE(0) === 0x04034b50)

    if (isZip) {
      let zipResult
      try {
        zipResult = parseZipBuffer(rawBuffer)
      } catch (zipErr) {
        const isTooLarge = /exceeds maximum/i.test(String(zipErr?.message || ''))
        throw makeValidationError(zipErr.message, isTooLarge ? 413 : 400)
      }

      const evidenceEntry =
        zipResult.files.get('evidence.json') ||
        Array.from(zipResult.files.entries()).find(([name]) => name.toLowerCase().endsWith('/evidence.json'))?.[1]

      if (!evidenceEntry) {
        throw makeValidationError('Evidence ZIP archive is missing required evidence.json manifest')
      }

      try {
        manifest = JSON.parse(evidenceEntry.toString('utf8'))
      } catch {
        throw makeValidationError('Malformed JSON inside evidence.json')
      }

      let totalImageBytes = 0
      for (const [entryName, entryBuf] of zipResult.files.entries()) {
        if (!entryName.toLowerCase().endsWith('.png')) continue
        if (screenshots.length >= MAX_SCREENSHOTS) break
        const dims = validateAndParsePng(entryBuf, entryName)
        totalImageBytes += dims.byteLength
        if (totalImageBytes > MAX_TOTAL_IMAGES_BYTES) {
          throw makeValidationError('Cumulative screenshot size exceeds 10 MB limit', 413)
        }
        screenshots.push({
          fileName: entryName.split('/').pop(),
          mimeType: 'image/png',
          base64Data: entryBuf.toString('base64'),
          byteLength: dims.byteLength,
          width: dims.width,
          height: dims.height,
        })
      }
    } else {
      try {
        manifest = JSON.parse(rawBuffer.toString('utf8'))
      } catch {
        throw makeValidationError('Malformed JSON evidence package')
      }
    }
  }

  validateManifestIntegrity(manifest)

  // File identity compatibility check
  const pluginFileKey = manifest.metadata?.fileKey ? String(manifest.metadata.fileKey).trim().slice(0, 128) : null
  const submissionUrl = submission?.figmaUrl || submission?.figjamUrl || ''
  const urlValidation = validateFigmaUrl(submissionUrl, { optional: true })
  if (urlValidation.isValid && urlValidation.fileKey && pluginFileKey && pluginFileKey !== urlValidation.fileKey) {
    throw makeValidationError(
      `Uploaded evidence belongs to Figma file "${pluginFileKey}", which does not match submission file "${urlValidation.fileKey}".`
    )
  }

  const bindingStatus =
    urlValidation.isValid && urlValidation.fileKey && pluginFileKey
      ? 'file_key_matched'
      : 'unverified_missing_file_key'

  const summ = manifest.evidence.summary || {}
  const isEmpty = Boolean(summ.isEmptyArtifact)
  const inspectionState = isEmpty ? 'VERIFIED_EMPTY' : 'VERIFIED_CONTENT'

  const hashInputs = [
    Buffer.from(JSON.stringify(manifest), 'utf8'),
    ...screenshots.map((s) => Buffer.from(s.base64Data, 'base64')),
  ]
  const packageSha256 = sha256Hex(Buffer.concat(hashInputs))
  const uploadedAt = new Date().toISOString()

  const limitations = Array.isArray(manifest.limitations)
    ? manifest.limitations.slice(0, 15).map((l) => String(l).slice(0, 300))
    : []
  if (bindingStatus === 'unverified_missing_file_key') {
    limitations.push('Figma fileKey was unavailable in manifest or submission URL; file-to-submission binding is unverified.')
  }

  const unsupportedProperties = Array.isArray(manifest.unsupportedProperties)
    ? manifest.unsupportedProperties.slice(0, 15).map((p) => String(p).slice(0, 300))
    : []

  const fileSizeBytes =
    manifestJson && typeof manifestJson === 'object'
      ? Buffer.byteLength(JSON.stringify(manifestJson), 'utf8')
      : Buffer.from(String(base64Data).replace(/^data:[^;]+;base64,/i, '').trim(), 'base64').length

  const provenance = {
    source: 'figma_plugin_upload',
    trustLevel: 'externally_supplied',
    bindingStatus,
    submissionId: submission?._id ? String(submission._id) : null,
    studentId: submission?.studentId ? String(submission.studentId) : null,
    assignmentId: submission?.assignmentId ? String(submission.assignmentId) : null,
    submittedArtifactUrl: submissionUrl || null,
    nodeScope: urlValidation.nodeId || manifest.metadata?.nodeId || '0:1',
    pluginVersion: String(manifest.pluginVersion || '1.0.0').slice(0, 32),
    fileName: fileName ? String(fileName).trim().slice(0, 180) : 'evidence-package.json',
    fileSizeBytes,
    extractedAt: manifest.extractedAt,
    uploadedAt,
    uploadedBy: uploadedBy ? String(uploadedBy) : null,
    fileKey: pluginFileKey,
    documentName: String(manifest.metadata?.documentName || 'Untitled').slice(0, 100),
    packageSha256,
    integrityNote: 'SHA-256 verifies package transport integrity only, not Figma origin authenticity.',
    frameCount: Number(summ.totalFramesCount) || 0,
    screenshotCount: screenshots.length,
    limitations,
    unsupportedProperties,
  }

  const manifestShotMetaByName = new Map(
    (Array.isArray(manifest.evidence.screenshots) ? manifest.evidence.screenshots : [])
      .filter((s) => s && s.fileName)
      .map((s) => [String(s.fileName), s])
  )

  const screenshotDescriptors = screenshots.map((s) => {
    const meta = manifestShotMetaByName.get(s.fileName) || {}
    return {
      fileName: s.fileName,
      nodeId: String(meta.nodeId || s.fileName).slice(0, 100),
      nodeName: String(meta.nodeName || s.fileName).slice(0, 120),
      mimeType: s.mimeType,
      base64Data: s.base64Data,
      byteLength: s.byteLength,
      width: s.width,
      height: s.height,
    }
  })

  const normalized = {
    ok: true,
    inspectionState,
    evidenceSource: 'figma_plugin_upload',
    cacheHit: false,
    metadata: {
      fileKey: pluginFileKey || urlValidation.fileKey || null,
      artifactKind: manifest.metadata?.editorType === 'figjam' ? 'figjam' : 'figma_design',
      editorType: manifest.metadata?.editorType === 'figjam' ? 'figjam' : 'figma',
      documentName: String(manifest.metadata?.documentName || 'Untitled').slice(0, 100),
      lastModified: manifest.extractedAt,
      version: null,
      evidenceSource: 'figma_plugin_upload',
      trustLevel: 'externally_supplied',
      bindingStatus,
    },
    evidence: {
      summary: {
        totalNodesScanned: Number(summ.totalNodesScanned) || 0,
        nodesRetained: Number(summ.nodesRetained) || 0,
        totalFramesCount: Number(summ.totalFramesCount) || 0,
        meaningfulFramesCount: Number(summ.meaningfulFramesCount) || 0,
        autoLayoutFrameCount: Number(summ.autoLayoutFrameCount) || 0,
        totalComponentsCount: Number(summ.totalComponentsCount) || 0,
        totalInstancesCount: Number(summ.totalInstancesCount) || 0,
        totalTextNodesCount: Number(summ.totalTextNodesCount) || 0,
        nonEmptyTextCount: Number(summ.nonEmptyTextCount) || 0,
        prototypeConnectionCount: Number(summ.prototypeConnectionCount) || 0,
        truncatedPrototypeConnections: Boolean(summ.truncatedPrototypeConnections),
        uniqueColorCount: Number(summ.uniqueColorCount) || 0,
        colors: Array.isArray(summ.colors) ? summ.colors.slice(0, 30).map((c) => String(c).slice(0, 32)) : [],
        typography: Array.isArray(summ.typography) ? summ.typography.slice(0, 25) : [],
        typographySummary: summ.typographySummary && typeof summ.typographySummary === 'object' ? summ.typographySummary : null,
        layoutSummary: summ.layoutSummary && typeof summ.layoutSummary === 'object' ? summ.layoutSummary : null,
        textSamples: Array.isArray(summ.textSamples) ? summ.textSamples.slice(0, 40).map((t) => String(t).slice(0, 200)) : [],
        isEmptyArtifact: isEmpty,
        truncated: Boolean(summ.truncated),
        coverageTelemetry:
          summ.coverageTelemetry && typeof summ.coverageTelemetry === 'object'
            ? {
                ...summ.coverageTelemetry,
                renderedImagesCount:
                  Number.isFinite(Number(summ.coverageTelemetry.renderedImagesCount))
                    ? Number(summ.coverageTelemetry.renderedImagesCount)
                    : screenshotDescriptors.length,
              }
            : {
                totalNodesScanned: Number(summ.totalNodesScanned) || 0,
                nodesRetained: Number(summ.nodesRetained) || 0,
                omittedNodesCount: 0,
                truncated: Boolean(summ.truncated),
                renderedImagesCount: screenshotDescriptors.length,
                visualCoveragePartial: false,
                extractedPrototypeConnections: Array.isArray(manifest.evidence.prototypeConnections)
                  ? manifest.evidence.prototypeConnections.length
                  : 0,
                truncatedPrototypeConnections: Boolean(summ.truncatedPrototypeConnections),
              },
      },
      nodes: Array.isArray(manifest.evidence.nodes) ? manifest.evidence.nodes.slice(0, 150) : [],
      frames: Array.isArray(manifest.evidence.frames) ? manifest.evidence.frames.slice(0, 50) : [],
      components: Array.isArray(manifest.evidence.components) ? manifest.evidence.components.slice(0, 60) : [],
      prototypeConnections: Array.isArray(manifest.evidence.prototypeConnections)
        ? manifest.evidence.prototypeConnections.slice(0, 80)
        : [],
      renderedImagesCount: screenshotDescriptors.length,
    },
    renderedImages: screenshotDescriptors.slice(0, MAX_SCREENSHOTS).map((s) => ({
      fileName: s.fileName,
      nodeId: s.nodeId,
      nodeName: s.nodeName,
      mimeType: s.mimeType,
      base64Data: s.base64Data,
      width: s.width,
      height: s.height,
    })),
    inspectedAt: manifest.extractedAt,
    provenance,
  }

  // Non-duplicating screenshot metadata (renderedImages holds the single base64 copy)
  return {
    normalized,
    screenshots: screenshotDescriptors.map((s) => ({
      mimeType: s.mimeType,
      caption: `Figma Plugin Export: ${s.fileName}`,
      source: 'figma_plugin_upload',
      nodeId: s.nodeId,
    })),
    provenance,
  }
}

module.exports = {
  MAX_BSON_SUBMISSION_BYTES,
  MAX_IMAGE_HEIGHT,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_WIDTH,
  MAX_SINGLE_IMAGE_BYTES,
  MAX_TOTAL_IMAGES_BYTES,
  MAX_UPLOAD_BYTES,
  parseAndNormalizeAlternativeEvidence,
  sha256Hex,
  validateAndParsePng,
}
