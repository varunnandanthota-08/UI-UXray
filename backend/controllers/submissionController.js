const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const Submission = require('../models/Submission')
const db = require('../config/db')
const { isStudentEnrolledInAssignment, resolveStudentEnrollment } = require('./assignmentController')
const {
  fail,
  handleControllerError,
  isHttpUrl,
  isValidObjectId,
  normalizeString,
  ok,
} = require('./controllerUtils')
const { validateFigmaUrl, isCanvaUrl, CANVA_GUIDANCE_MESSAGE } = require('../services/designUrlValidator')
const { parseAndNormalizeAlternativeEvidence } = require('../services/alternativeEvidenceService')

const evidenceFields = [
  'figmaUrl',
  'figjamUrl',
  'canvaUrl',
  'prototypeUrl',
  'researchNotes',
  'persona',
  'userFlow',
  'additionalNotes',
]

function sanitizeScreenshots(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item) => item && typeof item === 'object' && (item.url || item.dataUrl))
    .slice(0, 5)
    .map((item) => ({
      url: typeof item.url === 'string' ? normalizeString(item.url).slice(0, 1000) : undefined,
      dataUrl: typeof item.dataUrl === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(item.dataUrl)
        ? item.dataUrl.slice(0, 2000000)
        : undefined,
      mimeType: typeof item.mimeType === 'string' ? normalizeString(item.mimeType).slice(0, 50) : 'image/png',
      caption: typeof item.caption === 'string' ? normalizeString(item.caption).slice(0, 200) : '',
    }))
    .filter((item) => item.url || item.dataUrl)
}

function submissionPayload(body) {
  const payload = {}
  for (const field of evidenceFields) {
    if (body[field] !== undefined) payload[field] = normalizeString(body[field])
  }
  if (Array.isArray(body.screenshots)) {
    payload.screenshots = sanitizeScreenshots(body.screenshots)
  }
  return payload
}

function validateUrls(payload) {
  if (payload.figmaUrl) {
    const figmaVal = validateFigmaUrl(payload.figmaUrl)
    if (!figmaVal.isValid) return `figmaUrl: ${figmaVal.error}`
  }
  if (payload.figjamUrl) {
    const figjamVal = validateFigmaUrl(payload.figjamUrl)
    if (!figjamVal.isValid) return `figjamUrl: ${figjamVal.error}`
  }
  if (payload.canvaUrl) {
    if (!isCanvaUrl(payload.canvaUrl) && !isHttpUrl(payload.canvaUrl)) {
      return 'canvaUrl must be a valid Canva link or URL'
    }
  }
  if (payload.prototypeUrl) {
    if (isCanvaUrl(payload.prototypeUrl)) {
      return `prototypeUrl: ${CANVA_GUIDANCE_MESSAGE}`
    }
    if (!isHttpUrl(payload.prototypeUrl)) {
      return 'prototypeUrl must be a valid HTTP or HTTPS URL'
    }
  }
  return null
}

function hasEvidence(payload) {
  return (
    evidenceFields.some((field) => Boolean(normalizeString(payload[field]))) ||
    (Array.isArray(payload.screenshots) && payload.screenshots.length > 0)
  )
}

async function getSubmissionForUser(id, req) {
  if (!isValidObjectId(id)) return { error: [400, 'Invalid submission ID'] }

  const submission = await Submission.findById(id)
  if (!submission) return { error: [404, 'Submission not found'] }

  if (req.user.role === 'student' && submission.studentId.toString() !== req.user.userId) {
    return { error: [403, 'You do not own this submission'] }
  }

  if (req.user.role === 'facilitator') {
    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return { error: [404, 'Assignment not found'] }
    if (assignment.createdBy.toString() !== req.user.userId) {
      return { error: [403, 'You do not own this assignment'] }
    }
  }

  return { submission }
}

async function createSubmission(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.status !== 'active') return fail(res, 409, 'This assignment is not accepting submissions')
    const enrollment = await resolveStudentEnrollment(req)
    if (!isStudentEnrolledInAssignment(enrollment, assignment)) {
      return fail(res, 403, 'You are not enrolled in the course or cohort for this assignment')
    }
    if (assignment.deadline <= new Date()) return fail(res, 409, 'The assignment deadline has passed')

    const payload = submissionPayload(req.body || {})
    const urlError = validateUrls(payload)
    if (urlError) return fail(res, 400, urlError)
    if (!hasEvidence(payload)) return fail(res, 400, 'At least one submission field or link is required')

    const submission = await Submission.create({
      ...payload,
      assignmentId: assignment._id,
      studentId: req.user.userId,
      status: 'submitted',
      submittedAt: new Date(),
    })
    return ok(res, 201, submission)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

function extractRefId(val) {
  if (!val) return ''
  if (typeof val === 'object' && val._id) return String(val._id)
  return String(val)
}

function getSubmissionTimestamp(sub) {
  const raw = sub?.submittedAt || sub?.createdAt || sub?.updatedAt
  const ms = raw ? new Date(raw).getTime() : 0
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Groups submissions by (studentId, assignmentId), excludes draft attempts from
 * submitted queues, and selects the latest valid submitted attempt per pair.
 * Never mutates or deletes historical/superseded records in MongoDB.
 */
function deduplicateSubmissions(submissions = [], evaluationsBySubId = new Map()) {
  const validSubs = (Array.isArray(submissions) ? submissions : []).filter(
    (sub) => String(sub?.status || '').toLowerCase() !== 'draft',
  )

  const sorted = [...validSubs].sort((a, b) => {
    const timeDiff = getSubmissionTimestamp(b) - getSubmissionTimestamp(a)
    if (timeDiff !== 0) return timeDiff
    const aApproved = evaluationsBySubId.get(extractRefId(a._id || a.id))?.status === 'approved' ? 1 : 0
    const bApproved = evaluationsBySubId.get(extractRefId(b._id || b.id))?.status === 'approved' ? 1 : 0
    return bApproved - aApproved
  })

  const seenPairs = new Set()
  const deduplicated = []
  for (const sub of sorted) {
    const stuId = extractRefId(sub.studentId)
    const asgId = extractRefId(sub.assignmentId)
    const key = `${stuId}::${asgId}`
    if (stuId && asgId) {
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
    }
    deduplicated.push(sub)
  }
  return deduplicated
}

async function fetchEvaluationsBySubmissionIds(subIds = []) {
  const map = new Map()
  if (!Array.isArray(subIds) || subIds.length === 0) return map
  if (!db.isDatabaseConnected || !db.isDatabaseConnected()) return map

  const evals = await Evaluation.find({ submissionId: { $in: subIds } })
  for (const ev of evals) {
    const plain = ev.toObject ? ev.toObject() : { ...ev }
    map.set(extractRefId(plain.submissionId), plain)
  }
  return map
}

function sanitizeEvaluationForStudent(evalDoc) {
  if (!evalDoc || evalDoc.status !== 'approved') return null
  return {
    _id: evalDoc._id,
    id: evalDoc._id,
    submissionId: evalDoc.submissionId,
    assignmentId: evalDoc.assignmentId,
    status: evalDoc.status,
    finalMarks: evalDoc.finalMarks,
    facilitatorMarks: evalDoc.facilitatorMarks,
    facilitatorComments: evalDoc.facilitatorComments,
    criteriaResults: evalDoc.criteriaResults,
    reviewedAt: evalDoc.reviewedAt,
    reviewedBy: evalDoc.reviewedBy,
  }
}

function attachEvaluationToSubmission(sub, evalDoc, { forStudent = false } = {}) {
  const plain = sub.toObject ? sub.toObject() : { ...sub }
  const isApproved = evalDoc?.status === 'approved'

  let effectiveStatus = plain.status || 'submitted'
  if (isApproved) {
    effectiveStatus = 'evaluated'
  } else if (!forStudent && evalDoc) {
    if (evalDoc.status === 'ai_review_complete' && ['submitted', 'processing'].includes(effectiveStatus)) {
      effectiveStatus = 'ai_review_complete'
    } else if (
      ['draft', 'facilitator_review'].includes(evalDoc.status) &&
      ['submitted', 'processing', 'ai_review_complete'].includes(effectiveStatus)
    ) {
      effectiveStatus = 'facilitator_review'
    }
  }

  plain.status = effectiveStatus

  if (forStudent) {
    if (isApproved) {
      const publicEval = sanitizeEvaluationForStudent(evalDoc)
      plain.evaluationId = String(evalDoc._id)
      plain.score = evalDoc.finalMarks ?? evalDoc.facilitatorMarks ?? null
      plain.evaluation = publicEval
      plain.evaluationStatus = 'FINALIZED'
    } else {
      delete plain.evaluationId
      delete plain.score
      delete plain.evaluation
    }
    return plain
  }

  // Facilitator view gets full evaluation payload when present
  if (evalDoc) {
    plain.evaluationId = String(evalDoc._id)
    plain.evaluation = evalDoc
    if (isApproved) {
      plain.score = evalDoc.finalMarks ?? evalDoc.facilitatorMarks ?? null
      plain.evaluationStatus = 'EVALUATED'
    } else if (['ai_review_complete', 'facilitator_review', 'draft'].includes(evalDoc.status)) {
      plain.evaluationStatus = 'IN_REVIEW'
    }
  }
  return plain
}

async function enrichSubmissionsWithEvaluations(submissions = [], { forStudent = false, deduplicate = false } = {}) {
  const list = Array.isArray(submissions) ? submissions : []
  if (list.length === 0) return []
  const subIds = list.map((s) => s._id || s.id).filter(Boolean)
  const evalMap = await fetchEvaluationsBySubmissionIds(subIds)
  const workingList = deduplicate ? deduplicateSubmissions(list, evalMap) : list
  return workingList.map((sub) => {
    const evalDoc = evalMap.get(extractRefId(sub._id || sub.id)) || null
    return attachEvaluationToSubmission(sub, evalDoc, { forStudent })
  })
}

async function listAssignmentSubmissions(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const submissions = await Submission.find({ assignmentId: assignment._id })
      .populate('studentId', 'name email avatar')
      .sort({ submittedAt: -1 })
    const enriched = await enrichSubmissionsWithEvaluations(submissions, {
      forStudent: false,
      deduplicate: true,
    })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function listStudentSubmissions(req, res) {
  try {
    const submissions = await Submission.find({ studentId: req.user.userId })
      .populate('assignmentId', 'title description deadline totalMarks status courseId unitId unitNumber unitTitle')
      .sort({ submittedAt: -1 })
    const enriched = await enrichSubmissionsWithEvaluations(submissions, {
      forStudent: true,
      deduplicate: true,
    })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getStudentAssignmentSubmission(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const candidates = await Submission.find({
      assignmentId: req.params.assignmentId,
      studentId: req.user.userId,
      status: { $ne: 'draft' },
    }).sort({ submittedAt: -1, createdAt: -1 })
    const submission = candidates[0] || null
    if (!submission) return fail(res, 404, 'Submission not found')
    const [enriched] = await enrichSubmissionsWithEvaluations([submission], { forStudent: true })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getSubmission(req, res) {
  try {
    const result = await getSubmissionForUser(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const [enriched] = await enrichSubmissionsWithEvaluations([result.submission], {
      forStudent: req.user.role === 'student',
    })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateSubmission(req, res) {
  try {
    const result = await getSubmissionForUser(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const submission = result.submission

    if (submission.status === 'evaluated') return fail(res, 409, 'Evaluated submissions cannot be changed')

    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.deadline <= new Date()) return fail(res, 409, 'The assignment deadline has passed')

    const payload = submissionPayload(req.body || {})
    const urlError = validateUrls(payload)
    if (urlError) return fail(res, 400, urlError)

    const merged = { ...submission.toObject(), ...payload }
    if (!hasEvidence(merged)) return fail(res, 400, 'At least one submission field or link is required')

    Object.assign(submission, payload)
    submission.status = 'submitted'
    submission.submittedAt = submission.submittedAt || new Date()
    await submission.save()
    return ok(res, 200, submission)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function uploadAlternativeEvidence(req, res) {
  try {
    if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid submission ID')
    const submission = await Submission.findById(req.params.id)
    if (!submission) return fail(res, 404, 'Submission not found')

    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const existingEval = await Evaluation.findOne({ submissionId: submission._id }).lean()
    if (existingEval && existingEval.status === 'approved') {
      return fail(res, 409, 'Submission evaluation is already finalized and cannot be modified')
    }

    const { fileName, contentType, base64Data, manifestJson } = req.body || {}
    const parsed = parseAndNormalizeAlternativeEvidence({
      fileName,
      contentType,
      base64Data,
      manifestJson,
      submission,
      uploadedBy: req.user.userId,
    })

    submission.alternativeEvidence = parsed.normalized
    const existingStudentShots = Array.isArray(submission.screenshots)
      ? submission.screenshots.filter((s) => !String(s?.caption || '').startsWith('Figma Plugin Export:'))
      : []
    submission.screenshots = [...existingStudentShots, ...parsed.screenshots].slice(0, 6)
    await submission.save()

    return ok(res, 200, {
      submissionId: String(submission._id),
      alternativeEvidence: submission.alternativeEvidence,
      provenance: parsed.provenance,
      screenshotsCount: parsed.screenshots.length,
    })
  } catch (error) {
    if (error.statusCode === 400) return fail(res, 400, error.message)
    return handleControllerError(res, error)
  }
}

module.exports = {
  attachEvaluationToSubmission,
  createSubmission,
  deduplicateSubmissions,
  enrichSubmissionsWithEvaluations,
  fetchEvaluationsBySubmissionIds,
  getStudentAssignmentSubmission,
  getSubmission,
  listAssignmentSubmissions,
  listStudentSubmissions,
  sanitizeEvaluationForStudent,
  updateSubmission,
  uploadAlternativeEvidence,
}
