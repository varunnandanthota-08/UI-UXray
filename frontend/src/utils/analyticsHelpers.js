/**
 * Authoritative criterion max-marks resolution and attainment helpers for Analytics.
 * Never fabricates a default maxMarks (such as 10) when both the rubric and
 * finalized evaluation snapshots lack a positive finite maxMarks value.
 */

export function resolveCriterionMaxMarks(criterion = {}, evaluations = []) {
  const critId = criterion?.id ? String(criterion.id) : null;
  const critTitleLower = String(criterion?.title || criterion?.name || '').trim().toLowerCase();

  // 1. Prefer authoritative finalized/versioned evaluation snapshots over mutable current rubric
  for (const ev of Array.isArray(evaluations) ? evaluations : []) {
    const versionList = Array.isArray(ev?.versions) ? ev.versions : [];
    const latestVersionBreakdown =
      versionList.length > 0 && Array.isArray(versionList[versionList.length - 1]?.criteriaBreakdown)
        ? versionList[versionList.length - 1].criteriaBreakdown
        : [];
    const breakdown =
      Array.isArray(ev?.criteriaBreakdown) && ev.criteriaBreakdown.length > 0
        ? ev.criteriaBreakdown
        : latestVersionBreakdown;

    const matched = breakdown.find(
      (cb) =>
        (critId && cb?.id && String(cb.id) === critId) ||
        (critTitleLower &&
          String(cb?.name || cb?.title || '').trim().toLowerCase() === critTitleLower)
    );
    if (matched) {
      const snapMax = Number(matched.maxScore ?? matched.maxMarks ?? matched.points);
      if (Number.isFinite(snapMax) && snapMax > 0) {
        return snapMax;
      }
    }
  }

  // 2. Fallback to current rubric criterion when no finalized evaluation snapshot exists yet
  const rubricMax = Number(criterion?.maxMarks ?? criterion?.points ?? criterion?.maxScore);
  if (Number.isFinite(rubricMax) && rubricMax > 0) {
    return rubricMax;
  }

  return null;
}

export function computeCriterionAttainment({ criterion = {}, evaluations = [] } = {}) {
  const critId = criterion?.id ? String(criterion.id) : null;
  const critTitleLower = String(criterion?.title || criterion?.name || '').trim().toLowerCase();

  const scores = (Array.isArray(evaluations) ? evaluations : [])
    .map((ev) => {
      if (ev?.criterionScores && critId && typeof ev.criterionScores[critId] === 'number') {
        return ev.criterionScores[critId];
      }
      const breakdown = Array.isArray(ev?.criteriaBreakdown) ? ev.criteriaBreakdown : [];
      const matched = breakdown.find(
        (cb) =>
          (critId && cb?.id && String(cb.id) === critId) ||
          (critTitleLower &&
            String(cb?.name || cb?.title || '').trim().toLowerCase() === critTitleLower)
      );
      return matched && typeof matched.score === 'number' ? matched.score : null;
    })
    .filter((s) => typeof s === 'number' && Number.isFinite(s));

  const avgScore =
    scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const maxPoints = resolveCriterionMaxMarks(criterion, evaluations);
  const attainmentPct =
    avgScore !== null && maxPoints !== null && maxPoints > 0
      ? Math.round((avgScore / maxPoints) * 100)
      : null;

  let attainmentLabel = 'No data';
  let attainmentVariant = 'neutral';
  if (attainmentPct !== null) {
    if (attainmentPct >= 85) {
      attainmentLabel = 'Higher average attainment';
      attainmentVariant = 'emerald';
    } else if (attainmentPct >= 70) {
      attainmentLabel = 'Balanced attainment';
      attainmentVariant = 'blue';
    } else {
      attainmentLabel = 'Frequently lower-scoring criterion';
      attainmentVariant = 'warning';
    }
  } else if (avgScore !== null) {
    attainmentLabel = 'Max marks unavailable';
  }

  return {
    id: criterion?.id || critTitleLower,
    title: criterion?.title || criterion?.name || 'Criterion',
    maxPoints,
    avgScore: avgScore !== null ? avgScore.toFixed(1) : null,
    attainmentPct,
    attainmentLabel,
    attainmentVariant,
  };
}

/**
 * Resolves the authoritative max marks for an evaluation record from its
 * finalized version/snapshot before falling back to assignment maxScore.
 * Returns null when no positive finite max marks exist.
 */
export function resolveEvaluationMaxScore(ev = {}) {
  if (!ev || typeof ev !== 'object') return null;

  const versionList = Array.isArray(ev.versions) ? ev.versions : [];
  const latestVersion = versionList.length > 0 ? versionList[versionList.length - 1] : null;
  const snapshotBreakdown =
    Array.isArray(latestVersion?.criteriaBreakdown) && latestVersion.criteriaBreakdown.length > 0
      ? latestVersion.criteriaBreakdown
      : Array.isArray(ev.criteriaBreakdown)
      ? ev.criteriaBreakdown
      : [];

  if (snapshotBreakdown.length > 0) {
    let sumMax = 0;
    let allValid = true;
    for (const cb of snapshotBreakdown) {
      const m = Number(cb?.maxScore ?? cb?.maxMarks ?? cb?.points);
      if (!Number.isFinite(m) || m <= 0) {
        allValid = false;
        break;
      }
      sumMax += m;
    }
    if (allValid && sumMax > 0) return sumMax;
  }

  const directMax = Number(ev.maxScore ?? ev.totalMaxMarks ?? ev.assignmentId?.totalMarks);
  if (Number.isFinite(directMax) && directMax > 0) return directMax;

  return null;
}

/**
 * Computes normalized average evaluation percentage across valid finalized scores
 * (including genuine 0 scores, excluding null/undefined/unassessable entries).
 */
export function computeEvaluationAverageSummary(evaluations = []) {
  const list = Array.isArray(evaluations) ? evaluations : [];
  const validPercentages = [];

  for (const ev of list) {
    if (!ev || ev.assessable === false || ev.status === 'UNABLE_TO_ASSESS') continue;
    const versionList = Array.isArray(ev.versions) ? ev.versions : [];
    const latestVersion = versionList.length > 0 ? versionList[versionList.length - 1] : null;
    const rawScore = latestVersion?.score ?? latestVersion?.finalMarks ?? ev.score ?? ev.finalMarks;
    if (rawScore === null || rawScore === undefined || rawScore === '') continue;

    const numericScore = Number(rawScore);
    const maxScore = resolveEvaluationMaxScore(ev);
    if (!Number.isFinite(numericScore) || numericScore < 0 || !maxScore || maxScore <= 0) {
      continue;
    }
    validPercentages.push((numericScore / maxScore) * 100);
  }

  if (validPercentages.length === 0) {
    return { averagePercent: null, validCount: 0 };
  }

  const meanPct = validPercentages.reduce((sum, p) => sum + p, 0) / validPercentages.length;
  return {
    averagePercent: Math.round(meanPct * 10) / 10,
    validCount: validPercentages.length,
  };
}
