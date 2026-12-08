import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import StudentAvatar from '../../components/ui/StudentAvatar';
import SubmissionReviewModal from '../../components/facilitator/SubmissionReviewModal';
import { batchApi } from '../../api/batchApi';
import { evaluationApi } from '../../api/evaluationApi';
import { submissionApi } from '../../api/submissionApi';
import { assignmentApi } from '../../api/assignmentApi';
import { rubricApi } from '../../api/rubricApi';
import { deduplicateClientSubmissions, isDemoSession } from '../../api/facilitatorApi';
import {
  getEligibleInitialSubmissions,
  getEligibleReevaluationRequests,
  isBatchCompleted,
  selectDefaultBatchState,
} from '../../utils/batchSelection';
import { CANONICAL_COURSES } from '../../data/curriculum';
import {
  getFacilitatorAssignments,
  getFacilitatorRubrics,
  getFacilitatorSubmissions,
  getFacilitatorBatches
} from '../../data/mockFacilitatorData';
import {
  Sparkles,
  Play,
  Pause,
  XSquare,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Search,
  History,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Check
} from 'lucide-react';

const SELECTED_ASSIGNMENT_STORAGE_KEY = 'barabari_batch_selected_assignment';

function readStoredAssignmentSelection() {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(SELECTED_ASSIGNMENT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeStoredAssignmentSelection(id) {
  if (typeof window === 'undefined' || !id) return;
  try {
    localStorage.setItem(SELECTED_ASSIGNMENT_STORAGE_KEY, id);
  } catch {
    // ignore storage errors
  }
}

function formatAiErrorSummary(category = '', message = '') {
  const cat = String(category || '').toLowerCase();
  const msgLower = String(message || '').toLowerCase();
  if (cat === 'timeout' || msgLower.includes('timed out')) return 'Request Timeout (504)';
  if (cat === 'rate_limit' || msgLower.includes('rate limit') || msgLower.includes('quota')) return 'Quota Exceeded (429)';
  if (cat === 'unavailable' || msgLower.includes('unavailable') || msgLower.includes('503')) return 'AI Model Unavailable (503)';
  if (cat === 'auth' || msgLower.includes('authentication') || msgLower.includes('api_key')) return 'AI Config Error';
  if (cat === 'invalid_response' || msgLower.includes('validation') || msgLower.includes('non-json')) return 'Invalid AI Response';
  if (cat === 'network' || msgLower.includes('network')) return 'Network Interruption';
  if (msgLower.includes('inaccessible') || msgLower.includes('figma')) return 'Inaccessible Evidence';
  return 'AI Analysis Failed';
}

function buildAiInsightsFromEvaluation(sub, ev, item, selectedRubric) {
  const deliverables = sub?.deliverables || [];
  const missing = deliverables.filter((d) => !d.isSubmitted);

  // Real-backend Gemini / preparer evaluation record
  if (ev && (ev.aiFeedback || ev.criteriaBreakdown?.length > 0 || ev.aiSuggestedMarks !== undefined)) {
    const aiFeedback = ev.aiFeedback || {};
    const strengths = Array.isArray(aiFeedback.strengths) ? aiFeedback.strengths : [];
    const missingReqs = Array.isArray(aiFeedback.missingRequirements) ? aiFeedback.missingRequirements : [];
    const improvements = Array.isArray(aiFeedback.improvements) ? aiFeedback.improvements : [];
    const studentClaims = Array.isArray(aiFeedback.studentClaims) ? aiFeedback.studentClaims : [];
    const systemLimitations = Array.isArray(aiFeedback.systemLimitations) ? aiFeedback.systemLimitations : [];
    const verificationActions = Array.isArray(aiFeedback.verificationActions) ? aiFeedback.verificationActions : [];
    const criteriaList = Array.isArray(ev.criteriaBreakdown) ? ev.criteriaBreakdown : [];
    const passCount = criteriaList.filter((c) => c.status === 'PASS').length;
    const unassessableCount = criteriaList.filter((c) => c.assessable === false || c.score === null).length;
    const inspectionState = aiFeedback.inspectionState || ev.inspectionMetadata?.inspectionState || '';
    const coverage = aiFeedback.coverageSummary || null;
    const relevance = aiFeedback.relevanceAssessment || null;
    const completionStatus = aiFeedback.completionStatus || aiFeedback.completionAssessment?.completionStatus || null;
    const qualityStatus = aiFeedback.qualityStatus || aiFeedback.qualityAssessment?.qualityStatus || null;
    const isLegacyDraft = Boolean(
      ev.status !== 'FINALIZED' &&
      (ev.isLegacyDraft || (!coverage && (ev.pipelineVersion || 1) < 2))
    );

    const evidenceDetected = [...strengths];
    if (ev.inspectionMetadata?.status === 'success') {
      const sourceTag =
        ev.inspectionMetadata?.evidenceSource === 'figma_plugin_upload'
          ? ' (plugin upload — externally supplied)'
          : ev.inspectionMetadata?.cacheHit
          ? ' (cached evidence)'
          : ' (live REST API)';
      const metaLabel =
        ev.inspectionMetadata?.evidenceSource === 'figma_plugin_upload'
          ? 'Figma plugin package uploaded'
          : 'Figma/FigJam inspection verified';
      evidenceDetected.push(
        `${metaLabel}${ev.inspectionMetadata.documentName ? `: ${ev.inspectionMetadata.documentName}` : ''}${sourceTag}`
      );
    }

    const flags = [...missingReqs];
    if (ev?.isStale) {
      flags.unshift('Stale AI draft — regenerate required');
    }
    if (isLegacyDraft) {
      flags.unshift('Legacy AI draft — regenerate recommended');
    }
    if (relevance?.relevanceStatus && relevance.relevanceStatus !== 'RELEVANT' && relevance.reason) {
      flags.push(`Relevance (${relevance.relevanceStatus.replace(/_/g, ' ')}): ${relevance.reason}`);
    }
    if (sub?.hasReEvaluationRequest) {
      flags.push('Active re-evaluation request attached to this record');
    }

    const maxMarks = ev.maxScore || sub?.maxScore || 20;
    let summaryLabel = 'AI Advisory Ready';
    if (inspectionState === 'VERIFIED_EMPTY') {
      summaryLabel = 'Empty Artifact (0 pts)';
    } else if (coverage?.status === 'UNABLE_TO_ASSESS' || (unassessableCount > 0 && unassessableCount === criteriaList.length)) {
      summaryLabel = 'Manual Verification Required';
    } else if (coverage?.isPartial && coverage.assessedMarks !== null && coverage.assessedMarks !== undefined) {
      summaryLabel = `Partial AI: ${coverage.assessedMarks} / ${coverage.assessedPossibleMarks} pts`;
    } else if (ev.aiSuggestedMarks !== undefined && ev.aiSuggestedMarks !== null) {
      summaryLabel = `AI Draft: ${ev.aiSuggestedMarks} / ${maxMarks} pts`;
    } else if (criteriaList.length > 0 && unassessableCount === 0) {
      summaryLabel = `${passCount}/${criteriaList.length} criteria passed checks`;
    }

    return {
      summaryLabel,
      aiSuggestedMarks: ev.aiSuggestedMarks,
      maxScore: maxMarks,
      inspectionState,
      completionStatus,
      qualityStatus,
      improvements,
      criterionObservations: Array.isArray(aiFeedback.criterionObservations) ? aiFeedback.criterionObservations : [],
      cacheHit: Boolean(ev.inspectionMetadata?.cacheHit),
      evidenceSource: ev.inspectionMetadata?.evidenceSource || null,
      provenance: ev.inspectionMetadata?.provenance || null,
      isLegacyDraft,
      relevanceAssessment: relevance,
      inspectionError: ev.inspectionMetadata?.error || null,
      evidenceDetected,
      studentClaims,
      systemLimitations,
      verificationActions,
      flags,
      criteriaList,
      suggestedPrompts:
        verificationActions.length > 0
          ? verificationActions
          : improvements.length > 0
          ? improvements
          : ['Review rubric criteria against submitted deliverables'],
      rubricCoverage:
        coverage
          ? `${coverage.assessedCriteriaCount}/${coverage.totalCriteriaCount} criteria assessable (${coverage.status.replace(/_/g, ' ')})`
          : `${criteriaList.length || selectedRubric?.criteria?.length || 0} evaluation criteria mapped`,
    };
  }

  // Fallback for pre-existing demo mode items only
  if (isDemoSession()) {
    const evidenceDetected = deliverables.filter((d) => d.isSubmitted).map((d) => `${d.name} provided`);
    const flags = missing.map((m) => `Missing deliverable: ${m.name}`);
    return {
      summaryLabel: missing.length === 0 ? 'Deliverables Complete (Demo)' : `${missing.length} Missing Item(s)`,
      evidenceDetected: evidenceDetected.length > 0 ? evidenceDetected : ['Deliverable links submitted in demo mode'],
      flags,
      suggestedPrompts: ['Inspect layout spacing, state completeness, and interaction transitions'],
      rubricCoverage: `Mapped evidence to ${selectedRubric?.criteria?.length || 3} evaluation criteria.`,
    };
  }

  if (item?.errorMessage) {
    return {
      summaryLabel: 'AI Analysis Failed',
      evidenceDetected: [],
      flags: [item.errorMessage],
      suggestedPrompts: ['Click Retry AI or inspect submission manually'],
      rubricCoverage: 'Awaiting AI pre-review completion',
    };
  }

  return null;
}

export const FacilitatorBatchEvaluation = () => {
  const navigate = useNavigate();
  const isDemo = isDemoSession();
  const courses = CANONICAL_COURSES;
  const currentCourse = courses[0];

  const [assignments, setAssignments] = useState(() => (isDemo ? getFacilitatorAssignments() : []));
  const [allRubrics, setAllRubrics] = useState(() => (isDemo ? getFacilitatorRubrics() : []));
  const [allSubmissions, setAllSubmissions] = useState(() => (isDemo ? getFacilitatorSubmissions() : []));
  const [batchHistory, setBatchHistory] = useState(() => (isDemo ? getFacilitatorBatches() : []));
  const [reevaluationRequests, setReevaluationRequests] = useState([]);
  const [batchMode, setBatchMode] = useState('initial'); // 'initial' | 'reevaluation'
  const [selectedReevalIds, setSelectedReevalIds] = useState([]);
  const [showCompletedHistory, setShowCompletedHistory] = useState(false);
  const [isLoading, setIsLoading] = useState(!isDemo);
  const [apiError, setApiError] = useState(null);
  const [successNotice, setSuccessNotice] = useState(null);
  const requestIdRef = useRef(0);

  const [selectedAssignmentId, setSelectedAssignmentId] = useState(() => {
    if (isDemo) {
      const demoAsgs = getFacilitatorAssignments();
      return demoAsgs[3]?.id || demoAsgs[0]?.id || '';
    }
    return readStoredAssignmentSelection();
  });

  // Active persisted batch state
  const [activeBatchId, setActiveBatchId] = useState(null);
  const [isConfiguringNewBatch, setIsConfiguringNewBatch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubmissionIds, setSelectedSubmissionIds] = useState([]);
  const [expandedAiDetails, setExpandedAiDetails] = useState({});

  const [batchState, setBatchState] = useState('NOT_STARTED'); // 'NOT_STARTED', 'PROCESSING', 'PAUSED', 'REVIEW_REQUIRED', 'COMPLETED', 'CANCELLED'
  const [processingProgress, setProcessingProgress] = useState(0);
  const [currentProcessingIndex, setCurrentProcessingIndex] = useState(-1);
  const [batchItems, setBatchItems] = useState([]);
  const [retryingSubmissionId, setRetryingSubmissionId] = useState(null);
  const [uploadingSubmissionId, setUploadingSubmissionId] = useState(null);
  const [uploadErrorsBySubId, setUploadErrorsBySubId] = useState({});
  const batchUploadInputRef = useRef(null);
  const batchUploadTargetSubIdRef = useRef(null);

  // Modal State for Reviewing
  const [selectedSubmissionForReview, setSelectedSubmissionForReview] = useState(null);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);

  // Processing control refs & server-side progress polling refs
  const pauseRef = useRef(false);
  const cancelRef = useRef(false);
  const isProcessingLoopRef = useRef(false);
  const demoTimerRef = useRef(null);
  const pollTimerRef = useRef(null);
  const isPollInFlightRef = useRef(false);
  const pollingBatchIdRef = useRef(null);

  const stopBatchPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollingBatchIdRef.current = null;
    isPollInFlightRef.current = false;
  }, []);

  const hydrateUiFromBatch = useCallback((batch) => {
    if (!batch) {
      setActiveBatchId(null);
      setBatchItems([]);
      setBatchState('NOT_STARTED');
      setProcessingProgress(0);
      setCurrentProcessingIndex(-1);
      return;
    }

    const rawItems = Array.isArray(batch.items) ? batch.items : [];
    const seenSubIds = new Set();
    const items = [];
    for (const item of rawItems) {
      const subId = item.submissionId || item.submission?.id;
      if (!subId || seenSubIds.has(subId) || !item.submission) continue;
      seenSubIds.add(subId);

      const ev = item.evaluation || item.submission?.evaluation || null;
      const derivedStatus =
        item.derivedStatus ||
        (ev?.evaluationStatus === 'FINALIZED' || item.submission?.evaluationStatus === 'EVALUATED'
          ? 'FINALIZED'
          : item.aiStatus === 'failed'
          ? 'FAILED'
          : item.aiStatus === 'processing'
          ? 'PROCESSING'
          : item.aiStatus === 'review_required' || ev
          ? 'REVIEW_REQUIRED'
          : 'PENDING');

      items.push({
        ...item,
        submissionId: subId,
        status: derivedStatus,
        derivedStatus,
        evaluation: ev,
        submission: {
          ...item.submission,
          evaluation: ev || item.submission.evaluation,
          evaluationStatus: derivedStatus === 'FINALIZED' ? 'EVALUATED' : item.submission.evaluationStatus,
        },
      });
    }

    const total = items.length;
    const processed = items.filter((i) => i.derivedStatus !== 'PENDING' && i.derivedStatus !== 'PROCESSING').length;
    const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

    setActiveBatchId(batch.id);
    setBatchItems(items);
    setProcessingProgress(pct);
    const nextState = batch.status || (items.every((i) => i.derivedStatus === 'FINALIZED') ? 'COMPLETED' : 'REVIEW_REQUIRED');
    setBatchState(nextState);
    if (!isDemo && String(nextState).toUpperCase() !== 'PROCESSING') {
      if (pollingBatchIdRef.current === batch.id) {
        stopBatchPolling();
      }
    }
  }, [isDemo, stopBatchPolling]);

  // Load assignments, rubrics, deduplicated submissions, and persisted batches
  const loadData = useCallback(async ({
    preserveCurrentBatch = false,
    assignmentIdOverride = null,
    batchModeOverride = null,
  } = {}) => {
    const reqId = ++requestIdRef.current;
    if (!isDemoSession()) setIsLoading(true);
    setApiError(null);
    try {
      const [asgs, rubs, subs, bats, reevals] = await Promise.all([
        assignmentApi.getAssignments(),
        rubricApi.getRubrics(),
        submissionApi.getSubmissions(),
        batchApi.getBatches(),
        isDemoSession() ? Promise.resolve([]) : evaluationApi.getReEvaluationRequests().catch(() => [])
      ]);
      if (reqId !== requestIdRef.current) return;

      const nextAsgs = Array.isArray(asgs) ? asgs : [];
      const nextSubs = deduplicateClientSubmissions(Array.isArray(subs) ? subs : []);
      const nextBats = Array.isArray(bats) ? bats : [];
      const nextReevals = Array.isArray(reevals) ? reevals : [];

      setAssignments(nextAsgs);
      setAllRubrics(Array.isArray(rubs) ? rubs : []);
      setAllSubmissions(nextSubs);
      setBatchHistory(nextBats);
      setReevaluationRequests(nextReevals);

      const storedAsgId = readStoredAssignmentSelection();
      let resolvedAsgId = assignmentIdOverride || selectedAssignmentId;
      if (!resolvedAsgId || !nextAsgs.some((a) => a.id === resolvedAsgId)) {
        if (storedAsgId && nextAsgs.some((a) => a.id === storedAsgId)) {
          resolvedAsgId = storedAsgId;
        } else {
          resolvedAsgId = nextAsgs[0]?.id || '';
        }
        setSelectedAssignmentId(resolvedAsgId);
      }

      const effectiveMode = batchModeOverride || batchMode;
      if (!preserveCurrentBatch && !isConfiguringNewBatch && resolvedAsgId) {
        const asgSubs = deduplicateClientSubmissions(nextSubs.filter((s) => s.assignmentId === resolvedAsgId));
        const asgPendingReevals = nextReevals.filter((r) => {
          const asgId = r.assignmentId?._id || r.assignmentId;
          const active = ['pending', 'under_review'].includes(r.rawStatus) || ['REQUESTED', 'UNDER_REVIEW'].includes(r.status);
          return active && String(asgId) === String(resolvedAsgId);
        });
        const { selectedBatch } = selectDefaultBatchState({
          batches: nextBats,
          assignmentId: resolvedAsgId,
          batchMode: effectiveMode,
          assignmentSubmissions: asgSubs,
          assignmentPendingReevals: asgPendingReevals,
        });
        hydrateUiFromBatch(selectedBatch);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setApiError(err.userFriendlyMessage || err.message || 'Failed to sync batch data with server');
      }
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [selectedAssignmentId, batchMode, isConfiguringNewBatch, hydrateUiFromBatch]);

  useEffect(() => {
    loadData();
    return () => {
      requestIdRef.current += 1;
      cancelRef.current = true;
      stopBatchPolling();
      if (demoTimerRef.current) clearInterval(demoTimerRef.current);
    };
    // Run on mount only; assignment switching updates persisted batch via dedicated handler
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedAssignment = assignments.find((a) => a.id === selectedAssignmentId) || assignments[0] || null;
  const selectedRubric = selectedAssignment
    ? (allRubrics.find(
        (r) => (selectedAssignment.rubricId && r.id === selectedAssignment.rubricId) || r.assignmentId === selectedAssignment.id
      ) || null)
    : null;

  // Unique deduplicated submissions for selected assignment (one latest valid attempt per studentId + assignmentId)
  const assignmentSubmissions = useMemo(() => {
    const filtered = allSubmissions.filter((s) => s.assignmentId === selectedAssignmentId);
    return deduplicateClientSubmissions(filtered);
  }, [allSubmissions, selectedAssignmentId]);

  const eligibleInitialSubmissions = useMemo(() => {
    return getEligibleInitialSubmissions(assignmentSubmissions);
  }, [assignmentSubmissions]);

  const anyAssignmentHasPendingSubmissions = useMemo(() => {
    return getEligibleInitialSubmissions(allSubmissions).length > 0;
  }, [allSubmissions]);

  const visibleSubmissions = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return eligibleInitialSubmissions;
    return eligibleInitialSubmissions.filter(
      (s) =>
        s.studentName?.toLowerCase().includes(q) ||
        s.studentEmail?.toLowerCase().includes(q)
    );
  }, [eligibleInitialSubmissions, searchQuery]);

  const assignmentPendingReevals = useMemo(() => {
    return getEligibleReevaluationRequests(reevaluationRequests, selectedAssignmentId);
  }, [reevaluationRequests, selectedAssignmentId]);

  const assignmentResolvedReevalCount = useMemo(() => {
    return reevaluationRequests.filter((r) => {
      const asgId = r.assignmentId?._id || r.assignmentId;
      const resolved = ['approved', 'rejected'].includes(r.rawStatus) || ['RESOLVED', 'REJECTED', 'COMPLETED'].includes(r.status);
      return resolved && (!selectedAssignmentId || String(asgId) === String(selectedAssignmentId));
    }).length;
  }, [reevaluationRequests, selectedAssignmentId]);

  const batchSelectionState = useMemo(() => {
    return selectDefaultBatchState({
      batches: batchHistory,
      assignmentId: selectedAssignmentId,
      batchMode,
      assignmentSubmissions,
      assignmentPendingReevals,
    });
  }, [batchHistory, selectedAssignmentId, batchMode, assignmentSubmissions, assignmentPendingReevals]);

  const visibleReevalRequests = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return assignmentPendingReevals;
    return assignmentPendingReevals.filter(
      (r) =>
        r.studentName?.toLowerCase().includes(q) ||
        r.studentEmail?.toLowerCase().includes(q) ||
        r.reason?.toLowerCase().includes(q)
    );
  }, [assignmentPendingReevals, searchQuery]);

  useEffect(() => {
    if (batchState === 'NOT_STARTED' && batchMode === 'reevaluation') {
      setSelectedReevalIds(assignmentPendingReevals.map((r) => String(r.id || r._id)));
    }
  }, [assignmentPendingReevals, batchState, batchMode]);

  // Select eligible submissions when configuring a new batch
  useEffect(() => {
    if (batchState === 'NOT_STARTED') {
      setSelectedSubmissionIds(eligibleInitialSubmissions.map((s) => s.id));
    }
  }, [eligibleInitialSubmissions, batchState]);

  // Assignment-level counts (synchronized with eligible records)
  const pendingCount = eligibleInitialSubmissions.length;
  const evaluatedCount = assignmentSubmissions.filter((s) => s.evaluationStatus === 'EVALUATED').length;
  const returnedCount = assignmentSubmissions.filter((s) => s.evaluationStatus === 'RETURNED').length;

  // Active batch counts (persisted membership)
  const batchTotalCount = batchItems.length;
  const batchFinalizedCount = batchItems.filter((i) => i.derivedStatus === 'FINALIZED').length;
  const batchFailedCount = batchItems.filter((i) => i.derivedStatus === 'FAILED').length;
  const batchRemainingCount = batchTotalCount - batchFinalizedCount;

  const handleAssignmentChange = (nextId) => {
    setSelectedAssignmentId(nextId);
    writeStoredAssignmentSelection(nextId);
    setIsConfiguringNewBatch(false);
    const nextSubs = deduplicateClientSubmissions(allSubmissions.filter((s) => s.assignmentId === nextId));
    const nextReevals = reevaluationRequests.filter((r) => {
      const asgId = r.assignmentId?._id || r.assignmentId;
      const active = ['pending', 'under_review'].includes(r.rawStatus) || ['REQUESTED', 'UNDER_REVIEW'].includes(r.status);
      return active && String(asgId) === String(nextId);
    });
    const { selectedBatch } = selectDefaultBatchState({
      batches: batchHistory,
      assignmentId: nextId,
      batchMode,
      assignmentSubmissions: nextSubs,
      assignmentPendingReevals: nextReevals,
    });
    hydrateUiFromBatch(selectedBatch);
    if (!isDemo) {
      loadData({ assignmentIdOverride: nextId, preserveCurrentBatch: false });
    }
  };

  const handleBatchModeSwitch = (nextMode) => {
    if (batchState === 'PROCESSING' || nextMode === batchMode) return;
    setBatchMode(nextMode);
    setIsConfiguringNewBatch(false);
    const { selectedBatch } = selectDefaultBatchState({
      batches: batchHistory,
      assignmentId: selectedAssignmentId,
      batchMode: nextMode,
      assignmentSubmissions,
      assignmentPendingReevals,
    });
    hydrateUiFromBatch(selectedBatch);
    if (!isDemo) {
      loadData({ batchModeOverride: nextMode, assignmentIdOverride: selectedAssignmentId, preserveCurrentBatch: false });
    }
  };

  const handleToggleSelect = (id) => {
    setSelectedSubmissionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    setSelectedSubmissionIds(visibleSubmissions.map((s) => s.id));
  };

  const handleSelectNone = () => {
    setSelectedSubmissionIds([]);
  };

  const applyProgressUpdate = useCallback(
    async (progress) => {
      if (!progress || !progress.id) return;
      const bySubId = new Map((progress.items || []).map((it) => [String(it.submissionId), it]));

      setBatchItems((prev) =>
        prev.map((row) => {
          const compact = bySubId.get(String(row.submissionId));
          if (!compact) return row;

          let derivedStatus = row.derivedStatus;
          if (
            compact.evaluationStatus === 'approved' ||
            compact.aiStatus === 'skipped_finalized' ||
            row.derivedStatus === 'FINALIZED'
          ) {
            derivedStatus = 'FINALIZED';
          } else if (compact.aiStatus === 'failed') {
            derivedStatus = 'FAILED';
          } else if (
            compact.aiStatus === 'processing' ||
            compact.jobState === 'queued' ||
            compact.jobState === 'processing' ||
            compact.jobState === 'deferred'
          ) {
            derivedStatus = 'PROCESSING';
          } else if (compact.aiStatus === 'review_required' || row.evaluation) {
            derivedStatus = 'REVIEW_REQUIRED';
          } else {
            derivedStatus = 'PENDING';
          }

          return {
            ...row,
            aiStatus: compact.aiStatus || row.aiStatus,
            jobState: compact.jobState || row.jobState,
            errorCategory: compact.errorCategory || '',
            errorMessage: compact.errorMessage || '',
            processedAt: compact.processedAt || row.processedAt,
            retryEligible: Boolean(compact.retryEligible),
            nextEligibleAt: compact.nextEligibleAt || null,
            status: derivedStatus,
            derivedStatus,
          };
        })
      );

      const total = Number(progress.totalCount || 0);
      const doneCount =
        Number(progress.completedCount || 0) +
        Number(progress.failedCount || 0) +
        Number(progress.skippedCount || 0);
      if (total > 0) {
        setProcessingProgress(Math.round((doneCount / total) * 100));
      }

      const mappedStatus = String(progress.status || '').toUpperCase() || 'REVIEW_REQUIRED';
      setBatchState(mappedStatus);

      if (progress.cooldownActive && progress.cooldownMessage) {
        setApiError((prev) => prev || progress.cooldownMessage);
      }

      if (progress.isTerminal) {
        stopBatchPolling();
        setCurrentProcessingIndex(-1);
        try {
          const fullBatch = await batchApi.getBatch(progress.id);
          if (fullBatch && !cancelRef.current) {
            hydrateUiFromBatch(fullBatch);
            setBatchHistory((prev) => {
              const exists = prev.some((b) => b.id === fullBatch.id);
              return exists ? prev.map((b) => (b.id === fullBatch.id ? fullBatch : b)) : [fullBatch, ...prev];
            });
          }
        } catch {
          // ignore terminal refresh transient error
        }
        submissionApi.getSubmissions().then((subs) => {
          if (Array.isArray(subs)) setAllSubmissions(deduplicateClientSubmissions(subs));
        }).catch(() => {});
      }
    },
    [hydrateUiFromBatch, stopBatchPolling]
  );

  const startBatchPolling = useCallback(
    (batchId) => {
      if (isDemo || !batchId) return;
      if (pollingBatchIdRef.current === batchId && pollTimerRef.current) return;

      stopBatchPolling();
      cancelRef.current = false;
      pollingBatchIdRef.current = batchId;

      const pollOnce = async () => {
        if (cancelRef.current || pollingBatchIdRef.current !== batchId || isPollInFlightRef.current) {
          return;
        }
        isPollInFlightRef.current = true;
        try {
          const progress = await batchApi.getBatchProgress(batchId);
          if (!cancelRef.current && pollingBatchIdRef.current === batchId && progress) {
            await applyProgressUpdate(progress);
          }
        } catch {
          // keep polling softly on transient network errors
        } finally {
          isPollInFlightRef.current = false;
        }
      };

      pollTimerRef.current = setInterval(pollOnce, 2000);
    },
    [applyProgressUpdate, isDemo, stopBatchPolling]
  );

  // Resume progress polling automatically if a processing batch is active/restored
  useEffect(() => {
    if (!isDemo && activeBatchId && batchState === 'PROCESSING') {
      startBatchPolling(activeBatchId);
    } else if (batchState !== 'PROCESSING') {
      stopBatchPolling();
    }
  }, [activeBatchId, batchState, isDemo, startBatchPolling, stopBatchPolling]);

  // Persistent server-side batch executor (no client loop or browser sleep)
  const runRealBatchQueue = useCallback(
    async (initialBatch, { includeFailed = false } = {}) => {
      if (!initialBatch || isProcessingLoopRef.current) return;
      isProcessingLoopRef.current = true;
      pauseRef.current = false;
      cancelRef.current = false;
      setBatchState('PROCESSING');

      try {
        const progress = await batchApi.startBatch(initialBatch.id, { includeFailed });
        if (progress) {
          await applyProgressUpdate(progress);
          if (!progress.isTerminal) {
            startBatchPolling(initialBatch.id);
          }
        } else {
          startBatchPolling(initialBatch.id);
        }
      } catch (err) {
        setApiError(err.userFriendlyMessage || err.message || 'Unable to start server batch processing');
        setBatchState('REVIEW_REQUIRED');
      } finally {
        isProcessingLoopRef.current = false;
      }
    },
    [applyProgressUpdate, startBatchPolling]
  );

  // Start Re-Evaluation Batch Processing
  const handleStartReevalBatch = async () => {
    const eligibleReevalSet = new Set(assignmentPendingReevals.map((r) => String(r.id || r._id)));
    const safeReevalIds = selectedReevalIds.filter((id) => eligibleReevalSet.has(String(id)));
    if (safeReevalIds.length === 0 || !selectedAssignment || isDemo) return;
    setApiError(null);
    setSuccessNotice(null);
    setIsConfiguringNewBatch(false);

    try {
      const createdBatch = await batchApi.createBatch({
        assignmentId: selectedAssignment.id,
        reevaluationRequestIds: safeReevalIds,
        batchMode: 'reevaluation',
        batchName: `${selectedAssignment.sprint || selectedAssignment.title} • Appeal Batch`,
      });
      hydrateUiFromBatch(createdBatch);
      setBatchHistory((prev) => [createdBatch, ...prev.filter((b) => b.id !== createdBatch.id)]);

      const hasWork = (createdBatch.items || []).some((i) => i.derivedStatus === 'PENDING');
      if (hasWork) {
        await runRealBatchQueue(createdBatch);
      } else {
        setBatchState(createdBatch.status || 'REVIEW_REQUIRED');
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Unable to start batch AI re-evaluation');
    }
  };

  // Start Batch Processing
  const handleStartBatch = async () => {
    const eligibleSubSet = new Set(eligibleInitialSubmissions.map((s) => s.id));
    const safeSubIds = selectedSubmissionIds.filter((id) => eligibleSubSet.has(id));
    if (safeSubIds.length === 0 || !selectedAssignment) return;
    setApiError(null);
    setSuccessNotice(null);
    setIsConfiguringNewBatch(false);

    if (isDemo) {
      const selectedSubs = eligibleInitialSubmissions.filter((s) => safeSubIds.includes(s.id));
      const initialItems = selectedSubs.map((s) => ({
        submissionId: s.id,
        submission: s,
        status: s.evaluationStatus === 'EVALUATED' ? 'FINALIZED' : 'PROCESSING',
        derivedStatus: s.evaluationStatus === 'EVALUATED' ? 'FINALIZED' : 'PENDING',
        evaluation: s.evaluation || null,
      }));
      setBatchItems(initialItems);
      setBatchState('PROCESSING');
      setProcessingProgress(10);
      setCurrentProcessingIndex(0);

      let idx = 0;
      demoTimerRef.current = setInterval(() => {
        setBatchItems((prev) => {
          const next = [...prev];
          if (idx < next.length) {
            if (next[idx].derivedStatus !== 'FINALIZED') {
              next[idx] = { ...next[idx], status: 'REVIEW_REQUIRED', derivedStatus: 'REVIEW_REQUIRED' };
            }
            idx += 1;
            setCurrentProcessingIndex(idx);
            setProcessingProgress(Math.round((idx / next.length) * 100));
            return next;
          }
          clearInterval(demoTimerRef.current);
          setBatchState('REVIEW_REQUIRED');
          return next;
        });
      }, 300);
      return;
    }

    try {
      const createdBatch = await batchApi.createBatch({
        assignmentId: selectedAssignment.id,
        submissionIds: safeSubIds,
        batchName: `${selectedAssignment.sprint || selectedAssignment.title} • AI Pre-Review Batch`,
      });
      hydrateUiFromBatch(createdBatch);
      setBatchHistory((prev) => [createdBatch, ...prev.filter((b) => b.id !== createdBatch.id)]);

      const hasWork = (createdBatch.items || []).some((i) => i.derivedStatus === 'PENDING');
      if (hasWork) {
        await runRealBatchQueue(createdBatch);
      } else {
        setBatchState(createdBatch.status || 'REVIEW_REQUIRED');
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Unable to start batch evaluation');
    }
  };

  // Retry / Regenerate AI item safely without disturbing finalized items
  const handleRetryFailedItem = async (submissionId) => {
    if (!activeBatchId || retryingSubmissionId || uploadingSubmissionId) return;
    const targetRow = batchItems.find((row) => row.submissionId === submissionId);
    const hasAltEvidence = Boolean(targetRow?.submission?.alternativeEvidence?.ok);
    setRetryingSubmissionId(submissionId);
    setBatchItems((prev) =>
      prev.map((row) =>
        row.submissionId === submissionId
          ? { ...row, status: 'PROCESSING', derivedStatus: 'PROCESSING', errorMessage: '' }
          : row
      )
    );
    try {
      const updatedBatch = await batchApi.processBatchItem(activeBatchId, submissionId, {
        reevaluationRequestId: targetRow?.reevaluationRequestId || undefined,
        preferUploadedEvidence: hasAltEvidence,
      });
      if (updatedBatch) {
        hydrateUiFromBatch(updatedBatch);
        setBatchHistory((prev) => prev.map((b) => (b.id === updatedBatch.id ? updatedBatch : b)));
        setSuccessNotice(
          hasAltEvidence
            ? 'AI advisory regenerated using uploaded Figma plugin evidence.'
            : 'AI advisory regenerated.'
        );
      }
    } catch (err) {
      if (err.batch) {
        hydrateUiFromBatch(err.batch);
        setBatchHistory((prev) => prev.map((b) => (b.id === err.batch.id ? err.batch : b)));
      } else {
        setBatchItems((prev) =>
          prev.map((row) =>
            row.submissionId === submissionId
              ? { ...row, status: 'FAILED', derivedStatus: 'FAILED', errorMessage: err.message || 'AI evaluation failed' }
              : row
          )
        );
      }
    } finally {
      setRetryingSubmissionId(null);
    }
  };

  const handleTriggerAlternativeEvidenceUpload = (submissionId) => {
    if (!submissionId || uploadingSubmissionId || retryingSubmissionId || isDemo) return;
    batchUploadTargetSubIdRef.current = submissionId;
    batchUploadInputRef.current?.click();
  };

  const handleAlternativeEvidenceFileSelected = async (event) => {
    const file = event.target?.files?.[0];
    if (event.target) event.target.value = '';
    const submissionId = batchUploadTargetSubIdRef.current;
    batchUploadTargetSubIdRef.current = null;
    if (!file || !submissionId || !activeBatchId || isDemo || uploadingSubmissionId || retryingSubmissionId) return;

    setUploadingSubmissionId(submissionId);
    setUploadErrorsBySubId((prev) => {
      const next = { ...prev };
      delete next[submissionId];
      return next;
    });
    setApiError(null);
    setSuccessNotice(null);

    let uploadedPayload = null;
    try {
      uploadedPayload = await submissionApi.uploadAlternativeEvidence(submissionId, file);
    } catch (uploadErr) {
      const errMsg = uploadErr.userFriendlyMessage || uploadErr.message || 'Failed to upload alternative evidence package';
      setUploadErrorsBySubId((prev) => ({ ...prev, [submissionId]: errMsg }));
      setApiError(errMsg);
      setUploadingSubmissionId(null);
      return;
    }

    // Immediately persist uploaded evidence status & metadata in local state (even if AI regeneration fails)
    const nextAlt = uploadedPayload?.alternativeEvidence || null;
    if (nextAlt) {
      setAllSubmissions((prev) =>
        prev.map((s) => (s.id === submissionId ? { ...s, alternativeEvidence: nextAlt } : s))
      );
      setBatchItems((prev) =>
        prev.map((row) =>
          row.submissionId === submissionId
            ? {
                ...row,
                status: 'PROCESSING',
                derivedStatus: 'PROCESSING',
                errorMessage: '',
                submission: { ...row.submission, alternativeEvidence: nextAlt },
              }
            : row
        )
      );
    }

    setUploadingSubmissionId(null);
    setRetryingSubmissionId(submissionId);
    setSuccessNotice(`Uploaded "${nextAlt?.provenance?.fileName || file.name}". Running Gemini 4 Hydrogen evaluation...`);

    try {
      const updatedBatch = await batchApi.processBatchItem(activeBatchId, submissionId, { preferUploadedEvidence: true });
      if (updatedBatch) {
        hydrateUiFromBatch(updatedBatch);
        setBatchHistory((prev) => prev.map((b) => (b.id === updatedBatch.id ? updatedBatch : b)));
        setSuccessNotice(`Uploaded "${nextAlt?.provenance?.fileName || file.name}" and regenerated AI advisory.`);
      }
    } catch (aiErr) {
      if (aiErr.batch) {
        hydrateUiFromBatch(aiErr.batch);
        setBatchHistory((prev) => prev.map((b) => (b.id === aiErr.batch.id ? aiErr.batch : b)));
      } else {
        setBatchItems((prev) =>
          prev.map((row) =>
            row.submissionId === submissionId
              ? { ...row, status: 'FAILED', derivedStatus: 'FAILED', errorMessage: aiErr.message || 'AI evaluation failed' }
              : row
          )
        );
      }
      setApiError(
        `Evidence package "${nextAlt?.provenance?.fileName || file.name}" was saved, but AI regeneration failed: ${aiErr.userFriendlyMessage || aiErr.message || 'Unknown error'}`
      );
    } finally {
      setRetryingSubmissionId(null);
    }
  };

  const handlePauseBatch = async () => {
    pauseRef.current = true;
    stopBatchPolling();
    if (demoTimerRef.current) clearInterval(demoTimerRef.current);
    setBatchState('PAUSED');
    if (!isDemo && activeBatchId) {
      try {
        const progress = await batchApi.pauseBatch(activeBatchId);
        if (progress) await applyProgressUpdate(progress);
      } catch {
        // local pause already applied
      }
    }
  };

  const handleResumeBatch = async () => {
    if (isDemo) {
      setBatchState('REVIEW_REQUIRED');
      return;
    }
    if (!activeBatchId) return;
    pauseRef.current = false;
    cancelRef.current = false;
    try {
      const progress = await batchApi.resumeBatch(activeBatchId);
      if (progress) {
        await applyProgressUpdate(progress);
        if (!progress.isTerminal) {
          startBatchPolling(activeBatchId);
        }
      } else {
        startBatchPolling(activeBatchId);
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Failed to resume batch');
    }
  };

  const handleCancelBatch = async () => {
    cancelRef.current = true;
    stopBatchPolling();
    if (demoTimerRef.current) clearInterval(demoTimerRef.current);
    setBatchState('CANCELLED');
    if (!isDemo && activeBatchId) {
      try {
        const updated = await batchApi.updateBatch(activeBatchId, { status: 'cancelled' });
        if (updated) setBatchHistory((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      } catch {
        // ignore cancel sync failure
      }
    }
  };

  const handleResetBatch = () => {
    cancelRef.current = true;
    stopBatchPolling();
    if (demoTimerRef.current) clearInterval(demoTimerRef.current);
    setIsConfiguringNewBatch(true);
    hydrateUiFromBatch(null);
  };

  const handleRetryFailedBatch = async () => {
    if (isDemo || !activeBatchId) return;
    pauseRef.current = false;
    cancelRef.current = false;
    setApiError(null);
    try {
      const progress = await batchApi.retryBatch(activeBatchId);
      if (progress) {
        await applyProgressUpdate(progress);
        if (!progress.isTerminal) {
          startBatchPolling(activeBatchId);
        }
      } else {
        startBatchPolling(activeBatchId);
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Failed to queue batch retries');
    }
  };

  const handleSelectHistoryBatch = async (batch) => {
    if (!batch) return;
    setSelectedAssignmentId(batch.assignmentId);
    writeStoredAssignmentSelection(batch.assignmentId);
    setBatchMode(batch.batchMode === 'reevaluation' ? 'reevaluation' : 'initial');
    setIsConfiguringNewBatch(false);
    if (!isDemo && batch.id) {
      try {
        const fresh = await batchApi.getBatch(batch.id);
        hydrateUiFromBatch(fresh || batch);
        return;
      } catch {
        // fall through to cached batch
      }
    }
    hydrateUiFromBatch(batch);
  };

  const handleOpenSubmissionReview = (submission) => {
    setSelectedSubmissionForReview(submission);
    setIsReviewModalOpen(true);
  };

  const handleSubmissionUpdated = async (updated, meta = {}) => {
    const targetSubId = updated.submissionId || updated.id;
    const isNowFinalized = meta?.finalized || updated.evaluationStatus === 'EVALUATED';

    setAllSubmissions((prev) =>
      prev.map((s) => (s.id === targetSubId ? { ...s, ...updated, id: s.id } : s))
    );

    setBatchItems((prev) =>
      prev.map((i) => {
        if (i.submissionId === targetSubId || i.submission?.id === targetSubId) {
          const nextEval = meta?.evaluation || updated.evaluation || i.evaluation;
          const nextSub = {
            ...i.submission,
            ...updated,
            id: i.submission.id,
            evaluation: nextEval,
            evaluationStatus: isNowFinalized ? 'EVALUATED' : updated.evaluationStatus || i.submission.evaluationStatus,
            score: updated.score ?? nextEval?.score ?? i.submission.score,
          };
          const nextDerived = isNowFinalized ? 'FINALIZED' : i.derivedStatus;
          return {
            ...i,
            submission: nextSub,
            evaluation: nextEval,
            status: nextDerived,
            derivedStatus: nextDerived,
          };
        }
        return i;
      })
    );

    setSelectedSubmissionForReview((prev) =>
      prev && prev.id === targetSubId ? { ...prev, ...updated, id: prev.id } : prev
    );

    if (isNowFinalized) {
      setSuccessNotice('Evaluation finalized and published to the student portal.');
      setTimeout(() => setSuccessNotice(null), 5000);
      if (!isDemo) {
        await loadData({ preserveCurrentBatch: false });
      }
    }
  };

  const toggleAiDetails = (id) => {
    setExpandedAiDetails((prev) => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  return (
    <div className="w-full max-w-full overflow-x-hidden space-y-6 md:space-y-8">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Badge variant="blue" size="sm">
              AI-ASSISTED PRE-REVIEW
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Cohort Grading Accelerators • {currentCourse?.title}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Batch Evaluation Assistant
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Run Gemini advisory evidence analysis and rubric alignment checks across unique student submissions. Facilitators retain 100% final grading authority.
          </p>
        </div>

        {batchState !== 'NOT_STARTED' && (
          <div className="flex items-center gap-2 shrink-0">
            <Badge
              variant={
                batchState === 'PROCESSING' ? 'warning' :
                batchState === 'REVIEW_REQUIRED' ? 'blue' :
                batchState === 'PAUSED' ? 'neutral' : 'success'
              }
              size="md"
              className="font-bold text-xs"
            >
              Batch: {batchState.replace('_', ' ')}
            </Badge>
          </div>
        )}
      </div>

      {/* Success Banner */}
      {successNotice && (
        <div className="flex items-center justify-between gap-3 p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 font-semibold animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successNotice}</span>
          </div>
          <button onClick={() => setSuccessNotice(null)} className="text-emerald-700 hover:text-emerald-900 font-bold text-sm px-1.5">×</button>
        </div>
      )}

      {/* API Error Banner */}
      {apiError && (
        <div className="flex items-center justify-between gap-3 p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{apiError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={() => loadData({ preserveCurrentBatch: Boolean(activeBatchId) })}>
              Retry
            </Button>
            <button onClick={() => setApiError(null)} className="text-amber-700 hover:text-amber-900 font-bold text-sm px-1.5">×</button>
          </div>
        </div>
      )}

      {/* AI Advisory Boundary Notice */}
      <div className="p-4 bg-amber-50/70 rounded-2xl border border-amber-200/90 flex items-start gap-3.5">
        <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs">
          <h4 className="font-bold text-amber-950">
            Human Evaluator Decision Authority & Advisory Boundary
          </h4>
          <p className="text-amber-900 leading-relaxed">
            The Batch Evaluation Assistant invokes the rubric-grounded Gemini evaluation pipeline on each unique student submission. <strong>AI never autonomously assigns final marks, overwrites finalized evaluations, or publishes student grades.</strong>
          </p>
        </div>
      </div>

      {/* Step 1: Batch Configuration Card */}
      <Card className="p-4 sm:p-5 md:p-6 shadow-soft space-y-5 min-w-0 max-w-full overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-brand-border pb-4 min-w-0">
          <div className="min-w-0">
            <h2 className="text-sm md:text-base font-bold text-brand-text-primary">
              1. Select Curriculum Module & Rubric
            </h2>
            <p className="text-xs text-brand-text-secondary mt-0.5">
              Choose the target assignment to inspect or run its durable batch evaluation queue.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto min-w-0 max-w-full">
            <div className="inline-flex flex-wrap max-w-full rounded-xl border border-brand-border bg-[#FBFBFA] p-0.5 text-xs font-semibold">
              <button
                type="button"
                disabled={batchState === 'PROCESSING'}
                onClick={() => handleBatchModeSwitch('initial')}
                className={`px-3 py-1 rounded-lg transition-colors ${
                  batchMode === 'initial'
                    ? 'bg-brand-blue text-white shadow-2xs'
                    : 'text-brand-text-secondary hover:text-brand-text-primary'
                }`}
              >
                Initial Evaluation
              </button>
              <button
                type="button"
                disabled={batchState === 'PROCESSING'}
                onClick={() => handleBatchModeSwitch('reevaluation')}
                className={`px-3 py-1 rounded-lg transition-colors flex items-center gap-1.5 ${
                  batchMode === 'reevaluation'
                    ? 'bg-purple-700 text-white shadow-2xs'
                    : 'text-brand-text-secondary hover:text-brand-text-primary'
                }`}
              >
                Re-Evaluation Appeals
                {assignmentPendingReevals.length > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    batchMode === 'reevaluation' ? 'bg-white/20 text-white' : 'bg-purple-100 text-purple-800'
                  }`}>
                    {assignmentPendingReevals.length}
                  </span>
                )}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 w-full sm:w-auto min-w-0 max-w-full">
              <span className="text-xs font-bold text-brand-text-secondary shrink-0">Assignment:</span>
              <select
                value={selectedAssignmentId}
                onChange={(e) => handleAssignmentChange(e.target.value)}
                disabled={batchState === 'PROCESSING' || isLoading || assignments.length === 0}
                aria-label="Target Assignment"
                className="w-full sm:w-64 md:w-72 max-w-full min-w-0 truncate px-3 py-1.5 rounded-xl border border-brand-border bg-[#FBFBFA] text-xs font-semibold text-brand-text-primary focus:outline-none focus:border-brand-blue disabled:opacity-50"
              >
              {isLoading ? (
                <option value="">Loading assignments...</option>
              ) : assignments.length === 0 ? (
                <option value="">No assignments created yet</option>
              ) : (
                assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.sprint}: {a.title}
                  </option>
                ))
              )}
            </select>
            </div>
          </div>
        </div>

        {/* Live Counts Row */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
          {batchMode === 'reevaluation' ? (
            <>
              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-purple-700 block">
                  Pending Appeals
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-purple-800 mt-0.5 block">
                    {assignmentPendingReevals.length}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-emerald-600 block">
                  Resolved Appeals
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-emerald-600 mt-0.5 block">
                    {assignmentResolvedReevalCount}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-indigo-600 block">
                  AI Advisory Ready
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-indigo-700 mt-0.5 block">
                    {assignmentPendingReevals.filter((r) => r.aiStatus === 'completed').length}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-brand-text-secondary block">
                  Completed Appeal Batches
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-brand-text-primary mt-0.5 block">
                    {batchSelectionState.completedBatches.length}
                  </span>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-brand-text-secondary block">
                  Unique Submissions
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-brand-text-primary mt-0.5 block">
                    {assignmentSubmissions.length}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-brand-warning block">
                  Remaining to Grade
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-brand-warning mt-0.5 block">
                    {pendingCount}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-emerald-600 block">
                  Finalized
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-emerald-600 mt-0.5 block">
                    {evaluatedCount}
                  </span>
                )}
              </div>

              <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
                <span className="text-[10px] uppercase font-bold text-amber-600 block">
                  Pending Appeals
                </span>
                {isLoading ? (
                  <div className="h-6 w-10 rounded bg-[#EFEFEA] animate-pulse mt-1" />
                ) : (
                  <span className="text-lg font-black text-amber-600 mt-0.5 block">
                    {assignmentPendingReevals.length || returnedCount}
                  </span>
                )}
              </div>
            </>
          )}

          <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border">
            <span className="text-[10px] uppercase font-bold text-brand-blue block">
              Linked Rubric
            </span>
            <span className="text-xs font-bold text-brand-text-primary mt-1 block truncate" title={selectedRubric?.title}>
              {isLoading ? 'Loading...' : (selectedRubric?.title || 'None Linked')}
            </span>
          </div>
        </div>

        {/* Submissions or Appeals Selection Checklist when configuring batch */}
        {batchState === 'NOT_STARTED' && batchMode === 'reevaluation' && (
          <div className="space-y-3 pt-2">
            {isLoading ? (
              <div className="p-6 rounded-2xl border border-dashed border-purple-200 bg-purple-50/30 text-center text-xs text-brand-text-secondary">
                Loading pending re-evaluation requests...
              </div>
            ) : assignmentPendingReevals.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-purple-200 bg-purple-50/20 text-center space-y-1.5">
                <p className="text-xs font-bold text-brand-text-primary">No pending re-evaluation requests.</p>
                <p className="text-[11px] text-brand-text-secondary">
                  All appeals for this assignment have been resolved. Completed appeal batches remain accessible in Completed Batch History below.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-purple-900">
                    Select Pending Re-Evaluation Appeals ({selectedReevalIds.length} of {visibleReevalRequests.length} eligible)
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Button variant="ghost" size="sm" onClick={() => setSelectedReevalIds(visibleReevalRequests.map((r) => String(r.id || r._id)))}>
                      Select All
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedReevalIds([])}>
                      Clear
                    </Button>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-brand-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search appeals..."
                        className="pl-8 pr-3 py-1 rounded-xl border border-brand-border bg-white text-xs font-medium focus:outline-none focus:border-brand-blue"
                      />
                    </div>
                  </div>
                </div>

                {visibleReevalRequests.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-dashed border-purple-200 bg-purple-50/30 text-center space-y-2 text-xs text-brand-text-secondary">
                    <p>No pending re-evaluation requests match "{searchQuery}".</p>
                    <Button variant="ghost" size="sm" onClick={() => setSearchQuery('')}>Clear search</Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {visibleReevalRequests.map((reqItem) => {
                      const rid = String(reqItem.id || reqItem._id);
                      const isSelected = selectedReevalIds.includes(rid);
                      return (
                        <div
                          key={rid}
                          onClick={() =>
                            setSelectedReevalIds((prev) =>
                              prev.includes(rid) ? prev.filter((x) => x !== rid) : [...prev, rid]
                            )
                          }
                          className={`p-3.5 rounded-2xl border transition-all cursor-pointer select-none flex items-start gap-3 ${
                            isSelected ? 'bg-purple-50/70 border-purple-400 shadow-2xs' : 'bg-white border-brand-border hover:border-purple-200'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            className="mt-1 rounded border-brand-border text-purple-700 focus:ring-purple-600"
                          />
                          <StudentAvatar
                            name={reqItem.studentName}
                            src={reqItem.studentAvatar}
                            sizeClass="w-8 h-8"
                            textClass="text-[10px]"
                          />
                          <div className="space-y-1 flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <strong className="text-xs text-brand-text-primary truncate">{reqItem.studentName}</strong>
                              <Badge variant="warning" size="sm" className="text-[9px] shrink-0">
                                Original: {reqItem.score ?? 0} / {reqItem.maxScore || 20} pts
                              </Badge>
                            </div>
                            <p className="text-[11px] text-purple-950 italic line-clamp-2">"{reqItem.reason}"</p>
                            <div className="flex items-center justify-between text-[10px] text-brand-text-secondary">
                              <span>Requested: {reqItem.reEvaluation?.requestedAt || 'Recently'}</span>
                              <span className="font-semibold text-indigo-700">
                                AI: {reqItem.aiStatus === 'completed' ? 'Advisory Ready' : reqItem.aiStatus === 'failed' ? 'Failed' : 'Not Run'}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-brand-border">
                  <span className="text-xs text-brand-text-secondary font-medium">
                    {selectedReevalIds.length === 0
                      ? 'Select at least one pending appeal to run batch AI re-evaluation.'
                      : `${selectedReevalIds.length} appeal(s) selected for AI advisory reassessment (never auto-finalizes grades).`}
                  </span>
                  <Button
                    variant="primary"
                    size="md"
                    icon={Sparkles}
                    iconPosition="left"
                    disabled={selectedReevalIds.length === 0 || isDemo}
                    onClick={handleStartReevalBatch}
                    className="font-bold shadow-sm"
                  >
                    Run Batch AI Re-Evaluation ({selectedReevalIds.length})
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Submissions Selection Checklist when configuring batch */}
        {batchState === 'NOT_STARTED' && batchMode === 'initial' && (
          <div className="space-y-3 pt-2">
            {isLoading ? (
              <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center text-xs text-brand-text-secondary">
                Loading student submissions...
              </div>
            ) : eligibleInitialSubmissions.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-brand-border bg-[#FBFBFA] text-center space-y-1.5">
                <p className="text-xs font-bold text-brand-text-primary">
                  No pending evaluations — No assignment submissions currently require evaluation.
                </p>
                <p className="text-[11px] text-brand-text-secondary">
                  {anyAssignmentHasPendingSubmissions
                    ? 'All submissions for this assignment are finalized. Switch assignments above to check other pending work, or inspect Completed Batch History below.'
                    : 'No assignments currently require initial evaluation. Finalized records remain available in Completed Batch History below.'}
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-brand-text-secondary">
                      Select Pending Submissions ({selectedSubmissionIds.length} of {visibleSubmissions.length} eligible)
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Button variant="ghost" size="sm" onClick={handleSelectAll}>
                      Select All
                    </Button>
                    <Button variant="ghost" size="sm" onClick={handleSelectNone}>
                      Clear
                    </Button>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-brand-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search students..."
                        className="pl-8 pr-3 py-1 rounded-xl border border-brand-border bg-white text-xs font-medium focus:outline-none focus:border-brand-blue"
                      />
                    </div>
                  </div>
                </div>

                {visibleSubmissions.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center space-y-2 text-xs text-brand-text-secondary">
                    <p>No pending submissions match "{searchQuery}".</p>
                    <Button variant="ghost" size="sm" onClick={() => setSearchQuery('')}>Clear search</Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {visibleSubmissions.map((sub) => {
                      const isSelected = selectedSubmissionIds.includes(sub.id);
                      const deliverables = sub.deliverables || [];

                      return (
                        <div
                          key={sub.id}
                          onClick={() => handleToggleSelect(sub.id)}
                          className={`p-3.5 rounded-2xl border transition-all cursor-pointer select-none flex items-start gap-3 ${
                            isSelected
                              ? 'bg-blue-50/60 border-brand-blue shadow-2xs'
                              : 'bg-white border-brand-border hover:border-[#D5D5CE]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            className="mt-1 rounded border-brand-border text-brand-blue focus:ring-brand-blue"
                          />

                          <StudentAvatar
                            name={sub.studentName}
                            src={sub.studentAvatar}
                            sizeClass="w-8 h-8"
                            textClass="text-[10px]"
                          />

                          <div className="space-y-1 flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-1">
                              <h4 className="text-xs font-bold text-brand-text-primary truncate">
                                {sub.studentName}
                              </h4>
                              <Badge
                                variant={sub.evaluationStatus === 'IN_REVIEW' ? 'blue' : 'warning'}
                                size="sm"
                                className="text-[9px] shrink-0"
                              >
                                {(sub.evaluationStatus || 'PENDING').replace('_', ' ')}
                              </Badge>
                            </div>

                            <span className="text-[10px] text-brand-text-secondary block">
                              Submitted: {(sub.submittedAtFormatted || 'Recently').split(',')[0]}
                            </span>

                            <div className="flex items-center gap-1.5 pt-1 text-[10px]">
                              {deliverables.length > 0 ? (
                                <span className="text-emerald-700 font-bold flex items-center gap-0.5">
                                  <CheckCircle2 className="w-3 h-3" /> {deliverables.length} artifact(s) submitted
                                </span>
                              ) : (
                                <span className="text-brand-text-secondary">Submitted for evaluation</span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-brand-border">
                  <span className="text-xs text-brand-text-secondary font-medium">
                    {selectedSubmissionIds.length === 0
                      ? 'Please select at least one pending submission to create a batch evaluation queue.'
                      : `${selectedSubmissionIds.length} eligible student submission(s) selected.`}
                  </span>

                  <Button
                    variant="primary"
                    size="md"
                    icon={Sparkles}
                    iconPosition="left"
                    disabled={selectedSubmissionIds.length === 0}
                    onClick={handleStartBatch}
                    className="font-bold shadow-sm"
                  >
                    Start Batch Pre-Review ({selectedSubmissionIds.length})
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </Card>

      {/* Step 2: Active Persisted Batch Queue */}
      {batchState !== 'NOT_STARTED' && (
        <Card className="p-5 md:p-6 shadow-soft space-y-5 border-brand-blue/40">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-border pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className={`w-4 h-4 text-brand-blue ${batchState === 'PROCESSING' ? 'animate-pulse' : ''}`} />
                <h2 className="text-sm md:text-base font-bold text-brand-text-primary">
                  2. Persisted Batch Evaluation Queue
                </h2>
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <span className="px-2 py-0.5 rounded-full bg-[#F4F4F0] text-brand-text-primary">
                    Total: {batchTotalCount}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Finalized: {batchFinalizedCount}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                    Remaining: {batchRemainingCount}
                  </span>
                  {batchFailedCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                      Failed: {batchFailedCount}
                    </span>
                  )}
                </div>
              </div>
              <p className="text-xs text-brand-text-secondary mt-1">
                Persisted in MongoDB. All selected students and finalized outcomes remain intact across refreshes.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {batchState === 'PROCESSING' && (
                <Button variant="outline" size="sm" icon={Pause} iconPosition="left" onClick={handlePauseBatch}>
                  Pause
                </Button>
              )}

              {batchState === 'PAUSED' && (
                <Button variant="primary" size="sm" icon={Play} iconPosition="left" onClick={handleResumeBatch}>
                  Resume
                </Button>
              )}

              {batchState === 'PROCESSING' && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={XSquare}
                  iconPosition="left"
                  onClick={handleCancelBatch}
                  className="text-red-600 hover:text-red-800"
                >
                  Cancel Batch
                </Button>
              )}

              {!isDemo && batchState !== 'PROCESSING' && batchItems.some((i) => i.derivedStatus === 'FAILED') && (
                <Button variant="primary" size="sm" icon={RotateCcw} iconPosition="left" onClick={handleRetryFailedBatch}>
                  Retry Failed
                </Button>
              )}

              {batchState !== 'PROCESSING' && (
                <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={handleResetBatch}>
                  Configure New Batch
                </Button>
              )}
            </div>
          </div>

          {/* Newly Arrived Unbatched Requests Banner (when an incomplete batch is active) */}
          {batchState !== 'COMPLETED' && batchSelectionState.newlyAvailableRequests.length > 0 && (
            <div className="p-3.5 rounded-2xl bg-purple-50/70 border border-purple-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <strong className="text-purple-950 block">
                  {batchSelectionState.newlyAvailableRequests.length} New Unbatched {batchMode === 'reevaluation' ? 'Appeal(s)' : 'Submission(s)'} Available
                </strong>
                <span className="text-purple-900 block">
                  {batchSelectionState.newlyAvailableRequests
                    .map((r) => r.studentName || 'Student')
                    .slice(0, 5)
                    .join(', ')}
                  {batchSelectionState.newlyAvailableRequests.length > 5
                    ? ` +${batchSelectionState.newlyAvailableRequests.length - 5} more`
                    : ''}
                  {' '}arrived after this batch was created. AI will not run until you start a batch for them.
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleResetBatch}
                className="border-purple-300 text-purple-800 hover:bg-purple-100 shrink-0 font-semibold"
              >
                Select New {batchMode === 'reevaluation' ? 'Appeals' : 'Submissions'}
              </Button>
            </div>
          )}

          {/* Dual Progress Indicators: AI Pre-Review vs Facilitator Finalization */}
          {(() => {
            const aiDoneCount = batchItems.filter((i) => i.derivedStatus !== 'PENDING' && i.derivedStatus !== 'PROCESSING').length;
            const finalizationPct = batchTotalCount > 0 ? Math.round((batchFinalizedCount / batchTotalCount) * 100) : 0;
            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-bold text-brand-text-primary">
                    <span>
                      {batchState === 'PROCESSING' && currentProcessingIndex >= 0
                        ? `Running AI pipeline (${currentProcessingIndex + 1})...`
                        : `${batchMode === 'reevaluation' ? 'AI Re-Evaluation' : 'AI Pre-Review'}: ${aiDoneCount} of ${batchTotalCount} processed`}
                    </span>
                    <span>{processingProgress}%</span>
                  </div>
                  <div className="w-full h-2 bg-[#F0F0EB] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 rounded-full transition-all duration-300"
                      style={{ width: `${processingProgress}%` }}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-bold text-brand-text-primary">
                    <span>
                      {batchState === 'COMPLETED'
                        ? `All ${batchTotalCount} submissions finalized.`
                        : `Facilitator Finalization: ${batchFinalizedCount} of ${batchTotalCount} finalized`}
                    </span>
                    <span>{finalizationPct}%</span>
                  </div>
                  <div className="w-full h-2 bg-[#F0F0EB] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                      style={{ width: `${finalizationPct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Batch Items Table */}
          <div className="w-full max-w-full overflow-x-auto rounded-xl border border-brand-border/70">
            <table className="w-full min-w-[780px] lg:table-fixed text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-brand-border bg-[#FCFCFA] text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  <th className="py-2.5 px-3.5 w-[21%]">Student</th>
                  <th className="py-2.5 px-3.5 w-[15%]">Deliverables</th>
                  <th className="py-2.5 px-3.5 w-[13%]">Batch Status</th>
                  <th className="py-2.5 px-3.5 w-[29%]">AI Advisory Insights</th>
                  <th className="py-2.5 px-3.5 w-[22%] text-right">Facilitator Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-border/60">
                {batchItems.map((item, idx) => {
                  const sub = item.submission;
                  const ev = item.evaluation || sub.evaluation || null;
                  const rowStatus = item.derivedStatus || item.status || 'PENDING';
                  const isFinalizedRow = rowStatus === 'FINALIZED';
                  const isFailedRow = rowStatus === 'FAILED';
                  const isProcessingRow = rowStatus === 'PROCESSING';
                  const ai = buildAiInsightsFromEvaluation(sub, ev, item, selectedRubric);
                  const isExpanded = !!expandedAiDetails[sub.id];
                  const submittedCount = (sub.deliverables || []).filter((d) => d.isSubmitted).length;
                  const altEvidence = sub.alternativeEvidence?.ok ? sub.alternativeEvidence : null;
                  const altProv = altEvidence?.provenance || null;
                  const isUploadingThisRow = uploadingSubmissionId === sub.id;
                  const uploadErrorMsg = uploadErrorsBySubId[sub.id] || null;
                  const uploadStatusLabel = isUploadingThisRow
                    ? 'Uploading'
                    : uploadErrorMsg
                    ? 'Upload Failed'
                    : altEvidence
                    ? 'Evidence Uploaded'
                    : 'Not Uploaded';
                  const aiStatusLabel = isProcessingRow || retryingSubmissionId === sub.id
                    ? 'Evaluating'
                    : isFailedRow
                    ? 'Failed'
                    : ai
                    ? 'Completed'
                    : 'Pending';
                  const evidenceSourceLabel =
                    ai?.evidenceSource === 'figma_plugin_upload'
                      ? 'Figma Plugin Upload'
                      : ai?.cacheHit
                      ? 'Cached Evidence'
                      : ai?.inspectionState === 'INSPECTION_UNAVAILABLE'
                      ? 'REST Unavailable'
                      : ai?.inspectionState === 'VERIFIED_CONTENT' || ai?.inspectionState === 'VERIFIED_EMPTY'
                      ? 'Live Figma API'
                      : 'Pending';

                  return (
                    <React.Fragment key={sub.id || idx}>
                      <tr className="hover:bg-[#FCFCFA] transition-colors align-middle">
                        {/* Student */}
                        <td className="py-2.5 px-3.5 align-middle">
                          <div className="flex items-center gap-2 min-w-0">
                            <StudentAvatar
                              name={sub.studentName}
                              src={sub.studentAvatar}
                              sizeClass="w-7 h-7"
                              textClass="text-[10px]"
                            />
                            <div className="min-w-0 flex-1">
                              <strong className="text-xs text-brand-text-primary block leading-tight truncate" title={sub.studentName}>
                                {sub.studentName}
                              </strong>
                              <span className="text-[10px] text-brand-text-secondary block truncate" title={sub.studentEmail}>
                                {sub.studentEmail}
                              </span>
                            </div>
                          </div>
                        </td>

                        {/* Deliverables & Uploaded Evidence Status */}
                        <td className="py-2.5 px-3.5 align-middle">
                          <div className="space-y-1">
                            <span className="font-semibold text-brand-text-primary block leading-tight">
                              {submittedCount} submitted item{submittedCount === 1 ? '' : 's'}
                            </span>
                            <span
                              className={`inline-block text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                isUploadingThisRow
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : uploadErrorMsg
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : altEvidence
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                            >
                              {uploadStatusLabel}
                            </span>
                            {altEvidence && (
                              <div className="text-[10px] text-emerald-900 space-y-0.5 leading-tight">
                                <span className="block font-semibold truncate max-w-[150px]" title={altProv?.fileName || 'evidence.zip'}>
                                  {altProv?.fileName || 'Plugin package'}
                                </span>
                                <span className="block text-brand-text-secondary">
                                  {altProv?.frameCount ?? altEvidence.evidence?.summary?.totalFramesCount ?? 0} frames • {altProv?.screenshotCount ?? altEvidence.evidence?.renderedImagesCount ?? 0} PNGs
                                </span>
                                {altProv?.uploadedAt && (
                                  <span className="block text-brand-text-secondary">
                                    {new Date(altProv.uploadedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                )}
                              </div>
                            )}
                            {uploadErrorMsg && (
                              <span className="text-[10px] text-red-700 block leading-tight" title={uploadErrorMsg}>
                                {uploadErrorMsg}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Status */}
                        <td className="py-2.5 px-3.5 align-middle">
                          <div className="space-y-1">
                            <Badge
                              variant={
                                isFinalizedRow ? 'success' :
                                isFailedRow ? 'danger' :
                                isProcessingRow ? 'warning' :
                                rowStatus === 'REVIEW_REQUIRED' ? 'blue' : 'neutral'
                              }
                              size="sm"
                              dot={isFinalizedRow || isProcessingRow}
                            >
                              {rowStatus.replace('_', ' ')}
                            </Badge>
                            <span className="block text-[10px] font-semibold text-brand-text-secondary">
                              AI: {aiStatusLabel} • {evidenceSourceLabel}
                            </span>
                            {isFinalizedRow && (sub.score !== null && sub.score !== undefined) && (
                              <span className="text-[10px] font-bold text-emerald-700 block">
                                {sub.score} / {sub.maxScore || 20} pts
                              </span>
                            )}
                          </div>
                        </td>

                        {/* AI Advisory Summary / Failure Visibility */}
                        <td className="py-2.5 px-3.5 align-middle">
                          {isProcessingRow ? (
                            <span className="text-[11px] text-amber-700 font-medium italic">
                              Running Gemini pipeline...
                            </span>
                          ) : isFailedRow ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-md whitespace-nowrap">
                                  {formatAiErrorSummary(item.errorCategory, item.errorMessage)}
                                </span>
                              </div>
                              <p className="text-[11px] text-red-700 leading-snug line-clamp-2" title={item.errorMessage}>
                                {item.errorMessage || 'Gemini AI request could not be completed.'}
                              </p>
                              <button
                                type="button"
                                onClick={() => toggleAiDetails(sub.id)}
                                className="text-[11px] font-bold text-brand-blue hover:underline inline-flex items-center gap-1 leading-tight"
                              >
                                {isExpanded ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
                                <span>{isExpanded ? 'Hide Error Details' : 'View Error Details'}</span>
                              </button>
                            </div>
                          ) : ai ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-md whitespace-nowrap">
                                  {ai.summaryLabel}
                                </span>
                                {ai.flags.length > 0 && (
                                  <span className="text-[10px] font-bold text-amber-800 bg-amber-100/70 px-1.5 py-0.5 rounded-md whitespace-nowrap">
                                    {ai.flags.length} flag{ai.flags.length === 1 ? '' : 's'}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => toggleAiDetails(sub.id)}
                                className="text-[11px] font-bold text-brand-blue hover:underline inline-flex items-center gap-1 leading-tight text-left"
                              >
                                {isExpanded ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
                                <span>{isExpanded ? 'Hide AI Details' : 'View AI Pre-Review Details'}</span>
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-brand-text-secondary">
                              Pending AI pre-review
                            </span>
                          )}
                        </td>

                        {/* Facilitator Action */}
                        <td className="py-2.5 px-3.5 text-right align-middle">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {!isFinalizedRow && !isDemo && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={Boolean(uploadingSubmissionId || retryingSubmissionId)}
                                onClick={() => handleTriggerAlternativeEvidenceUpload(sub.id)}
                                className={`text-xs font-semibold whitespace-nowrap ${
                                  altEvidence
                                    ? 'text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                                    : 'text-violet-700 border-violet-200 hover:bg-violet-50'
                                }`}
                              >
                                {isUploadingThisRow ? 'Uploading...' : (altEvidence ? 'Replace Evidence' : 'Upload Evidence')}
                              </Button>
                            )}
                            {(isFailedRow || altEvidence || (ai?.isLegacyDraft && !isFinalizedRow)) && !isFinalizedRow && !isDemo && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={Boolean(retryingSubmissionId || uploadingSubmissionId)}
                                onClick={() => handleRetryFailedItem(sub.id)}
                                className="text-xs font-semibold text-indigo-700 border-indigo-200 hover:bg-indigo-50 whitespace-nowrap"
                              >
                                {retryingSubmissionId === sub.id ? 'Evaluating...' : (isFailedRow ? 'Retry AI' : 'Regenerate AI')}
                              </Button>
                            )}
                            <Button
                              variant={isFinalizedRow ? 'outline' : 'primary'}
                              size="sm"
                              onClick={() => {
                                if (batchMode === 'reevaluation' || item.reEvaluation) {
                                  navigate(`/facilitator/evaluations/re-evaluation/${sub.id}`);
                                } else {
                                  handleOpenSubmissionReview(sub);
                                }
                              }}
                              className="font-bold text-xs whitespace-nowrap"
                            >
                              {batchMode === 'reevaluation' || item.reEvaluation
                                ? (isFinalizedRow ? 'View Resolution' : 'Review & Resolve')
                                : (isFinalizedRow ? 'View Evaluation' : 'Review & Enter Marks')}
                            </Button>
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Failure Details Row */}
                      {isExpanded && isFailedRow && (
                        <tr className="bg-red-50/40">
                          <td colSpan={5} className="p-3.5 border-b border-red-200/70 text-xs">
                            <div className="p-3 bg-white rounded-xl border border-red-200 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-red-800 flex items-center gap-1.5">
                                  <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                                  {formatAiErrorSummary(item.errorCategory, item.errorMessage)}
                                </span>
                                {item.processedAt && (
                                  <span className="text-[10px] text-brand-text-secondary">
                                    Last attempt: {new Date(item.processedAt).toLocaleString()}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-brand-text-primary leading-relaxed">
                                {item.errorMessage || 'Gemini evaluation did not complete.'}
                              </p>
                              {item.errorDetails && item.errorDetails !== item.errorMessage && (
                                <p className="text-[11px] text-brand-text-secondary bg-[#FBFBFA] p-2 rounded-lg border border-brand-border">
                                  <strong>Diagnostic detail:</strong> {item.errorDetails}
                                </p>
                              )}
                              <p className="text-[11px] text-brand-text-secondary pt-0.5">
                                Manual facilitator grading via <strong>Review &amp; Enter Marks</strong> remains fully available, or click <strong>Retry AI</strong> to re-run Gemini.
                              </p>
                            </div>
                          </td>
                        </tr>
                      )}

                      {/* Expanded AI Details Accordion Row */}
                      {isExpanded && !isFailedRow && ai && (
                        <tr className="bg-[#F8F9FA]">
                          <td colSpan={5} className="p-4 space-y-3 border-b border-brand-border text-xs">
                            {/* Artifact Inspection, Classifications & Provenance Bar */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 bg-white rounded-xl border border-brand-border">
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="font-bold uppercase tracking-wider text-brand-text-secondary text-[10px]">
                                  Artifact:
                                </span>
                                <span className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                  ai.inspectionState === 'VERIFIED_CONTENT'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : ai.inspectionState === 'VERIFIED_EMPTY'
                                    ? 'bg-red-50 text-red-700'
                                    : 'bg-amber-50 text-amber-800'
                                }`}>
                                  {(ai.inspectionState || 'UNSPECIFIED').replace(/_/g, ' ')}
                                </span>
                                {ai.completionStatus && (
                                  <span className="px-2 py-0.5 rounded-md font-bold text-[10px] bg-slate-100 text-slate-800">
                                    Completion: {ai.completionStatus.replace(/_/g, ' ')}
                                  </span>
                                )}
                                {ai.qualityStatus && (
                                  <span className="px-2 py-0.5 rounded-md font-bold text-[10px] bg-indigo-50 text-indigo-900">
                                    Quality: {ai.qualityStatus.replace(/_/g, ' ')}
                                  </span>
                                )}
                                {ai.relevanceAssessment?.relevanceStatus && (
                                  <span className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                    ai.relevanceAssessment.relevanceStatus === 'UNRELATED'
                                      ? 'bg-red-50 text-red-700'
                                      : ai.relevanceAssessment.relevanceStatus === 'RELEVANT'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-amber-50 text-amber-800'
                                  }`}>
                                    Relevance: {ai.relevanceAssessment.relevanceStatus.replace(/_/g, ' ')}
                                  </span>
                                )}
                                {ai.evidenceSource === 'figma_plugin_upload' && (
                                  <span className="px-2 py-0.5 rounded-md font-bold text-[10px] bg-violet-50 text-violet-800 border border-violet-200">
                                    Plugin Upload (Externally Supplied)
                                  </span>
                                )}
                                {ai.cacheHit && (
                                  <span className="px-2 py-0.5 rounded-md font-bold text-[10px] bg-sky-50 text-sky-800">
                                    {ai.evidenceSource === 'persisted_submission_evidence' ? 'Cached (Prior Inspection)' : 'Cached Evidence'}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                                <span className="font-bold text-indigo-950">
                                  AI Marks: {ai.aiSuggestedMarks !== null && ai.aiSuggestedMarks !== undefined ? `${ai.aiSuggestedMarks}/${ai.maxScore || 20}` : 'Abstained'}
                                </span>
                                {ai.systemLimitations?.length > 0 && (
                                  <span className="text-amber-800 font-medium">
                                    Limitation: {ai.systemLimitations[0]}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                              <div className="p-3 bg-white rounded-xl border border-brand-border space-y-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 flex items-center gap-1">
                                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> Verified Evidence &amp; Strengths
                                </span>
                                {ai.evidenceDetected.length > 0 ? (
                                  <ul className="space-y-1 text-[11px] text-brand-text-primary">
                                    {ai.evidenceDetected.map((evText, eIdx) => (
                                      <li key={eIdx} className="leading-snug">• {evText}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="text-[11px] text-brand-text-secondary">
                                    No verified strengths detected from inspected evidence.
                                  </p>
                                )}
                              </div>

                              <div className="p-3 bg-white rounded-xl border border-brand-border space-y-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1">
                                  <ShieldCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" /> Student-Reported Claims
                                </span>
                                {ai.studentClaims?.length > 0 ? (
                                  <ul className="space-y-1 text-[11px] text-brand-text-secondary">
                                    {ai.studentClaims.map((cl, cIdx) => (
                                      <li key={cIdx} className="leading-snug break-all">• {cl}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="text-[11px] text-brand-text-secondary">No separate student claims recorded.</p>
                                )}
                              </div>

                              <div className="p-3 bg-white rounded-xl border border-brand-border space-y-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 flex items-center gap-1">
                                  <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" /> Missing Deliverables &amp; Gaps
                                </span>
                                {ai.flags.length > 0 ? (
                                  <ul className="space-y-1 text-[11px] text-amber-950 font-medium">
                                    {ai.flags.map((fl, fIdx) => (
                                      <li key={fIdx} className="leading-snug">• {fl}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="text-[11px] text-brand-text-secondary">Zero blocking gaps detected.</p>
                                )}
                              </div>

                              <div className="p-3 bg-white rounded-xl border border-brand-border space-y-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue flex items-center gap-1">
                                  <Sparkles className="w-3.5 h-3.5 shrink-0" /> Actionable Improvements &amp; Actions
                                </span>
                                <ul className="space-y-1 text-[11px] text-brand-text-primary">
                                  {(ai.improvements?.length > 0 ? ai.improvements : ai.suggestedPrompts).map((pr, pIdx) => (
                                    <li key={pIdx} className="leading-snug">• {pr}</li>
                                  ))}
                                </ul>
                              </div>
                            </div>

                            {/* Criterion-Level AI Suggestions */}
                            {ai.criteriaList?.length > 0 && (
                              <div className="p-3 bg-white rounded-xl border border-brand-border space-y-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                                  Criterion-Level AI Suggestions
                                </span>
                                <div className="divide-y divide-brand-border/60">
                                  {ai.criteriaList.map((crit, cIdx) => (
                                    <div key={crit.id || cIdx} className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                      <div className="space-y-0.5 min-w-0">
                                        <span className="font-bold text-brand-text-primary text-[11px] block">
                                          {crit.name}
                                        </span>
                                        <span className="text-[11px] text-brand-text-secondary block leading-snug">
                                          {crit.assessable === false || crit.score === null
                                            ? 'Unable to assess — manual verification required'
                                            : crit.feedback}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0">
                                        <span className="text-[11px] font-bold text-brand-text-primary whitespace-nowrap">
                                          {crit.assessable === false || crit.score === null
                                            ? 'Unassessed'
                                            : `${crit.score} / ${crit.maxScore} pts`}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-brand-text-secondary pt-1">
                              <span><strong>Rubric Coverage:</strong> {ai.rubricCoverage}</span>
                              <span className="text-amber-700 font-bold">Reminder: Final marks require facilitator review &amp; approval.</span>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Step 3: Active/Incomplete & Collapsible Completed Batch History */}
      {(() => {
        const incompleteHistory = batchHistory.filter((b) => !isBatchCompleted(b));
        const completedHistory = batchHistory.filter((b) => isBatchCompleted(b));

        return (
          <div className="space-y-4">
            {incompleteHistory.length > 0 && (
              <Card className="p-5 md:p-6 shadow-soft space-y-4">
                <div className="flex items-center justify-between border-b border-brand-border pb-3">
                  <div className="flex items-center gap-2">
                    <History className="w-4 h-4 text-brand-blue" />
                    <h3 className="text-sm font-bold text-brand-text-primary">
                      Incomplete &amp; In-Review Batch Runs
                    </h3>
                  </div>
                  <span className="text-xs text-brand-text-secondary">
                    {incompleteHistory.length} active run(s)
                  </span>
                </div>
                <div className="divide-y divide-brand-border/60 text-xs">
                  {incompleteHistory.map((b) => (
                    <div
                      key={b.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-brand-text-primary text-xs">
                            {b.batchName}
                          </span>
                          <Badge variant={b.status === 'CANCELLED' ? 'neutral' : 'blue'} size="sm" className="text-[9px]">
                            {b.status}
                          </Badge>
                          {b.batchMode === 'reevaluation' && (
                            <Badge variant="warning" size="sm" className="text-[9px]">APPEAL BATCH</Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-brand-text-secondary">
                          <span>{b.assignmentTitle}</span>
                          <span>•</span>
                          <span>{b.createdAtFormatted || b.createdAt}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 text-[11px]">
                        <div className="text-right">
                          <span className="font-bold text-brand-text-primary block">
                            {b.finalizedCount ?? 0} / {b.totalSelected ?? b.items?.length ?? 0} finalized
                          </span>
                          <span className="text-brand-text-secondary block">
                            {b.remainingCount ?? Math.max(0, (b.totalSelected ?? 0) - (b.finalizedCount ?? 0))} remaining
                          </span>
                        </div>
                        <Button variant="outline" size="sm" onClick={() => handleSelectHistoryBatch(b)}>
                          {activeBatchId === b.id ? 'Active' : 'Open Batch'}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            <Card className="p-5 md:p-6 shadow-soft space-y-4">
              <button
                type="button"
                onClick={() => setShowCompletedHistory((prev) => !prev)}
                className="w-full flex items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-emerald-600" />
                  <h3 className="text-sm font-bold text-brand-text-primary">
                    Completed Batch History ({completedHistory.length})
                  </h3>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand-text-secondary">
                  {showCompletedHistory ? 'Hide' : 'Show'}
                  {showCompletedHistory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </span>
              </button>

              {showCompletedHistory && (
                completedHistory.length === 0 ? (
                  <div className="py-4 text-center text-xs text-brand-text-secondary border-t border-brand-border pt-4">
                    {isLoading ? 'Loading completed batches...' : 'No completed batch runs recorded yet.'}
                  </div>
                ) : (
                  <div className="divide-y divide-brand-border/60 text-xs border-t border-brand-border pt-2">
                    {completedHistory.map((b) => (
                      <div
                        key={b.id}
                        className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-brand-text-primary text-xs">
                              {b.batchName}
                            </span>
                            <Badge variant="success" size="sm" className="text-[9px]">
                              {b.status}
                            </Badge>
                            {b.batchMode === 'reevaluation' && (
                              <Badge variant="warning" size="sm" className="text-[9px]">APPEAL BATCH</Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-brand-text-secondary">
                            <span>{b.assignmentTitle}</span>
                            <span>•</span>
                            <span>{b.createdAtFormatted || b.createdAt}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 text-[11px]">
                          <div className="text-right">
                            <span className="font-bold text-emerald-700 block">
                              {b.finalizedCount ?? 0} / {b.totalSelected ?? b.items?.length ?? 0} finalized
                            </span>
                            <span className="text-brand-text-secondary block">0 remaining</span>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleSelectHistoryBatch(b)}
                          >
                            {activeBatchId === b.id ? 'Active' : 'Inspect Completed Batch'}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              )}
            </Card>
          </div>
        );
      })()}

      {/* Hidden file picker for alternative Figma plugin evidence upload */}
      <input
        ref={batchUploadInputRef}
        type="file"
        accept=".zip,.json"
        onChange={handleAlternativeEvidenceFileSelected}
        className="hidden"
      />

      {/* Integrated Submission Review Modal */}
      <SubmissionReviewModal
        isOpen={isReviewModalOpen}
        onClose={() => {
          setIsReviewModalOpen(false);
          setSelectedSubmissionForReview(null);
        }}
        submission={selectedSubmissionForReview}
        onSubmissionUpdated={handleSubmissionUpdated}
      />
    </div>
  );
};

export default FacilitatorBatchEvaluation;
