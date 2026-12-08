/**
 * Reusable Server-Side Batch Item Processor (Phase 4D)
 *
 * Shared by both synchronous individual item processing (POST /api/batches/:id/process-item)
 * and the persistent server-side BatchWorkerService. Never calls Express HTTP routes internally.
 */

const mongoose = require('mongoose')
const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const { validateFigmaUrl } = require('./designUrlValidator')
const { computeEvidenceRevision } = require('./evidenceRevisionService')
const { withMongoTransaction } = require('./transactionHelper')
const {
  acquireProcessingLease,
  releaseProcessingLease,
  startLeaseHeartbeat,
  verifyProcessingLease,
} = require('./processingLeaseService')
const defaultFigmaInspector = require('./figmaInspector')
const defaultFigmaEvidenceCache = require('./figmaEvidenceCache')
const defaultEvaluationPreparer = require('./evaluationPreparer')

function idStr(val) {
  if (!val) return ''
  if (typeof val === 'object' && val._id) return String(val._id)
  return String(val)
}

function sanitizeProviderErrorMessage(msg) {
  return String(msg || 'Processing failed')
    .replace(/(?:AIza|figd_)[A-Za-z0-9_\-]{8,}/g, '[REDACTED_KEY]')
    .slice(0, 400)
}

function classifyProviderFailure({ statusCode, errorCategory, message, retryAfterSeconds } = {}) {
  const cat = String(errorCategory || '').toLowerCase()
  const msg = String(message || '').toLowerCase()

  if (cat === 'daily_quota' || /daily.*quota|quota exceeded|per day|perday|GenerateRequestsPerDay/i.test(msg)) {
    return { retryEligible: false, deferMs: 0, errorCategory: 'daily_quota' }
  }
  if (cat === 'auth_error' || statusCode === 401 || /api key|invalid.*token|unauthorized/i.test(msg)) {
    return { retryEligible: false, deferMs: 0, errorCategory: 'auth_error' }
  }
  if (cat === 'stale_evidence' || cat === 'invalid_evidence') {
    return { retryEligible: false, deferMs: 0, errorCategory: cat }
  }
  if (statusCode === 429 || cat === 'rate_limit' || cat === 'cooldown') {
    const secs = Number.isFinite(Number(retryAfterSeconds)) && Number(retryAfterSeconds) > 0
      ? Math.min(300, Math.ceil(Number(retryAfterSeconds)))
      : 30
    return { retryEligible: true, deferMs: secs * 1000, errorCategory: 'rate_limit' }
  }
  if (statusCode === 409 || cat === 'lease_conflict' || cat === 'lease_expired') {
    return { retryEligible: true, deferMs: 5000, errorCategory: cat || 'lease_conflict' }
  }
  if (
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    cat === 'timeout' ||
    cat === 'transient' ||
    cat === 'provider_error'
  ) {
    return { retryEligible: true, deferMs: 10000, errorCategory: cat || 'transient' }
  }
  return { retryEligible: false, deferMs: 0, errorCategory: cat || 'permanent' }
}

async function updateBatchEmbeddedItem(batchOrId, submissionId, fields) {
  const isDoc = batchOrId && typeof batchOrId === 'object' && batchOrId._id
  const batchId = isDoc ? batchOrId._id : batchOrId

  if (isDoc && Array.isArray(batchOrId.items)) {
    const targetItem = batchOrId.items.find((i) => idStr(i.submissionId) === String(submissionId))
    if (targetItem) {
      Object.assign(targetItem, fields)
    }
  }

  const hasLiveDb = mongoose.connection?.readyState === 1 && Boolean(mongoose.connection?.db)
  if (!hasLiveDb && isDoc && typeof batchOrId.save === 'function') {
    await batchOrId.save()
    return
  }

  const setObj = {}
  for (const [k, v] of Object.entries(fields)) {
    setObj[`items.$.${k}`] = v
  }
  await BatchEvaluation.updateOne(
    { _id: batchId, 'items.submissionId': submissionId },
    { $set: setObj },
  )
}

async function resolveLean(queryOrPromise) {
  if (!queryOrPromise) return null
  return typeof queryOrPromise.lean === 'function' ? queryOrPromise.lean() : queryOrPromise
}

async function syncSubmissionAndStatus(submissionId, status, session = null) {
  const updateOpts = session ? { session } : {}
  await Submission.updateOne({ _id: submissionId }, { $set: { status } }, updateOpts)
}

async function executeBatchItem({
  batch,
  submissionId,
  reevaluationRequestId = null,
  options = {},
  deps = {},
} = {}) {
  const figmaInspector = deps.figmaInspector || defaultFigmaInspector
  const figmaEvidenceCache = deps.figmaEvidenceCache || defaultFigmaEvidenceCache
  const evaluationPreparer = deps.evaluationPreparer || defaultEvaluationPreparer
  const geminiService = deps.geminiService || null
  const executeAiReevaluationForRequest =
    deps.executeAiReevaluationForRequest ||
    require('../controllers/reevaluationController').executeAiReevaluationForRequest

  const [submission, assignment] = await Promise.all([
    Submission.findById(submissionId),
    Assignment.findById(batch.assignmentId),
  ])
  if (!submission) {
    return {
      ok: false,
      statusCode: 404,
      outcomeType: 'failed',
      retryEligible: false,
      deferMs: 0,
      errorCategory: 'not_found',
      error: 'Submission not found',
    }
  }
  if (!assignment) {
    return {
      ok: false,
      statusCode: 404,
      outcomeType: 'failed',
      retryEligible: false,
      deferMs: 0,
      errorCategory: 'not_found',
      error: 'Assignment not found',
    }
  }

  // Re-evaluation batch mode
  if (batch.batchMode === 'reevaluation') {
    const item = (batch.items || []).find((i) => idStr(i.submissionId) === String(submissionId))
    const targetReevalId = reevaluationRequestId || item?.reevaluationRequestId
    const reevalDoc = targetReevalId
      ? await ReevaluationRequest.findById(targetReevalId)
      : await ReevaluationRequest.findOne({
          submissionId: submission._id,
          assignmentId: assignment._id,
        }).sort({ createdAt: -1 })

    if (!reevalDoc) {
      return {
        ok: false,
        statusCode: 404,
        outcomeType: 'failed',
        retryEligible: false,
        deferMs: 0,
        errorCategory: 'not_found',
        error: 'Re-evaluation request not found for this batch item',
      }
    }

    if (!['pending', 'under_review'].includes(reevalDoc.status)) {
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'skipped_finalized',
        errorMessage: '',
        errorCategory: '',
        errorDetails: '',
      })
      return { ok: true, statusCode: 200, outcomeType: 'skipped_finalized', retryEligible: false, deferMs: 0 }
    }

    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'processing',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
    })

    const outcome = await executeAiReevaluationForRequest(reevalDoc, {
      forceRefresh: Boolean(options.forceRefresh),
      preferUploadedEvidence: Boolean(options.preferUploadedEvidence),
      geminiService,
    })

    if (!outcome.ok) {
      const classified = classifyProviderFailure({
        statusCode: outcome.statusCode,
        errorCategory: outcome.errorCategory,
        message: outcome.error,
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
      const cleanError = sanitizeProviderErrorMessage(outcome.error || 'AI re-evaluation failed')
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'failed',
        errorMessage: cleanError,
        errorCategory: classified.errorCategory,
        processedAt: new Date(),
      })
      return {
        ok: false,
        statusCode: outcome.statusCode || 502,
        outcomeType: classified.retryEligible ? 'deferred' : 'failed',
        retryEligible: classified.retryEligible,
        deferMs: classified.deferMs,
        errorCategory: classified.errorCategory,
        error: cleanError,
      }
    }

    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'review_required',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
      processedAt: new Date(),
    })
    return { ok: true, statusCode: 200, outcomeType: 'completed', retryEligible: false, deferMs: 0 }
  }

  // Initial evaluation batch mode
  const existingEval = await resolveLean(Evaluation.findOne({ submissionId: submission._id }))
  if (existingEval && existingEval.status === 'approved') {
    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'skipped_finalized',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
    })
    await syncSubmissionAndStatus(submission._id, 'evaluated')
    return { ok: true, statusCode: 200, outcomeType: 'skipped_finalized', retryEligible: false, deferMs: 0 }
  }

  const targetEvidenceRevisionForRecovery = submission.evidenceRevision || computeEvidenceRevision(submission)
  if (
    options.isLeaseRecovery &&
    !options.forceRefresh &&
    existingEval &&
    existingEval.status === 'ai_review_complete' &&
    existingEval.evaluatedEvidenceRevision === targetEvidenceRevisionForRecovery
  ) {
    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'review_required',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
      processedAt: new Date(),
    })
    return { ok: true, statusCode: 200, outcomeType: 'recovered_existing_draft', retryEligible: false, deferMs: 0 }
  }

  const leaseKey = `submission_ai:${String(submission._id)}`
  const leaseResult = await acquireProcessingLease({
    leaseKey,
    resourceType: 'submission_ai',
    resourceId: String(submission._id),
    operationType: 'batch_ai_draft',
  })

  if (!leaseResult.acquired) {
    return {
      ok: false,
      statusCode: 409,
      outcomeType: 'deferred',
      retryEligible: true,
      deferMs: 5000,
      errorCategory: 'lease_conflict',
      error: 'AI evaluation is already in progress for this submission',
    }
  }

  const { ownerToken } = leaseResult
  const stopHeartbeat = startLeaseHeartbeat({ leaseKey, ownerToken })
  let leaseErrorMsg = ''

  try {
    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'processing',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
    })

    let rubric = assignment.rubricId ? await resolveLean(Rubric.findById(assignment.rubricId)) : null
    if (!rubric) {
      rubric = await resolveLean(Rubric.findOne({ assignmentId: assignment._id }))
    }
    const criteria = rubric?.criteria || []

    let inspectionResult = null
    const targetEvidenceRevision = submission.evidenceRevision || computeEvidenceRevision(submission)
    const designUrl = submission.figmaUrl || submission.figjamUrl || ''
    const figmaValidation = validateFigmaUrl(designUrl, { optional: true })
    const hasUploadedPluginEvidence = Boolean(submission.alternativeEvidence && submission.alternativeEvidence.ok)
    const cooldownState = await figmaEvidenceCache.getActiveCooldown()

    if (hasUploadedPluginEvidence && (options.preferUploadedEvidence || cooldownState.active || !process.env.FIGMA_ACCESS_TOKEN)) {
      inspectionResult = submission.alternativeEvidence
    } else if (figmaValidation.isValid && figmaValidation.fileKey) {
      inspectionResult = await figmaInspector.inspectFigmaDesign(designUrl, {
        includeImages: true,
        studentId: submission.studentId,
        submissionId: submission._id,
        assignmentId: assignment._id,
        submissionSubmittedAt: submission.submittedAt,
        forceRefresh: Boolean(options.forceRefresh),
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
      geminiService,
      scoringPrecision: rubric?.scoringPrecision || 'integer',
    })

    if (draftData.error) {
      const classified = classifyProviderFailure({
        statusCode: draftData.statusCode,
        errorCategory: draftData.errorCategory,
        message: draftData.error,
        retryAfterSeconds: draftData.retryAfterSeconds,
      })
      const cleanError = sanitizeProviderErrorMessage(draftData.error)
      leaseErrorMsg = cleanError
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'failed',
        errorMessage: cleanError,
        errorCategory: classified.errorCategory,
        errorDetails: String(draftData.errorDetails || '').slice(0, 400),
        processedAt: new Date(),
      })
      return {
        ok: false,
        statusCode: draftData.statusCode || 502,
        outcomeType: classified.retryEligible ? 'deferred' : 'failed',
        retryEligible: classified.retryEligible,
        deferMs: classified.deferMs,
        errorCategory: classified.errorCategory,
        errorDetails: draftData.errorDetails || '',
        error: cleanError,
      }
    }

    const aiDraftFields = {
      rubricId: rubric?._id || undefined,
      criteriaResults: draftData.criteriaResults,
      aiSuggestedMarks: draftData.aiSuggestedMarks,
      aiFeedback: draftData.aiFeedback,
      inspectionMetadata: draftData.inspectionMetadata,
      evidenceSummary: draftData.evidenceSummary,
      scoringMode: draftData.scoringMode,
      model: draftData.model,
      pipelineVersion: draftData.pipelineVersion || 2,
      evaluatedEvidenceRevision: targetEvidenceRevision,
      isStale: false,
      status: 'ai_review_complete',
    }

    const persistOutcome = await withMongoTransaction(async (session) => {
      const leaseValid = await verifyProcessingLease({ leaseKey, ownerToken, session })
      if (!leaseValid) return { leaseLost: true }

      const subQuery = Submission.findById(submission._id)
      const latestSub = subQuery && typeof subQuery.session === 'function' ? await subQuery.session(session) : await subQuery
      const latestRevision = latestSub ? latestSub.evidenceRevision || computeEvidenceRevision(latestSub) : null
      if (!latestSub || latestRevision !== targetEvidenceRevision) {
        return { stale: true }
      }

      const evalQuery = Evaluation.findOne({ submissionId: submission._id })
      let evalDoc = evalQuery && typeof evalQuery.session === 'function' ? await evalQuery.session(session) : await evalQuery
      if (evalDoc && evalDoc.status === 'approved') {
        return { skippedFinalized: true, evaluation: evalDoc }
      }

      if (evalDoc) {
        if (typeof Evaluation.findOneAndUpdate === 'function') {
          const atomicUpdated = await Evaluation.findOneAndUpdate(
            { _id: evalDoc._id, status: { $ne: 'approved' } },
            { $set: aiDraftFields },
            { new: true, session },
          )
          if (!atomicUpdated) {
            return { skippedFinalized: true }
          }
          evalDoc = atomicUpdated
        } else {
          Object.assign(evalDoc, aiDraftFields)
          await evalDoc.save({ session })
        }
      } else {
        const created = await Evaluation.create(
          [
            {
              submissionId: submission._id,
              assignmentId: assignment._id,
              studentId: submission.studentId,
              ...aiDraftFields,
            },
          ],
          { session },
        )
        evalDoc = Array.isArray(created) ? created[0] : created
      }

      await syncSubmissionAndStatus(submission._id, 'ai_review_complete', session)
      return { evaluation: evalDoc }
    })

    if (persistOutcome.leaseLost) {
      leaseErrorMsg = 'Processing lease expired or reclaimed; stale AI draft discarded.'
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'failed',
        errorMessage: leaseErrorMsg,
        errorCategory: 'lease_expired',
        processedAt: new Date(),
      })
      return {
        ok: false,
        statusCode: 409,
        outcomeType: 'deferred',
        retryEligible: true,
        deferMs: 5000,
        errorCategory: 'lease_expired',
        error: leaseErrorMsg,
      }
    }

    if (persistOutcome.stale) {
      leaseErrorMsg = 'Submission evidence changed during AI processing; regenerate required.'
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'failed',
        errorMessage: leaseErrorMsg,
        errorCategory: 'stale_evidence',
        processedAt: new Date(),
      })
      return {
        ok: false,
        statusCode: 409,
        outcomeType: 'failed',
        retryEligible: false,
        deferMs: 0,
        errorCategory: 'stale_evidence',
        error: leaseErrorMsg,
      }
    }

    if (persistOutcome.skippedFinalized) {
      await updateBatchEmbeddedItem(batch, submission._id, {
        aiStatus: 'skipped_finalized',
        errorMessage: '',
        errorCategory: '',
        errorDetails: '',
      })
      return { ok: true, statusCode: 200, outcomeType: 'skipped_finalized', retryEligible: false, deferMs: 0 }
    }

    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'review_required',
      errorMessage: '',
      errorCategory: '',
      errorDetails: '',
      processedAt: new Date(),
    })
    return { ok: true, statusCode: 200, outcomeType: 'completed', retryEligible: false, deferMs: 0 }
  } catch (err) {
    const classified = classifyProviderFailure({
      statusCode: err?.statusCode,
      errorCategory: err?.errorCategory,
      message: err?.message,
    })
    leaseErrorMsg = sanitizeProviderErrorMessage(err?.message || 'Batch item processing failed')
    await updateBatchEmbeddedItem(batch, submission._id, {
      aiStatus: 'failed',
      errorMessage: leaseErrorMsg,
      errorCategory: classified.errorCategory,
      processedAt: new Date(),
    }).catch(() => {})
    return {
      ok: false,
      statusCode: err?.statusCode || 500,
      outcomeType: classified.retryEligible ? 'deferred' : 'failed',
      retryEligible: classified.retryEligible,
      deferMs: classified.deferMs,
      errorCategory: classified.errorCategory,
      error: leaseErrorMsg,
    }
  } finally {
    stopHeartbeat()
    await releaseProcessingLease({ leaseKey, ownerToken, lastError: leaseErrorMsg }).catch(() => {})
  }
}

module.exports = {
  classifyProviderFailure,
  executeBatchItem,
  sanitizeProviderErrorMessage,
  updateBatchEmbeddedItem,
}
