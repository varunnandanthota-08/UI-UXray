/**
 * Human Annotation Validation, Inter-Reviewer Agreement & Safe Submission Sanitization (Phase 3E)
 */

const { normalizeScoringPrecision } = require('./rubricScorer')
const { computeEvidenceRevision } = require('./evidenceRevisionService')

const VALID_RELEVANCE = new Set(['RELEVANT', 'PARTIALLY_RELEVANT', 'UNRELATED', 'UNABLE_TO_DETERMINE'])
const VALID_COMPLETION = new Set(['COMPLETED', 'PARTIALLY_COMPLETED', 'NOT_STARTED', 'UNABLE_TO_ASSESS'])

function validateHumanAnnotation(annotation, authoritativeRubric = {}) {
  const errors = []
  if (!annotation || typeof annotation !== 'object') {
    return { valid: false, errors: ['Annotation must be an object.'] }
  }
  if (!annotation.reviewerId || typeof annotation.reviewerId !== 'string') {
    errors.push('reviewerId is required.')
  }
  if (annotation.blindToAiOutput !== true) {
    errors.push('blindToAiOutput must be explicitly true to ensure independent grading.')
  }
  if (annotation.relevanceStatus && !VALID_RELEVANCE.has(annotation.relevanceStatus)) {
    errors.push(`Invalid relevanceStatus: ${annotation.relevanceStatus}`)
  }
  if (annotation.completionStatus && !VALID_COMPLETION.has(annotation.completionStatus)) {
    errors.push(`Invalid completionStatus: ${annotation.completionStatus}`)
  }

  const precision = normalizeScoringPrecision(authoritativeRubric.scoringPrecision)
  const rubricCriteria = Array.isArray(authoritativeRubric.criteria) ? authoritativeRubric.criteria : []
  const assessments = Array.isArray(annotation.criterionAssessments) ? annotation.criterionAssessments : []

  let assessableSum = 0
  let hasUnassessable = false

  for (const item of assessments) {
    const auth = rubricCriteria.find(
      (c) =>
        (item.criterionId && (String(c._id || '') === String(item.criterionId) || String(c.criterionId || '') === String(item.criterionId))) ||
        String(c.name || '').trim().toLowerCase() === String(item.criterionName || '').trim().toLowerCase()
    )
    const maxMarks = Number(auth?.maxMarks ?? item.maxMarks)

    if (item.assessable === false || item.awardedMarks === null) {
      hasUnassessable = true
      if (item.awardedMarks !== null && item.awardedMarks !== undefined) {
        errors.push(`Unassessable criterion "${item.criterionName}" must have awardedMarks: null (not ${item.awardedMarks}).`)
      }
      continue
    }

    const val = Number(item.awardedMarks)
    if (!Number.isFinite(val) || val < 0) {
      errors.push(`Criterion "${item.criterionName}" marks must be >= 0 or null.`)
      continue
    }
    if (Number.isFinite(maxMarks) && maxMarks > 0 && val > maxMarks) {
      errors.push(`Criterion "${item.criterionName}" marks (${val}) exceed maxMarks (${maxMarks}).`)
    }
    if (precision === 'integer' && !Number.isInteger(val)) {
      errors.push(`Criterion "${item.criterionName}" requires integer marks under rubric policy.`)
    } else if (precision === 'half' && Math.abs(val * 2 - Math.round(val * 2)) > 1e-6) {
      errors.push(`Criterion "${item.criterionName}" requires 0.5-step marks under rubric policy.`)
    }
    assessableSum += val
  }

  if (hasUnassessable && annotation.totalMarks !== null && annotation.totalMarks !== undefined) {
    errors.push('totalMarks must be null when one or more criteria are unassessable.')
  } else if (!hasUnassessable && assessments.length > 0 && annotation.totalMarks !== null && annotation.totalMarks !== undefined) {
    const roundedSum = Math.round(assessableSum * 100) / 100
    if (Math.abs(Number(annotation.totalMarks) - roundedSum) > 0.01) {
      errors.push(`totalMarks (${annotation.totalMarks}) does not equal sum of criterion marks (${roundedSum}).`)
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  }
}

function computeInterReviewerAgreement(reviewer1, reviewer2) {
  if (!reviewer1 || !reviewer2) {
    return { available: false, status: 'NOT_MEASURED', reason: 'Requires two independent reviewer annotations.' }
  }
  const r1Total = reviewer1.totalMarks
  const r2Total = reviewer2.totalMarks
  const bothNumeric = typeof r1Total === 'number' && typeof r2Total === 'number'
  const totalDiff = bothNumeric ? Math.round(Math.abs(r1Total - r2Total) * 100) / 100 : null
  const relevanceAgree = reviewer1.relevanceStatus === reviewer2.relevanceStatus
  const completionAgree = reviewer1.completionStatus === reviewer2.completionStatus

  return {
    available: true,
    reviewer1Id: reviewer1.reviewerId || 'reviewer-1',
    reviewer2Id: reviewer2.reviewerId || 'reviewer-2',
    totalMarkDifference: totalDiff,
    relevanceAgree,
    completionAgree,
    requiresAdjudication: !relevanceAgree || !completionAgree || (totalDiff !== null && totalDiff > 1) || (r1Total === null) !== (r2Total === null),
  }
}

/**
 * Pure sanitization helper: strips PII (student name, email, credentials) and hides all AI marks/feedback.
 * Never mutates DB records or fetches Figma REST.
 */
function sanitizeSubmissionForBenchmark({ submission = {}, assignment = {}, rubric = {}, inspectionResult = null, sampleId = null } = {}) {
  const sanitizedSub = {
    _id: sampleId ? `sub-${sampleId}` : 'sub-sanitized',
    assignmentId: assignment?._id ? String(assignment._id) : 'asg-sanitized',
    figmaUrl: submission.figmaUrl || '',
    figjamUrl: submission.figjamUrl || '',
    prototypeUrl: submission.prototypeUrl || '',
    researchNotes: submission.researchNotes || '',
    persona: submission.persona || '',
    userFlow: submission.userFlow || '',
    screenshots: Array.isArray(submission.screenshots)
      ? submission.screenshots.map((s, idx) => ({
          caption: s?.caption || `Screenshot ${idx + 1}`,
          mimeType: s?.mimeType || 'image/png',
          source: s?.source || 'student_upload',
        }))
      : [],
  }

  return {
    id: sampleId || 'sanitized-sample',
    labelled: false,
    groundTruthMarks: null,
    originalEvidenceRevision: submission.evidenceRevision || computeEvidenceRevision(submission),
    submission: sanitizedSub,
    assignment: {
      title: assignment.title || '',
      unitId: assignment.unitId || null,
      description: assignment.description || '',
      requiredScreens: Array.isArray(assignment.requiredScreens) ? assignment.requiredScreens : [],
    },
    rubric: {
      scoringPrecision: rubric.scoringPrecision || 'integer',
      criteria: Array.isArray(rubric.criteria)
        ? rubric.criteria.map((c) => ({
            criterionId: c._id ? String(c._id) : c.criterionId || null,
            name: c.name,
            description: c.description || '',
            maxMarks: c.maxMarks,
            weightage: c.weightage || 0,
            checks: Array.isArray(c.checks) ? c.checks : [],
          }))
        : [],
    },
    figmaInspection: inspectionResult
      ? {
          ok: Boolean(inspectionResult.ok),
          inspectionState: inspectionResult.inspectionState || null,
          evidenceSource: inspectionResult.evidenceSource || null,
          metadata: inspectionResult.metadata || {},
          evidence: inspectionResult.evidence || {},
          renderedImagesCount: Array.isArray(inspectionResult.renderedImages) ? inspectionResult.renderedImages.length : 0,
        }
      : null,
  }
}

module.exports = {
  computeInterReviewerAgreement,
  sanitizeSubmissionForBenchmark,
  validateHumanAnnotation,
}
