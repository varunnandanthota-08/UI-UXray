const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const db = require('../config/db')
const { buildReevaluationSummary } = require('./reevaluationController')
const {
  fail,
  handleControllerError,
  isValidObjectId,
  normalizeString,
  ok,
} = require('./controllerUtils')
const {
  buildAuthoritativeCriteria,
  validateAndNormalizeEvaluationCriteria,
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
const mongoose = require('mongoose')
const { validateFigmaUrl, isCanvaUrl, CANVA_GUIDANCE_MESSAGE } = require('../services/designUrlValidator')
const { calculateRubricScore } = require('../services/rubricScorer')
const figmaInspector = require('../services/figmaInspector')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')

const evaluationStatuses = ['draft', 'ai_review_complete', 'facilitator_review', 'approved']
const automatedStatuses = ['PASS', 'PARTIAL', 'MISSING', 'INSUFFICIENT_EVIDENCE']

function numberOrUndefined(value) {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

function evaluationPayload(body) {
  const payload = {}
  const fields = [
    'criteriaResults',
    'aiFeedback',
    'aiSuggestedMarks',
    'facilitatorMarks',
    'finalMarks',
    'facilitatorComments',
    'status',
    'inspectionMetadata',
    'evidenceSummary',
  ]

  for (const field of fields) {
    if (body[field] !== undefined) payload[field] = body[field]
  }

  for (const field of ['aiSuggestedMarks', 'facilitatorMarks', 'finalMarks']) {
    if (payload[field] !== undefined) payload[field] = numberOrUndefined(payload[field])
  }

  if (payload.facilitatorComments !== undefined) {
    payload.facilitatorComments = normalizeString(payload.facilitatorComments)
  }

  return payload
}

function validateEvaluationPayload(payload, totalMarks) {
  if (payload.status !== undefined && !evaluationStatuses.includes(payload.status)) {
    return 'Invalid evaluation status'
  }

  for (const field of ['aiSuggestedMarks', 'facilitatorMarks', 'finalMarks']) {
    if (payload[field] !== undefined && (!Number.isFinite(payload[field]) || payload[field] < 0)) {
      return `${field} must be a non-negative number`
    }
    if (payload[field] !== undefined && payload[field] > totalMarks) {
      return `${field} cannot exceed assignment total marks`
    }
  }

  if (payload.status === 'approved' && payload.finalMarks === undefined) {
    return 'finalMarks is required when approving an evaluation'
  }

  if (payload.criteriaResults !== undefined) {
    if (!Array.isArray(payload.criteriaResults)) return 'criteriaResults must be an array'
    for (const result of payload.criteriaResults) {
      if (result.awardedMarks !== undefined && (!Number.isFinite(Number(result.awardedMarks)) || Number(result.awardedMarks) < 0)) {
        return 'Criterion awarded marks must be a non-negative number'
      }
      if (result.automatedStatus !== undefined && !automatedStatuses.includes(result.automatedStatus)) {
        return 'Invalid automated criterion status'
      }
    }
  }

  return null
}

async function getEvaluationAccess(id, req) {
  if (!isValidObjectId(id)) return { error: [400, 'Invalid evaluation ID'] }

  const evaluation = await Evaluation.findById(id)
  if (!evaluation) return { error: [404, 'Evaluation not found'] }
  const submission = await Submission.findById(evaluation.submissionId)
  if (!submission) return { error: [404, 'Submission not found'] }
  const assignment = await Assignment.findById(submission.assignmentId)
  if (!assignment) return { error: [404, 'Assignment not found'] }

  if (req.user.role === 'student' && submission.studentId.toString() !== req.user.userId) {
    return { error: [403, 'You do not own this submission'] }
  }
  if (req.user.role === 'facilitator' && assignment.createdBy.toString() !== req.user.userId) {
    return { error: [403, 'You do not own this assignment'] }
  }

  return { evaluation, submission, assignment }
}

async function getSubmissionContext(id) {
  if (!isValidObjectId(id)) return { error: [400, 'Invalid submission ID'] }
  const submission = await Submission.findById(id)
  if (!submission) return { error: [404, 'Submission not found'] }
  const assignment = await Assignment.findById(submission.assignmentId)
  if (!assignment) return { error: [404, 'Assignment not found'] }
  return { submission, assignment }
}

async function syncSubmissionStatusFromEvaluation(submissionId, evalStatus, session = null) {
  if (!db.isDatabaseConnected || !db.isDatabaseConnected() || !submissionId) return
  const opts = session ? { session } : undefined
  if (evalStatus === 'approved') {
    await Submission.updateOne({ _id: submissionId }, { $set: { status: 'evaluated' } }, opts)
  } else if (evalStatus === 'ai_review_complete') {
    await Submission.updateOne(
      { _id: submissionId, status: { $in: ['submitted', 'processing', 'ai_review_complete'] } },
      { $set: { status: 'ai_review_complete' } },
      opts,
    )
  } else if (evalStatus === 'draft' || evalStatus === 'facilitator_review') {
    await Submission.updateOne(
      { _id: submissionId, status: { $in: ['submitted', 'processing', 'ai_review_complete', 'facilitator_review'] } },
      { $set: { status: 'facilitator_review' } },
      opts,
    )
  }
}

async function resolveAssignmentRubric(assignment, session = null) {
  let rubricQuery = assignment.rubricId ? Rubric.findById(assignment.rubricId) : null
  if (rubricQuery && session && typeof rubricQuery.session === 'function') {
    rubricQuery = rubricQuery.session(session)
  }
  let rubric = rubricQuery ? await rubricQuery : null
  if (!rubric) {
    let fallbackQuery = Rubric.findOne({ assignmentId: assignment._id })
    if (fallbackQuery && session && typeof fallbackQuery.session === 'function') {
      fallbackQuery = fallbackQuery.session(session)
    }
    rubric = await fallbackQuery
  }
  return rubric
}

async function createEvaluation(req, res) {
  try {
    const context = await getSubmissionContext(req.params.submissionId)
    if (context.error) return fail(res, context.error[0], context.error[1])
    if (context.assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const existingEvaluation = await Evaluation.exists({ submissionId: context.submission._id })
    if (existingEvaluation) return fail(res, 409, 'An evaluation already exists for this submission')

    const payload = evaluationPayload(req.body || {})
    const validationError = validateEvaluationPayload(payload, context.assignment.totalMarks)
    if (validationError) return fail(res, 400, validationError)

    const targetStatus = payload.status || 'draft'
    let snapshotCriteria = null

    if (targetStatus === 'approved') {
      const evaluation = await withMongoTransaction(async (session) => {
        const asgQ = Assignment.findById(context.assignment._id)
        const latestAsg = asgQ && typeof asgQ.session === 'function' ? await asgQ.session(session) : await asgQ
        if (!latestAsg) {
          const err = new Error('Assignment not found')
          err.statusCode = 404
          throw err
        }
        const rubric = await resolveAssignmentRubric(latestAsg, session)
        const authoritativeCriteria = buildAuthoritativeCriteria(rubric, null)
        const gradeResult = validateAndNormalizeEvaluationCriteria({
          submittedCriteria: payload.criteriaResults,
          authoritativeCriteria,
          targetStatus: 'approved',
          clientFinalMarks: payload.finalMarks,
          clientFacilitatorMarks: payload.facilitatorMarks,
          assignmentTotalMarks: latestAsg.totalMarks,
        })

        const docPayload = {
          ...payload,
          criteriaResults: gradeResult.criteriaResults,
          finalMarks: gradeResult.finalMarks,
          facilitatorMarks: gradeResult.facilitatorMarks,
          rubricSnapshot: authoritativeCriteria,
          submissionId: context.submission._id,
          assignmentId: latestAsg._id,
          studentId: context.submission.studentId,
          reviewedBy: req.user.userId,
          reviewedAt: new Date(),
        }

        let createdDoc
        if (Evaluation.create === mongoose.Model.create) {
          const [c] = await Evaluation.create([docPayload], { session })
          createdDoc = c
        } else {
          createdDoc = await Evaluation.create(docPayload)
        }
        await syncSubmissionStatusFromEvaluation(context.submission._id, 'approved', session)
        return createdDoc
      })
      return ok(res, 201, evaluation)
    }

    if (payload.criteriaResults !== undefined) {
      const rubric = await resolveAssignmentRubric(context.assignment)
      const authoritativeCriteria = buildAuthoritativeCriteria(rubric, null)
      const gradeResult = validateAndNormalizeEvaluationCriteria({
        submittedCriteria: payload.criteriaResults,
        authoritativeCriteria,
        targetStatus,
        clientFinalMarks: payload.finalMarks,
        clientFacilitatorMarks: payload.facilitatorMarks,
        assignmentTotalMarks: context.assignment.totalMarks,
      })
      payload.criteriaResults = gradeResult.criteriaResults
      payload.finalMarks = gradeResult.finalMarks
      payload.facilitatorMarks = gradeResult.facilitatorMarks
      snapshotCriteria = authoritativeCriteria
    }

    const evaluation = await Evaluation.create({
      ...payload,
      ...(snapshotCriteria ? { rubricSnapshot: snapshotCriteria } : {}),
      submissionId: context.submission._id,
      assignmentId: context.assignment._id,
      studentId: context.submission.studentId,
      reviewedBy: req.user.userId,
    })

    await syncSubmissionStatusFromEvaluation(context.submission._id, evaluation.status)

    return ok(res, 201, evaluation)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getSubmissionEvaluation(req, res) {
  try {
    const context = await getSubmissionContext(req.params.submissionId)
    if (context.error) return fail(res, context.error[0], context.error[1])

    if (req.user.role === 'student' && context.submission.studentId.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this submission')
    }
    if (req.user.role === 'facilitator' && context.assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const evaluation = await Evaluation.findOne({ submissionId: context.submission._id })
      .populate('assignmentId', 'title totalMarks')
      .populate('studentId', 'name email avatar')
    if (!evaluation) return fail(res, 404, 'Evaluation not found')

    if (typeof Evaluation.populate === 'function' && evaluation._id) {
      try {
        await Evaluation.populate(evaluation, [
          { path: 'reviewedBy', select: 'name email' },
          { path: 'versions.reviewedBy', select: 'name email' },
        ])
      } catch {
        // Non-fatal in mocked unit tests
      }
    }

    const evalObj = evaluation.toObject ? evaluation.toObject() : { ...evaluation }
    let latestReEval = null
    if (db.isDatabaseConnected && db.isDatabaseConnected()) {
      try {
        latestReEval = await ReevaluationRequest.findOne({ evaluationId: evaluation._id }).sort({ createdAt: -1 })
      } catch {
        latestReEval = null
      }
    }
    if (latestReEval) {
      evalObj.reEvaluation = buildReevaluationSummary(latestReEval)
    }

    if (req.user.role === 'student') {
      if (evalObj.status !== 'approved') {
        return fail(res, 404, 'Evaluation not found')
      }
      delete evalObj.aiSuggestedMarks
      delete evalObj.aiFeedback
      delete evalObj.inspectionMetadata
      delete evalObj.evidenceSummary
      return ok(res, 200, evalObj)
    }

    return ok(res, 200, evalObj)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getEvaluation(req, res) {
  try {
    const { id } = req.params
    if (!isValidObjectId(id)) {
      return fail(res, 400, 'Invalid evaluation ID')
    }

    let evaluation = await Evaluation.findById(id)
      .populate('assignmentId', 'title totalMarks')
      .populate('studentId', 'name email')

    if (!evaluation) {
      evaluation = await Evaluation.findOne({ submissionId: id })
        .populate('assignmentId', 'title totalMarks')
        .populate('studentId', 'name email')
    }

    if (evaluation && typeof Evaluation.populate === 'function' && evaluation._id) {
      try {
        await Evaluation.populate(evaluation, [
          { path: 'reviewedBy', select: 'name email' },
          { path: 'versions.reviewedBy', select: 'name email' },
        ])
      } catch {
        // Non-fatal in mocked unit tests
      }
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

    if (req.user.role === 'student' && submission.studentId.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this submission')
    }

    if (req.user.role === 'facilitator' && assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (req.user.role !== 'student' && req.user.role !== 'facilitator') {
      return fail(res, 403, 'You do not have permission to view this evaluation')
    }

    const evalObj = evaluation.toObject ? evaluation.toObject() : { ...evaluation }
    if (!evalObj.assignmentId || typeof evalObj.assignmentId !== 'object') {
      evalObj.assignmentId = assignment
    }
    if (submission.figmaUrl && !evalObj.figmaUrl) {
      evalObj.figmaUrl = submission.figmaUrl
    }

    let latestReEval = null
    if (db.isDatabaseConnected && db.isDatabaseConnected()) {
      try {
        latestReEval = await ReevaluationRequest.findOne({ evaluationId: evaluation._id }).sort({ createdAt: -1 })
      } catch {
        latestReEval = null
      }
    }
    if (latestReEval) {
      evalObj.reEvaluation = buildReevaluationSummary(latestReEval)
    }

    if (req.user.role === 'student') {
      if (evalObj.status !== 'approved') {
        return fail(res, 404, 'Evaluation not found')
      }
      delete evalObj.aiSuggestedMarks
      delete evalObj.aiFeedback
      delete evalObj.inspectionMetadata
      delete evalObj.evidenceSummary
    }

    return ok(res, 200, evalObj)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateEvaluation(req, res) {
  try {
    const context = await getEvaluationAccess(req.params.id, req)
    if (context.error) return fail(res, context.error[0], context.error[1])

    if (context.evaluation.status === 'approved') {
      return fail(res, 409, 'Finalized evaluations cannot be modified directly. Use the re-evaluation workflow instead.')
    }

    const payload = evaluationPayload(req.body || {})
    const validationError = validateEvaluationPayload(payload, context.assignment.totalMarks)
    if (validationError) return fail(res, 400, validationError)

    const targetStatus = payload.status || context.evaluation.status || 'draft'
    if (targetStatus === 'approved') {
      const currentSubRevision = context.submission.evidenceRevision || computeEvidenceRevision(context.submission)
      const evalRevision = context.evaluation.evaluatedEvidenceRevision
      const isAiGeneratedDraft = Boolean(
        context.evaluation.status === 'ai_review_complete' ||
        context.evaluation.aiSuggestedMarks != null ||
        context.evaluation.aiFeedback
      )
      if (!evalRevision && isAiGeneratedDraft) {
        return fail(
          res,
          409,
          'Legacy AI draft lacks an evidence revision fingerprint. Regenerate AI draft against current evidence before finalizing.',
        )
      }
      if (
        context.evaluation.isStale === true ||
        (evalRevision && currentSubRevision && evalRevision !== currentSubRevision)
      ) {
        return fail(
          res,
          409,
          'AI draft is stale because submission evidence changed. Regenerate AI draft against current evidence before finalizing.',
        )
      }

      const updated = await withMongoTransaction(async (session) => {
        const subQ = Submission.findById(context.submission._id)
        const latestSub = subQ && typeof subQ.session === 'function' ? await subQ.session(session) : await subQ
        const latestSubRevision = latestSub
          ? (latestSub.evidenceRevision || computeEvidenceRevision(latestSub))
          : currentSubRevision
        if (evalRevision && latestSubRevision !== evalRevision) {
          const err = new Error('AI draft is stale because submission evidence changed concurrently. Regenerate AI draft before finalizing.')
          err.statusCode = 409
          throw err
        }

        const asgQ = Assignment.findById(context.assignment._id)
        const latestAsg = asgQ && typeof asgQ.session === 'function' ? await asgQ.session(session) : await asgQ
        if (!latestAsg) {
          const err = new Error('Assignment not found')
          err.statusCode = 404
          throw err
        }

        const rubric = await resolveAssignmentRubric(latestAsg, session)
        const authoritativeCriteria = buildAuthoritativeCriteria(rubric, context.evaluation)
        const effectiveCriteria = payload.criteriaResults !== undefined
          ? payload.criteriaResults
          : context.evaluation.criteriaResults
        const gradeResult = validateAndNormalizeEvaluationCriteria({
          submittedCriteria: effectiveCriteria,
          authoritativeCriteria,
          targetStatus: 'approved',
          clientFinalMarks: payload.finalMarks,
          clientFacilitatorMarks: payload.facilitatorMarks,
          assignmentTotalMarks: latestAsg.totalMarks,
        })

        const updateFields = {
          ...payload,
          criteriaResults: gradeResult.criteriaResults,
          finalMarks: gradeResult.finalMarks,
          facilitatorMarks: gradeResult.facilitatorMarks,
          rubricSnapshot: authoritativeCriteria,
          evaluatedEvidenceRevision: latestSubRevision,
          isStale: false,
          status: 'approved',
          reviewedBy: req.user.userId,
          reviewedAt: new Date(),
        }

        const evalFilter = {
          _id: context.evaluation._id,
          status: { $ne: 'approved' },
          isStale: { $ne: true },
        }
        if (evalRevision) {
          evalFilter.evaluatedEvidenceRevision = evalRevision
        }

        const updatedDoc = await Evaluation.findOneAndUpdate(
          evalFilter,
          { $set: updateFields },
          { new: true, runValidators: true, session },
        )
        if (!updatedDoc) {
          const conflictErr = new Error(
            'Evaluation cannot be finalized because it was modified, marked stale, or already approved concurrently.',
          )
          conflictErr.statusCode = 409
          throw conflictErr
        }

        await syncSubmissionStatusFromEvaluation(context.submission._id, 'approved', session)
        return updatedDoc
      })
      return ok(res, 200, updated)
    }

    if (payload.criteriaResults !== undefined) {
      const rubric = await resolveAssignmentRubric(context.assignment)
      const authoritativeCriteria = buildAuthoritativeCriteria(rubric, context.evaluation)
      const gradeResult = validateAndNormalizeEvaluationCriteria({
        submittedCriteria: payload.criteriaResults,
        authoritativeCriteria,
        targetStatus,
        clientFinalMarks: payload.finalMarks,
        clientFacilitatorMarks: payload.facilitatorMarks,
        assignmentTotalMarks: context.assignment.totalMarks,
      })
      payload.criteriaResults = gradeResult.criteriaResults
      payload.finalMarks = gradeResult.finalMarks
      payload.facilitatorMarks = gradeResult.facilitatorMarks
    }

    const updateFields = {
      ...payload,
      reviewedBy: req.user.userId,
    }

    let updated = null
    if (typeof Evaluation.findOneAndUpdate === 'function') {
      updated = await Evaluation.findOneAndUpdate(
        { _id: context.evaluation._id, status: { $ne: 'approved' } },
        { $set: updateFields },
        { new: true, runValidators: true },
      )
      if (!updated) {
        return fail(res, 409, 'Finalized evaluations cannot be modified directly. Use the re-evaluation workflow instead.')
      }
    } else {
      Object.assign(context.evaluation, updateFields)
      await context.evaluation.save()
      updated = context.evaluation
    }

    await syncSubmissionStatusFromEvaluation(context.submission._id, updated.status)
    return ok(res, 200, updated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function generateAiDraft(req, res) {
  try {
    const context = await getSubmissionContext(req.params.submissionId)
    if (context.error) return fail(res, context.error[0], context.error[1])
    if (context.assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    let existingEvaluation = await Evaluation.findOne({ submissionId: context.submission._id })
    if (existingEvaluation && existingEvaluation.status === 'approved') {
      return fail(res, 409, 'Submission evaluation is already finalized and cannot be overwritten by AI')
    }

    let rubric = context.assignment.rubricId
      ? await Rubric.findById(context.assignment.rubricId)
      : null
    if (!rubric) {
      rubric = await Rubric.findOne({ assignmentId: context.assignment._id })
    }
    const criteria = rubric?.criteria || []
    const sub = context.submission
    const targetEvidenceRevision = sub.evidenceRevision || computeEvidenceRevision(sub)

    const leaseKey = `submission_ai:${String(sub._id)}`
    const leaseResult = await acquireProcessingLease({
      leaseKey,
      resourceType: 'submission_ai',
      resourceId: String(sub._id),
      operationType: 'generate_ai_draft',
    })
    if (!leaseResult.acquired) {
      return fail(res, 409, 'AI evaluation is already in progress for this submission. Please wait or retry shortly.')
    }
    const { ownerToken } = leaseResult
    const stopHeartbeat = startLeaseHeartbeat({ leaseKey, ownerToken })
    let leaseErrorMsg = ''

    try {
      // 1. Inspect Figma/FigJam design, or use compatible uploaded plugin evidence when REST is unavailable/preferred
      let inspectionResult = null
      const designUrl = sub.figmaUrl || sub.figjamUrl || ''
      const figmaValidation = validateFigmaUrl(designUrl, { optional: true })
      const hasUploadedPluginEvidence = Boolean(sub.alternativeEvidence && sub.alternativeEvidence.ok)
      const figmaEvidenceCache = require('../services/figmaEvidenceCache')
      const cooldownState = await figmaEvidenceCache.getActiveCooldown()

      if (hasUploadedPluginEvidence && (req.body?.preferUploadedEvidence || cooldownState.active || !process.env.FIGMA_ACCESS_TOKEN)) {
        inspectionResult = sub.alternativeEvidence
      } else if (figmaValidation.isValid && figmaValidation.fileKey) {
        inspectionResult = await figmaInspector.inspectFigmaDesign(designUrl, {
          includeImages: true,
          studentId: sub.studentId,
          submissionId: sub._id,
          assignmentId: context.assignment._id,
          submissionSubmittedAt: sub.submittedAt,
          forceRefresh: Boolean(req.body?.forceRefresh),
        })
        if (!inspectionResult?.ok && hasUploadedPluginEvidence) {
          inspectionResult = sub.alternativeEvidence
        }
      } else if (hasUploadedPluginEvidence) {
        inspectionResult = sub.alternativeEvidence
      }

      await renewProcessingLease({ leaseKey, ownerToken })

      // 2. Prepare evaluation draft with bounded evidence and rubric criteria
      const draftData = await prepareEvaluationDraft({
        criteria,
        submission: sub,
        assignmentTotalMarks: context.assignment.totalMarks || 100,
        assignmentTitle: context.assignment.title || '',
        assignmentDescription: context.assignment.description || '',
        assignmentRequirements: context.assignment.requirements || [],
        inspectionResult,
      })

      if (draftData.error) {
        leaseErrorMsg = draftData.error
        return fail(res, draftData.statusCode || 502, draftData.error)
      }

      // 3. Atomic persistence boundary inside transaction: verify lease ownership + evidence revision & persist AI draft
      const evaluation = await withMongoTransaction(async (session) => {
        const leaseValid = await verifyProcessingLease({ leaseKey, ownerToken, session })
        if (!leaseValid) {
          const err = new Error('Processing lease expired or was reclaimed by another worker; stale AI draft discarded.')
          err.statusCode = 409
          throw err
        }

        const latestSubQ = Submission.findById(sub._id)
        const latestSub = latestSubQ && typeof latestSubQ.session === 'function' ? await latestSubQ.session(session) : await latestSubQ
        const latestSubRevision = latestSub ? (latestSub.evidenceRevision || computeEvidenceRevision(latestSub)) : targetEvidenceRevision
        if (latestSubRevision !== targetEvidenceRevision) {
          const err = new Error('Submission evidence changed while AI evaluation was running. Please regenerate AI draft.')
          err.statusCode = 409
          throw err
        }

        const aiDraftFields = {
          criteriaResults: draftData.criteriaResults,
          aiFeedback: draftData.aiFeedback,
          aiSuggestedMarks: draftData.aiSuggestedMarks,
          inspectionMetadata: draftData.inspectionMetadata,
          evidenceSummary: draftData.evidenceSummary,
          pipelineVersion: draftData.pipelineVersion || 2,
          evaluatedEvidenceRevision: targetEvidenceRevision,
          isStale: false,
          status: 'ai_review_complete',
        }

        let savedEval = existingEvaluation
        if (savedEval) {
          if (typeof Evaluation.findOneAndUpdate === 'function') {
            savedEval = await Evaluation.findOneAndUpdate(
              { _id: savedEval._id, status: { $ne: 'approved' } },
              { $set: aiDraftFields },
              { new: true, session },
            )
            if (!savedEval) {
              const err = new Error('Submission evaluation is already finalized and cannot be overwritten by AI')
              err.statusCode = 409
              throw err
            }
          } else {
            Object.assign(savedEval, aiDraftFields)
            await savedEval.save({ session })
          }
        } else {
          const created = await Evaluation.create(
            [
              {
                submissionId: context.submission._id,
                assignmentId: context.assignment._id,
                studentId: context.submission.studentId,
                ...aiDraftFields,
              },
            ],
            { session },
          )
          savedEval = Array.isArray(created) ? created[0] : created
        }

        await syncSubmissionStatusFromEvaluation(context.submission._id, 'ai_review_complete', session)
        return savedEval
      })

      return ok(res, 200, evaluation)
    } catch (innerErr) {
      leaseErrorMsg = innerErr?.message || 'AI draft generation failed'
      throw innerErr
    } finally {
      stopHeartbeat()
      await releaseProcessingLease({ leaseKey, ownerToken, lastError: leaseErrorMsg }).catch(() => {})
    }
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  createEvaluation,
  generateAiDraft,
  getEvaluation,
  getSubmissionEvaluation,
  syncSubmissionStatusFromEvaluation,
  updateEvaluation,
}




