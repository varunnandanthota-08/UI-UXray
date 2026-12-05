const crypto = require('crypto')
const { parseZipBuffer } = require('./zipReader')
const { validateFigmaUrl } = require('./designUrlValidator')

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024
const MAX_SCREENSHOTS = 4
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex')
}

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)
}

function makeValidationError(message) {
  const err = new Error(message)
  err.statusCode = 400
  return err
}

function validateManifestIntegrity(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw makeValidationError('Evidence package is missing a valid JSON manifest')
  }
  if (manifest.source !== 'figma-evidence-plugin') {
    throw makeValidationError('Unsupported evidence package source (expected figma-evidence-plugin)')
  }
  if (!manifest.extractedAt || !Number.isFinite(Date.parse(manifest.extractedAt))) {
    throw makeValidationError('Evidence package is missing a valid extractedAt timestamp')
  }
  if (!manifest.metadata || typeof manifest.metadata !== 'object') {
    throw makeValidationError('Evidence package is missing document metadata')
  }
  if (!manifest.evidence || typeof manifest.evidence !== 'object' || !manifest.evidence.summary) {
    throw makeValidationError('Evidence package is missing evidence summary data')
  }

  // Tamper check if client embedded manifestSha256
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
      throw makeValidationError('Uploaded evidence package exceeds 15 MB size limit')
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
        throw makeValidationError(zipErr.message)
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

      for (const [entryName, entryBuf] of zipResult.files.entries()) {
        if (!entryName.toLowerCase().endsWith('.png')) continue
        if (screenshots.length >= MAX_SCREENSHOTS) break
        if (!isPngBuffer(entryBuf)) {
          throw makeValidationError(`Invalid PNG image file in archive: ${entryName}`)
        }
        screenshots.push({
          fileName: entryName.split('/').pop(),
          mimeType: 'image/png',
          base64Data: entryBuf.toString('base64'),
          byteLength: entryBuf.length,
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

  // File identity compatibility check when both submission URL and plugin package provide fileKey
  const pluginFileKey = manifest.metadata?.fileKey ? String(manifest.metadata.fileKey).trim() : null
  const submissionUrl = submission?.figmaUrl || submission?.figjamUrl || ''
  const urlValidation = validateFigmaUrl(submissionUrl, { optional: true })
  if (urlValidation.isValid && urlValidation.fileKey && pluginFileKey && pluginFileKey !== urlValidation.fileKey) {
    throw makeValidationError(
      `Uploaded evidence belongs to Figma file "${pluginFileKey}", which does not match submission file "${urlValidation.fileKey}".`
    )
  }

  const summ = manifest.evidence.summary || {}
  const isEmpty = Boolean(summ.isEmptyArtifact)
  const inspectionState = isEmpty ? 'VERIFIED_EMPTY' : 'VERIFIED_CONTENT'

  const hashInputs = [
    Buffer.from(JSON.stringify(manifest), 'utf8'),
    ...screenshots.map((s) => Buffer.from(s.base64Data, 'base64')),
  ]
  const packageSha256 = sha256Hex(Buffer.concat(hashInputs))
  const uploadedAt = new Date().toISOString()

  const limitations = Array.isArray(manifest.limitations) ? [...manifest.limitations] : []
  const unsupportedProperties = Array.isArray(manifest.unsupportedProperties)
    ? [...manifest.unsupportedProperties]
    : []

  const fileSizeBytes =
    manifestJson && typeof manifestJson === 'object'
      ? Buffer.byteLength(JSON.stringify(manifestJson), 'utf8')
      : Buffer.from(String(base64Data).replace(/^data:[^;]+;base64,/i, '').trim(), 'base64').length

  const provenance = {
    source: 'figma_plugin_upload',
    trustLevel: 'externally_supplied',
    pluginVersion: manifest.pluginVersion || '1.0.0',
    fileName: fileName ? String(fileName).trim() : 'evidence-package.json',
    fileSizeBytes,
    extractedAt: manifest.extractedAt,
    uploadedAt,
    uploadedBy: uploadedBy ? String(uploadedBy) : null,
    fileKey: pluginFileKey,
    documentName: manifest.metadata?.documentName || 'Untitled',
    packageSha256,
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
      nodeId: meta.nodeId || s.fileName,
      nodeName: meta.nodeName || s.fileName,
      mimeType: s.mimeType,
      base64Data: s.base64Data,
      byteLength: s.byteLength,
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
      editorType: manifest.metadata?.editorType || 'figma',
      documentName: String(manifest.metadata?.documentName || 'Untitled').slice(0, 100),
      lastModified: manifest.extractedAt,
      version: null,
      evidenceSource: 'figma_plugin_upload',
      trustLevel: 'externally_supplied',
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
        uniqueColorCount: Number(summ.uniqueColorCount) || 0,
        colors: Array.isArray(summ.colors) ? summ.colors.slice(0, 30) : [],
        typography: Array.isArray(summ.typography) ? summ.typography.slice(0, 25) : [],
        textSamples: Array.isArray(summ.textSamples) ? summ.textSamples.slice(0, 40) : [],
        isEmptyArtifact: isEmpty,
        truncated: Boolean(summ.truncated),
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
    })),
    inspectedAt: manifest.extractedAt,
    provenance,
  }

  return {
    normalized,
    screenshots: screenshots.map((s) => ({
      mimeType: s.mimeType,
      caption: `Figma Plugin Export: ${s.fileName}`,
      dataUrl: `data:${s.mimeType};base64,${s.base64Data}`,
    })),
    provenance,
  }
}

module.exports = {
  MAX_UPLOAD_BYTES,
  parseAndNormalizeAlternativeEvidence,
  sha256Hex,
}
