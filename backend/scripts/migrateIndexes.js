/**
 * Safe, Repeatable Index Migration Script (SEC-05)
 *
 * Defaults to --dry-run (strictly read-only). Pass --apply ONLY after reviewing
 * dry-run output and obtaining explicit deployment approval.
 *
 * Usage:
 *   node scripts/migrateIndexes.js --dry-run
 *   node scripts/migrateIndexes.js --apply
 */

require('dotenv').config()
const mongoose = require('mongoose')
const Evaluation = require('../models/Evaluation')
const Rubric = require('../models/Rubric')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Submission = require('../models/Submission')
const Assignment = require('../models/Assignment')
const BatchEvaluation = require('../models/BatchEvaluation')
const BatchJob = require('../models/BatchJob')
const RevokedToken = require('../models/RevokedToken')
const FigmaEvidenceCache = require('../models/FigmaEvidenceCache')
const FigmaRateLimitState = require('../models/FigmaRateLimitState')
const ProcessingLease = require('../models/ProcessingLease')

const applyMode = process.argv.includes('--apply')

async function runPreflightDuplicateChecks() {
  const [dupEvals, dupRubrics, dupAppeals, dupRevoked, dupCacheKeys, dupRateKeys, dupLeases] = await Promise.all([
    Evaluation.aggregate([
      { $group: { _id: '$submissionId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } },
    ]),
    Rubric.aggregate([
      { $match: { assignmentId: { $type: 'objectId' } } },
      { $group: { _id: '$assignmentId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } },
    ]),
    ReevaluationRequest.aggregate([
      { $match: { status: { $in: ['pending', 'under_review'] } } },
      { $group: { _id: '$evaluationId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } },
    ]),
    RevokedToken.aggregate([
      { $group: { _id: '$jti', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).catch(() => []),
    FigmaEvidenceCache.aggregate([
      { $group: { _id: '$cacheKey', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).catch(() => []),
    FigmaRateLimitState.aggregate([
      { $group: { _id: '$key', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).catch(() => []),
    ProcessingLease.aggregate([
      { $group: { _id: '$leaseKey', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).catch(() => []),
  ])

  return { dupEvals, dupRubrics, dupAppeals, dupRevoked, dupCacheKeys, dupRateKeys, dupLeases }
}

async function main() {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not configured.')
    process.exit(1)
  }

  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false })
  const db = mongoose.connection.db
  const buildInfo = await db.admin().command({ buildInfo: 1 })
  console.log(`Connected to MongoDB ${buildInfo.version} (mode: ${applyMode ? 'APPLY' : 'DRY-RUN'})`)

  const { dupEvals, dupRubrics, dupAppeals, dupRevoked, dupCacheKeys, dupRateKeys, dupLeases } = await runPreflightDuplicateChecks()
  if (
    dupEvals.length > 0 ||
    dupRubrics.length > 0 ||
    dupAppeals.length > 0 ||
    dupRevoked.length > 0 ||
    dupCacheKeys.length > 0 ||
    dupRateKeys.length > 0 ||
    dupLeases.length > 0
  ) {
    console.error('ABORTED: Duplicate records detected that block unique index creation:', {
      duplicateEvaluationsBySubmission: dupEvals.length,
      duplicateRubricsByAssignment: dupRubrics.length,
      duplicateActiveAppealsByEvaluation: dupAppeals.length,
      duplicateRevokedTokens: dupRevoked.length,
      duplicateEvidenceCacheKeys: dupCacheKeys.length,
      duplicateRateLimitKeys: dupRateKeys.length,
      duplicateProcessingLeases: dupLeases.length,
    })
    await mongoose.disconnect()
    process.exit(1)
  }

  console.log('Preflight duplicate checks passed: 0 conflicts found.')

  const safeListIndexes = async (Model) => {
    try {
      return await Model.collection.indexes()
    } catch {
      return []
    }
  }

  const [evalIndexes, rubricIndexes, reevalIndexes, subIndexes, asgIndexes, batchIndexes, batchJobIndexes, revokedIndexes, cacheIndexes, rateLimitIndexes, leaseIndexes] =
    await Promise.all([
      safeListIndexes(Evaluation),
      safeListIndexes(Rubric),
      safeListIndexes(ReevaluationRequest),
      safeListIndexes(Submission),
      safeListIndexes(Assignment),
      safeListIndexes(BatchEvaluation),
      safeListIndexes(BatchJob),
      safeListIndexes(RevokedToken),
      safeListIndexes(FigmaEvidenceCache),
      safeListIndexes(FigmaRateLimitState),
      safeListIndexes(ProcessingLease),
    ])

  const plan = []

  // 1. Evaluation: convert non-unique submissionId_1 to unique via collMod (MongoDB 6.0+ non-destructive) or createIndex
  const existingEvalSubIdx = evalIndexes.find((i) => i.name === 'submissionId_1')
  if (!existingEvalSubIdx) {
    plan.push({
      collection: 'evaluations',
      action: 'createIndex',
      spec: { submissionId: 1 },
      options: { unique: true, name: 'submissionId_1' },
    })
  } else if (!existingEvalSubIdx.unique) {
    plan.push({
      collection: 'evaluations',
      action: 'collMod_unique',
      indexName: 'submissionId_1',
    })
  }

  // 2. Rubric: add partial unique index with distinct name (preserves existing assignmentId_1 query index)
  const hasRubricPartialUnique = rubricIndexes.some((i) => i.unique && i.key?.assignmentId === 1)
  if (!hasRubricPartialUnique) {
    plan.push({
      collection: 'rubrics',
      action: 'createIndex',
      spec: { assignmentId: 1 },
      options: {
        unique: true,
        name: 'uniq_rubric_per_assignment',
        partialFilterExpression: { assignmentId: { $type: 'objectId' } },
      },
    })
  }

  // 3. ReevaluationRequest: add partial unique index for active appeals (preserves existing evaluationId_1 index)
  const hasActiveAppealPartialUnique = reevalIndexes.some((i) => i.unique && i.key?.evaluationId === 1)
  if (!hasActiveAppealPartialUnique) {
    plan.push({
      collection: 'reevaluationrequests',
      action: 'createIndex',
      spec: { evaluationId: 1 },
      options: {
        unique: true,
        name: 'uniq_active_appeal_per_evaluation',
        partialFilterExpression: { status: { $in: ['pending', 'under_review'] } },
      },
    })
  }

  // 4. Submission: non-unique multi-attempt query index
  const hasSubAttemptIdx = subIndexes.some((i) => i.key?.assignmentId === 1 && i.key?.studentId === 1)
  if (!hasSubAttemptIdx) {
    plan.push({
      collection: 'submissions',
      action: 'createIndex',
      spec: { assignmentId: 1, studentId: 1, submittedAt: -1 },
      options: { name: 'idx_submission_assignment_student_attempt' },
    })
  }

  // 5. RevokedToken: unique jti + TTL expiresAt (expireAfterSeconds: 0)
  if (!revokedIndexes.some((i) => i.unique && i.key?.jti === 1)) {
    plan.push({
      collection: 'revokedtokens',
      action: 'createIndex',
      spec: { jti: 1 },
      options: { unique: true, name: 'uniq_revoked_token_jti' },
    })
  }
  if (!revokedIndexes.some((i) => i.key?.expiresAt === 1 && i.expireAfterSeconds === 0)) {
    plan.push({
      collection: 'revokedtokens',
      action: 'createIndex',
      spec: { expiresAt: 1 },
      options: { expireAfterSeconds: 0, name: 'ttl_revoked_token_expiresAt' },
    })
  }

  // 6. FigmaEvidenceCache: unique cacheKey + compound lookup + expiresAt index
  if (!cacheIndexes.some((i) => i.unique && i.key?.cacheKey === 1)) {
    plan.push({
      collection: 'figmaevidencecaches',
      action: 'createIndex',
      spec: { cacheKey: 1 },
      options: { unique: true, name: 'uniq_figma_cache_key' },
    })
  }
  if (!cacheIndexes.some((i) => i.key?.fileKey === 1 && i.key?.nodeScope === 1 && i.key?.ownerScope === 1)) {
    plan.push({
      collection: 'figmaevidencecaches',
      action: 'createIndex',
      spec: { fileKey: 1, nodeScope: 1, ownerScope: 1 },
      options: { name: 'idx_figma_cache_scope' },
    })
  }
  if (!cacheIndexes.some((i) => i.key?.expiresAt === 1)) {
    plan.push({
      collection: 'figmaevidencecaches',
      action: 'createIndex',
      spec: { expiresAt: 1 },
      options: { name: 'idx_figma_cache_expiresAt' },
    })
  }

  // 7. FigmaRateLimitState: unique key
  if (!rateLimitIndexes.some((i) => i.unique && i.key?.key === 1)) {
    plan.push({
      collection: 'figmaratelimitstates',
      action: 'createIndex',
      spec: { key: 1 },
      options: { unique: true, name: 'uniq_figma_rate_limit_key' },
    })
  }

  // 8. ProcessingLease: unique leaseKey + status/expiresAt + resource lookup (non-TTL; validity checked in query)
  if (!leaseIndexes.some((i) => i.unique && i.key?.leaseKey === 1)) {
    plan.push({
      collection: 'processingleases',
      action: 'createIndex',
      spec: { leaseKey: 1 },
      options: { unique: true, name: 'uniq_processing_lease_key' },
    })
  }
  if (!leaseIndexes.some((i) => i.key?.status === 1 && i.key?.expiresAt === 1)) {
    plan.push({
      collection: 'processingleases',
      action: 'createIndex',
      spec: { status: 1, expiresAt: 1 },
      options: { name: 'idx_processing_lease_status_expiresAt' },
    })
  }
  if (!leaseIndexes.some((i) => i.key?.resourceType === 1 && i.key?.resourceId === 1)) {
    plan.push({
      collection: 'processingleases',
      action: 'createIndex',
      spec: { resourceType: 1, resourceId: 1 },
      options: { name: 'idx_processing_lease_resource' },
    })
  }

  // 9. Phase 4C Additive Query & Sort Indexes (PERF-02)
  const addIndexIfMissing = (existingList, collection, spec, name) => {
    const keysMatch = (idx) => {
      const idxEntries = Object.entries(idx.key || {})
      const specEntries = Object.entries(spec)
      if (idxEntries.length !== specEntries.length) return false
      return specEntries.every(([k, v], i) => idxEntries[i][0] === k && idxEntries[i][1] === v)
    }
    if (!existingList.some((i) => i.name === name || keysMatch(i))) {
      plan.push({ collection, action: 'createIndex', spec, options: { name } })
    }
  }

  // Submissions
  addIndexIfMissing(subIndexes, 'submissions', { studentId: 1, submittedAt: -1 }, 'idx_sub_student_submittedAt')
  addIndexIfMissing(subIndexes, 'submissions', { assignmentId: 1, status: 1, submittedAt: -1 }, 'idx_sub_assignment_status_submittedAt')
  addIndexIfMissing(subIndexes, 'submissions', { status: 1, createdAt: -1 }, 'idx_sub_status_createdAt')

  // Evaluations
  addIndexIfMissing(evalIndexes, 'evaluations', { assignmentId: 1, status: 1, updatedAt: -1 }, 'idx_eval_assignment_status_updatedAt')
  addIndexIfMissing(evalIndexes, 'evaluations', { studentId: 1, status: 1, updatedAt: -1 }, 'idx_eval_student_status_updatedAt')
  addIndexIfMissing(evalIndexes, 'evaluations', { status: 1, updatedAt: -1 }, 'idx_eval_status_updatedAt')

  // Assignments
  addIndexIfMissing(asgIndexes, 'assignments', { createdBy: 1, createdAt: -1 }, 'idx_asg_createdBy_createdAt')
  addIndexIfMissing(asgIndexes, 'assignments', { courseId: 1, status: 1, createdAt: -1 }, 'idx_asg_course_status_createdAt')
  addIndexIfMissing(asgIndexes, 'assignments', { status: 1, createdAt: -1 }, 'idx_asg_status_createdAt')

  // Re-evaluation requests
  addIndexIfMissing(reevalIndexes, 'reevaluationrequests', { status: 1, createdAt: -1 }, 'idx_reeval_status_createdAt')
  addIndexIfMissing(reevalIndexes, 'reevaluationrequests', { assignmentId: 1, createdAt: -1 }, 'idx_reeval_assignment_createdAt')

  // Batch evaluations
  addIndexIfMissing(batchIndexes, 'batchevaluations', { createdBy: 1, batchMode: 1, status: 1, createdAt: -1 }, 'idx_batch_mode_status_createdAt')

  // 10. Phase 4D BatchJob Execution Indexes
  if (!batchJobIndexes.some((i) => i.unique && i.key?.batchId === 1 && i.key?.submissionId === 1)) {
    plan.push({
      collection: 'batchjobs',
      action: 'createIndex',
      spec: { batchId: 1, submissionId: 1 },
      options: { unique: true, name: 'uniq_batch_job_item' },
    })
  }
  addIndexIfMissing(batchJobIndexes, 'batchjobs', { state: 1, nextEligibleAt: 1, queuedAt: 1 }, 'idx_batch_job_claim')
  addIndexIfMissing(batchJobIndexes, 'batchjobs', { state: 1, leaseExpiresAt: 1 }, 'idx_batch_job_recovery')
  addIndexIfMissing(batchJobIndexes, 'batchjobs', { batchId: 1, state: 1 }, 'idx_batch_job_batch_state')

  console.log('Planned index operations:', JSON.stringify(plan, null, 2))

  if (!applyMode) {
    console.log('DRY-RUN complete. No indexes were created or modified.')
    await mongoose.disconnect()
    return
  }

  for (const step of plan) {
    if (step.action === 'collMod_unique') {
      await db.command({ collMod: step.collection, index: { name: step.indexName, prepareUnique: true } })
      await db.command({ collMod: step.collection, index: { name: step.indexName, unique: true } })
      console.log(`Converted ${step.collection}.${step.indexName} to unique in-place.`)
    } else if (step.action === 'createIndex') {
      await db.collection(step.collection).createIndex(step.spec, step.options)
      console.log(`Created index ${step.options.name} on ${step.collection}.`)
    }
  }

  console.log('Index migration applied successfully.')
  await mongoose.disconnect()
}

main().catch((err) => {
  console.error('Index migration failed:', err)
  process.exit(1)
})
