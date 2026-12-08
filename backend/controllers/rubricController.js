const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const Rubric = require('../models/Rubric')
const { isStudentEnrolledInAssignment, resolveStudentEnrollment } = require('./assignmentController')
const {
  fail,
  handleControllerError,
  isValidObjectId,
  normalizeString,
  normalizeStringArray,
  ok,
} = require('./controllerUtils')

function normalizeCriteria(criteria) {
  if (!Array.isArray(criteria)) return null

  return criteria.map((criterion) => ({
    name: normalizeString(criterion.name || criterion.criterionName),
    description: normalizeString(criterion.description),
    maxMarks: Number(criterion.maxMarks ?? criterion.maximumMarks),
    weightage: Number(criterion.weightage),
    checks: normalizeStringArray(criterion.checks || criterion.requirements),
  }))
}

function validateCriteria(criteria) {
  if (!criteria || criteria.length === 0) return 'At least one rubric criterion is required'

  for (const criterion of criteria) {
    if (!criterion.name) return 'Criterion name is required'
    if (!Number.isFinite(criterion.maxMarks) || criterion.maxMarks <= 0) {
      return 'Criterion maximum marks must be greater than 0'
    }
    if (!Number.isFinite(criterion.weightage) || criterion.weightage < 0 || criterion.weightage > 100) {
      return 'Criterion weightage must be between 0 and 100'
    }
  }

  const totalWeightage = criteria.reduce((total, criterion) => total + criterion.weightage, 0)
  if (Math.abs(totalWeightage - 100) > 0.0001) return 'Total rubric weightage must equal 100'
  return null
}

async function getOwnedAssignment(assignmentId, req) {
  if (!isValidObjectId(assignmentId)) return { error: [400, 'Invalid assignment ID'] }

  const assignment = await Assignment.findById(assignmentId)
  if (!assignment) return { error: [404, 'Assignment not found'] }

  if (req.user.role === 'facilitator' && assignment.createdBy.toString() !== req.user.userId) {
    return { error: [403, 'You do not own this assignment'] }
  }

  if (req.user.role === 'student') {
    if (assignment.status !== 'active') {
      return { error: [404, 'Assignment not found'] }
    }
    const enrollment = await resolveStudentEnrollment(req)
    if (!isStudentEnrolledInAssignment(enrollment, assignment)) {
      return { error: [403, 'You are not enrolled in the course or cohort for this assignment'] }
    }
  }

  return { assignment }
}

function rubricPayload(body, createdBy) {
  const criteria = normalizeCriteria(body.criteria)
  if (!criteria) return null

  const payload = {
    criteria,
    totalMarks: criteria.reduce((total, criterion) => total + criterion.maxMarks, 0),
    totalWeightage: criteria.reduce((total, criterion) => total + criterion.weightage, 0),
    createdBy,
  }

  if (body.title !== undefined || body.name !== undefined) {
    payload.title = normalizeString(body.title ?? body.name)
  }
  if (body.description !== undefined) {
    payload.description = normalizeString(body.description)
  }
  if (body.scoringPrecision !== undefined) {
    const p = String(body.scoringPrecision).toLowerCase().trim()
    if (['integer', 'half', 'decimal'].includes(p)) {
      payload.scoringPrecision = p
    }
  }
  if (body.status !== undefined) {
    const normalizedStatus = String(body.status).toUpperCase()
    if (normalizedStatus === 'DRAFT' || normalizedStatus === 'PUBLISHED') {
      payload.status = normalizedStatus
    }
  }

  return payload
}

async function createRubric(req, res) {
  try {
    const result = await getOwnedAssignment(req.params.assignmentId, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const payload = rubricPayload(req.body || {}, req.user.userId)
    const validationError = validateCriteria(payload?.criteria)
    if (validationError) return fail(res, 400, validationError)

    const existingRubric = await Rubric.exists({ assignmentId: result.assignment._id })
    if (existingRubric) return fail(res, 409, 'A rubric already exists for this assignment')

    const rubric = await Rubric.create({ ...payload, assignmentId: result.assignment._id })
    return ok(res, 201, rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getRubric(req, res) {
  try {
    const result = await getOwnedAssignment(req.params.assignmentId, req)
    if (result.error) return fail(res, result.error[0], result.error[1])

    let rubric = result.assignment.rubricId
      ? await Rubric.findById(result.assignment.rubricId)
      : null
    if (!rubric) {
      rubric = await Rubric.findOne({ assignmentId: result.assignment._id })
    }
    if (!rubric) return fail(res, 404, 'Rubric not found')
    return ok(res, 200, rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function listRubrics(req, res) {
  try {
    const rubrics = await Rubric.find({ createdBy: req.user.userId })
      .populate('assignmentId', 'title assignmentType')
      .sort({ createdAt: -1 })
    return ok(res, 200, rubrics)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function createStandaloneRubric(req, res) {
  try {
    const body = req.body || {}
    const payload = rubricPayload(body, req.user.userId)
    const validationError = validateCriteria(payload?.criteria)
    if (validationError) return fail(res, 400, validationError)

    let linkedAssignment = null
    if (body.assignmentId) {
      const result = await getOwnedAssignment(body.assignmentId, req)
      if (result.error) return fail(res, result.error[0], result.error[1])
      linkedAssignment = result.assignment
      const existingRubric = await Rubric.exists({ assignmentId: linkedAssignment._id })
      if (existingRubric) return fail(res, 409, 'A rubric already exists for this assignment')
    } else if (!payload.title) {
      return fail(res, 400, 'Rubric title is required')
    }

    const rubric = await Rubric.create({
      ...payload,
      assignmentId: linkedAssignment ? linkedAssignment._id : null,
    })

    if (linkedAssignment && !linkedAssignment.rubricId) {
      linkedAssignment.rubricId = rubric._id
      await linkedAssignment.save()
    }

    const populated = await Rubric.findById(rubric._id).populate('assignmentId', 'title assignmentType')
    return ok(res, 201, populated || rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function findOwnedRubric(id, req) {
  if (req.user.role === 'student') return { error: [403, 'Access denied'] }
  if (!isValidObjectId(id)) return { error: [400, 'Invalid rubric ID'] }

  let rubric = await Rubric.findById(id).populate('assignmentId', 'title assignmentType createdBy status')
  if (!rubric) {
    rubric = await Rubric.findOne({ assignmentId: id }).populate('assignmentId', 'title assignmentType createdBy status')
  }
  if (!rubric) return { error: [404, 'Rubric not found'] }

  if (req.user.role === 'facilitator') {
    const ownerId = rubric.createdBy?.toString() || rubric.assignmentId?.createdBy?.toString()
    if (!ownerId || ownerId !== req.user.userId) {
      return { error: [403, 'You do not own this rubric'] }
    }
  }

  return { rubric }
}

async function getRubricById(req, res) {
  try {
    const result = await findOwnedRubric(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    return ok(res, 200, result.rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateRubricById(req, res) {
  try {
    const result = await findOwnedRubric(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])

    const { rubric } = result
    if (rubric.assignmentId) {
      const hasApproved = await Evaluation.exists({
        assignmentId: rubric.assignmentId._id || rubric.assignmentId,
        status: 'approved',
      })
      if (hasApproved) {
        return fail(res, 409, 'Cannot modify a rubric after finalized evaluations exist for its assignment')
      }
    }
    const body = req.body || {}
    const payload = rubricPayload(body, rubric.createdBy || req.user.userId)
    const validationError = validateCriteria(payload?.criteria)
    if (validationError) return fail(res, 400, validationError)

    if (payload.title !== undefined) rubric.title = payload.title
    if (payload.description !== undefined) rubric.description = payload.description
    if (payload.status !== undefined) rubric.status = payload.status
    if (payload.scoringPrecision !== undefined) rubric.scoringPrecision = payload.scoringPrecision
    rubric.criteria = payload.criteria
    rubric.totalMarks = payload.totalMarks
    rubric.totalWeightage = payload.totalWeightage

    if (body.assignmentId !== undefined) {
      if (body.assignmentId === null || body.assignmentId === '') {
        rubric.assignmentId = null
      } else {
        const asgResult = await getOwnedAssignment(body.assignmentId, req)
        if (asgResult.error) return fail(res, asgResult.error[0], asgResult.error[1])
        rubric.assignmentId = asgResult.assignment._id
      }
    }

    await rubric.save()
    const populated = await Rubric.findById(rubric._id).populate('assignmentId', 'title assignmentType')
    return ok(res, 200, populated || rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateRubricStatus(req, res) {
  try {
    const result = await findOwnedRubric(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])

    const nextStatus = String(req.body?.status || '').toUpperCase()
    if (!['DRAFT', 'PUBLISHED'].includes(nextStatus)) {
      return fail(res, 400, 'Invalid rubric status')
    }

    result.rubric.status = nextStatus
    await result.rubric.save()
    const populated = await Rubric.findById(result.rubric._id).populate('assignmentId', 'title assignmentType')
    return ok(res, 200, populated || result.rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function deleteRubricById(req, res) {
  try {
    const result = await findOwnedRubric(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])

    const rubricId = result.rubric._id
    const linkedAssignments = await Assignment.find({
      $or: [{ rubricId }, ...(result.rubric.assignmentId ? [{ _id: result.rubric.assignmentId._id || result.rubric.assignmentId }] : [])],
    }).select('_id')
    const linkedAsgIds = linkedAssignments.map((a) => a._id)
    if (linkedAsgIds.length > 0) {
      const hasApproved = await Evaluation.exists({
        assignmentId: { $in: linkedAsgIds },
        status: 'approved',
      })
      if (hasApproved) {
        return fail(res, 409, 'Cannot delete a rubric linked to finalized evaluations')
      }
    }
    await Assignment.updateMany({ rubricId }, { $set: { rubricId: null } })
    await result.rubric.deleteOne()
    return ok(res, 200, { message: 'Rubric deleted' })
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateRubric(req, res) {
  try {
    const result = await getOwnedAssignment(req.params.assignmentId, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const rubric = await Rubric.findOne({ assignmentId: result.assignment._id })
    if (!rubric) return fail(res, 404, 'Rubric not found')

    const hasApproved = await Evaluation.exists({ assignmentId: result.assignment._id, status: 'approved' })
    if (hasApproved) {
      return fail(res, 409, 'Cannot modify a rubric after finalized evaluations exist for this assignment')
    }

    const payload = rubricPayload(req.body || {}, rubric.createdBy || req.user.userId)
    const validationError = validateCriteria(payload?.criteria)
    if (validationError) return fail(res, 400, validationError)

    rubric.criteria = payload.criteria
    rubric.totalMarks = payload.totalMarks
    rubric.totalWeightage = payload.totalWeightage
    if (payload.scoringPrecision !== undefined) rubric.scoringPrecision = payload.scoringPrecision
    await rubric.save()
    return ok(res, 200, rubric)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function deleteRubric(req, res) {
  try {
    const result = await getOwnedAssignment(req.params.assignmentId, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const rubric = await Rubric.findOne({ assignmentId: result.assignment._id })
    if (!rubric) return fail(res, 404, 'Rubric not found')

    const hasApproved = await Evaluation.exists({ assignmentId: result.assignment._id, status: 'approved' })
    if (hasApproved) {
      return fail(res, 409, 'Cannot delete a rubric after finalized evaluations exist for this assignment')
    }

    await rubric.deleteOne()
    return ok(res, 200, { message: 'Rubric deleted' })
  } catch (error) {
    return handleControllerError(res, error)
  }
}

module.exports = {
  createRubric,
  createStandaloneRubric,
  deleteRubric,
  deleteRubricById,
  getRubric,
  getRubricById,
  listRubrics,
  updateRubric,
  updateRubricById,
  updateRubricStatus,
}


