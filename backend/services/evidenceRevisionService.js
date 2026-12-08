const crypto = require('crypto')

function hashString(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex')
}

/**
 * Computes a deterministic evidence revision fingerprint representing the artifact links,
 * written deliverables, screenshots, and uploaded plugin evidence on a submission.
 */
function computeEvidenceRevision(submission = {}) {
  const screenshots = Array.isArray(submission.screenshots)
    ? submission.screenshots.map((s) => ({
        url: s?.url || null,
        caption: s?.caption || null,
        mimeType: s?.mimeType || null,
        source: s?.source || null,
        dataSha256: s?.dataUrl ? hashString(s.dataUrl) : null,
      }))
    : []

  const alt = submission.alternativeEvidence
  const altFingerprint = alt && alt.ok
    ? {
        packageSha256: alt.provenance?.packageSha256 || null,
        fileKey: alt.metadata?.fileKey || alt.provenance?.fileKey || null,
        renderedCount: Array.isArray(alt.renderedImages) ? alt.renderedImages.length : 0,
      }
    : null

  const canonical = {
    figmaUrl: String(submission.figmaUrl || '').trim(),
    figjamUrl: String(submission.figjamUrl || '').trim(),
    canvaUrl: String(submission.canvaUrl || '').trim(),
    prototypeUrl: String(submission.prototypeUrl || '').trim(),
    researchNotes: String(submission.researchNotes || '').trim(),
    persona: String(submission.persona || '').trim(),
    userFlow: String(submission.userFlow || '').trim(),
    additionalNotes: String(submission.additionalNotes || '').trim(),
    screenshots,
    altFingerprint,
  }

  return `rev-${hashString(JSON.stringify(canonical))}`
}

module.exports = {
  computeEvidenceRevision,
}
