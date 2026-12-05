const mongoose = require('mongoose')

const figmaEvidenceCacheSchema = new mongoose.Schema(
  {
    cacheKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    fileKey: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    nodeScope: {
      type: String,
      required: true,
      default: '0:1',
      trim: true,
    },
    ownerScope: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    artifactVersion: {
      type: String,
      trim: true,
      default: null,
    },
    lastModified: {
      type: String,
      trim: true,
      default: null,
    },
    artifactKind: {
      type: String,
      trim: true,
      default: 'figma_design',
    },
    inspectionState: {
      type: String,
      required: true,
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    evidence: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    renderedImages: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    provenance: {
      source: {
        type: String,
        enum: ['live_api', 'persisted_submission_evidence'],
        default: 'live_api',
      },
      sourceSubmissionId: {
        type: String,
        trim: true,
      },
      sourceEvaluationId: {
        type: String,
        trim: true,
      },
      sourceAssignmentId: {
        type: String,
        trim: true,
      },
      originalInspectedAt: {
        type: Date,
      },
    },
    inspectedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    hitCount: {
      type: Number,
      default: 0,
    },
    lastHitAt: {
      type: Date,
    },
  },
  { timestamps: true },
)

figmaEvidenceCacheSchema.index({ fileKey: 1, nodeScope: 1, ownerScope: 1 })
figmaEvidenceCacheSchema.index({ expiresAt: 1 })

module.exports = mongoose.model('FigmaEvidenceCache', figmaEvidenceCacheSchema)
