const mongoose = require('mongoose')

const figmaRateLimitStateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'figma_api_global',
    },
    blockedUntil: {
      type: Date,
      required: true,
    },
    retryAfterSeconds: {
      type: Number,
      required: true,
    },
    statusCode: {
      type: Number,
      default: 429,
    },
    lastError: {
      type: String,
      trim: true,
      default: '',
    },
    lastFileKey: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true },
)

module.exports = mongoose.model('FigmaRateLimitState', figmaRateLimitStateSchema)
