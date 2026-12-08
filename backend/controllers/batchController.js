const mongoose = require('mongoose')
const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const BatchJob = require('../models/BatchJob')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const User = require('../models/User')
const { executeBatchItem } = require('../services/batchItemProcessor')
const { nudgeDefaultBatchWorker, syncBatchStatusFromJobs } = require('../services/batchWorkerService')
const figmaEvidenceCache = require('../services/figmaEvidenceCache')
const {
  LIST_SUBMISSION_EXCLUDE_FIELDS,
  attachEvaluationToSubmission,
  deduplicateSubmissions,
  fetchEvaluationsBySubmissionIds,
  stripBinaryFieldsFromSubmission,
} = require('./submissionController')
const { syncSubmissionStatusFromEvaluation } = require('./evaluationController')
const { buildReevaluationSummary, executeAiReevaluationForRequest } = require('./reevaluationController')
const { validateFigmaUrl } = require('../services/designUrlValidator')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const { withMongoTransaction } = require('../services/transactionHelper')
const {
  acquireProcessingLease,
  releaseProcessingLease,
  renewProcessingLease,
  startLeaseHeartbeat,
  verifyProcessingLease,
} = require('../services/processingLeaseService')
const figmaInspector = require('../services/figmaInspector')
const evaluationPreparer = require('../services/evaluationPreparer')
const {
  buildPaginationMeta,
  fail,
  handleControllerError,
  isValidObjectId,
  ok,
  parsePaginationParams,
} = require('./controllerUtils')

function idStr(val) {
  if (!val) return ''
  if (typeof val === 'object' && val._id) return String(val._id)
  return String(val)
}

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
          .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
          .populate('studentId', 'name email avatar')
          .populate('assignmentId', 'title totalMarks courseId courseTitle unitId unitNumber unitTitle rubricId')
          .lean()
      : [],
    uniqueReevalIds.length > 0
      ? ReevaluationRequest.find({ _id: { $in: uniqueReevalIds } })
          .select('-appealEvidence.renderedImages')
          .populate('studentId', 'name email')
          .populate('assignmentId', 'title totalMarks')
          .lean()
      : [],
  ])

  const reevalMap = new Map(reevalDocs.map((r) => [idStr(r._id), r]))

  const evalMap = await fetchEvaluationsBySubmissionIds(uniqueSubIds)
  const subMap = new Map()
  for (const s of subs) {
    const evalDoc = evalMap.get(idStr(s._id)) || null
    const hydratedSub = stripBinaryFieldsFromSubmission(attachEvaluationToSubmission(s, evalDoc, { forStudent: false }))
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

async function buildCompactItemUpdate(batch, targetSubId) {
  const plain = batch.toObject ? batch.toObject() : { ...batch }
  const sid = idStr(targetSubId)
  const batchMode = plain.batchMode === 'reevaluation' ? 'reevaluation' : 'initial'
  const itemMeta = (plain.items || []).find((it) => idStr(it.submissionId) === sid) || {
    submissionId: sid,
    aiStatus: 'pending',
    errorMessage: '',
  }

  const [subDoc, evalDoc, reevalDoc] = await Promise.all([
    Submission.findById(sid)
      .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
      .populate('studentId', 'name email avatar')
      .populate('assignmentId', 'title totalMarks courseId courseTitle unitId unitNumber unitTitle rubricId')
      .lean(),
    Evaluation.findOne({ submissionId: sid }).lean(),
    itemMeta.reevaluationRequestId
      ? ReevaluationRequest.findById(itemMeta.reevaluationRequestId)
          .select('-appealEvidence.renderedImages')
          .populate('studentId', 'name email')
          .populate('assignmentId', 'title totalMarks')
          .lean()
      : null,
  ])

  const sub = subDoc ? stripBinaryFieldsFromSubmission(attachEvaluationToSubmission(subDoc, evalDoc || null, { forStudent: false })) : null
  const derivedStatus = sub ? computeDerivedItemStatus(sub, evalDoc, itemMeta, batchMode, reevalDoc) : itemMeta.aiStatus
  const updatedItem = {
    submissionId: sid,
    reevaluationRequestId: itemMeta.reevaluationRequestId ? idStr(itemMeta.reevaluationRequestId) : null,
    studentId: sub ? idStr(sub.studentId) : null,
    aiStatus: itemMeta.aiStatus || 'pending',
    derivedStatus,
    errorMessage: itemMeta.errorMessage || '',
    errorCategory: itemMeta.errorCategory || '',
    errorDetails: itemMeta.errorDetails || '',
    processedAt: itemMeta.processedAt || null,
    submission: sub,
    evaluation: evalDoc || null,
    reEvaluation: reevalDoc ? buildReevaluationSummary(reevalDoc) : null,
  }

  const itemsList = Array.isArray(plain.items) ? plain.items : []
  const completedCount = itemsList.filter((i) => i.aiStatus === 'completed' || i.aiStatus === 'review_required').length
  const failedCount = itemsList.filter((i) => i.aiStatus === 'failed').length
  const skippedCount = itemsList.filter((i) => i.aiStatus === 'skipped_finalized').length

  return {
    id: idStr(plain._id),
    _id: plain._id,
    status: plain.status,
    batchMode,
    totalCount: itemsList.length,
    processedCount: completedCount + failedCount + skippedCount,
    completedCount,
    failedCount,
    skippedCount,
    compactItemUpdate: true,
    updatedItem,
  }
}

async function listBatches(req, res) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 20, maxLimit: 50 })
    if (pagination.error) return fail(res, 400, pagination.error)

    const filter = { createdBy: req.user.userId }
    if (req.query.assignmentId && isValidObjectId(req.query.assignmentId)) {
      filter.assignmentId = req.query.assignmentId
    }

    if (pagination.enabled) {
      const [batches, totalItems] = await Promise.all([
        BatchEvaluation.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit),
        BatchEvaluation.countDocuments(filter),
      ])
      const hydrated = await hydrateBatches(batches)
      return ok(res, 200, {
        items: hydrated,
        pagination: buildPaginationMeta({ page: pagination.page, limit: pagination.limit, totalItems }),
      })
    }

    const batches = await BatchEvaluation.find(filter).sort({ createdAt: -1, _id: -1 }).limit(20)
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

      const seenReevalSubIds = new Set()
      const uniqueReevalRequests = []
      for (const r of reevalRequests) {
        const sid = idStr(r.submissionId)
        if (!sid || seenReevalSubIds.has(sid)) continue
        seenReevalSubIds.add(sid)
        uniqueReevalRequests.push(r)
      }

      const frozenIds = uniqueReevalRequests.map((r) => r.submissionId)
      const items = uniqueReevalRequests.map((r) => ({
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
      if (batch.status === 'completed' && normalized !== 'completed') {
        return fail(res, 409, 'Completed batches cannot be reopened')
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
    const outcome = await executeBatchItem({
      batch,
      submissionId,
      reevaluationRequestId: req.body?.reevaluationRequestId || item?.reevaluationRequestId,
      options: {
        forceRefresh: Boolean(req.body?.forceRefresh),
        preferUploadedEvidence: Boolean(req.body?.preferUploadedEvidence),
      },
    })

    const refreshedBatch = await BatchEvaluation.findById(batch._id)
    const remainingPending = (refreshedBatch?.items || []).some((i) => i.aiStatus === 'pending' || i.aiStatus === 'processing')
    if (refreshedBatch && !remainingPending && refreshedBatch.status !== 'paused' && refreshedBatch.status !== 'cancelled') {
      refreshedBatch.status = 'review_required'
      await refreshedBatch.save()
    }

    if (!outcome.ok) {
      const [hydrated] = await hydrateBatches([refreshedBatch || batch])
      return res.status(outcome.statusCode || 502).json({
        success: false,
        message: outcome.error || 'Batch item processing failed',
        errorCategory: outcome.errorCategory || '',
        errorDetails: outcome.errorDetails || '',
        data: hydrated,
      })
    }

    const useCompact = req.body?.compact === true || req.query?.compact === 'true'
    if (useCompact) {
      const compactPayload = await buildCompactItemUpdate(refreshedBatch || batch, submissionId)
      return ok(res, 200, compactPayload)
    }

    const [hydrated] = await hydrateBatches([refreshedBatch || batch])
    return ok(res, 200, hydrated)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function buildBatchProgressPayload(batch) {
  const plain = batch.toObject ? batch.toObject() : { ...batch }
  const items = Array.isArray(plain.items) ? plain.items : []
  const [jobs, evalDocs, cooldown] = await Promise.all([
    BatchJob.find({ batchId: plain._id }).lean(),
    Evaluation.find({ submissionId: { $in: items.map((i) => i.submissionId) } })
      .select('submissionId status aiSuggestedMarks finalMarks facilitatorMarks')
      .lean(),
    figmaEvidenceCache.getActiveCooldown(),
  ])

  const jobBySubId = new Map(jobs.map((j) => [idStr(j.submissionId), j]))
  const evalBySubId = new Map(evalDocs.map((e) => [idStr(e.submissionId), e]))

  const compactItems = items.map((it) => {
    const sid = idStr(it.submissionId)
    const job = jobBySubId.get(sid)
    const ev = evalBySubId.get(sid)
    return {
      submissionId: sid,
      reevaluationRequestId: it.reevaluationRequestId ? idStr(it.reevaluationRequestId) : null,
      aiStatus: it.aiStatus || 'pending',
      jobState: job?.state || null,
      attemptCount: job?.attemptCount || 0,
      retryEligible: Boolean(job?.retryEligible),
      nextEligibleAt: job?.nextEligibleAt || null,
      errorCategory: job?.errorCategory || it.errorCategory || '',
      errorMessage: job?.errorMessage || it.errorMessage || '',
      processedAt: it.processedAt || job?.completedAt || null,
      evaluationStatus: ev?.status || null,
      aiSuggestedMarks: ev?.aiSuggestedMarks ?? null,
      finalMarks: ev?.finalMarks ?? null,
    }
  })

  const queuedCount = compactItems.filter((i) => i.jobState === 'queued').length
  const processingCount = compactItems.filter((i) => i.jobState === 'processing' || i.aiStatus === 'processing').length
  const deferredCount = compactItems.filter((i) => i.jobState === 'deferred').length
  const completedCount = compactItems.filter((i) => i.aiStatus === 'review_required' || i.jobState === 'completed').length
  const failedCount = compactItems.filter((i) => i.aiStatus === 'failed' || i.jobState === 'failed').length
  const skippedCount = compactItems.filter((i) => i.aiStatus === 'skipped_finalized' || i.jobState === 'skipped_finalized').length
  const academicFinalizedCount = compactItems.filter((i) => i.evaluationStatus === 'approved').length

  const activeJobsRemaining = queuedCount + processingCount + deferredCount
  const isTerminal = !['processing', 'pending'].includes(plain.status) && activeJobsRemaining === 0

  return {
    id: idStr(plain._id),
    _id: plain._id,
    status: plain.status,
    batchMode: plain.batchMode || 'initial',
    totalCount: compactItems.length,
    queuedCount,
    processingCount,
    deferredCount,
    completedCount,
    failedCount,
    skippedCount,
    academicFinalizedCount,
    remainingCount: activeJobsRemaining,
    isTerminal,
    cooldownActive: Boolean(cooldown?.active),
    cooldownMessage: cooldown?.active ? cooldown.error : '',
    items: compactItems,
  }
}

async function scheduleBatchJobs(batch, { includeFailed = false, forceRefresh = false, preferUploadedEvidence = false } = {}) {
  const items = Array.isArray(batch.items) ? batch.items : []
  const subIds = items.map((i) => i.submissionId)

  const [evalDocs, reevalDocs] = await Promise.all([
    Evaluation.find({ submissionId: { $in: subIds } }).select('submissionId status').lean(),
    batch.batchMode === 'reevaluation'
      ? ReevaluationRequest.find({ _id: { $in: items.map((i) => i.reevaluationRequestId).filter(Boolean) } }).select('_id status').lean()
      : [],
  ])
  const evalMap = new Map(evalDocs.map((e) => [idStr(e.submissionId), e]))
  const reevalMap = new Map(reevalDocs.map((r) => [idStr(r._id), r]))

  const now = new Date()
  const bulkOps = []
  for (const it of items) {
    const sid = idStr(it.submissionId)
    if (it.aiStatus === 'review_required' || it.aiStatus === 'skipped_finalized') continue
    if (it.aiStatus === 'failed' && !includeFailed) continue

    const isFinalized =
      batch.batchMode === 'reevaluation'
        ? !['pending', 'under_review'].includes(reevalMap.get(idStr(it.reevaluationRequestId))?.status)
        : evalMap.get(sid)?.status === 'approved'

    if (isFinalized) {
      it.aiStatus = 'skipped_finalized'
      continue
    }

    const setOnInsert = {
      batchId: batch._id,
      submissionId: it.submissionId,
      reevaluationRequestId: it.reevaluationRequestId || null,
      assignmentId: batch.assignmentId,
      createdBy: batch.createdBy,
      batchMode: batch.batchMode || 'initial',
      queuedAt: now,
      maxAttempts: 2,
      retryEligible: false,
    }
    if (!includeFailed) {
      setOnInsert.state = 'queued'
      setOnInsert.attemptCount = 0
      setOnInsert.nextEligibleAt = null
      setOnInsert.errorCategory = ''
      setOnInsert.errorMessage = ''
      setOnInsert.options = { forceRefresh, preferUploadedEvidence }
    }

    const update = { $setOnInsert: setOnInsert }
    if (includeFailed) {
      update.$set = {
        state: 'queued',
        attemptCount: 0,
        nextEligibleAt: null,
        errorCategory: '',
        errorMessage: '',
        options: { forceRefresh, preferUploadedEvidence },
      }
    }

    const filter = includeFailed
      ? { batchId: batch._id, submissionId: it.submissionId, state: { $nin: ['completed', 'skipped_finalized'] } }
      : { batchId: batch._id, submissionId: it.submissionId }

    bulkOps.push({
      updateOne: {
        filter,
        update,
        upsert: true,
      },
    })
  }

  if (bulkOps.length > 0) {
    try {
      await BatchJob.bulkWrite(bulkOps, { ordered: false })
    } catch (err) {
      const writeErrors = Array.isArray(err?.writeErrors) ? err.writeErrors : []
      const onlyDuplicateKeys = writeErrors.length > 0 && writeErrors.every((we) => we?.code === 11000)
      if (!onlyDuplicateKeys && err?.code !== 11000) {
        throw err
      }
    }
  }

  return bulkOps.length
}

async function assertActiveFacilitatorAndAssignment(req, batch) {
  if (mongoose.connection?.readyState !== 1 || !mongoose.connection?.db) {
    return null
  }
  const [facDoc, asgDoc] = await Promise.all([
    User.findById(req.user.userId).select('role isActive courseId cohort enrolledCourseIds').lean(),
    Assignment.findById(batch.assignmentId).select('_id createdBy courseId cohort').lean(),
  ])
  if (!facDoc || facDoc.role !== 'facilitator' || facDoc.isActive === false) {
    return { statusCode: 403, message: 'Facilitator account is disabled or unauthorized' }
  }
  if (!asgDoc) {
    return { statusCode: 404, message: 'Target assignment no longer exists' }
  }
  if (String(asgDoc.createdBy) !== String(batch.createdBy)) {
    return { statusCode: 403, message: 'Facilitator no longer owns the target assignment for this batch' }
  }
  if (
    asgDoc.courseId &&
    Array.isArray(facDoc.enrolledCourseIds) &&
    facDoc.enrolledCourseIds.length > 0 &&
    !facDoc.enrolledCourseIds.includes(asgDoc.courseId)
  ) {
    return { statusCode: 403, message: 'Facilitator is not authorized for the target assignment course' }
  }
  if (asgDoc.cohort && facDoc.cohort && asgDoc.cohort !== facDoc.cohort) {
    return { statusCode: 403, message: 'Facilitator is not authorized for the target assignment cohort' }
  }
  return null
}

async function startBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    if (batch.status === 'completed') {
      return fail(res, 409, 'Completed batches cannot be restarted')
    }
    const authErr = await assertActiveFacilitatorAndAssignment(req, batch)
    if (authErr) return fail(res, authErr.statusCode, authErr.message)

    await scheduleBatchJobs(batch, {
      includeFailed: Boolean(req.body?.includeFailed),
      forceRefresh: Boolean(req.body?.forceRefresh),
      preferUploadedEvidence: Boolean(req.body?.preferUploadedEvidence),
    })

    batch.status = 'processing'
    await batch.save()
    await syncBatchStatusFromJobs(batch._id)
    nudgeDefaultBatchWorker()

    const refreshed = await BatchEvaluation.findById(batch._id)
    const progress = await buildBatchProgressPayload(refreshed || batch)
    return ok(res, 202, progress)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getBatchProgress(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id).lean()
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (String(batch.createdBy) !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    const progress = await buildBatchProgressPayload(batch)
    return ok(res, 200, progress)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function pauseBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    if (batch.status === 'completed') {
      return fail(res, 409, 'Completed batches cannot be paused')
    }
    batch.status = 'paused'
    await batch.save()
    const progress = await buildBatchProgressPayload(batch)
    return ok(res, 200, progress)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function resumeBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    if (batch.status === 'completed') {
      return fail(res, 409, 'Completed batches cannot be resumed')
    }
    const authErr = await assertActiveFacilitatorAndAssignment(req, batch)
    if (authErr) return fail(res, authErr.statusCode, authErr.message)
    await scheduleBatchJobs(batch, { includeFailed: false })
    batch.status = 'processing'
    await batch.save()
    await syncBatchStatusFromJobs(batch._id)
    nudgeDefaultBatchWorker()

    const refreshed = await BatchEvaluation.findById(batch._id)
    const progress = await buildBatchProgressPayload(refreshed || batch)
    return ok(res, 202, progress)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function retryBatch(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid batch ID')
  try {
    const batch = await BatchEvaluation.findById(req.params.id)
    if (!batch) return fail(res, 404, 'Batch evaluation not found')
    if (batch.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this batch evaluation')
    }
    if (batch.status === 'completed') {
      return fail(res, 409, 'Completed batches cannot be retried')
    }
    const authErr = await assertActiveFacilitatorAndAssignment(req, batch)
    if (authErr) return fail(res, authErr.statusCode, authErr.message)

    const cooldown = await figmaEvidenceCache.getActiveCooldown()
    if (cooldown?.active && !req.body?.preferUploadedEvidence) {
      return res.status(429).json({
        success: false,
        message: cooldown.error || 'Figma API rate limit cooldown active. Please wait before retrying.',
        errorCategory: 'cooldown',
        retryAfterSeconds: cooldown.remainingSeconds,
      })
    }

    await scheduleBatchJobs(batch, {
      includeFailed: true,
      forceRefresh: Boolean(req.body?.forceRefresh),
      preferUploadedEvidence: Boolean(req.body?.preferUploadedEvidence),
    })

    batch.status = 'processing'
    await batch.save()
    await syncBatchStatusFromJobs(batch._id)
    nudgeDefaultBatchWorker()

    const refreshed = await BatchEvaluation.findById(batch._id)
    const progress = await buildBatchProgressPayload(refreshed || batch)
    return ok(res, 202, progress)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  buildBatchProgressPayload,
  createBatch,
  getBatch,
  getBatchProgress,
  listBatches,
  pauseBatch,
  processBatchItem,
  resumeBatch,
  retryBatch,
  scheduleBatchJobs,
  startBatch,
  updateBatch,
}
