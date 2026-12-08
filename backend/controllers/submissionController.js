const Assignment = require('../models/Assignment')
const Evaluation = require('../models/Evaluation')
const ReevaluationRequest = require('../models/ReevaluationRequest')
const Submission = require('../models/Submission')
const db = require('../config/db')
const { isStudentEnrolledInAssignment, resolveStudentEnrollment } = require('./assignmentController')
const {
  buildPaginationMeta,
  fail,
  handleControllerError,
  isHttpUrl,
  isValidObjectId,
  normalizeString,
  ok,
  parsePaginationParams,
} = require('./controllerUtils')
const { validateFigmaUrl, isCanvaUrl, CANVA_GUIDANCE_MESSAGE } = require('../services/designUrlValidator')
const {
  MAX_BSON_SUBMISSION_BYTES,
  parseAndNormalizeAlternativeEvidence,
} = require('../services/alternativeEvidenceService')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const { withMongoTransaction } = require('../services/transactionHelper')

const evidenceFields = [
  'figmaUrl',
  'figjamUrl',
  'canvaUrl',
  'prototypeUrl',
  'researchNotes',
  'persona',
  'userFlow',
  'additionalNotes',
]

function sanitizeScreenshots(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item) => item && typeof item === 'object' && (item.url || item.dataUrl))
    .slice(0, 5)
    .map((item) => ({
      url: typeof item.url === 'string' ? normalizeString(item.url).slice(0, 1000) : undefined,
      dataUrl: typeof item.dataUrl === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(item.dataUrl)
        ? item.dataUrl.slice(0, 2000000)
        : undefined,
      mimeType: typeof item.mimeType === 'string' ? normalizeString(item.mimeType).slice(0, 50) : 'image/png',
      caption: typeof item.caption === 'string' ? normalizeString(item.caption).slice(0, 200) : '',
    }))
    .filter((item) => item.url || item.dataUrl)
}

function submissionPayload(body) {
  const payload = {}
  for (const field of evidenceFields) {
    if (body[field] !== undefined) payload[field] = normalizeString(body[field])
  }
  if (Array.isArray(body.screenshots)) {
    payload.screenshots = sanitizeScreenshots(body.screenshots)
  }
  return payload
}

function validateUrls(payload) {
  if (payload.figmaUrl) {
    const figmaVal = validateFigmaUrl(payload.figmaUrl)
    if (!figmaVal.isValid) return `figmaUrl: ${figmaVal.error}`
  }
  if (payload.figjamUrl) {
    const figjamVal = validateFigmaUrl(payload.figjamUrl)
    if (!figjamVal.isValid) return `figjamUrl: ${figjamVal.error}`
  }
  if (payload.canvaUrl) {
    if (!isCanvaUrl(payload.canvaUrl) && !isHttpUrl(payload.canvaUrl)) {
      return 'canvaUrl must be a valid Canva link or URL'
    }
  }
  if (payload.prototypeUrl) {
    if (isCanvaUrl(payload.prototypeUrl)) {
      return `prototypeUrl: ${CANVA_GUIDANCE_MESSAGE}`
    }
    if (!isHttpUrl(payload.prototypeUrl)) {
      return 'prototypeUrl must be a valid HTTP or HTTPS URL'
    }
  }
  return null
}

function hasEvidence(payload) {
  return (
    evidenceFields.some((field) => Boolean(normalizeString(payload[field]))) ||
    (Array.isArray(payload.screenshots) && payload.screenshots.length > 0)
  )
}

async function getSubmissionForUser(id, req) {
  if (!isValidObjectId(id)) return { error: [400, 'Invalid submission ID'] }

  const submission = await Submission.findById(id)
  if (!submission) return { error: [404, 'Submission not found'] }

  if (req.user.role === 'student' && submission.studentId.toString() !== req.user.userId) {
    return { error: [403, 'You do not own this submission'] }
  }

  if (req.user.role === 'facilitator') {
    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return { error: [404, 'Assignment not found'] }
    if (assignment.createdBy.toString() !== req.user.userId) {
      return { error: [403, 'You do not own this assignment'] }
    }
  }

  return { submission }
}

async function createSubmission(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const assignment = await Assignment.findById(req.params.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.status !== 'active') return fail(res, 409, 'This assignment is not accepting submissions')
    const enrollment = await resolveStudentEnrollment(req)
    if (!isStudentEnrolledInAssignment(enrollment, assignment)) {
      return fail(res, 403, 'You are not enrolled in the course or cohort for this assignment')
    }
    if (assignment.deadline <= new Date()) return fail(res, 409, 'The assignment deadline has passed')

    const payload = submissionPayload(req.body || {})
    const urlError = validateUrls(payload)
    if (urlError) return fail(res, 400, urlError)
    if (!hasEvidence(payload)) return fail(res, 400, 'At least one submission field or link is required')

    const submissionData = {
      ...payload,
      assignmentId: assignment._id,
      studentId: req.user.userId,
      status: 'submitted',
      submittedAt: new Date(),
    }
    submissionData.evidenceRevision = computeEvidenceRevision(submissionData)

    const submission = await Submission.create(submissionData)
    return ok(res, 201, submission)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

function extractRefId(val) {
  if (!val) return ''
  if (typeof val === 'object' && val._id) return String(val._id)
  return String(val)
}

function getSubmissionTimestamp(sub) {
  const raw = sub?.submittedAt || sub?.createdAt || sub?.updatedAt
  const ms = raw ? new Date(raw).getTime() : 0
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Groups submissions by (studentId, assignmentId), excludes draft attempts from
 * submitted queues, and selects the latest valid submitted attempt per pair.
 * Never mutates or deletes historical/superseded records in MongoDB.
 */
function deduplicateSubmissions(submissions = [], evaluationsBySubId = new Map()) {
  const validSubs = (Array.isArray(submissions) ? submissions : []).filter(
    (sub) => String(sub?.status || '').toLowerCase() !== 'draft',
  )

  const sorted = [...validSubs].sort((a, b) => {
    const timeDiff = getSubmissionTimestamp(b) - getSubmissionTimestamp(a)
    if (timeDiff !== 0) return timeDiff
    const aApproved = evaluationsBySubId.get(extractRefId(a._id || a.id))?.status === 'approved' ? 1 : 0
    const bApproved = evaluationsBySubId.get(extractRefId(b._id || b.id))?.status === 'approved' ? 1 : 0
    return bApproved - aApproved
  })

  const seenPairs = new Set()
  const deduplicated = []
  for (const sub of sorted) {
    const stuId = extractRefId(sub.studentId)
    const asgId = extractRefId(sub.assignmentId)
    const key = `${stuId}::${asgId}`
    if (stuId && asgId) {
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
    }
    deduplicated.push(sub)
  }
  return deduplicated
}

const LIST_SUBMISSION_EXCLUDE_FIELDS = '-alternativeEvidence.renderedImages -screenshots.dataUrl'

function stripBinaryFieldsFromSubmission(subObj) {
  if (!subObj || typeof subObj !== 'object') return subObj
  const copy = { ...subObj }
  if (Array.isArray(copy.screenshots)) {
    copy.screenshotCount = copy.screenshots.length
    copy.screenshots = copy.screenshots.map((s) => {
      if (!s || typeof s !== 'object') return s
      const { dataUrl: _omit, ...rest } = s
      return rest
    })
  }
  if (copy.alternativeEvidence && typeof copy.alternativeEvidence === 'object') {
    const { renderedImages: _omitImgs, ...altRest } = copy.alternativeEvidence
    copy.alternativeEvidence = altRest
  }
  return copy
}

async function fetchEvaluationsBySubmissionIds(subIds = []) {
  const map = new Map()
  if (!Array.isArray(subIds) || subIds.length === 0) return map
  if (!db.isDatabaseConnected || !db.isDatabaseConnected()) return map

  const evalQuery = Evaluation.find({ submissionId: { $in: subIds } })
  const evals = evalQuery && typeof evalQuery.lean === 'function' ? await evalQuery.lean() : await evalQuery
  for (const ev of evals) {
    const plain = ev.toObject ? ev.toObject() : { ...ev }
    map.set(extractRefId(plain.submissionId), plain)
  }
  return map
}

function sanitizeEvaluationForStudent(evalDoc) {
  if (!evalDoc || evalDoc.status !== 'approved') return null
  return {
    _id: evalDoc._id,
    id: evalDoc._id,
    submissionId: evalDoc.submissionId,
    assignmentId: evalDoc.assignmentId,
    status: evalDoc.status,
    finalMarks: evalDoc.finalMarks,
    facilitatorMarks: evalDoc.facilitatorMarks,
    facilitatorComments: evalDoc.facilitatorComments,
    criteriaResults: evalDoc.criteriaResults,
    reviewedAt: evalDoc.reviewedAt,
    reviewedBy: evalDoc.reviewedBy,
  }
}

function attachEvaluationToSubmission(sub, evalDoc, { forStudent = false } = {}) {
  const plain = sub.toObject ? sub.toObject() : { ...sub }
  const isApproved = evalDoc?.status === 'approved'

  let effectiveStatus = plain.status || 'submitted'
  if (isApproved) {
    effectiveStatus = 'evaluated'
  } else if (!forStudent && evalDoc) {
    if (evalDoc.status === 'ai_review_complete' && ['submitted', 'processing'].includes(effectiveStatus)) {
      effectiveStatus = 'ai_review_complete'
    } else if (
      ['draft', 'facilitator_review'].includes(evalDoc.status) &&
      ['submitted', 'processing', 'ai_review_complete'].includes(effectiveStatus)
    ) {
      effectiveStatus = 'facilitator_review'
    }
  }

  plain.status = effectiveStatus

  if (forStudent) {
    if (isApproved) {
      const publicEval = sanitizeEvaluationForStudent(evalDoc)
      plain.evaluationId = String(evalDoc._id)
      plain.score = evalDoc.finalMarks ?? evalDoc.facilitatorMarks ?? null
      plain.evaluation = publicEval
      plain.evaluationStatus = 'FINALIZED'
    } else {
      delete plain.evaluationId
      delete plain.score
      delete plain.evaluation
    }
    return plain
  }

  // Facilitator view gets full evaluation payload when present
  if (evalDoc) {
    plain.evaluationId = String(evalDoc._id)
    plain.evaluation = evalDoc
    if (isApproved) {
      plain.score = evalDoc.finalMarks ?? evalDoc.facilitatorMarks ?? null
      plain.evaluationStatus = 'EVALUATED'
    } else if (['ai_review_complete', 'facilitator_review', 'draft'].includes(evalDoc.status)) {
      plain.evaluationStatus = 'IN_REVIEW'
    }
  }
  return plain
}

async function enrichSubmissionsWithEvaluations(submissions = [], { forStudent = false, deduplicate = false } = {}) {
  const list = Array.isArray(submissions) ? submissions : []
  if (list.length === 0) return []
  const subIds = list.map((s) => s._id || s.id).filter(Boolean)
  const evalMap = await fetchEvaluationsBySubmissionIds(subIds)
  const workingList = deduplicate ? deduplicateSubmissions(list, evalMap) : list
  return workingList.map((sub) => {
    const evalDoc = evalMap.get(extractRefId(sub._id || sub.id)) || null
    return attachEvaluationToSubmission(sub, evalDoc, { forStudent })
  })
}

async function listAssignmentSubmissions(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const pagination = parsePaginationParams(req.query)
    if (pagination.error) return fail(res, 400, pagination.error)

    const assignment = await Assignment.findById(req.params.assignmentId).lean()
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const filter = { assignmentId: assignment._id }
    if (req.query?.status) filter.status = String(req.query.status).trim()

    if (pagination.enabled) {
      const [submissions, totalItems] = await Promise.all([
        Submission.find(filter)
          .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
          .populate('studentId', 'name email avatar')
          .sort({ submittedAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .lean(),
        Submission.countDocuments(filter),
      ])
      const enriched = await enrichSubmissionsWithEvaluations(submissions, {
        forStudent: false,
        deduplicate: false,
      })
      return ok(res, 200, {
        items: enriched.map(stripBinaryFieldsFromSubmission),
        pagination: buildPaginationMeta({ page: pagination.page, limit: pagination.limit, totalItems }),
      })
    }

    const submissions = await Submission.find(filter)
      .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
      .populate('studentId', 'name email avatar')
      .sort({ submittedAt: -1, _id: -1 })
      .lean()
    const enriched = await enrichSubmissionsWithEvaluations(submissions, {
      forStudent: false,
      deduplicate: true,
    })
    return ok(res, 200, enriched.map(stripBinaryFieldsFromSubmission))
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function listStudentSubmissions(req, res) {
  try {
    const pagination = parsePaginationParams(req.query)
    if (pagination.error) return fail(res, 400, pagination.error)

    const filter = { studentId: req.user.userId }
    if (pagination.enabled) {
      const [submissions, totalItems] = await Promise.all([
        Submission.find(filter)
          .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
          .populate('assignmentId', 'title description deadline totalMarks status courseId unitId unitNumber unitTitle')
          .sort({ submittedAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .lean(),
        Submission.countDocuments(filter),
      ])
      const enriched = await enrichSubmissionsWithEvaluations(submissions, {
        forStudent: true,
        deduplicate: false,
      })
      return ok(res, 200, {
        items: enriched.map(stripBinaryFieldsFromSubmission),
        pagination: buildPaginationMeta({ page: pagination.page, limit: pagination.limit, totalItems }),
      })
    }

    const submissions = await Submission.find(filter)
      .select(LIST_SUBMISSION_EXCLUDE_FIELDS)
      .populate('assignmentId', 'title description deadline totalMarks status courseId unitId unitNumber unitTitle')
      .sort({ submittedAt: -1, _id: -1 })
      .lean()
    const enriched = await enrichSubmissionsWithEvaluations(submissions, {
      forStudent: true,
      deduplicate: true,
    })
    return ok(res, 200, enriched.map(stripBinaryFieldsFromSubmission))
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getStudentAssignmentSubmission(req, res) {
  if (!isValidObjectId(req.params.assignmentId)) return fail(res, 400, 'Invalid assignment ID')

  try {
    const candidates = await Submission.find({
      assignmentId: req.params.assignmentId,
      studentId: req.user.userId,
      status: { $ne: 'draft' },
    }).sort({ submittedAt: -1, createdAt: -1 })
    const submission = candidates[0] || null
    if (!submission) return fail(res, 404, 'Submission not found')
    const [enriched] = await enrichSubmissionsWithEvaluations([submission], { forStudent: true })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function getSubmission(req, res) {
  try {
    const result = await getSubmissionForUser(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const [enriched] = await enrichSubmissionsWithEvaluations([result.submission], {
      forStudent: req.user.role === 'student',
    })
    return ok(res, 200, enriched)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function updateSubmission(req, res) {
  try {
    const result = await getSubmissionForUser(req.params.id, req)
    if (result.error) return fail(res, result.error[0], result.error[1])
    const submission = result.submission

    if (submission.status === 'evaluated') return fail(res, 409, 'Evaluated submissions cannot be changed')

    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.deadline <= new Date()) return fail(res, 409, 'The assignment deadline has passed')

    const payload = submissionPayload(req.body || {})
    const urlError = validateUrls(payload)
    if (urlError) return fail(res, 400, urlError)

    const merged = { ...submission.toObject(), ...payload }
    if (!hasEvidence(merged)) return fail(res, 400, 'At least one submission field or link is required')

    const prevRevision = submission.evidenceRevision || computeEvidenceRevision(submission)
    Object.assign(submission, payload)
    submission.status = 'submitted'
    submission.submittedAt = submission.submittedAt || new Date()
    const nextRevision = computeEvidenceRevision(submission)
    submission.evidenceRevision = nextRevision

    if (nextRevision !== prevRevision && db.isDatabaseConnected && db.isDatabaseConnected()) {
      await withMongoTransaction(async (session) => {
        await submission.save({ session })
        await markStaleAiEvaluationsForSubmission(submission._id, nextRevision, session)
      })
    } else {
      await submission.save()
    }

    return ok(res, 200, submission)
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function markStaleAiEvaluationsForSubmission(submissionId, currentRevision, session = null) {
  if (!submissionId) return
  const opts = session ? { session } : {}
  if (typeof Evaluation.updateOne === 'function') {
    await Evaluation.updateOne(
      {
        submissionId,
        status: { $ne: 'approved' },
        evaluatedEvidenceRevision: { $ne: currentRevision },
      },
      { $set: { isStale: true } },
      opts,
    )
  }
  if (typeof ReevaluationRequest.updateMany === 'function') {
    await ReevaluationRequest.updateMany(
      {
        submissionId,
        status: { $in: ['pending', 'under_review'] },
        'aiAdvisory.evaluatedEvidenceRevision': { $exists: true, $ne: currentRevision },
      },
      { $set: { 'aiAdvisory.isStale': true } },
      opts,
    )
  }
}

async function verifyAlternativeEvidenceAccess(req, res, next) {
  try {
    if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid submission ID')
    const submission = await Submission.findById(req.params.id)
    if (!submission) return fail(res, 404, 'Submission not found')

    const assignment = await Assignment.findById(submission.assignmentId)
    if (!assignment) return fail(res, 404, 'Assignment not found')
    if (assignment.createdBy.toString() !== req.user.userId) {
      return fail(res, 403, 'You do not own this assignment')
    }

    const existingEvalQuery = Evaluation.findOne({ submissionId: submission._id })
    const existingEval =
      existingEvalQuery && typeof existingEvalQuery.lean === 'function'
        ? await existingEvalQuery.lean()
        : await existingEvalQuery
    let activeAppeal = null
    if (existingEval && existingEval.status === 'approved') {
      if (typeof ReevaluationRequest.findOne === 'function') {
        activeAppeal = await ReevaluationRequest.findOne({
          submissionId: submission._id,
          status: { $in: ['pending', 'under_review'] },
        })
      }
      if (!activeAppeal) {
        return fail(res, 409, 'Submission evaluation is already finalized and cannot be modified')
      }
    }

    req.altEvidenceContext = { submission, assignment, activeAppeal }
    return next()
  } catch (error) {
    return handleControllerError(res, error)
  }
}

async function uploadAlternativeEvidence(req, res) {
  try {
    let submission = req.altEvidenceContext?.submission
    let activeAppeal = req.altEvidenceContext?.activeAppeal || null
    if (!submission) {
      if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid submission ID')
      submission = await Submission.findById(req.params.id)
      if (!submission) return fail(res, 404, 'Submission not found')

      const assignment = await Assignment.findById(submission.assignmentId)
      if (!assignment) return fail(res, 404, 'Assignment not found')
      if (assignment.createdBy.toString() !== req.user.userId) {
        return fail(res, 403, 'You do not own this assignment')
      }

      const existingEvalQuery = Evaluation.findOne({ submissionId: submission._id })
      const existingEval =
        existingEvalQuery && typeof existingEvalQuery.lean === 'function'
          ? await existingEvalQuery.lean()
          : await existingEvalQuery
      if (existingEval && existingEval.status === 'approved') {
        if (typeof ReevaluationRequest.findOne === 'function') {
          activeAppeal = await ReevaluationRequest.findOne({
            submissionId: submission._id,
            status: { $in: ['pending', 'under_review'] },
          })
        }
        if (!activeAppeal) {
          return fail(res, 409, 'Submission evaluation is already finalized and cannot be modified')
        }
      }
    }

    const { fileName, contentType, base64Data, manifestJson } = req.body || {}
    const parsed = parseAndNormalizeAlternativeEvidence({
      fileName,
      contentType,
      base64Data,
      manifestJson,
      submission,
      uploadedBy: req.user.userId,
    })

    const prevRevision = submission.evidenceRevision || computeEvidenceRevision(submission)
    const prevPackageSha = submission.alternativeEvidence?.provenance?.packageSha256 || null
    const isIdempotentSameSubmission = Boolean(
      prevPackageSha && prevPackageSha === parsed.provenance.packageSha256,
    )

    if (isIdempotentSameSubmission) {
      parsed.provenance.isIdempotentReplay = true
    }

    // Check cross-submission replay without blocking legitimate same-student multi-assignment reuse
    if (db.isDatabaseConnected && db.isDatabaseConnected() && typeof Submission.find === 'function') {
      try {
        const matches = await Submission.find({
          _id: { $ne: submission._id },
          'alternativeEvidence.provenance.packageSha256': parsed.provenance.packageSha256,
        })
          .select('_id studentId figmaUrl')
          .limit(5)
          .lean()

        if (Array.isArray(matches) && matches.length > 0) {
          const crossStudent = matches.some(
            (m) => submission.studentId && m.studentId && String(m.studentId) !== String(submission.studentId),
          )
          const subUrl = String(submission.figmaUrl || submission.figjamUrl || '').trim()
          const crossUrl = matches.some(
            (m) => subUrl && m.figmaUrl && String(m.figmaUrl).trim() !== subUrl,
          )
          if (crossStudent || crossUrl) {
            parsed.provenance.crossSubmissionReplayDetected = true
            parsed.provenance.replayMatchCount = matches.length
            parsed.provenance.limitations.push(
              `Ambiguous evidence reuse: identical package SHA-256 was previously uploaded to ${matches.length} other submission(s); facilitator verification recommended.`,
            )
          }
        }
      } catch {
        // Non-fatal in mocked unit tests
      }
    }

    if (activeAppeal) {
      const subObj = typeof submission.toObject === 'function' ? submission.toObject() : submission
      const appealRevision = computeEvidenceRevision({
        ...subObj,
        alternativeEvidence: parsed.normalized,
      })
      parsed.provenance.evidenceRevision = appealRevision
      parsed.provenance.appealScoped = true
      parsed.provenance.reevaluationRequestId = String(activeAppeal._id)
      if (parsed.normalized?.provenance) {
        parsed.normalized.provenance.evidenceRevision = appealRevision
        parsed.normalized.provenance.appealScoped = true
        parsed.normalized.provenance.reevaluationRequestId = String(activeAppeal._id)
      }

      activeAppeal.appealEvidence = parsed.normalized
      activeAppeal.appealEvidenceRevision = appealRevision
      if (activeAppeal.aiAdvisory && typeof activeAppeal.aiAdvisory === 'object') {
        activeAppeal.aiAdvisory = {
          ...activeAppeal.aiAdvisory,
          isStale: true,
        }
      }

      const appealSerializedSize = Buffer.byteLength(
        JSON.stringify(typeof activeAppeal.toObject === 'function' ? activeAppeal.toObject() : activeAppeal),
        'utf8',
      )
      if (appealSerializedSize > MAX_BSON_SUBMISSION_BYTES) {
        return fail(
          res,
          413,
          'Resulting appeal evidence exceeds safe MongoDB 16 MiB storage limit. Reduce screenshot size or count.',
        )
      }

      await activeAppeal.save()

      return ok(res, 200, {
        submissionId: String(submission._id),
        reevaluationRequestId: String(activeAppeal._id),
        appealScoped: true,
        evidenceRevision: appealRevision,
        alternativeEvidence: activeAppeal.appealEvidence,
        provenance: parsed.provenance,
        screenshotsCount: parsed.screenshots.length,
      })
    }

    submission.alternativeEvidence = parsed.normalized
    const existingStudentShots = Array.isArray(submission.screenshots)
      ? submission.screenshots.filter(
          (s) => s?.source !== 'figma_plugin_upload' && !String(s?.caption || '').startsWith('Figma Plugin Export:'),
        )
      : []
    submission.screenshots = [...existingStudentShots, ...parsed.screenshots].slice(0, 6)

    const nextRevision = isIdempotentSameSubmission
      ? prevRevision
      : computeEvidenceRevision(submission)
    submission.evidenceRevision = nextRevision
    parsed.provenance.evidenceRevision = nextRevision
    if (parsed.normalized?.provenance) {
      parsed.normalized.provenance.evidenceRevision = nextRevision
    }

    // Enforce MongoDB 16 MiB BSON safety margin before persistence
    const serializedSize = Buffer.byteLength(
      JSON.stringify(typeof submission.toObject === 'function' ? submission.toObject() : submission),
      'utf8',
    )
    if (serializedSize > MAX_BSON_SUBMISSION_BYTES) {
      return fail(
        res,
        413,
        'Resulting submission document exceeds safe MongoDB 16 MiB storage limit. Reduce screenshot size or count.',
      )
    }

    if (!isIdempotentSameSubmission && nextRevision !== prevRevision && db.isDatabaseConnected && db.isDatabaseConnected()) {
      await withMongoTransaction(async (session) => {
        await submission.save({ session })
        await markStaleAiEvaluationsForSubmission(submission._id, nextRevision, session)
      })
    } else {
      await submission.save()
    }

    return ok(res, 200, {
      submissionId: String(submission._id),
      evidenceRevision: nextRevision,
      alternativeEvidence: submission.alternativeEvidence,
      provenance: parsed.provenance,
      screenshotsCount: parsed.screenshots.length,
    })
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 413) {
      return fail(res, error.statusCode, error.message)
    }
    return handleControllerError(res, error)
  }
}

module.exports = {
  LIST_SUBMISSION_EXCLUDE_FIELDS,
  attachEvaluationToSubmission,
  createSubmission,
  deduplicateSubmissions,
  enrichSubmissionsWithEvaluations,
  fetchEvaluationsBySubmissionIds,
  getStudentAssignmentSubmission,
  getSubmission,
  listAssignmentSubmissions,
  listStudentSubmissions,
  sanitizeEvaluationForStudent,
  stripBinaryFieldsFromSubmission,
  updateSubmission,
  uploadAlternativeEvidence,
  verifyAlternativeEvidenceAccess,
}
