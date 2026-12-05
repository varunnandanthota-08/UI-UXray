const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const { prepareReevaluationAdvisory } = require('../services/evaluationPreparer')
const { validateFigmaUrl } = require('../services/designUrlValidator')
const figmaInspector = require('../services/figmaInspector')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const {
  fail,
  handleControllerError,
  isValidObjectId,
  normalizeString,
  ok,
} = require('./controllerUtils')

const inFlightReevalAi = new Map()

function mapStatusToUi(status) {
  switch (status) {
    case 'pending':
      return 'REQUESTED'
    case 'under_review':
      return 'UNDER_REVIEW'
    case 'approved':
      return 'RESOLVED'
    case 'rejected':
      return 'REJECTED'
    default:
      return status ? status.toUpperCase() : 'REQUESTED'
  }
}

function formatRequestTimestamp(value) {
  if (!value) return null
  const dt = new Date(value)
  if (Number.isNaN(dt.getTime())) return null
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function buildReevaluationSummary(reqDoc) {
  if (!reqDoc) return null
  const reqObj = reqDoc.toObject ? reqDoc.toObject() : { ...reqDoc }
  const uiStatus = mapStatusToUi(reqObj.status)
  return {
    id: reqObj._id,
    isRequested: ['pending', 'under_review'].includes(reqObj.status),
    status: reqObj.status === 'approved' ? 'COMPLETED' : uiStatus,
    rawStatus: reqObj.status,
    reason: reqObj.reason || '',
    requestedAt: formatRequestTimestamp(reqObj.createdAt) || 'Timestamp unavailable',
    requestedAtIso: reqObj.createdAt ? new Date(reqObj.createdAt).toISOString() : null,
    reviewedAt: formatRequestTimestamp(reqObj.reviewedAt),
    resolutionNotes: reqObj.facilitatorResponse || '',
    facilitatorNotes: reqObj.facilitatorResponse || '',
    declineReason: reqObj.status === 'rejected' ? reqObj.facilitatorResponse || '' : '',
    aiStatus: reqObj.aiStatus || 'not_started',
    aiError: reqObj.aiError || null,
    aiProcessedAt: reqObj.aiProcessedAt ? new Date(reqObj.aiProcessedAt).toISOString() : null,
    aiAdvisory: reqObj.aiAdvisory || null,
  }
}

function formatReevaluationResponse(request, evaluation = null, assignment = null) {
  const reqObj = request.toObject ? request.toObject() : { ...request }
  const uiStatus = mapStatusToUi(reqObj.status)
  const score = evaluation?.finalMarks ?? reqObj.evaluationId?.finalMarks ?? 0
  const maxScore = reqObj.assignmentId?.totalMarks || assignment?.totalMarks || reqObj.evaluationId?.assignmentId?.totalMarks || 20
  const summary = buildReevaluationSummary(reqObj)

  return {
    ...reqObj,
    id: reqObj._id,
    _id: reqObj._id,
    status: uiStatus,
    rawStatus: reqObj.status,
    studentName: reqObj.studentId?.name || 'Student',
    studentEmail: reqObj.studentId?.email || '',
    studentAvatar: reqObj.studentId?.name
      ? reqObj.studentId.name.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase()
      : 'ST',
    assignmentTitle: reqObj.assignmentId?.title || assignment?.title || 'Studio Assignment',
    score,
    maxScore,
    facilitatorNotes: reqObj.facilitatorResponse || '',
    declineReason: reqObj.status === 'rejected' ? reqObj.facilitatorResponse || '' : '',
    resolutionNotes: reqObj.facilitatorResponse || '',
    reEvaluation: summary,
  }
}

async function findReevaluationRequestByIdentifier(id) {
  if (!isValidObjectId(id)) return null
  let request = await ReevaluationRequest.findById(id)
    .populate('studentId', 'name email')
    .populate('assignmentId', 'title totalMarks createdBy')
    .populate('evaluationId')
    .populate('submissionId')

  if (!request) {
    request = await ReevaluationRequest.findOne({
      $or: [{ evaluationId: id }, { submissionId: id }],
    })
      .sort({ createdAt: -1 })
      .populate('studentId', 'name email')
      .populate('assignmentId', 'title totalMarks createdBy')
      .populate('evaluationId')
      .populate('submissionId')
  }

  return request
}

async function formatEvaluationPayload(evaluationId) {
  const evaluation = await Evaluation.findById(evaluationId)
    .populate('assignmentId', 'title totalMarks createdBy')
    .populate('studentId', 'name email')
    .populate('reviewedBy', 'name email')
    .populate('versions.reviewedBy', 'name email')

  if (!evaluation) return null

  const activeReEval = await ReevaluationRequest.findOne({ evaluationId: evaluation._id }).sort({ createdAt: -1 })
  const evalObj = evaluation.toObject ? evaluation.toObject() : { ...evaluation }

  evalObj.id = evalObj._id
  evalObj.score = evalObj.finalMarks ?? evalObj.facilitatorMarks ?? 0
  evalObj.maxScore = evalObj.assignmentId?.totalMarks || 20

  if (activeReEval) {
    evalObj.reEvaluation = buildReevaluationSummary(activeReEval)
  }

  return evalObj
}

async function createReevaluationRequest(req, res) {
  try {
    if (req.user.role !== 'student') {
      return fail(res, 403, 'Only students can request re-evaluation')
    }

    const { evaluationId, reason, additionalEvidence } = req.body || {}
    if (!evaluationId) {
      return fail(res, 400, 'evaluationId is required')
    }
    if (!isValidObjectId(evaluationId)) {
      return fail(res, 400, 'Invalid evaluation ID')
    }

    const cleanReason = normalizeString(reason)
    if (!cleanReason) {
      return fail(res, 400, 'Reason is required')
    }

    let evaluation = await Evaluation.findById(evaluationId)
    if (!evaluation) {
      evaluation = await Evaluation.findOne({ submissionId: evaluationId })
    }
    if (!evaluation) {
      return fail(res, 404, 'Evaluation not found')
    }

    const submission = await Submission.findById(evaluation.submissionId)
    if (!submission) {
      return fail(res, 404, 'Submission not found')
    }

    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) {
      return fail(res, 404, 'Assignment not found')
    }

    if (submission.studentId.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this submission')
    }

    if (evaluation.status !== 'approved') {
      return fail(res, 400, 'Re-evaluation can only be requested for approved evaluations')
    }

    const activeRequest = await ReevaluationRequest.findOne({
      evaluationId: evaluation._id,
      status: { $in: ['pending', 'under_review'] },
    })
    if (activeRequest) {
      return fail(res, 409, 'An active re-evaluation request already exists for this evaluation')
    }

    const request = await ReevaluationRequest.create({
      submissionId: submission._id,
      evaluationId: evaluation._id,
      studentId: req.user.userId,
      assignmentId: assignment._id,
      reason: cleanReason,
      additionalEvidence: normalizeString(additionalEvidence),
      status: 'pending',
    })

    return ok(res, 201, formatReevaluationResponse(request, evaluation, assignment))
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getReevaluationRequest(req, res) {
  try {
    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid ID')
    }

    const request = await findReevaluationRequestByIdentifier(id)
    if (!request) {
      return fail(res, 404, 'Re-evaluation request not found')
    }

    const studentOwner = request.studentId?._id ? request.studentId._id.toString() : request.studentId?.toString()
    if (req.user.role === 'student' && studentOwner !== req.user.userId) {
      return fail(res, 403, 'You do not own this re-evaluation request')
    }

    if (req.user.role === 'facilitator') {
      const assignmentOwner = request.assignmentId?.createdBy?._id
        ? request.assignmentId.createdBy._id.toString()
        : request.assignmentId?.createdBy?.toString()
      if (assignmentOwner && assignmentOwner !== req.user.userId) {
        return fail(res, 403, 'You do not own this assignment')
      }
    }

    return ok(res, 200, formatReevaluationResponse(request))
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function listReevaluationRequests(req, res) {
  try {
    if (req.user.role !== 'facilitator') {
      return fail(res, 403, 'Only facilitators can list re-evaluation requests')
    }

    const assignments = await Assignment.find({ createdBy: req.user.userId }).select('_id title totalMarks')
    const assignmentIds = assignments.map((a) => a._id)

    const requests = await ReevaluationRequest.find({ assignmentId: { $in: assignmentIds } })
      .populate('studentId', 'name email')
      .populate('assignmentId', 'title totalMarks')
      .populate('evaluationId')
      .populate('submissionId')
      .sort({ createdAt: -1 })

    return ok(
      res,
      200,
      requests.map((r) => formatReevaluationResponse(r)),
    )
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function approveReevaluationRequest(req, res) {
  try {
    if (req.user.role !== 'facilitator') {
      return fail(res, 403, 'Only facilitators can approve re-evaluations')
    }

    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid ID')
    }

    const request = await findReevaluationRequestByIdentifier(id)
    if (!request) {
      return fail(res, 404, 'Re-evaluation request not found')
    }

    const assignment = await Assignment.findById(request.assignmentId?._id || request.assignmentId)
    if (!assignment || assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (request.status !== 'pending') {
      return fail(res, 409, 'Only pending requests can be approved for review')
    }

    request.status = 'under_review'
    request.facilitatorResponse = normalizeString(req.body.facilitatorNotes || 'Under mentor review')
    request.reviewedBy = req.user.userId
    request.reviewedAt = new Date()
    await request.save()

    const formattedEval = await formatEvaluationPayload(request.evaluationId._id || request.evaluationId)
    return ok(res, 200, formattedEval)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function rejectReevaluationRequest(req, res) {
  try {
    if (req.user.role !== 'facilitator') {
      return fail(res, 403, 'Only facilitators can reject re-evaluations')
    }

    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid ID')
    }

    const request = await findReevaluationRequestByIdentifier(id)
    if (!request) {
      return fail(res, 404, 'Re-evaluation request not found')
    }

    const assignment = await Assignment.findById(request.assignmentId?._id || request.assignmentId)
    if (!assignment || assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (!['pending', 'under_review'].includes(request.status)) {
      return fail(res, 409, 'This re-evaluation request has already been resolved')
    }

    const declineReason = normalizeString(req.body.declineReason)
    if (!declineReason) {
      return fail(res, 400, 'Decline reason is required')
    }

    request.status = 'rejected'
    request.facilitatorResponse = declineReason
    request.reviewedBy = req.user.userId
    request.reviewedAt = new Date()
    await request.save()

    const formattedEval = await formatEvaluationPayload(request.evaluationId._id || request.evaluationId)
    return ok(res, 200, formattedEval)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function finalizeReevaluationRequest(req, res) {
  try {
    if (req.user.role !== 'facilitator') {
      return fail(res, 403, 'Only facilitators can finalize re-evaluations')
    }

    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid ID')
    }

    const request = await findReevaluationRequestByIdentifier(id)
    if (!request) {
      return fail(res, 404, 'Re-evaluation request not found')
    }

    const assignment = await Assignment.findById(request.assignmentId?._id || request.assignmentId)
    if (!assignment || assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (!['pending', 'under_review'].includes(request.status)) {
      return fail(res, 409, 'This re-evaluation request has already been resolved')
    }

    const evaluation = await Evaluation.findById(request.evaluationId._id || request.evaluationId)
    if (!evaluation) {
      return fail(res, 404, 'Evaluation not found')
    }

    const body = req.body || {}
    const resolutionNotes = normalizeString(body.reEvaluationResolutionNotes)
    if (!resolutionNotes) {
      return fail(res, 400, 'Resolution notes are required')
    }

    // Preserve the original evaluation as immutable historical Version 1 (cloned snapshot)
    const versionNumber = (evaluation.versions?.length || 0) + 1
    evaluation.versions.push({
      versionNumber,
      finalMarks: evaluation.finalMarks,
      criteriaResults: (evaluation.criteriaResults || []).map((c) => (c.toObject ? c.toObject() : { ...c })),
      facilitatorComments: evaluation.facilitatorComments,
      reviewedBy: evaluation.reviewedBy,
      reviewedAt: evaluation.reviewedAt || evaluation.updatedAt,
      resolutionNotes: evaluation.facilitatorComments,
    })

    // Validate & apply revised criterion scores if provided
    const revisedScores = body.revisedScores
    const revisedCriterionFeedback = body.revisedCriterionFeedback
    if (revisedScores && typeof revisedScores === 'object') {
      let rubricCriteria = null

      for (const cr of evaluation.criteriaResults) {
        const key = cr.criterionId ? cr.criterionId.toString() : cr.criterionName
        const rawScore = revisedScores[key] !== undefined ? revisedScores[key] : revisedScores[cr.criterionName]
        if (rawScore !== undefined && rawScore !== '') {
          const parsedScore = Number(rawScore)
          let resolvedMax = cr.maxMarks
          if (!Number.isFinite(Number(resolvedMax)) || Number(resolvedMax) <= 0) {
            if (rubricCriteria === null) {
              const rubric = await Rubric.findOne({ assignmentId: assignment._id }).lean()
              rubricCriteria = Array.isArray(rubric?.criteria) ? rubric.criteria : []
            }
            const matchedRubricCrit = rubricCriteria.find(
              (rc) =>
                (cr.criterionId && rc._id && String(rc._id) === String(cr.criterionId)) ||
                String(rc.name || '').trim().toLowerCase() === String(cr.criterionName || '').trim().toLowerCase()
            )
            resolvedMax = matchedRubricCrit?.maxMarks
          }
          const critMax = Number(resolvedMax)
          if (!Number.isFinite(critMax) || critMax <= 0) {
            return fail(res, 400, `Missing valid maxMarks for criterion "${cr.criterionName}"`)
          }
          if (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > critMax) {
            return fail(res, 400, `Revised score for "${cr.criterionName}" must be between 0 and ${critMax}`)
          }
          cr.awardedMarks = parsedScore
        }
        if (revisedCriterionFeedback?.[key] !== undefined) {
          cr.facilitatorComment = normalizeString(revisedCriterionFeedback[key])
        } else if (revisedCriterionFeedback?.[cr.criterionName] !== undefined) {
          cr.facilitatorComment = normalizeString(revisedCriterionFeedback[cr.criterionName])
        }
      }
    }

    const revisedTotalScore = body.revisedTotalScore !== undefined ? Number(body.revisedTotalScore) : evaluation.finalMarks
    if (!Number.isFinite(revisedTotalScore) || revisedTotalScore < 0 || revisedTotalScore > assignment.totalMarks) {
      return fail(res, 400, 'Revised total score must be a valid number between 0 and assignment total marks')
    }

    evaluation.finalMarks = revisedTotalScore
    evaluation.facilitatorMarks = revisedTotalScore

    const commentsParts = [
      `Resolution: ${resolutionNotes}`,
      body.revisedGeneralFeedback ? normalizeString(body.revisedGeneralFeedback) : '',
      body.revisedStrengths ? `Strengths: ${normalizeString(body.revisedStrengths)}` : '',
      body.revisedGrowthAreas ? `Growth Areas: ${normalizeString(body.revisedGrowthAreas)}` : '',
    ].filter(Boolean)

    if (commentsParts.length > 0) {
      evaluation.facilitatorComments = commentsParts.join('\n\n')
    }

    evaluation.status = 'approved'
    evaluation.reviewedBy = req.user.userId
    evaluation.reviewedAt = new Date()
    await evaluation.save()

    request.status = 'approved'
    request.facilitatorResponse = resolutionNotes
    request.reviewedBy = req.user.userId
    request.reviewedAt = new Date()
    await request.save()

    const formattedEval = await formatEvaluationPayload(evaluation._id)
    return ok(res, 200, formattedEval)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function resolveReevaluationInspection({
  submission,
  assignmentId,
  forceRefresh = false,
  preferUploadedEvidence = false,
}) {
  const designUrl = submission?.figmaUrl || submission?.figjamUrl || ''
  const figmaValidation = validateFigmaUrl(designUrl, { optional: true })
  const hasUploadedPluginEvidence = Boolean(submission?.alternativeEvidence && submission.alternativeEvidence.ok)
  const cooldownState = await figmaEvidenceCache.getActiveCooldown()

  let inspectionResult = null
  let inspectionSource = 'none'

  if (
    hasUploadedPluginEvidence &&
    (preferUploadedEvidence || cooldownState.active || !process.env.FIGMA_ACCESS_TOKEN || !figmaValidation.isValid)
  ) {
    inspectionResult = submission.alternativeEvidence
    inspectionSource = 'figma_plugin_upload'
  } else if (figmaValidation.isValid && figmaValidation.fileKey) {
    inspectionResult = await figmaInspector.inspectFigmaDesign(designUrl, {
      includeImages: true,
      studentId: submission.studentId,
      submissionId: submission._id,
      assignmentId,
      submissionSubmittedAt: submission.submittedAt,
      forceRefresh: Boolean(forceRefresh),
    })
    inspectionSource = inspectionResult?.cacheHit ? 'figma_rest_cache' : 'figma_rest_api'
    if (!inspectionResult?.ok && hasUploadedPluginEvidence) {
      inspectionResult = submission.alternativeEvidence
      inspectionSource = 'figma_plugin_upload'
    }
  } else if (hasUploadedPluginEvidence) {
    inspectionResult = submission.alternativeEvidence
    inspectionSource = 'figma_plugin_upload'
  }

  return {
    inspectionResult,
    evidenceProvenance: {
      evidenceSource: inspectionResult?.evidenceSource || inspectionSource,
      inspectionSource,
      cacheHit: Boolean(inspectionResult?.cacheHit),
    },
  }
}

async function executeAiReevaluationForRequest(requestDoc, options = {}) {
  const reqId = String(requestDoc._id)
  if (inFlightReevalAi.has(reqId)) {
    return inFlightReevalAi.get(reqId)
  }

  const runPromise = (async () => {
    try {
      requestDoc.aiStatus = 'processing'
      requestDoc.aiError = null
      await requestDoc.save()

      const evaluationId = requestDoc.evaluationId?._id || requestDoc.evaluationId
      const submissionId = requestDoc.submissionId?._id || requestDoc.submissionId
      const assignmentId = requestDoc.assignmentId?._id || requestDoc.assignmentId

      const [evaluation, submission, assignment, rubric] = await Promise.all([
        Evaluation.findById(evaluationId),
        Submission.findById(submissionId),
        Assignment.findById(assignmentId),
        Rubric.findOne({ assignmentId }),
      ])

      if (!evaluation || !submission || !assignment) {
        const msg = 'Required evaluation, submission, or assignment record not found for AI re-evaluation.'
        requestDoc.aiStatus = 'failed'
        requestDoc.aiError = msg
        requestDoc.aiProcessedAt = new Date()
        await requestDoc.save()
        return { ok: false, statusCode: 404, error: msg, request: requestDoc }
      }

      const criteria =
        Array.isArray(rubric?.criteria) && rubric.criteria.length > 0
          ? rubric.criteria
          : (evaluation.criteriaResults || []).map((cr, idx) => ({
              _id: cr.criterionId,
              name: cr.criterionName || `Criterion ${idx + 1}`,
              description: cr.description || '',
              checks: Array.isArray(cr.checks) ? cr.checks : [],
              maxMarks: cr.maxMarks,
              weightage: cr.weightage || 0,
            }))

      const { inspectionResult, evidenceProvenance } = await resolveReevaluationInspection({
        submission,
        assignmentId: assignment._id,
        forceRefresh: Boolean(options.forceRefresh),
        preferUploadedEvidence: Boolean(options.preferUploadedEvidence),
      })

      const result = await prepareReevaluationAdvisory({
        criteria,
        submission,
        assignmentTotalMarks: assignment.totalMarks || 100,
        assignmentTitle: assignment.title || '',
        assignmentDescription: assignment.description || '',
        assignmentRequirements: assignment.requirements || [],
        inspectionResult,
        geminiService: options.geminiService || null,
        originalEvaluation: evaluation,
        appealReason: requestDoc.reason || '',
        requestedAt: requestDoc.createdAt || null,
        evidenceProvenance,
      })

      if (!result || result.error || !result.aiAdvisory) {
        const errMsg = result?.error || 'AI re-evaluation failed.'
        requestDoc.aiStatus = 'failed'
        requestDoc.aiError = errMsg
        requestDoc.aiProcessedAt = new Date()
        await requestDoc.save()
        return { ok: false, statusCode: result?.statusCode || 502, error: errMsg, request: requestDoc }
      }

      requestDoc.aiAdvisory = result.aiAdvisory
      requestDoc.aiStatus = 'completed'
      requestDoc.aiError = null
      requestDoc.aiProcessedAt = new Date()
      await requestDoc.save()

      return { ok: true, aiAdvisory: result.aiAdvisory, request: requestDoc, evaluation, assignment }
    } finally {
      inFlightReevalAi.delete(reqId)
    }
  })()

  inFlightReevalAi.set(reqId, runPromise)
  return runPromise
}

async function runAiReevaluation(req, res) {
  try {
    if (req.user.role !== 'facilitator') {
      return fail(res, 403, 'Only facilitators can run AI re-evaluation')
    }

    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid re-evaluation request ID')
    }

    const request = await findReevaluationRequestByIdentifier(id)
    if (!request) {
      return fail(res, 404, 'Re-evaluation request not found')
    }

    const assignment = await Assignment.findById(request.assignmentId?._id || request.assignmentId)
    if (!assignment || assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (!['pending', 'under_review'].includes(request.status)) {
      return fail(res, 409, 'This re-evaluation request has already been resolved')
    }

    const outcome = await executeAiReevaluationForRequest(request, {
      forceRefresh: Boolean(req.body?.forceRefresh),
      preferUploadedEvidence: Boolean(req.body?.preferUploadedEvidence),
    })

    if (!outcome.ok) {
      return fail(res, outcome.statusCode || 502, outcome.error || 'AI re-evaluation failed')
    }

    const refreshed = await findReevaluationRequestByIdentifier(request._id)
    return ok(
      res,
      200,
      formatReevaluationResponse(refreshed || request, outcome.evaluation, outcome.assignment || assignment)
    )
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  approveReevaluationRequest,
  buildReevaluationSummary,
  createReevaluationRequest,
  executeAiReevaluationForRequest,
  finalizeReevaluationRequest,
  formatEvaluationPayload,
  formatReevaluationResponse,
  getReevaluationRequest,
  listReevaluationRequests,
  rejectReevaluationRequest,
  resolveReevaluationInspection,
  runAiReevaluation,
}
