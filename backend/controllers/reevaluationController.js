const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const { prepareReevaluationAdvisory } = require('../services/evaluationPreparer')
const {
  resolveHistoricalSnapshotCriteria,
  validateAndApplyReevaluationRevision,
} = require('../services/gradeValidationService')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const { withMongoTransaction } = require('../services/transactionHelper')
const {
  acquireProcessingLease,
  releaseProcessingLease,
  renewProcessingLease,
  startLeaseHeartbeat,
  verifyProcessingLease,
} = require('../services/processingLeaseService')
const { validateFigmaUrl } = require('../services/designUrlValidator')
const figmaInspector = require('../services/figmaInspector')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const {
  buildPaginationMeta,
  fail,
  handleControllerError,
  isValidObjectId,
  normalizeString,
  ok,
  parsePaginationParams,
} = require('./controllerUtils')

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
      evaluationVersionReviewed: (evaluation.versions?.length || 0) + 1,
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
      if (!assignmentOwner || assignmentOwner !== req.user.userId) {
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

    const pagination = parsePaginationParams(req.query)
    if (pagination.error) return fail(res, 400, pagination.error)

    const assignments = await Assignment.find({ createdBy: req.user.userId }).select('_id title totalMarks').lean()
    const assignmentIds = assignments.map((a) => a._id)
    const filter = { assignmentId: { $in: assignmentIds } }
    if (req.query?.status) filter.status = String(req.query.status).trim()

    if (pagination.enabled) {
      const [requests, totalItems] = await Promise.all([
        ReevaluationRequest.find(filter)
          .select('-appealEvidence.renderedImages')
          .populate('studentId', 'name email')
          .populate('assignmentId', 'title totalMarks')
          .populate('evaluationId')
          .populate('submissionId', '-alternativeEvidence.renderedImages -screenshots.dataUrl')
          .sort({ createdAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit),
        ReevaluationRequest.countDocuments(filter),
      ])
      return ok(res, 200, {
        items: requests.map((r) => formatReevaluationResponse(r)),
        pagination: buildPaginationMeta({ page: pagination.page, limit: pagination.limit, totalItems }),
      })
    }

    const requests = await ReevaluationRequest.find(filter)
      .select('-appealEvidence.renderedImages')
      .populate('studentId', 'name email')
      .populate('assignmentId', 'title totalMarks')
      .populate('evaluationId')
      .populate('submissionId', '-alternativeEvidence.renderedImages -screenshots.dataUrl')
      .sort({ createdAt: -1, _id: -1 })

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

    const updatedRequest = await ReevaluationRequest.findOneAndUpdate(
      { _id: request._id, status: 'pending' },
      {
        $set: {
          status: 'under_review',
          facilitatorResponse: normalizeString(req.body?.facilitatorNotes || 'Under mentor review'),
          reviewedBy: req.user.userId,
          reviewedAt: new Date(),
        },
      },
      { new: true },
    )
    if (!updatedRequest) {
      return fail(res, 409, 'Only pending requests can be approved for review')
    }

    const targetEvalId = updatedRequest.evaluationId?._id || updatedRequest.evaluationId || request.evaluationId?._id || request.evaluationId
    const formattedEval = await formatEvaluationPayload(targetEvalId)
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

    const declineReason = normalizeString(req.body?.declineReason)
    if (!declineReason) {
      return fail(res, 400, 'Decline reason is required')
    }

    const updatedRequest = await ReevaluationRequest.findOneAndUpdate(
      { _id: request._id, status: { $in: ['pending', 'under_review'] } },
      {
        $set: {
          status: 'rejected',
          facilitatorResponse: declineReason,
          reviewedBy: req.user.userId,
          reviewedAt: new Date(),
        },
      },
      { new: true },
    )
    if (!updatedRequest) {
      return fail(res, 409, 'This re-evaluation request has already been resolved')
    }

    const targetEvalId = updatedRequest.evaluationId?._id || updatedRequest.evaluationId || request.evaluationId?._id || request.evaluationId
    const formattedEval = await formatEvaluationPayload(targetEvalId)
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

    if (evaluation.status !== 'approved') {
      return fail(res, 409, 'Re-evaluation can only be finalized for an approved evaluation')
    }

    const body = req.body || {}
    if (body.applyAiAdvisory === true && request.aiAdvisory?.isStale === true) {
      return fail(res, 409, 'AI re-evaluation advisory is stale because evidence changed. Regenerate AI reassessment before applying.')
    }
    const resolutionNotes = normalizeString(body.reEvaluationResolutionNotes)
    if (!resolutionNotes) {
      return fail(res, 400, 'Resolution notes are required')
    }

    // Resolve historical finalized rubric snapshot first (never substitute mutable rubric definitions when snapshot exists)
    let historicalCriteria = resolveHistoricalSnapshotCriteria(evaluation, null)
    const needsFallbackRubric =
      historicalCriteria.length === 0 ||
      historicalCriteria.some((hc) => !Number.isFinite(hc.maxMarks) || hc.maxMarks <= 0)
    if (needsFallbackRubric) {
      const fallbackRubric = assignment.rubricId
        ? await Rubric.findById(assignment.rubricId).lean()
        : await Rubric.findOne({ assignmentId: assignment._id }).lean()
      historicalCriteria = resolveHistoricalSnapshotCriteria(evaluation, fallbackRubric)
    }

    const clientRevisedTotal =
      body.revisedTotalScore !== undefined && body.revisedTotalScore !== null && body.revisedTotalScore !== ''
        ? body.revisedTotalScore
        : undefined

    const revised = validateAndApplyReevaluationRevision({
      evaluation,
      historicalCriteria,
      revisedScores: body.revisedScores,
      revisedCriterionFeedback: body.revisedCriterionFeedback,
      clientRevisedTotalScore: clientRevisedTotal,
      assignmentTotalMarks: assignment.totalMarks,
    })

    const commentsParts = [
      `Resolution: ${resolutionNotes}`,
      body.revisedGeneralFeedback ? normalizeString(body.revisedGeneralFeedback) : '',
      body.revisedStrengths ? `Strengths: ${normalizeString(body.revisedStrengths)}` : '',
      body.revisedGrowthAreas ? `Growth Areas: ${normalizeString(body.revisedGrowthAreas)}` : '',
    ].filter(Boolean)
    const nextComments = commentsParts.length > 0 ? commentsParts.join('\n\n') : evaluation.facilitatorComments

    const expectedVersionCount = Array.isArray(evaluation.versions) ? evaluation.versions.length : 0
    const now = new Date()

    await withMongoTransaction(async (session) => {
      const claimed = await ReevaluationRequest.findOneAndUpdate(
        { _id: request._id, status: { $in: ['pending', 'under_review'] } },
        {
          $set: {
            status: 'approved',
            facilitatorResponse: resolutionNotes,
            reviewedBy: req.user.userId,
            reviewedAt: now,
          },
        },
        { new: false, session },
      )

      if (!claimed) {
        const conflictErr = new Error('This re-evaluation request has already been resolved')
        conflictErr.statusCode = 409
        throw conflictErr
      }

      const evalQuery = Evaluation.findById(evaluation._id)
      const evalDoc = typeof evalQuery.session === 'function' ? await evalQuery.session(session) : await evalQuery
      if (!evalDoc) {
        const notFoundErr = new Error('Evaluation not found')
        notFoundErr.statusCode = 404
        throw notFoundErr
      }

      if (body.applyAiAdvisory === true) {
        const subQ = Submission.findById(evalDoc.submissionId)
        const latestSub = subQ && typeof subQ.session === 'function' ? await subQ.session(session) : await subQ
        const currentSubRevision = claimed.appealEvidenceRevision ||
          (latestSub ? (latestSub.evidenceRevision || computeEvidenceRevision(latestSub)) : null)
        const advRev = claimed.aiAdvisory?.evaluatedEvidenceRevision
        const clientAdvRev = typeof body.aiAdvisoryRevision === 'string' ? body.aiAdvisoryRevision.trim() : null
        if (
          claimed.aiAdvisory?.isStale === true ||
          (advRev && currentSubRevision && advRev !== currentSubRevision) ||
          (clientAdvRev && currentSubRevision && clientAdvRev !== currentSubRevision)
        ) {
          const staleAdvErr = new Error('AI re-evaluation advisory is stale because evidence changed. Regenerate AI reassessment before applying.')
          staleAdvErr.statusCode = 409
          throw staleAdvErr
        }
      }

      const currentVersions = Array.isArray(evalDoc.versions) ? evalDoc.versions : []
      if (currentVersions.length !== expectedVersionCount) {
        const staleErr = new Error('Evaluation has been updated by another request. Please refresh and retry.')
        staleErr.statusCode = 409
        throw staleErr
      }

      const currentVersionNumber = currentVersions.length + 1
      if (request.evaluationVersionReviewed !== undefined && request.evaluationVersionReviewed !== null) {
        if (Number(request.evaluationVersionReviewed) !== currentVersionNumber) {
          const staleAppealErr = new Error(
            'This appeal targets an older evaluation version and cannot modify a newer finalized version.',
          )
          staleAppealErr.statusCode = 409
          throw staleAppealErr
        }
      } else if (currentVersions.length > 0) {
        const legacyStaleErr = new Error(
          'Legacy appeal without version binding cannot modify an evaluation that already has newer versions.',
        )
        legacyStaleErr.statusCode = 409
        throw legacyStaleErr
      }

      const maxVersion = currentVersions.reduce((max, v) => Math.max(max, Number(v?.versionNumber) || 0), 0)
      const versionNumber = Math.max(currentVersions.length + 1, maxVersion + 1)

      evalDoc.versions.push({
        versionNumber,
        finalMarks: evalDoc.finalMarks,
        criteriaResults: (evalDoc.criteriaResults || []).map((c) => (c.toObject ? c.toObject() : { ...c })),
        facilitatorComments: evalDoc.facilitatorComments,
        reviewedBy: evalDoc.reviewedBy,
        reviewedAt: evalDoc.reviewedAt || evalDoc.updatedAt,
        resolutionNotes: evalDoc.facilitatorComments,
        rubricSnapshot: historicalCriteria,
        evidenceProvenance: evalDoc.inspectionMetadata?.provenance || null,
      })

      evalDoc.criteriaResults = revised.criteriaResults
      evalDoc.finalMarks = revised.revisedTotalScore
      evalDoc.facilitatorMarks = revised.revisedTotalScore
      evalDoc.facilitatorComments = nextComments
      evalDoc.status = 'approved'
      evalDoc.reviewedBy = req.user.userId
      evalDoc.reviewedAt = now
      await evalDoc.save({ session })

      await Submission.updateOne(
        { _id: evalDoc.submissionId },
        { $set: { status: 'evaluated' } },
        { session },
      )
    })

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
  const leaseKey = `reevaluation_ai:${reqId}`
  const leaseResult = await acquireProcessingLease({
    leaseKey,
    resourceType: 'reevaluation_ai',
    resourceId: reqId,
    operationType: 'ai_reevaluation',
  })
  if (!leaseResult.acquired) {
    return { ok: false, statusCode: 409, error: 'AI re-evaluation is already in progress for this request.', request: requestDoc }
  }
  const { ownerToken } = leaseResult
  const stopHeartbeat = startLeaseHeartbeat({ leaseKey, ownerToken })
  let leaseErrorMsg = ''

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
      leaseErrorMsg = msg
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

    const effectiveSubmission = requestDoc.appealEvidence?.ok
      ? { ...(typeof submission.toObject === 'function' ? submission.toObject() : submission), alternativeEvidence: requestDoc.appealEvidence }
      : submission
    const { inspectionResult, evidenceProvenance } = await resolveReevaluationInspection({
      submission: effectiveSubmission,
      assignmentId: assignment._id,
      forceRefresh: Boolean(options.forceRefresh),
      preferUploadedEvidence: Boolean(options.preferUploadedEvidence || requestDoc.appealEvidence?.ok),
    })

    await renewProcessingLease({ leaseKey, ownerToken })

    const targetEvidenceRevision = requestDoc.appealEvidenceRevision || submission.evidenceRevision || computeEvidenceRevision(submission)
    const result = await prepareReevaluationAdvisory({
      criteria,
      submission: effectiveSubmission,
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
      leaseErrorMsg = errMsg
      requestDoc.aiStatus = 'failed'
      requestDoc.aiError = errMsg
      requestDoc.aiProcessedAt = new Date()
      await requestDoc.save()
      return { ok: false, statusCode: result?.statusCode || 502, error: errMsg, request: requestDoc }
    }

    const persistResult = await withMongoTransaction(async (session) => {
      const leaseValid = await verifyProcessingLease({ leaseKey, ownerToken, session })
      if (!leaseValid) {
        const errMsg = 'Processing lease expired or was reclaimed by another worker; stale AI re-evaluation discarded.'
        return { ok: false, statusCode: 409, error: errMsg, request: requestDoc }
      }

      const latestReqQ = ReevaluationRequest.findById(reqId)
      const latestReq = latestReqQ && typeof latestReqQ.session === 'function' ? await latestReqQ.session(session) : await latestReqQ
      const latestSubQ = Submission.findById(submissionId)
      const latestSub = latestSubQ && typeof latestSubQ.session === 'function' ? await latestSubQ.session(session) : await latestSubQ
      const latestRevision = latestReq?.appealEvidenceRevision ||
        (latestSub ? (latestSub.evidenceRevision || computeEvidenceRevision(latestSub)) : targetEvidenceRevision)
      if (latestRevision !== targetEvidenceRevision) {
        const errMsg = 'Submission evidence changed while AI re-evaluation was running. Please regenerate.'
        if (latestReq) {
          latestReq.aiStatus = 'failed'
          latestReq.aiError = errMsg
          latestReq.aiProcessedAt = new Date()
          await latestReq.save({ session })
        }
        return { ok: false, statusCode: 409, error: errMsg, request: latestReq || requestDoc }
      }

      result.aiAdvisory.evaluatedEvidenceRevision = targetEvidenceRevision
      result.aiAdvisory.isStale = false
      const targetReq = latestReq || requestDoc
      targetReq.aiAdvisory = result.aiAdvisory
      targetReq.aiStatus = 'completed'
      targetReq.aiError = null
      targetReq.aiProcessedAt = new Date()
      await targetReq.save({ session })
      return { ok: true, aiAdvisory: result.aiAdvisory, request: targetReq, evaluation, assignment }
    })

    if (!persistResult.ok) leaseErrorMsg = persistResult.error || ''
    return persistResult
  } catch (err) {
    leaseErrorMsg = err?.message || 'AI re-evaluation failed'
    requestDoc.aiStatus = 'failed'
    requestDoc.aiError = leaseErrorMsg
    requestDoc.aiProcessedAt = new Date()
    await requestDoc.save().catch(() => {})
    throw err
  } finally {
    stopHeartbeat()
    await releaseProcessingLease({ leaseKey, ownerToken, lastError: leaseErrorMsg }).catch(() => {})
  }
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
