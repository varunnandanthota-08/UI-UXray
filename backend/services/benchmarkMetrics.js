/**
 * Reproducible Benchmark Accuracy, Grounding, Consistency & Human Agreement Metrics (Phase 3E)
 */

const DEFAULT_ACCEPTANCE_TARGETS = {
  normalizedMaeMaxPercent: 10,
  mae20MarkAssignmentMax: 2,
  relevanceMacroF1Min: 0.95,
  mandatoryDeliverableAccuracyMinPercent: 95,
  unsupportedFactualClaimsMax: 0,
  correctAbstentionRateMinPercent: 100,
  invalidCriterionMarksMax: 0,
  repeatedRunStdDev20MarkMax: 1,
}

function roundMetric(val, digits = 4) {
  if (!Number.isFinite(val)) return null
  const factor = 10 ** digits
  return Math.round(val * factor) / factor
}

function computeNumericalMetrics(records = []) {
  const validPairs = []
  const criterionAbsErrors = []
  let invalidCriterionMarks = 0

  for (const r of records) {
    if (r.providerFailed) continue
    if (Array.isArray(r.criteriaResults)) {
      for (const cr of r.criteriaResults) {
        if (cr.awardedMarks !== null && cr.awardedMarks !== undefined) {
          if (cr.awardedMarks < 0 || (Number.isFinite(cr.maxMarks) && cr.awardedMarks > cr.maxMarks)) {
            invalidCriterionMarks += 1
          }
        }
      }
    }

    const humanTotal = r.humanTotalMarks
    const aiTotal = r.aiTotalMarks
    const maxMarks = Number(r.totalMaxMarks || 0)

    if (typeof humanTotal === 'number' && typeof aiTotal === 'number' && maxMarks > 0) {
      const signed = aiTotal - humanTotal
      const abs = Math.abs(signed)
      validPairs.push({ signed, abs, normAbs: (abs / maxMarks) * 100, maxMarks })
    }

    if (Array.isArray(r.humanCriteria) && Array.isArray(r.aiCriteria)) {
      for (let i = 0; i < r.humanCriteria.length; i += 1) {
        const hm = r.humanCriteria[i]?.awardedMarks
        const am = r.aiCriteria[i]?.awardedMarks
        if (typeof hm === 'number' && typeof am === 'number') {
          criterionAbsErrors.push(Math.abs(am - hm))
        }
      }
    }
  }

  if (validPairs.length === 0) {
    return {
      status: 'NOT_MEASURED',
      measuredCount: 0,
      assessableCoverage: 0,
      totalScoreMae: null,
      normalizedMaePercent: null,
      rmse: null,
      meanSignedError: null,
      withinOneMarkPercent: null,
      withinTwoMarksPercent: null,
      criterionMae: null,
      invalidCriterionMarks,
    }
  }

  const n = validPairs.length
  const mae = validPairs.reduce((s, p) => s + p.abs, 0) / n
  const normMae = validPairs.reduce((s, p) => s + p.normAbs, 0) / n
  const rmse = Math.sqrt(validPairs.reduce((s, p) => s + p.abs ** 2, 0) / n)
  const mse = validPairs.reduce((s, p) => s + p.signed, 0) / n
  const within1 = (validPairs.filter((p) => p.abs <= 1).length / n) * 100
  const within2 = (validPairs.filter((p) => p.abs <= 2).length / n) * 100
  const criterionMae =
    criterionAbsErrors.length > 0
      ? criterionAbsErrors.reduce((s, e) => s + e, 0) / criterionAbsErrors.length
      : null

  return {
    status: 'MEASURED',
    measuredCount: n,
    assessableCoverage: roundMetric(n / Math.max(1, records.length)),
    totalScoreMae: roundMetric(mae, 3),
    normalizedMaePercent: roundMetric(normMae, 2),
    rmse: roundMetric(rmse, 3),
    meanSignedError: roundMetric(mse, 3),
    withinOneMarkPercent: roundMetric(within1, 2),
    withinTwoMarksPercent: roundMetric(within2, 2),
    criterionMae: criterionMae !== null ? roundMetric(criterionMae, 3) : null,
    invalidCriterionMarks,
  }
}

function computeClassificationMetrics(records = []) {
  const relPairs = records.filter((r) => !r.providerFailed && r.humanRelevance && r.aiRelevance)
  const compPairs = records.filter((r) => !r.providerFailed && r.humanCompletion && r.aiCompletion)

  let relevanceMetrics = { status: 'NOT_MEASURED', measuredCount: 0, macroF1: null, perClass: {}, confusionMatrix: {} }
  if (relPairs.length > 0) {
    const classes = Array.from(new Set([...relPairs.map((p) => p.humanRelevance), ...relPairs.map((p) => p.aiRelevance)]))
    const confusionMatrix = {}
    for (const c1 of classes) {
      confusionMatrix[c1] = {}
      for (const c2 of classes) confusionMatrix[c1][c2] = 0
    }
    for (const p of relPairs) confusionMatrix[p.humanRelevance][p.aiRelevance] += 1

    const perClass = {}
    let f1Sum = 0
    for (const cls of classes) {
      const tp = confusionMatrix[cls][cls] || 0
      const fp = classes.reduce((s, actual) => (actual === cls ? s : s + (confusionMatrix[actual][cls] || 0)), 0)
      const fn = classes.reduce((s, pred) => (pred === cls ? s : s + (confusionMatrix[cls][pred] || 0)), 0)
      const precision = tp + fp > 0 ? tp / (tp + fp) : 0
      const recall = tp + fn > 0 ? tp / (tp + fn) : 0
      const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
      perClass[cls] = { precision: roundMetric(precision), recall: roundMetric(recall), f1: roundMetric(f1) }
      f1Sum += f1
    }
    relevanceMetrics = {
      status: 'MEASURED',
      measuredCount: relPairs.length,
      macroF1: roundMetric(f1Sum / classes.length),
      perClass,
      confusionMatrix,
    }
  }

  const completionAccuracy =
    compPairs.length > 0
      ? roundMetric((compPairs.filter((p) => p.humanCompletion === p.aiCompletion).length / compPairs.length) * 100, 2)
      : null

  const delivPairs = records.flatMap((r) =>
    !r.providerFailed && Array.isArray(r.deliverablePairs) ? r.deliverablePairs : []
  )
  const deliverableAccuracy =
    delivPairs.length > 0
      ? roundMetric((delivPairs.filter((d) => d.humanStatus === d.aiStatus).length / delivPairs.length) * 100, 2)
      : null

  // Abstention metrics (humanTotalMarks === null means unassessable)
  const labelledAbstention = records.filter((r) => !r.providerFailed && r.labelled === true)
  const unassessable = labelledAbstention.filter((r) => r.humanTotalMarks === null)
  const assessable = labelledAbstention.filter((r) => typeof r.humanTotalMarks === 'number')

  const correctAbstentionRatePercent =
    unassessable.length > 0
      ? roundMetric((unassessable.filter((r) => r.aiTotalMarks === null).length / unassessable.length) * 100, 2)
      : null
  const falseAbstentionRatePercent =
    assessable.length > 0
      ? roundMetric((assessable.filter((r) => r.aiTotalMarks === null).length / assessable.length) * 100, 2)
      : null

  return {
    relevance: relevanceMetrics,
    completionAccuracyPercent: completionAccuracy,
    mandatoryDeliverableAccuracyPercent: deliverableAccuracy,
    abstention: {
      status: unassessable.length > 0 || assessable.length > 0 ? 'MEASURED' : 'NOT_MEASURED',
      unassessableCount: unassessable.length,
      assessableCount: assessable.length,
      correctAbstentionRatePercent,
      falseAbstentionRatePercent,
    },
  }
}

function computeGroundingMetrics(records = []) {
  if (!Array.isArray(records) || records.length === 0) {
    return { status: 'NOT_MEASURED' }
  }
  let invalidRefs = 0
  let contradicted = 0
  let unsupported = 0
  let requiresHuman = 0
  let totalWithScreenshots = 0

  for (const r of records) {
    if (r.providerFailed) continue
    invalidRefs += Number(r.invalidEvidenceRefsCount || 0)
    contradicted += Number(r.contradictedClaimsCount || 0)
    unsupported += Number(r.unsupportedClaimsCount || 0)
    requiresHuman += Number(r.requiresFacilitatorVerificationCount || 0)
    if (Number(r.renderedImagesCount || 0) > 0) totalWithScreenshots += 1
  }

  return {
    status: 'MEASURED',
    invalidEvidenceRefs: invalidRefs,
    contradictedFactualClaims: contradicted,
    unsupportedFactualClaims: unsupported,
    claimsRequiringHumanVerification: requiresHuman,
    screenshotCoverageCount: totalWithScreenshots,
  }
}

function computeConsistencyMetrics(runGroups = {}) {
  const entries = Object.entries(runGroups).filter(([, runs]) => Array.isArray(runs) && runs.length >= 2)
  if (entries.length === 0) {
    return { status: 'NOT_MEASURED', sampleCount: 0, maxScoreRange: null, meanStdDev: null, classificationDisagreements: 0 }
  }

  const ranges = []
  const stdDevs = []
  let disagreements = 0

  for (const [, runs] of entries) {
    const scores = runs.map((r) => r.aiTotalMarks).filter((s) => typeof s === 'number')
    if (scores.length >= 2) {
      const min = Math.min(...scores)
      const max = Math.max(...scores)
      const mean = scores.reduce((a, b) => a + b, 0) / scores.length
      const variance = scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length
      ranges.push(max - min)
      stdDevs.push(Math.sqrt(variance))
    }
    const relSet = new Set(runs.map((r) => r.aiRelevance).filter(Boolean))
    const compSet = new Set(runs.map((r) => r.aiCompletion).filter(Boolean))
    if (relSet.size > 1 || compSet.size > 1) disagreements += 1
  }

  return {
    status: 'MEASURED',
    sampleCount: entries.length,
    maxScoreRange: ranges.length > 0 ? roundMetric(Math.max(...ranges), 3) : null,
    meanStdDev: stdDevs.length > 0 ? roundMetric(stdDevs.reduce((a, b) => a + b, 0) / stdDevs.length, 4) : null,
    classificationDisagreements: disagreements,
  }
}

function generateBenchmarkReport({
  suiteResult,
  records = [],
  runGroups = {},
  humanAgreements = [],
  targets = DEFAULT_ACCEPTANCE_TARGETS,
} = {}) {
  const numerical = computeNumericalMetrics(records)
  const classification = computeClassificationMetrics(records)
  const grounding = computeGroundingMetrics(records)
  const consistency = computeConsistencyMetrics(runGroups)
  const providerFailures = records.filter((r) => r.providerFailed).length

  const targetComparison = {
    normalizedMae:
      numerical.normalizedMaePercent === null
        ? 'NOT_MEASURED'
        : numerical.normalizedMaePercent <= targets.normalizedMaeMaxPercent
        ? 'MEETS_TARGET'
        : 'BELOW_TARGET',
    relevanceMacroF1:
      classification.relevance.macroF1 === null
        ? 'NOT_MEASURED'
        : classification.relevance.macroF1 >= targets.relevanceMacroF1Min
        ? 'MEETS_TARGET'
        : 'BELOW_TARGET',
    correctAbstention:
      classification.abstention.correctAbstentionRatePercent === null
        ? 'NOT_MEASURED'
        : classification.abstention.correctAbstentionRatePercent >= targets.correctAbstentionRateMinPercent
        ? 'MEETS_TARGET'
        : 'BELOW_TARGET',
    repeatedRunStdDev:
      consistency.meanStdDev === null
        ? 'NOT_MEASURED'
        : consistency.meanStdDev <= targets.repeatedRunStdDev20MarkMax
        ? 'MEETS_TARGET'
        : 'BELOW_TARGET',
  }

  const reportJson = {
    generatedAt: new Date().toISOString(),
    offlineOnly: suiteResult?.offlineOnly ?? true,
    dataset: suiteResult?.reconciliation || {},
    evaluatorConfig: {
      promptVersion: suiteResult?.promptVersion || null,
      promptContentHash: suiteResult?.promptContentHash || null,
      evaluatorFingerprint: suiteResult?.evaluatorFingerprint || null,
      modelConfig: suiteResult?.modelConfig || null,
      rubricScoringPolicy: suiteResult?.rubricScoringPolicy || null,
      evidenceSchemaVersion: suiteResult?.evidenceSchemaVersion || null,
    },
    numerical,
    classification,
    grounding,
    consistency,
    humanAgreement:
      humanAgreements.length > 0 ? { status: 'MEASURED', pairs: humanAgreements } : { status: 'NOT_MEASURED', pairs: [] },
    providerFailures,
    acceptanceTargets: targets,
    targetComparison,
    limitations: [
      'A 35-sample manifest provides directional validation only and has wide statistical confidence intervals.',
      ...(suiteResult?.offlineOnly ? ['Offline execution does not measure live Gemini model accuracy.'] : []),
      ...(suiteResult?.humanLabelledCount === 0 ? ['Zero independently human-labelled samples available; metrics requiring ground truth are NOT_MEASURED.'] : []),
    ],
  }

  const markdown = [
    `# Benchmark Validation Report`,
    `- **Mode:** ${reportJson.offlineOnly ? 'OFFLINE (no external API calls)' : 'CONTROLLED LIVE'}`,
    `- **Evaluator Fingerprint:** \`${reportJson.evaluatorConfig.evaluatorFingerprint}\` (prompt \`${reportJson.evaluatorConfig.promptVersion}\`)`,
    `- **Human-Labelled Samples:** ${suiteResult?.humanLabelledCount ?? 0}`,
    `- **Numerical MAE:** ${numerical.status === 'NOT_MEASURED' ? 'NOT_MEASURED' : `${numerical.totalScoreMae} (${numerical.normalizedMaePercent}%)`}`,
    `- **Relevance Macro F1:** ${classification.relevance.status === 'NOT_MEASURED' ? 'NOT_MEASURED' : classification.relevance.macroF1}`,
    `- **Correct Abstention:** ${classification.abstention.correctAbstentionRatePercent ?? 'NOT_MEASURED'}`,
    `- **Provider Failures:** ${providerFailures}`,
  ].join('\n')

  return { json: reportJson, markdown }
}

module.exports = {
  DEFAULT_ACCEPTANCE_TARGETS,
  computeClassificationMetrics,
  computeConsistencyMetrics,
  computeGroundingMetrics,
  computeNumericalMetrics,
  generateBenchmarkReport,
}
