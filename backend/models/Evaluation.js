const mongoose = require('mongoose')

const criterionResultSchema = new mongoose.Schema(
  {
    criterionId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    criterionName: {
      type: String,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    maxMarks: {
      type: Number,
      min: 0,
    },
    assessable: {
      type: Boolean,
      default: true,
    },
    awardedMarks: {
      type: Number,
      min: 0,
      default: null,
    },
    weightage: {
      type: Number,
      min: 0,
    },
    checks: {
      type: [String],
      default: [],
    },
    automatedStatus: {
      type: String,
      enum: ['PASS', 'PARTIAL', 'MISSING', 'INSUFFICIENT_EVIDENCE'],
    },
    automatedNotes: {
      type: String,
      trim: true,
    },
    requiredEvidence: {
      type: String,
      trim: true,
    },
    availableEvidence: {
      type: String,
      trim: true,
    },
    evidenceRefs: {
      type: [String],
      default: [],
    },
    missingRequirements: {
      type: [String],
      default: [],
    },
    confidence: {
      type: String,
      trim: true,
    },
    facilitatorComment: {
      type: String,
      trim: true,
    },
  },
  { _id: true },
)

const criterionObservationSchema = new mongoose.Schema(
  {
    criterionName: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['PASS', 'PARTIAL', 'MISSING', 'INSUFFICIENT_EVIDENCE'],
    },
    observations: {
      type: [String],
      default: [],
    },
    missing: {
      type: [String],
      default: [],
    },
    suggestions: {
      type: [String],
      default: [],
    },
  },
  { _id: false },
)

const aiFeedbackSchema = new mongoose.Schema(
  {
    strengths: {
      type: [String],
      default: [],
    },
    missingRequirements: {
      type: [String],
      default: [],
    },
    improvements: {
      type: [String],
      default: [],
    },
    criterionObservations: {
      type: [criterionObservationSchema],
      default: [],
    },
    studentClaims: {
      type: [String],
      default: [],
    },
    systemLimitations: {
      type: [String],
      default: [],
    },
    verificationActions: {
      type: [String],
      default: [],
    },
    inspectionState: {
      type: String,
      trim: true,
    },
    coverageSummary: {
      type: mongoose.Schema.Types.Mixed,
    },
    relevanceAssessment: {
      type: mongoose.Schema.Types.Mixed,
    },
    completionStatus: {
      type: String,
      enum: ['NOT_STARTED', 'PARTIALLY_COMPLETED', 'COMPLETED', 'UNABLE_TO_ASSESS'],
    },
    qualityStatus: {
      type: String,
      enum: ['POOR', 'AVERAGE', 'GOOD', 'HIGH_QUALITY', 'UNABLE_TO_ASSESS'],
    },
    completionAssessment: {
      type: mongoose.Schema.Types.Mixed,
    },
    qualityAssessment: {
      type: mongoose.Schema.Types.Mixed,
    },
    mandatoryDeliverables: {
      type: mongoose.Schema.Types.Mixed,
    },
    screenshotCoverage: {
      type: mongoose.Schema.Types.Mixed,
    },
  },
  { _id: false },
)

const evaluationVersionSchema = new mongoose.Schema(
  {
    versionNumber: {
      type: Number,
      required: true,
    },
    finalMarks: {
      type: Number,
    },
    criteriaResults: {
      type: [criterionResultSchema],
      default: [],
    },
    facilitatorComments: {
      type: String,
      trim: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    reviewedAt: {
      type: Date,
    },
    pipelineVersion: {
      type: Number,
      default: 1,
    },
    resolutionNotes: {
      type: String,
      trim: true,
    },
    rubricSnapshot: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    evidenceProvenance: {
      type: mongoose.Schema.Types.Mixed,
    },
  },
  { _id: false, timestamps: true },
)

const evaluationSchema = new mongoose.Schema(
  {
    submissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Submission',
      required: true,
    },
    assignmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Assignment',
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    criteriaResults: {
      type: [criterionResultSchema],
      default: [],
    },
    aiFeedback: {
      type: aiFeedbackSchema,
    },
    aiSuggestedMarks: {
      type: Number,
      min: 0,
    },
    facilitatorMarks: {
      type: Number,
      min: 0,
    },
    finalMarks: {
      type: Number,
      min: 0,
    },
    facilitatorComments: {
      type: String,
      trim: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    status: {
      type: String,
      enum: ['draft', 'ai_review_complete', 'facilitator_review', 'approved'],
      default: 'draft',
    },
    reviewedAt: {
      type: Date,
    },
    pipelineVersion: {
      type: Number,
      default: 1,
    },
    inspectionMetadata: {
      provider: {
        type: String,
        trim: true,
      },
      status: {
        type: String,
        enum: [
          'success',
          'failed',
          'not_applicable',
          'empty',
          'partial',
          'inaccessible',
          'invalid',
          'unavailable',
          'unsupported',
        ],
      },
      inspectionState: {
        type: String,
        trim: true,
      },
      artifactKind: {
        type: String,
        trim: true,
      },
      fileKey: {
        type: String,
        trim: true,
      },
      documentName: {
        type: String,
        trim: true,
      },
      lastModified: {
        type: String,
        trim: true,
      },
      version: {
        type: String,
        trim: true,
      },
      error: {
        type: String,
        trim: true,
      },
      inspectedAt: {
        type: Date,
      },
      cacheHit: {
        type: Boolean,
        default: false,
      },
      evidenceSource: {
        type: String,
        trim: true,
      },
      provenance: {
        type: mongoose.Schema.Types.Mixed,
      },
      cooldownActive: {
        type: Boolean,
        default: false,
      },
      retryAfterSeconds: {
        type: Number,
      },
    },
    evidenceSummary: {
      totalNodesScanned: {
        type: Number,
      },
      nodesRetained: {
        type: Number,
      },
      totalFramesCount: {
        type: Number,
      },
      totalTextNodesCount: {
        type: Number,
      },
      totalComponentsCount: {
        type: Number,
      },
      stickyNotesCount: {
        type: Number,
      },
      shapesWithTextCount: {
        type: Number,
      },
      connectorCount: {
        type: Number,
      },
      prototypeConnectionCount: {
        type: Number,
      },
      uniqueColorCount: {
        type: Number,
      },
      colors: {
        type: [String],
        default: [],
      },
      typography: {
        type: [mongoose.Schema.Types.Mixed],
        default: [],
      },
      maxDepthReached: {
        type: Number,
      },
      truncated: {
        type: Boolean,
        default: false,
      },
    },
    versions: {
      type: [evaluationVersionSchema],
      default: [],
    },
    rubricSnapshot: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    evaluatedEvidenceRevision: {
      type: String,
      trim: true,
      default: null,
    },
    isStale: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true },
)

evaluationSchema.index({ submissionId: 1 }, { unique: true })

module.exports = mongoose.model('Evaluation', evaluationSchema)
