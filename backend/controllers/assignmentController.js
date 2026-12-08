const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const Rubric = require('../models/Rubric')
const Submission = require('../models/Submission')
const User = require('../models/User')
const {
  DEFAULT_COHORT,
  DEFAULT_COURSE_ID,
  findCourseById,
  findUnitById,
  getDefaultUnit,
} = require('../config/curriculum')
const {
  fail,
  handleControllerError,
  isValidObjectId,
  normalizeString,
  normalizeStringArray,
  ok,
} = require('./controllerUtils')

function assignmentPayload(body) {
  const payload = {}
  const stringFields = [
    'title',
    'description',
    'instructions',
    'assignmentType',
    'deadline',
    'status',
    'courseId',
    'courseTitle',
    'cohort',
    'unitId',
    'unitTitle',
    'phase',
  ]

  for (const field of stringFields) {
    if (body[field] !== undefined) {
      payload[field] = field === 'deadline' ? body[field] : normalizeString(body[field])
    }
  }

  if (body.unitNumber !== undefined) {
    payload.unitNumber = Number(body.unitNumber)
  }

  if (body.requirements !== undefined) {
    payload.requirements = normalizeStringArray(body.requirements)
  }

  if (body.totalMarks !== undefined) {
    payload.totalMarks = Number(body.totalMarks)
  }

  if (body.rubricId !== undefined) {
    payload.rubricId = body.rubricId === null || body.rubricId === '' ? null : String(body.rubricId).trim()
  }

  return payload
}

function applyCanonicalCurriculum(payload, existingAssignment = null) {
  const targetCourseId = payload.courseId || existingAssignment?.courseId || DEFAULT_COURSE_ID
  const targetUnitId = payload.unitId || existingAssignment?.unitId

  if (payload.courseId) {
    const course = findCourseById(payload.courseId)
    if (!course) {
      return { error: 'Invalid course ID' }
    }
  }

  if (targetUnitId) {
    const unitMatch = findUnitById(targetUnitId, targetCourseId)
    if (!unitMatch) {
      return { error: 'Invalid curriculum unit ID' }
    }
    return {
      curriculum: {
        courseId: unitMatch.course.id,
        courseTitle: unitMatch.course.title,
        cohort: payload.cohort || unitMatch.course.cohort,
        unitId: unitMatch.unit.id,
        unitNumber: unitMatch.unit.unitNumber,
        unitTitle: unitMatch.unit.title,
        phase: payload.phase || unitMatch.unit.phase,
      },
    }
  }

  if (!existingAssignment) {
    const { course, unit } = getDefaultUnit()
    return {
      curriculum: {
        courseId: course.id,
        courseTitle: course.title,
        cohort: payload.cohort || course.cohort,
        unitId: unit.id,
        unitNumber: unit.unitNumber,
        unitTitle: unit.title,
        phase: payload.phase || unit.phase,
      },
    }
  }

  return { curriculum: {} }
}

async function resolveStudentEnrollment(req) {
  let user = null
  try {
    if (req.user?.userId) {
      user = await User.findById(req.user.userId).select('courseId cohort enrolledCourseIds')
    }
  } catch {
    user = null
  }

  const courseId = user?.courseId || req.user?.courseId || DEFAULT_COURSE_ID
  const cohort = user?.cohort || req.user?.cohort || DEFAULT_COHORT
  const enrolledCourseIds =
    Array.isArray(user?.enrolledCourseIds) && user.enrolledCourseIds.length > 0
      ? user.enrolledCourseIds
      : (Array.isArray(req.user?.enrolledCourseIds) && req.user.enrolledCourseIds.length > 0
          ? req.user.enrolledCourseIds
          : [courseId])

  return { courseId, cohort, enrolledCourseIds }
}

function isStudentEnrolledInAssignment(enrollment, assignment) {
  const asgCourseId = assignment.courseId || DEFAULT_COURSE_ID
  const asgCohort = assignment.cohort || DEFAULT_COHORT
  const hasCourse = enrollment.enrolledCourseIds.includes(asgCourseId)
  const hasCohort = !enrollment.cohort || asgCohort === enrollment.cohort
  return hasCourse && hasCohort
}

function validateAssignmentPayload(payload, isUpdate = false) {
  if (!isUpdate && !payload.title) return 'Title is required'
  if (!isUpdate && !payload.description) return 'Description is required'
  if (!isUpdate && payload.totalMarks === undefined) return 'Total marks is required'
  if (!isUpdate && !payload.deadline) return 'Deadline is required'
  if (payload.title !== undefined && !payload.title) return 'Title cannot be empty'
  if (payload.description !== undefined && !payload.description) return 'Description cannot be empty'
  if (payload.totalMarks !== undefined && (!Number.isFinite(payload.totalMarks) || payload.totalMarks <= 0)) {
    return 'Total marks must be greater than 0'
  }
  if (payload.deadline !== undefined && Number.isNaN(Date.parse(payload.deadline))) {
    return 'Deadline must be a valid date'
  }
  if (payload.status !== undefined && !['draft', 'active', 'closed'].includes(payload.status)) {
    return 'Invalid assignment status'
  }

  return null
}

async function resolveValidatedRubricId(rubricId, userId) {
  if (rubricId === undefined) return { provided: false }
  if (rubricId === null) return { provided: true, rubricId: null }
  if (!isValidObjectId(rubricId)) return { error: [400, 'Invalid rubric ID'] }

  const rubric = await Rubric.findById(rubricId)
  if (!rubric) return { error: [404, 'Selected rubric not found'] }
  if (rubric.createdBy && rubric.createdBy.toString() !== userId) {
    return { error: [403, 'You do not own the selected rubric'] }
  }
  return { provided: true, rubricId: rubric._id }
}

async function createAssignment(req, res) {
  try {
    const payload = assignmentPayload(req.body || {})
    const validationError = validateAssignmentPayload(payload)
    if (validationError) return fail(res, 400, validationError)

    const { curriculum, error: curriculumError } = applyCanonicalCurriculum(payload)
    if (curriculumError) return fail(res, 400, curriculumError)

    const rubricCheck = await resolveValidatedRubricId(payload.rubricId, req.user.userId)
    if (rubricCheck.error) return fail(res, rubricCheck.error[0], rubricCheck.error[1])

    const assignment = await Assignment.create({
      ...payload,
      ...curriculum,
      rubricId: rubricCheck.provided ? rubricCheck.rubricId : null,
      createdBy: req.user.userId,
    })
    return ok(res, 201, assignment)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function listAssignments(req, res) {
  try {
    if (req.user.role === 'facilitator') {
      const assignments = await Assignment.find({ createdBy: req.user.userId }).sort({ createdAt: -1 })
      return ok(res, 200, assignments)
    }

    const enrollment = await resolveStudentEnrollment(req)
    const includesDefaultCourse = enrollment.enrolledCourseIds.includes(DEFAULT_COURSE_ID)
    const includesDefaultCohort = enrollment.cohort === DEFAULT_COHORT

    const courseMatch = includesDefaultCourse
      ? { $or: [{ courseId: { $in: enrollment.enrolledCourseIds } }, { courseId: { $exists: false } }, { courseId: null }] }
      : { courseId: { $in: enrollment.enrolledCourseIds } }

    const cohortMatch = includesDefaultCohort
      ? { $or: [{ cohort: enrollment.cohort }, { cohort: { $exists: false } }, { cohort: null }] }
      : { cohort: enrollment.cohort }

    const filter = {
      status: 'active',
      $and: [courseMatch, cohortMatch],
    }

    const assignments = await Assignment.find(filter).sort({ createdAt: -1 })
    return ok(res, 200, assignments)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getAssignment(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.id)
    if (!assignment) return fail(res, 404, 'Assignment not found')

    if (req.user.role === 'student') {
      if (assignment.status !== 'active') {
        return fail(res, 404, 'Assignment not found')
      }
      const enrollment = await resolveStudentEnrollment(req)
      if (!isStudentEnrolledInAssignment(enrollment, assignment)) {
        return fail(res, 403, 'You are not enrolled in the course or cohort for this assignment')
      }
    }

    if (req.user.role === 'facilitator' && assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    return ok(res, 200, assignment)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateAssignment(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.id)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const payload = assignmentPayload(req.body || {})
    const validationError = validateAssignmentPayload(payload, true)
    if (validationError) return fail(res, 400, validationError)

    const { curriculum, error: curriculumError } = applyCanonicalCurriculum(payload, assignment)
    if (curriculumError) return fail(res, 400, curriculumError)

    const rubricCheck = await resolveValidatedRubricId(payload.rubricId, req.user.userId)
    if (rubricCheck.error) return fail(res, rubricCheck.error[0], rubricCheck.error[1])
    if (rubricCheck.provided) {
      payload.rubricId = rubricCheck.rubricId
    }

    const hasApprovedEvaluations = await Evaluation.exists({
      assignmentId: assignment._id,
      status: 'approved',
    })
    if (hasApprovedEvaluations) {
      if (
        payload.totalMarks !== undefined &&
        Number(payload.totalMarks) !== Number(assignment.totalMarks)
      ) {
        return fail(res, 409, 'Cannot change assignment totalMarks after finalized evaluations exist')
      }
      if (
        rubricCheck.provided &&
        String(rubricCheck.rubricId || '') !== String(assignment.rubricId || '')
      ) {
        return fail(res, 409, 'Cannot change assignment rubric after finalized evaluations exist')
      }
    }

    Object.assign(assignment, payload, curriculum)
    await assignment.save()
    return ok(res, 200, assignment)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function deleteAssignment(req, res) {
  if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.id)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const hasSubmissions = await Submission.exists({ assignmentId: assignment._id })
    if (hasSubmissions) return fail(res, 409, 'Assignment cannot be deleted after submissions exist')

    const ownedRubrics = await Rubric.find({ assignmentId: assignment._id }).select('_id')
    for (const rub of ownedRubrics) {
      const referencedElsewhere = await Assignment.exists({
        _id: { $ne: assignment._id },
        rubricId: rub._id,
      })
      if (!referencedElsewhere) {
        await rub.deleteOne()
      } else {
        rub.assignmentId = null
        await rub.save()
      }
    }
    await assignment.deleteOne()
    return ok(res, 200, { message: 'Assignment deleted' })
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  createAssignment,
  deleteAssignment,
  getAssignment,
  isStudentEnrolledInAssignment,
  listAssignments,
  resolveStudentEnrollment,
  updateAssignment,
}

/*


*/