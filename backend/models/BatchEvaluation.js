const mongoose = require('mongoose')

const batchItemSchema = new mongoose.Schema(
  {
    submissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Submission',
      required: true,
    },
    reevaluationRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ReevaluationRequest',
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    aiStatus: {
      type: String,
      enum: ['pending', 'processing', 'review_required', 'failed', 'skipped_finalized'],
      default: 'pending',
    },
    errorMessage: {
      type: String,
      trim: true,
      default: '',
    },
    errorCategory: {
      type: String,
      trim: true,
      default: '',
    },
    errorDetails: {
      type: String,
      trim: true,
      default: '',
    },
    processedAt: {
      type: Date,
    },
  },
  { _id: false },
)

const batchEvaluationSchema = new mongoose.Schema(
  {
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
    rubricId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Rubric',
    },
    batchName: {
      type: String,
      trim: true,
      default: 'AI Pre-Review Batch',
    },
    batchMode: {
      type: String,
      enum: ['initial', 'reevaluation'],
      default: 'initial',
    },
    assignmentTitle: {
      type: String,
      trim: true,
      default: '',
    },
    courseId: {
      type: String,
      trim: true,
      default: 'course-uiux-101',
    },
    unitId: {
      type: String,
      trim: true,
      default: '',
    },
    unitTitle: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'paused', 'review_required', 'completed', 'cancelled', 'failed'],
      default: 'processing',
    },
    submissionIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Submission',
      },
    ],
    items: {
      type: [batchItemSchema],
      default: [],
    },
  },
  { timestamps: true },
)

batchEvaluationSchema.index({ createdBy: 1, assignmentId: 1, createdAt: -1 })

batchEvaluationSchema.pre('validate', function preventDuplicateBatchItems(next) {
  if (Array.isArray(this.items) && this.items.length > 0) {
    const seen = new Set()
    for (const item of this.items) {
      const key = `${String(item.submissionId)}::${item.reevaluationRequestId ? String(item.reevaluationRequestId) : ''}`
      if (seen.has(key)) {
        next(new Error('Duplicate submission or re-evaluation item in batch'))
        return
      }
      seen.add(key)
    }
  }
  next()
})

module.exports = mongoose.model('BatchEvaluation', batchEvaluationSchema)
