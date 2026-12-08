const mongoose = require('mongoose')

const batchJobSchema = new mongoose.Schema(
  {
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BatchEvaluation',
      required: true,
    },
    submissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Submission',
      required: true,
    },
    reevaluationRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ReevaluationRequest',
      default: null,
    },
    assignmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Assignment',
      required: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    batchMode: {
      type: String,
      enum: ['initial', 'reevaluation'],
      default: 'initial',
    },
    state: {
      type: String,
      enum: ['queued', 'processing', 'deferred', 'completed', 'failed', 'skipped_finalized', 'cancelled'],
      default: 'queued',
    },
    attemptCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 2,
      min: 1,
      max: 5,
    },
    queuedAt: {
      type: Date,
      default: Date.now,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    heartbeatAt: {
      type: Date,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    nextEligibleAt: {
      type: Date,
      default: null,
    },
    retryEligible: {
      type: Boolean,
      default: false,
    },
    workerId: {
      type: String,
      default: '',
    },
    fencingToken: {
      type: String,
      default: '',
    },
    errorCategory: {
      type: String,
      default: '',
    },
    errorMessage: {
      type: String,
      default: '',
    },
    options: {
      forceRefresh: { type: Boolean, default: false },
      preferUploadedEvidence: { type: Boolean, default: false },
    },
  },
  {
    timestamps: true,
  },
)

// Declarative schemas preserved; live index deployment is managed via scripts/migrateIndexes.js (autoIndex: false).
batchJobSchema.index({ batchId: 1, submissionId: 1 }, { unique: true, name: 'uniq_batch_job_item' })
batchJobSchema.index({ state: 1, nextEligibleAt: 1, queuedAt: 1 }, { name: 'idx_batch_job_claim' })
batchJobSchema.index({ state: 1, leaseExpiresAt: 1 }, { name: 'idx_batch_job_recovery' })
batchJobSchema.index({ batchId: 1, state: 1 }, { name: 'idx_batch_job_batch_state' })

module.exports = mongoose.model('BatchJob', batchJobSchema)
