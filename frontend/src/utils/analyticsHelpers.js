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
