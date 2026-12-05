const mongoose = require('mongoose')

const assignmentSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    instructions: {
      type: String,
      trim: true,
    },
    requirements: {
      type: [String],
      default: [],
    },
    assignmentType: {
      type: String,
      trim: true,
    },
    courseId: {
      type: String,
      trim: true,
      default: 'course-uiux-101',
    },
    courseTitle: {
      type: String,
      trim: true,
      default: 'UI/UX Product Design',
    },
    cohort: {
      type: String,
      trim: true,
      default: 'Cohort 4',
    },
    unitId: {
      type: String,
      trim: true,
      default: 'unit-4',
    },
    unitNumber: {
      type: Number,
      default: 4,
    },
    unitTitle: {
      type: String,
      trim: true,
      default: 'Interactive Prototyping & Motion Easing',
    },
    phase: {
      type: String,
      trim: true,
      default: 'Phase 2 • Interactive Prototyping',
    },
    totalMarks: {
      type: Number,
      required: true,
      min: [0.01, 'totalMarks must be greater than 0'],
    },
    deadline: {
      type: Date,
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
      default: null,
    },
    status: {
      type: String,
      enum: ['draft', 'active', 'closed'],
      default: 'draft',
    },
  },
  { timestamps: true },
)

module.exports = mongoose.model('Assignment', assignmentSchema)
