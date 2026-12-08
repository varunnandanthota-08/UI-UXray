/**
 * Authoritative Server-Side Grade Validation Service (SEC-03)
 *
 * Centralizes criterion resolution, numeric bounds validation, zero vs unassessable
 * distinction, and deterministic server-side total calculation across individual
 * evaluation, batch evaluation, and re-evaluation workflows.
 */

function roundMarks(value) {
  return Math.round(Number(value) * 100) / 100
}

function makeGradeError(message, statusCode = 400) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function buildAuthoritativeCriteria(rubric, evaluation = null) {
  if (rubric && Array.isArray(rubric.criteria) && rubric.criteria.length > 0) {
    return rubric.criteria.map((c, idx) => ({
      criterionId: c._id ? String(c._id) : c.id ? String(c.id) : null,
      criterionName: String(c.name || c.criterionName || `Criterion ${idx + 1}`).trim(),
      description: String(c.description || '').trim(),
      maxMarks: Number(c.maxMarks),
      weightage: Number.isFinite(Number(c.weightage)) ? Number(c.weightage) : 0,
      checks: Array.isArray(c.checks) ? c.checks : [],
    }))
  }

  // Fallback ONLY for legacy evaluations that already carry a historical snapshot
  if (evaluation) {
    const v0 = Array.isArray(evaluation.versions) && evaluation.versions.length > 0
      ? evaluation.versions[0]
      : null
    const snapshot = Array.isArray(v0?.criteriaResults) && v0.criteriaResults.length > 0
      ? v0.criteriaResults
      : Array.isArray(evaluation.criteriaResults)
      ? evaluation.criteriaResults
      : []

    if (snapshot.length > 0) {
      return snapshot.map((c, idx) => ({
        criterionId: c.criterionId ? String(c.criterionId) : c._id ? String(c._id) : null,
        criterionName: String(c.criterionName || c.name || `Criterion ${idx + 1}`).trim(),
        description: String(c.description || '').trim(),
        maxMarks: Number(c.maxMarks),
        weightage: Number.isFinite(Number(c.weightage)) ? Number(c.weightage) : 0,
        checks: Array.isArray(c.checks) ? c.checks : [],
      }))
    }
  }

  return []
}

function resolveHistoricalSnapshotCriteria(evaluation, fallbackRubric = null) {
  if (!evaluation) return []

  const v0 = Array.isArray(evaluation.versions) && evaluation.versions.length > 0
    ? evaluation.versions[0]
    : null
  const snapshot = Array.isArray(v0?.criteriaResults) && v0.criteriaResults.length > 0
    ? v0.criteriaResults
    : Array.isArray(evaluation.criteriaResults)
    ? evaluation.criteriaResults
    : []

  if (snapshot.length > 0) {
    const rubricCriteria = Array.isArray(fallbackRubric?.criteria) ? fallbackRubric.criteria : []
    return snapshot.map((c, idx) => {
      let maxMarks = Number(c.maxMarks)
      if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
        const matched = rubricCriteria.find(
          (rc) =>
            (c.criterionId && rc._id && String(rc._id) === String(c.criterionId)) ||
            String(rc.name || '').trim().toLowerCase() === String(c.criterionName || '').trim().toLowerCase(),
        )
        maxMarks = Number(matched?.maxMarks)
      }
      return {
        criterionId: c.criterionId ? String(c.criterionId) : c._id ? String(c._id) : null,
        criterionName: String(c.criterionName || c.name || `Criterion ${idx + 1}`).trim(),
        description: String(c.description || '').trim(),
        maxMarks,
        weightage: Number.isFinite(Number(c.weightage)) ? Number(c.weightage) : 0,
        checks: Array.isArray(c.checks) ? c.checks : [],
      }
    })
  }

  return buildAuthoritativeCriteria(fallbackRubric, null)
}

function findMatchingAuthoritativeIndex(entry, authoritativeCriteria) {
  const entryId = entry?.criterionId ? String(entry.criterionId).trim() : ''
  const entryName = String(entry?.criterionName || entry?.name || '').trim().toLowerCase()

  if (entryId) {
    const byId = authoritativeCriteria.findIndex((c) => c.criterionId && c.criterionId === entryId)
    if (byId !== -1) return byId
    // Reject unknown explicit criterionId rather than silently falling back by name
    return -1
  }

  if (entryName) {
    return authoritativeCriteria.findIndex((c) => c.criterionName.toLowerCase() === entryName)
  }

  return -1
}

function validateAwardedMarkValue(rawValue, maxMarks, criterionName, { requireAssessable = false, scoringPrecision = null } = {}) {
  if (rawValue === null || rawValue === undefined) {
    if (requireAssessable) {
      throw makeGradeError(`Criterion "${criterionName}" requires a numeric score before finalization`)
    }
    return { assessable: false, awardedMarks: null }
  }

  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    throw makeGradeError(`Criterion "${criterionName}" marks must be a finite number`)
  }

  if (rawValue < 0) {
    throw makeGradeError(`Criterion "${criterionName}" marks cannot be negative`)
  }

  if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
    throw makeGradeError(`Authoritative maximum marks missing for criterion "${criterionName}"`, 409)
  }

  if (rawValue > maxMarks) {
    throw makeGradeError(`Criterion "${criterionName}" marks (${rawValue}) cannot exceed maximum (${maxMarks})`)
  }

  if (scoringPrecision === 'integer' && !Number.isInteger(rawValue)) {
    throw makeGradeError(`Criterion "${criterionName}" requires integer marks (received ${rawValue})`)
  }

  if (scoringPrecision === 'half' && Math.abs(rawValue * 2 - Math.round(rawValue * 2)) > 1e-6) {
    throw makeGradeError(`Criterion "${criterionName}" requires half-mark increments of 0.5 (received ${rawValue})`)
  }

  return { assessable: true, awardedMarks: roundMarks(rawValue) }
}

/**
 * Validates submitted evaluation criteria against authoritative rubric criteria
 * and computes finalMarks / facilitatorMarks exclusively on the server.
 */
function validateAndNormalizeEvaluationCriteria({
  submittedCriteria,
  authoritativeCriteria,
  targetStatus = 'draft',
  clientFinalMarks,
  clientFacilitatorMarks,
  assignmentTotalMarks,
  scoringPrecision = null,
}) {
  if (!Array.isArray(authoritativeCriteria) || authoritativeCriteria.length === 0) {
    throw makeGradeError('Authoritative rubric criteria are missing; administrative reconciliation is required', 409)
  }

  for (const ac of authoritativeCriteria) {
    if (!Number.isFinite(ac.maxMarks) || ac.maxMarks <= 0) {
      throw makeGradeError(`Authoritative rubric criterion "${ac.criterionName}" has invalid maxMarks`, 409)
    }
  }

  const isFinalizing = targetStatus === 'approved'
  if (!Array.isArray(submittedCriteria) || submittedCriteria.length === 0) {
    throw makeGradeError('criteriaResults must be a non-empty array matching the assignment rubric')
  }

  const seenIndices = new Set()
  const matchedByIndex = new Map()

  for (const entry of submittedCriteria) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw makeGradeError('Each criterion result must be a valid object')
    }

    const idx = findMatchingAuthoritativeIndex(entry, authoritativeCriteria)
    if (idx === -1) {
      const label = entry.criterionId || entry.criterionName || 'unknown'
      throw makeGradeError(`Unknown or invalid rubric criterion "${label}"`)
    }

    if (seenIndices.has(idx)) {
      throw makeGradeError(`Duplicate criterion entry "${authoritativeCriteria[idx].criterionName}"`)
    }
    seenIndices.add(idx)
    matchedByIndex.set(idx, entry)
  }

  if (isFinalizing && seenIndices.size !== authoritativeCriteria.length) {
    const missing = authoritativeCriteria.find((_, idx) => !seenIndices.has(idx))
    throw makeGradeError(`All rubric criteria must be assessed before finalization (missing "${missing?.criterionName}")`)
  }

  const normalizedCriteria = []
  let computedSum = 0
  let unassessableCount = 0

  for (let i = 0; i < authoritativeCriteria.length; i++) {
    const authCrit = authoritativeCriteria[i]
    const entry = matchedByIndex.get(i)

    if (!entry) {
      // Partial draft only
      normalizedCriteria.push({
        ...(authCrit.criterionId ? { criterionId: authCrit.criterionId } : {}),
        criterionName: authCrit.criterionName,
        description: authCrit.description,
        maxMarks: authCrit.maxMarks,
        weightage: authCrit.weightage,
        checks: authCrit.checks,
        assessable: false,
        awardedMarks: null,
        facilitatorComment: '',
      })
      unassessableCount += 1
      continue
    }

    const explicitUnassessable = entry.assessable === false
    if (explicitUnassessable && isFinalizing) {
      throw makeGradeError(
        `Criterion "${authCrit.criterionName}" is marked unassessable and must be resolved before finalization`,
      )
    }

    const markCheck = explicitUnassessable
      ? { assessable: false, awardedMarks: null }
      : validateAwardedMarkValue(entry.awardedMarks, authCrit.maxMarks, authCrit.criterionName, {
          requireAssessable: isFinalizing,
          scoringPrecision,
        })

    if (!markCheck.assessable) {
      unassessableCount += 1
    } else {
      computedSum += markCheck.awardedMarks
    }

    normalizedCriteria.push({
      ...(authCrit.criterionId ? { criterionId: authCrit.criterionId } : {}),
      criterionName: authCrit.criterionName,
      description: authCrit.description,
      maxMarks: authCrit.maxMarks,
      weightage: authCrit.weightage,
      checks: authCrit.checks,
      assessable: markCheck.assessable,
      awardedMarks: markCheck.awardedMarks,
      ...(entry.automatedStatus !== undefined ? { automatedStatus: entry.automatedStatus } : {}),
      ...(entry.automatedNotes !== undefined ? { automatedNotes: String(entry.automatedNotes || '').trim() } : {}),
      ...(Array.isArray(entry.evidenceRefs) ? { evidenceRefs: entry.evidenceRefs.map(String) } : {}),
      ...(entry.confidence !== undefined ? { confidence: String(entry.confidence || '').trim() } : {}),
      facilitatorComment: typeof entry.facilitatorComment === 'string' ? entry.facilitatorComment.trim() : '',
    })
  }

  const authoritativeTotal = roundMarks(computedSum)
  const maxAllowedTotal = Number.isFinite(Number(assignmentTotalMarks)) && Number(assignmentTotalMarks) > 0
    ? Number(assignmentTotalMarks)
    : roundMarks(authoritativeCriteria.reduce((s, c) => s + c.maxMarks, 0))

  if (authoritativeTotal > maxAllowedTotal + 0.01) {
    throw makeGradeError(
      `Computed total (${authoritativeTotal}) exceeds assignment maximum marks (${maxAllowedTotal})`,
    )
  }

  if (isFinalizing) {
    if (clientFinalMarks !== undefined) {
      if (typeof clientFinalMarks !== 'number' || !Number.isFinite(clientFinalMarks)) {
        throw makeGradeError('finalMarks must be a finite number')
      }
      if (Math.abs(clientFinalMarks - authoritativeTotal) > 0.01) {
        throw makeGradeError(
          `Client-supplied finalMarks (${clientFinalMarks}) does not match authoritative criterion total (${authoritativeTotal})`,
        )
      }
    }
    if (clientFacilitatorMarks !== undefined) {
      if (typeof clientFacilitatorMarks !== 'number' || !Number.isFinite(clientFacilitatorMarks)) {
        throw makeGradeError('facilitatorMarks must be a finite number')
      }
      if (Math.abs(clientFacilitatorMarks - authoritativeTotal) > 0.01) {
        throw makeGradeError(
          `Client-supplied facilitatorMarks (${clientFacilitatorMarks}) does not match authoritative criterion total (${authoritativeTotal})`,
        )
      }
    }
  }

  return {
    criteriaResults: normalizedCriteria,
    computedTotalMarks: unassessableCount === 0 ? authoritativeTotal : null,
    finalMarks: isFinalizing ? authoritativeTotal : undefined,
    facilitatorMarks: unassessableCount === 0 ? authoritativeTotal : undefined,
    hasUnassessable: unassessableCount > 0,
  }
}

/**
 * Validates re-evaluation revisedScores against historical finalized criteria snapshot
 * and computes revisedTotalScore exclusively on the server.
 */
function validateAndApplyReevaluationRevision({
  evaluation,
  historicalCriteria,
  revisedScores,
  revisedCriterionFeedback,
  clientRevisedTotalScore,
  assignmentTotalMarks,
}) {
  if (!Array.isArray(historicalCriteria) || historicalCriteria.length === 0) {
    throw makeGradeError(
      'Authoritative historical rubric snapshot is missing; administrative reconciliation is required',
      409,
    )
  }

  for (const hc of historicalCriteria) {
    if (!Number.isFinite(hc.maxMarks) || hc.maxMarks <= 0) {
      throw makeGradeError(
        `Missing authoritative maxMarks for historical criterion "${hc.criterionName}"; administrative reconciliation required`,
        409,
      )
    }
  }

  const currentResults = Array.isArray(evaluation?.criteriaResults) ? evaluation.criteriaResults : []
  if (currentResults.length === 0) {
    throw makeGradeError('Evaluation has no criterion snapshot to revise', 409)
  }

  // Reject unknown criterion keys in revisedScores
  if (revisedScores !== undefined && revisedScores !== null) {
    if (typeof revisedScores !== 'object' || Array.isArray(revisedScores)) {
      throw makeGradeError('revisedScores must be an object keyed by criterion ID or name')
    }

    const seenTargets = new Set()
    for (const key of Object.keys(revisedScores)) {
      const idx = historicalCriteria.findIndex(
        (hc) =>
          (hc.criterionId && hc.criterionId === key) ||
          hc.criterionName.toLowerCase() === String(key).trim().toLowerCase(),
      )
      if (idx === -1) {
        throw makeGradeError(`Unknown criterion key "${key}" in revisedScores`)
      }
      if (seenTargets.has(idx)) {
        throw makeGradeError(`Duplicate score update for criterion "${historicalCriteria[idx].criterionName}"`)
      }
      seenTargets.add(idx)
    }
  }

  const updatedResults = []
  let computedSum = 0

  for (let i = 0; i < historicalCriteria.length; i++) {
    const authCrit = historicalCriteria[i]
    const existingCr =
      currentResults.find(
        (cr) =>
          (authCrit.criterionId && cr.criterionId && String(cr.criterionId) === authCrit.criterionId) ||
          String(cr.criterionName || '').trim().toLowerCase() === authCrit.criterionName.toLowerCase(),
      ) || {}

    const baseCr = typeof existingCr.toObject === 'function' ? existingCr.toObject() : { ...existingCr }

    let rawOverride
    if (revisedScores && typeof revisedScores === 'object') {
      if (authCrit.criterionId && revisedScores[authCrit.criterionId] !== undefined) {
        rawOverride = revisedScores[authCrit.criterionId]
      } else {
        const nameKey = Object.keys(revisedScores).find(
          (k) => k.trim().toLowerCase() === authCrit.criterionName.toLowerCase(),
        )
        if (nameKey !== undefined) rawOverride = revisedScores[nameKey]
      }
    }

    const effectiveRaw = rawOverride !== undefined ? rawOverride : baseCr.awardedMarks
    const markCheck = validateAwardedMarkValue(effectiveRaw, authCrit.maxMarks, authCrit.criterionName, {
      requireAssessable: true,
    })

    let nextComment = typeof baseCr.facilitatorComment === 'string' ? baseCr.facilitatorComment : ''
    if (revisedCriterionFeedback && typeof revisedCriterionFeedback === 'object') {
      if (authCrit.criterionId && revisedCriterionFeedback[authCrit.criterionId] !== undefined) {
        nextComment = String(revisedCriterionFeedback[authCrit.criterionId] || '').trim()
      } else if (revisedCriterionFeedback[authCrit.criterionName] !== undefined) {
        nextComment = String(revisedCriterionFeedback[authCrit.criterionName] || '').trim()
      }
    }

    computedSum += markCheck.awardedMarks
    updatedResults.push({
      ...baseCr,
      ...(authCrit.criterionId ? { criterionId: authCrit.criterionId } : {}),
      criterionName: authCrit.criterionName,
      maxMarks: authCrit.maxMarks,
      weightage: authCrit.weightage,
      assessable: true,
      awardedMarks: markCheck.awardedMarks,
      facilitatorComment: nextComment,
    })
  }

  const authoritativeTotal = roundMarks(computedSum)
  const maxAllowed = Number.isFinite(Number(assignmentTotalMarks)) && Number(assignmentTotalMarks) > 0
    ? Number(assignmentTotalMarks)
    : roundMarks(historicalCriteria.reduce((s, c) => s + c.maxMarks, 0))

  if (authoritativeTotal > maxAllowed + 0.01) {
    throw makeGradeError(
      `Revised total (${authoritativeTotal}) exceeds assignment total marks (${maxAllowed})`,
    )
  }

  if (clientRevisedTotalScore !== undefined && clientRevisedTotalScore !== null && clientRevisedTotalScore !== '') {
    if (typeof clientRevisedTotalScore !== 'number' || !Number.isFinite(clientRevisedTotalScore)) {
      throw makeGradeError('revisedTotalScore must be a finite number')
    }
    if (Math.abs(clientRevisedTotalScore - authoritativeTotal) > 0.01) {
      throw makeGradeError(
        `Client-supplied revisedTotalScore (${clientRevisedTotalScore}) does not match authoritative criterion total (${authoritativeTotal})`,
      )
    }
  }

  return {
    criteriaResults: updatedResults,
    revisedTotalScore: authoritativeTotal,
  }
}

module.exports = {
  buildAuthoritativeCriteria,
  makeGradeError,
  resolveHistoricalSnapshotCriteria,
  roundMarks,
  validateAndApplyReevaluationRevision,
  validateAndNormalizeEvaluationCriteria,
  validateAwardedMarkValue,
}
