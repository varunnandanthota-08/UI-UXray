const User = require('../models/User')
const {
  CANONICAL_COURSES,
  DEFAULT_COHORT,
  DEFAULT_COURSE_ID,
  findCourseById,
  findUnitById,
} = require('../config/curriculum')
const { fail, ok } = require('./controllerUtils')

async function resolveUserEnrollment(req) {
  if (!req.user || req.user.role !== 'student') {
    return { isFacilitator: true }
  }

  let user = null
  try {
    if (req.user.userId) {
      user = await User.findById(req.user.userId).select('courseId cohort enrolledCourseIds')
    }
  } catch {
    user = null
  }

  const courseId = user?.courseId || req.user.courseId || DEFAULT_COURSE_ID
  const cohort = user?.cohort || req.user.cohort || DEFAULT_COHORT
  const enrolledCourseIds =
    Array.isArray(user?.enrolledCourseIds) && user.enrolledCourseIds.length > 0
      ? user.enrolledCourseIds
      : [courseId]

  return {
    isFacilitator: false,
    courseId,
    cohort,
    enrolledCourseIds,
  }
}

async function listCourses(req, res) {
  const enrollment = await resolveUserEnrollment(req)
  if (enrollment.isFacilitator) {
    return ok(res, 200, CANONICAL_COURSES)
  }

  const eligible = CANONICAL_COURSES.filter(
    (c) => enrollment.enrolledCourseIds.includes(c.id) && c.cohort === enrollment.cohort,
  )
  return ok(res, 200, eligible)
}

async function getCourse(req, res) {
  const course = findCourseById(req.params.courseId)
  if (!course) return fail(res, 404, 'Course not found')

  const enrollment = await resolveUserEnrollment(req)
  if (
    !enrollment.isFacilitator &&
    (!enrollment.enrolledCourseIds.includes(course.id) || course.cohort !== enrollment.cohort)
  ) {
    return fail(res, 403, 'You are not enrolled in this course')
  }

  return ok(res, 200, course)
}

async function getUnit(req, res) {
  const match = findUnitById(req.params.unitId)
  if (!match) return fail(res, 404, 'Unit not found')

  const { course, unit, unitIndex } = match
  const enrollment = await resolveUserEnrollment(req)
  if (
    !enrollment.isFacilitator &&
    (!enrollment.enrolledCourseIds.includes(course.id) || course.cohort !== enrollment.cohort)
  ) {
    return fail(res, 403, 'You are not enrolled in this course')
  }

  const prevUnit = unitIndex > 0 ? course.units[unitIndex - 1] : null
  const nextUnit = unitIndex < course.units.length - 1 ? course.units[unitIndex + 1] : null

  return ok(res, 200, {
    ...unit,
    courseId: course.id,
    courseTitle: course.title,
    coursePhase: course.phase,
    cohort: course.cohort,
    previousUnit: prevUnit
      ? { id: prevUnit.id, unitNumber: prevUnit.unitNumber, title: prevUnit.title }
      : null,
    nextUnit: nextUnit
      ? { id: nextUnit.id, unitNumber: nextUnit.unitNumber, title: nextUnit.title }
      : null,
    isLastUnit: unitIndex === course.units.length - 1,
  })
}

module.exports = {
  getCourse,
  getUnit,
  listCourses,
  resolveUserEnrollment,
}
