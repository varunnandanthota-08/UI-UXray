const mongoose = require('mongoose')

const processingLeaseSchema = new mongoose.Schema(
  {
    leaseKey: {
      type: String,
      required: true,
      trim: true,
    },
    resourceType: {
      type: String,
      enum: ['submission_ai', 'reevaluation_ai'],
      required: true,
    },
    resourceId: {
      type: String,
      required: true,
      trim: true,
    },
    operationType: {
      type: String,
      required: true,
      trim: true,
    },
    ownerToken: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'released'],
      default: 'active',
    },
    attemptNumber: {
      type: Number,
      default: 1,
    },
    acquiredAt: {
      type: Date,
      required: true,
    },
    heartbeatAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    releasedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true },
)

processingLeaseSchema.index({ leaseKey: 1 }, { unique: true })
processingLeaseSchema.index({ status: 1, expiresAt: 1 })
processingLeaseSchema.index({ resourceType: 1, resourceId: 1 })

module.exports = mongoose.model('ProcessingLease', processingLeaseSchema)
