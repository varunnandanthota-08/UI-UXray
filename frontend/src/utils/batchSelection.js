/**
 * Pure helpers for prioritizing incomplete batches and unresolved requests
 * over completed batches in both Initial Evaluation and Re-Evaluation Appeals modes.
 */

export function getEligibleInitialSubmissions(submissions = []) {
  return (Array.isArray(submissions) ? submissions : []).filter(
    (s) => s && s.evaluationStatus !== 'EVALUATED'
  );
}

export function getEligibleReevaluationRequests(requests = [], assignmentId = '') {
  return (Array.isArray(requests) ? requests : []).filter((r) => {
    if (!r) return false;
    const asgId = r.assignmentId?._id || r.assignmentId;
    const isActive =
      ['pending', 'under_review'].includes(r.rawStatus) ||
      ['REQUESTED', 'UNDER_REVIEW'].includes(r.status);
    return isActive && (!assignmentId || String(asgId) === String(assignmentId));
  });
}

export function isBatchCompleted(batch) {
  if (!batch) return false;
  if (String(batch.status || '').toUpperCase() === 'COMPLETED') return true;
  const items = Array.isArray(batch.items) ? batch.items : [];
  if (items.length > 0 && items.every((item) => item.derivedStatus === 'FINALIZED')) {
    return true;
  }
  const total = Number(batch.totalSelected ?? items.length ?? 0);
  const finalized = Number(batch.finalizedCount ?? 0);
  return total > 0 && finalized >= total;
}

export function getNewlyAvailableRequests({
  activeIncompleteBatch = null,
  batchMode = 'initial',
  assignmentSubmissions = [],
  assignmentPendingReevals = [],
} = {}) {
  const items = Array.isArray(activeIncompleteBatch?.items) ? activeIncompleteBatch.items : [];
  const activeSubIds = new Set(items.map((it) => String(it.submissionId || '')).filter(Boolean));
  const activeReevalIds = new Set(
    items
      .map((it) => String(it.reevaluationRequestId || it.reEvaluation?.id || ''))
      .filter(Boolean)
  );

  if (batchMode === 'reevaluation') {
    const pending = Array.isArray(assignmentPendingReevals) ? assignmentPendingReevals : [];
    if (!activeIncompleteBatch) return pending;
    return pending.filter((req) => {
      const rid = String(req.id || req._id || '');
      const sid = String(req.submissionId?._id || req.submissionId || '');
      return (!rid || !activeReevalIds.has(rid)) && (!sid || !activeSubIds.has(sid));
    });
  }

  const unfinalizedSubs = (Array.isArray(assignmentSubmissions) ? assignmentSubmissions : []).filter(
    (s) => s.evaluationStatus !== 'EVALUATED'
  );
  if (!activeIncompleteBatch) return unfinalizedSubs;
  return unfinalizedSubs.filter((s) => !activeSubIds.has(String(s.id || s._id || '')));
}

export function selectDefaultBatchState({
  batches = [],
  assignmentId = '',
  batchMode = 'initial',
  assignmentSubmissions = [],
  assignmentPendingReevals = [],
} = {}) {
  const normalizedMode = batchMode === 'reevaluation' ? 'reevaluation' : 'initial';
  const modeBatches = (Array.isArray(batches) ? batches : []).filter(
    (b) =>
      b &&
      (!assignmentId || String(b.assignmentId) === String(assignmentId)) &&
      (b.batchMode || 'initial') === normalizedMode &&
      String(b.status || '').toUpperCase() !== 'CANCELLED' &&
      Array.isArray(b.items) &&
      b.items.length > 0
  );

  const incompleteBatches = modeBatches.filter((b) => !isBatchCompleted(b));
  const completedBatches = modeBatches.filter((b) => isBatchCompleted(b));
  const activeIncompleteBatch = incompleteBatches[0] || null;

  const newlyAvailableRequests = getNewlyAvailableRequests({
    activeIncompleteBatch,
    batchMode: normalizedMode,
    assignmentSubmissions,
    assignmentPendingReevals,
  });

  return {
    selectedBatch: activeIncompleteBatch,
    incompleteBatches,
    completedBatches,
    newlyAvailableRequests,
  };
}
