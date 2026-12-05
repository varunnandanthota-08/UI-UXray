const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const {
  attachEvaluationToSubmission,
  deduplicateSubmissions,
  fetchEvaluationsBySubmissionIds,
} = require('./submissionController')
const { syncSubmissionStatusFromEvaluation } = require('./evaluationController')
const { buildReevaluationSummary, executeAiReevaluationForRequest } = require('./reevaluationController')
const { validateFigmaUrl } = require('../services/designUrlValidator')
const figmaInspector = require('../services/figmaInspector')
const evaluationPreparer = require('../services/evaluationPreparer')
const {
  fail,
  handleControllerError,
  isValidObjectId,
  ok,
} = require('./controllerUtils')

function idStr(val) {
  if (!val) return ''
  if (typeof val === 'object' && val._id) return String(val._id)
  return String(val)
}

const inFlightBatchItems = new Set()

function computeDerivedReevalItemStatus(reevalDoc, batchItem) {
  if (reevalDoc && ['approved', 'rejected'].includes(reevalDoc.status)) {
    return 'FINALIZED'
  }
  if (batchItem?.aiStatus === 'failed' || reevalDoc?.aiStatus === 'failed') {
    return 'FAILED'
  }
  if (batchItem?.aiStatus === 'processing' || reevalDoc?.aiStatus === 'processing') {
    return 'PROCESSING'
  }
  if (batchItem?.aiStatus === 'review_required' || reevalDoc?.aiStatus === 'completed') {
    return 'REVIEW_REQUIRED'
  }
  return 'PENDING'
}

function computeDerivedItemStatus(submission, evaluation, batchItem, batchMode = 'initial', reevalDoc = null) {
  if (batchMode === 'reevaluation') {
    return computeDerivedReevalItemStatus(reevalDoc, batchItem)
  }
  if (evaluation?.status === 'approved' || submission?.status === 'evaluated') {
    return 'FINALIZED'
  }
  if (batchItem?.aiStatus === 'failed') {
    return 'FAILED'
  }
  if (batchItem?.aiStatus === 'processing') {
    return 'PROCESSING'
  }
  if (
    batchItem?.aiStatus === 'review_required' ||
    ['ai_review_complete', 'facilitator_review', 'draft'].includes(evaluation?.status)
  ) {
    return 'REVIEW_REQUIRED'
  }
  return 'PENDING'
}

function computeBatchAggregates(hydratedItems = [], rawStatus = 'processing') {
  const totalSelected = hydratedItems.length
  const finalizedCount = hydratedItems.filter((i) => i.derivedStatus === 'FINALIZED').length
  const failedCount = hydratedItems.filter((i) => i.derivedStatus === 'FAILED').length
  const reviewRequiredCount = hydratedItems.filter((i) => i.derivedStatus === 'REVIEW_REQUIRED').length
  const processingCount = hydratedItems.filter((i) => i.derivedStatus === 'PROCESSING').length
  const pendingCount = hydratedItems.filter((i) => i.derivedStatus === 'PENDING').length
  const remainingCount = totalSelected - finalizedCount

  let effectiveStatus = String(rawStatus || 'processing').toUpperCase()
  if (totalSelected > 0 && finalizedCount === totalSelected) {
    effectiveStatus = 'COMPLETED'
  } else if (effectiveStatus !== 'PAUSED' && effectiveStatus !== 'CANCELLED') {
    if (processingCount > 0 || pendingCount > 0) {
      effectiveStatus = 'PROCESSING'
    } else if (failedCount > 0 && reviewRequiredCount === 0 && finalizedCount === 0) {
      effectiveStatus = 'FAILED'
    } else {
      effectiveStatus = 'REVIEW_REQUIRED'
    }
  }

  return {
    totalSelected,
    finalizedCount,
    remainingCount,
    failedCount,
    reviewRequiredCount,
    processingCount,
    pendingCount,
    processedCount: finalizedCount + reviewRequiredCount + failedCount,
    status: effectiveStatus,
  }
}

async function hydrateBatches(batchDocs = []) {
  const list = Array.isArray(batchDocs) ? batchDocs : []
  if (list.length === 0) return []

  const allSubIds = []
  const allReevalIds = []
  for (const batch of list) {
    const ids = Array.isArray(batch.submissionIds) && batch.submissionIds.length > 0
      ? batch.submissionIds
      : (batch.items || []).map((i) => i.submissionId)
    for (const id of ids) {
      if (id) allSubIds.push(id)
    }
    for (const item of batch.items || []) {
      if (item?.reevaluationRequestId) {
        allReevalIds.push(item.reevaluationRequestId)
      }
    }
  }

  const uniqueSubIds = Array.from(new Set(allSubIds.map((x) => String(x))))
  const uniqueReevalIds = Array.from(new Set(allReevalIds.map((x) => String(x))))
  const [subs, reevalDocs] = await Promise.all([
    uniqueSubIds.length > 0
      ? Submission.find({ _id: { $in: uniqueSubIds } })
          .populate('studentId', 'name email avatar')
          .populate('assignmentId', 'title totalMarks courseId courseTitle unitId unitNumber unitTitle rubricId')
      : [],
    uniqueReevalIds.length > 0
      ? ReevaluationRequest.find({ _id: { $in: uniqueReevalIds } })
          .populate('studentId', 'name email')
          .populate('assignmentId', 'title totalMarks')
      : [],
  ])

  const reevalMap = new Map(reevalDocs.map((r) => [idStr(r._id), r]))

  const evalMap = await fetchEvaluationsBySubmissionIds(uniqueSubIds)
  const subMap = new Map()
  for (const s of subs) {
    const evalDoc = evalMap.get(idStr(s._id)) || null
    const hydratedSub = attachEvaluationToSubmission(s, evalDoc, { forStudent: false })
    subMap.set(idStr(s._id), hydratedSub)
  }

  return list.map((b) => {
    const plain = b.toObject ? b.toObject() : { ...b }
    const batchMode = plain.batchMode === 'reevaluation' ? 'reevaluation' : 'initial'
    const itemBySubId = new Map((plain.items || []).map((it) => [idStr(it.submissionId), it]))
    const orderedIds = Array.isArray(plain.submissionIds) && plain.submissionIds.length > 0
      ? plain.submissionIds.map(idStr)
      : (plain.items || []).map((it) => idStr(it.submissionId))

    const seenSubIds = new Set()
    const hydratedItems = []
    for (const sid of orderedIds) {
      if (!sid || seenSubIds.has(sid)) continue
      seenSubIds.add(sid)
      const sub = subMap.get(sid)
      if (!sub) continue
      const itemMeta = itemBySubId.get(sid) || { submissionId: sid, aiStatus: 'pending', errorMessage: '' }
      const evalDoc = evalMap.get(sid) || null
      const reevalDoc = itemMeta.reevaluationRequestId ? reevalMap.get(idStr(itemMeta.reevaluationRequestId)) || null : null
      const derivedStatus = computeDerivedItemStatus(sub, evalDoc, itemMeta, batchMode, reevalDoc)

      hydratedItems.push({
        submissionId: sid,
        reevaluationRequestId: itemMeta.reevaluationRequestId ? idStr(itemMeta.reevaluationRequestId) : null,
        studentId: idStr(sub.studentId),
        aiStatus: itemMeta.aiStatus || 'pending',
        derivedStatus,
        errorMessage: itemMeta.errorMessage || '',
        errorCategory: itemMeta.errorCategory || '',
        errorDetails: itemMeta.errorDetails || '',
        processedAt: itemMeta.processedAt || null,
        submission: sub,
        evaluation: evalDoc,
        reEvaluation: reevalDoc ? buildReevaluationSummary(reevalDoc) : null,
      })
    }

    const aggregates = computeBatchAggregates(hydratedItems, plain.status)

    return {
      ...plain,
      id: idStr(plain._id),
      _id: plain._id,
      batchMode,
      assignmentId: idStr(plain.assignmentId),
      rubricId: plain.rubricId ? idStr(plain.rubricId) : null,
      submissionIds: orderedIds.filter((sid) => subMap.has(sid)),
      items: hydratedItems,
      ...aggregates,
    }
  })
}

async function listBatches(req, res) {
  try {
    const filter = { createdBy: req.user.userId }
    if (req.query.assignmentId && isValidObjectId(req.query.assignmentId)) {
      filter.assignmentId = req.query.assignmentId
    }
    const batches = await BatchEvaluation.find(filter).sort({ createdAt: -1 }).limit(20)
    const hydrated = await hydrateBatches(batches)
    return ok(res, 200, hydrated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    const [hydrated] = await hydrateBatches([batch])
    return ok(res, 200, hydrated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function createBatch(req, res) {
  try {
    const { assignmentId, submissionIds, reevaluationRequestIds, batchName, batchMode: rawMode } = req.body || {}
    const batchMode = rawMode === 'reevaluation' ? 'reevaluation' : 'initial'
    if (!assignmentId || !isValidObjectId(assignmentId)) {
      return fail(res, 400, 'Valid assignmentId is required')
    }

    const assignment = await Assignment.findById(assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    if (batchMode === 'reevaluation') {
      const requestedReevalIds = Array.isArray(reevaluationRequestIds)
        ? Array.from(new Set(reevaluationRequestIds.filter((id) => isValidObjectId(String(id))).map(String)))
        : []
      const requestedSubIds = Array.isArray(submissionIds)
        ? Array.from(new Set(submissionIds.filter((id) => isValidObjectId(String(id))).map(String)))
        : []

      if (requestedReevalIds.length === 0 && requestedSubIds.length === 0) {
        return fail(res, 400, 'At least one valid reevaluationRequestId or submissionId is required')
      }

      const query = {
        assignmentId: assignment._id,
        status: { $in: ['pending', 'under_review'] },
      }
      if (requestedReevalIds.length > 0) {
        query._id = { $in: requestedReevalIds }
      } else {
        query.submissionId = { $in: requestedSubIds }
      }

      const reevalRequests = await ReevaluationRequest.find(query).sort({ createdAt: -1 })
      if (reevalRequests.length === 0) {
        return fail(res, 400, 'No active pending re-evaluation requests found for this assignment')
      }

      const frozenIds = reevalRequests.map((r) => r.submissionId)
      const items = reevalRequests.map((r) => ({
        submissionId: r.submissionId,
        reevaluationRequestId: r._id,
        studentId: r.studentId,
        aiStatus: r.aiStatus === 'completed' ? 'review_required' : 'pending',
        errorMessage: r.aiError || '',
      }))

      const countExisting = await BatchEvaluation.countDocuments({ assignmentId: assignment._id })
      const resolvedName =
        typeof batchName === 'string' && batchName.trim()
          ? batchName.trim()
          : `${assignment.title} — Appeal Batch #${countExisting + 1}`

      const batch = await BatchEvaluation.create({
        batchName: resolvedName,
        batchMode: 'reevaluation',
        assignmentId: assignment._id,
        rubricId: assignment.rubricId || null,
        createdBy: req.user.userId,
        submissionIds: frozenIds,
        items,
        status: items.some((i) => i.aiStatus === 'pending') ? 'processing' : 'review_required',
      })

      const [hydrated] = await hydrateBatches([batch])
      return ok(res, 201, hydrated)
    }

    const requestedIds = Array.isArray(submissionIds)
      ? Array.from(new Set(submissionIds.filter((id) => isValidObjectId(String(id))).map(String)))
      : []

    if (requestedIds.length === 0) {
      return fail(res, 400, 'At least one valid submissionId is required')
    }

    const rawSubmissions = await Submission.find({
      _id: { $in: requestedIds },
      assignmentId: assignment._id,
      status: { $ne: 'draft' },
    }).sort({ submittedAt: -1, createdAt: -1 })

    const evalMap = await fetchEvaluationsBySubmissionIds(rawSubmissions.map((s) => s._id))
    const uniqueSubmissions = deduplicateSubmissions(rawSubmissions, evalMap)

    if (uniqueSubmissions.length === 0) {
      return fail(res, 400, 'No eligible submitted records found for this assignment')
    }

    const frozenIds = uniqueSubmissions.map((s) => s._id)
    const items = uniqueSubmissions.map((s) => {
      const ev = evalMap.get(idStr(s._id))
      if (ev?.status === 'approved' || s.status === 'evaluated') {
        return { submissionId: s._id, studentId: s.studentId, aiStatus: 'skipped_finalized', errorMessage: '' }
      }
      if (ev?.status === 'ai_review_complete') {
        const isLegacyDraft = !ev.aiFeedback?.coverageSummary && (ev.pipelineVersion || 1) < 2
        if (isLegacyDraft) {
          return { submissionId: s._id, studentId: s.studentId, aiStatus: 'pending', errorMessage: '' }
        }
        return {
          submissionId: s._id,
          studentId: s.studentId,
          aiStatus: 'review_required',
          errorMessage: '',
          processedAt: ev.updatedAt || new Date(),
        }
      }
      return { submissionId: s._id, studentId: s.studentId, aiStatus: 'pending', errorMessage: '' }
    })

    const hasPending = items.some((i) => i.aiStatus === 'pending')
    const allFinalized = items.every((i) => i.aiStatus === 'skipped_finalized')

    const batch = await BatchEvaluation.create({
      assignmentId: assignment._id,
      createdBy: req.user.userId,
      rubricId: assignment.rubricId || null,
      batchName: batchName || `${assignment.assignmentType || assignment.title} • AI Pre-Review Batch`,
      assignmentTitle: assignment.title,
      courseId: assignment.courseId || 'course-uiux-101',
      unitId: assignment.unitId || '',
      unitTitle: assignment.unitTitle || '',
      status: allFinalized ? 'completed' : hasPending ? 'processing' : 'review_required',
      submissionIds: frozenIds,
      items,
    })

    const [hydrated] = await hydrateBatches([batch])
    return ok(res, 201, hydrated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }

    const { status } = req.body || {}
    if (status) {
      const normalized = String(status).toLowerCase()
      const allowed = ['pending', 'processing', 'paused', 'review_required', 'completed', 'cancelled', 'failed']
      if (!allowed.includes(normalized)) {
        return fail(res, 400, 'Invalid batch status')
      }
      batch.status = normalized
    }

    await batch.save()
    const [hydrated] = await hydrateBatches([batch])
    return ok(res, 200, hydrated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function processBatchItem(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')

  try {
    const { submissionId } = req.body || {}
    if (!submissionId || !isValidObjectId(submissionId)) {
      return fail(res, 400, 'Valid submissionId is required')
    }

    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }

    const belongsToBatch = (batch.submissionIds || []).some((sid) => idStr(sid) === String(submissionId))
    if (!belongsToBatch) {
      return fail(res, 400, 'Submission does not belong to this batch')
    }

    const item = batch.items.find((i) => idStr(i.submissionId) === String(submissionId))
    const submission = await Submission.findById(submissionId)
    if (!submission) return fail(res, 404, 'Submission not found')

    const assignment = await Assignment.findById(batch.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')

    if (batch.batchMode === 'reevaluation') {
      const targetReevalId = req.body?.reevaluationRequestId || item?.reevaluationRequestId
      const reevalDoc = targetReevalId
        ? await ReevaluationRequest.findById(targetReevalId)
        : await ReevaluationRequest.findOne({
            submissionId: submission._id,
            assignmentId: assignment._id,
          }).sort({ createdAt: -1 })

      if (!reevalDoc) {
        return fail(res, 404, 'Re-evaluation request not found for this batch item')
      }

      if (!['pending', 'under_review'].includes(reevalDoc.status)) {
        if (item) {
          item.aiStatus = 'skipped_finalized'
          item.errorMessage = ''
          item.errorCategory = ''
          item.errorDetails = ''
          await batch.save()
        }
        const [hydrated] = await hydrateBatches([batch])
        return ok(res, 200, hydrated)
      }

      const reevalLockKey = `${String(batch._id)}::reeval::${String(reevalDoc._id)}`
      if (inFlightBatchItems.has(reevalLockKey)) {
        return fail(res, 409, 'AI re-evaluation is already in progress for this request')
      }
      inFlightBatchItems.add(reevalLockKey)

      try {
        if (item) {
          item.aiStatus = 'processing'
          item.errorMessage = ''
          item.errorCategory = ''
          item.errorDetails = ''
          await batch.save()
        }

        const outcome = await executeAiReevaluationForRequest(reevalDoc, {
          forceRefresh: Boolean(req.body?.forceRefresh),
          preferUploadedEvidence: Boolean(req.body?.preferUploadedEvidence),
        })

        if (!outcome.ok) {
          if (item) {
            item.aiStatus = 'failed'
            item.errorMessage = outcome.error || 'AI re-evaluation failed'
            item.processedAt = new Date()
          }
          batch.status = 'review_required'
          await batch.save()
          const [hydrated] = await hydrateBatches([batch])
          return res.status(outcome.statusCode || 502).json({
            success: false,
            message: outcome.error || 'AI re-evaluation failed',
            data: hydrated,
          })
        }

        if (item) {
          item.aiStatus = 'review_required'
          item.errorMessage = ''
          item.errorCategory = ''
          item.errorDetails = ''
          item.processedAt = new Date()
        }
        batch.status = 'review_required'
        await batch.save()

        const [hydrated] = await hydrateBatches([batch])
        return ok(res, 200, hydrated)
      } finally {
        inFlightBatchItems.delete(reevalLockKey)
      }
    }

    // Never overwrite finalized evaluations
    const existingEval = await Evaluation.findOne({ submissionId: submission._id })
    if (existingEval && existingEval.status === 'approved') {
      if (item) {
        item.aiStatus = 'skipped_finalized'
        item.errorMessage = ''
        item.errorCategory = ''
        item.errorDetails = ''
        await batch.save()
      }
      await syncSubmissionStatusFromEvaluation(submission._id, 'approved')
      const [hydrated] = await hydrateBatches([batch])
      return ok(res, 200, hydrated)
    }

    const lockKey = `${String(batch._id)}::${String(submission._id)}`
    if (inFlightBatchItems.has(lockKey)) {
      return fail(res, 409, 'AI evaluation is already in progress for this submission')
    }
    inFlightBatchItems.add(lockKey)

    try {
    if (item) {
      item.aiStatus = 'processing'
      item.errorMessage = ''
      item.errorCategory = ''
      item.errorDetails = ''
      await batch.save()
    }

    let rubric = assignment.rubricId ? await Rubric.findById(assignment.rubricId) : null
    if (!rubric) {
      rubric = await Rubric.findOne({ assignmentId: assignment._id })
    }
    const criteria = rubric?.criteria || []

    let inspectionResult = null
    const designUrl = submission.figmaUrl || submission.figjamUrl || ''
    const figmaValidation = validateFigmaUrl(designUrl, { optional: true })
    const hasUploadedPluginEvidence = Boolean(submission.alternativeEvidence && submission.alternativeEvidence.ok)
    const figmaEvidenceCache = require('../services/figmaEvidenceCache')
    const cooldownState = await figmaEvidenceCache.getActiveCooldown()

    if (hasUploadedPluginEvidence && (req.body?.preferUploadedEvidence || cooldownState.active || !process.env.FIGMA_ACCESS_TOKEN)) {
      inspectionResult = submission.alternativeEvidence
    } else if (figmaValidation.isValid && figmaValidation.fileKey) {
      inspectionResult = await figmaInspector.inspectFigmaDesign(designUrl, {
        includeImages: true,
        studentId: submission.studentId,
        submissionId: submission._id,
        assignmentId: assignment._id,
        submissionSubmittedAt: submission.submittedAt,
        forceRefresh: Boolean(req.body?.forceRefresh),
      })
      if (!inspectionResult?.ok && hasUploadedPluginEvidence) {
        inspectionResult = submission.alternativeEvidence
      }
    } else if (hasUploadedPluginEvidence) {
      inspectionResult = submission.alternativeEvidence
    }

    const draftData = await evaluationPreparer.prepareEvaluationDraft({
      criteria,
      submission,
      assignmentTotalMarks: assignment.totalMarks || 20,
      assignmentTitle: assignment.title || '',
      assignmentDescription: assignment.description || '',
      assignmentRequirements: assignment.requirements || [],
      inspectionResult,
    })

    if (draftData.error) {
      if (item) {
        item.aiStatus = 'failed'
        item.errorMessage = draftData.error
        item.errorCategory = draftData.errorCategory || ''
        item.errorDetails = draftData.errorDetails || ''
        item.processedAt = new Date()
      }
      batch.status = 'review_required'
      await batch.save()
      const [hydrated] = await hydrateBatches([batch])
      return res.status(draftData.statusCode || 502).json({
        success: false,
        message: draftData.error,
        errorCategory: draftData.errorCategory || '',
        errorDetails: draftData.errorDetails || '',
        data: hydrated,
      })
    }

    let evaluation = await Evaluation.findOne({ submissionId: submission._id })
    if (evaluation && evaluation.status === 'approved') {
      if (item) {
        item.aiStatus = 'skipped_finalized'
        item.errorMessage = ''
        item.errorCategory = ''
        item.errorDetails = ''
      }
      await batch.save()
      const [hydrated] = await hydrateBatches([batch])
      return ok(res, 200, hydrated)
    }
    if (evaluation) {
      evaluation.criteriaResults = draftData.criteriaResults
      evaluation.aiFeedback = draftData.aiFeedback
      evaluation.aiSuggestedMarks = draftData.aiSuggestedMarks
      evaluation.inspectionMetadata = draftData.inspectionMetadata
      evaluation.evidenceSummary = draftData.evidenceSummary
      evaluation.pipelineVersion = draftData.pipelineVersion || 2
      evaluation.status = 'ai_review_complete'
      await evaluation.save()
    } else {
      try {
        evaluation = await Evaluation.create({
          submissionId: submission._id,
          assignmentId: assignment._id,
          studentId: submission.studentId,
          criteriaResults: draftData.criteriaResults,
          aiFeedback: draftData.aiFeedback,
          aiSuggestedMarks: draftData.aiSuggestedMarks,
          inspectionMetadata: draftData.inspectionMetadata,
          evidenceSummary: draftData.evidenceSummary,
          pipelineVersion: draftData.pipelineVersion || 2,
          status: 'ai_review_complete',
        })
      } catch (createErr) {
        if (createErr?.code === 11000) {
          evaluation = await Evaluation.findOne({ submissionId: submission._id })
          if (evaluation && evaluation.status !== 'approved') {
            evaluation.criteriaResults = draftData.criteriaResults
            evaluation.aiFeedback = draftData.aiFeedback
            evaluation.aiSuggestedMarks = draftData.aiSuggestedMarks
            evaluation.inspectionMetadata = draftData.inspectionMetadata
            evaluation.evidenceSummary = draftData.evidenceSummary
            evaluation.pipelineVersion = draftData.pipelineVersion || 2
            evaluation.status = 'ai_review_complete'
            await evaluation.save()
          }
        } else {
          throw createErr
        }
      }
    }

    await syncSubmissionStatusFromEvaluation(submission._id, 'ai_review_complete')

    if (item) {
      item.aiStatus = 'review_required'
      item.errorMessage = ''
      item.errorCategory = ''
      item.errorDetails = ''
      item.processedAt = new Date()
    }
    const remainingPending = batch.items.some((i) => i.aiStatus === 'pending' || i.aiStatus === 'processing')
    if (!remainingPending && batch.status !== 'paused' && batch.status !== 'cancelled') {
      batch.status = 'review_required'
    }
    await batch.save()

    const [hydrated] = await hydrateBatches([batch])
    return ok(res, 200, hydrated)
    } finally {
      inFlightBatchItems.delete(lockKey)
    }
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  createBatch,
  getBatch,
  listBatches,
  processBatchItem,
  updateBatch,
}
