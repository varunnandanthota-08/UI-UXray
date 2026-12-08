import React, { useState, useEffect, useMemo } from 'react';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import FigmaIcon from '../ui/FigmaIcon';
import StudentAvatar from '../ui/StudentAvatar';
import { 
  X, 
  Award, 
  CheckCircle2, 
  AlertCircle, 
  ExternalLink, 
  Layers, 
  Clock, 
  Sparkles, 
  Save, 
  Send, 
  RotateCcw, 
  FileText, 
  ChevronDown, 
  ChevronUp, 
  Check, 
  Copy
} from 'lucide-react';
import { evaluationApi } from '../../api/evaluationApi';
import { submissionApi } from '../../api/submissionApi';
import { rubricApi } from '../../api/rubricApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { 
  getFacilitatorRubrics 
} from '../../data/mockFacilitatorData';

export const SubmissionReviewModal = ({
  isOpen,
  onClose,
  submission,
  onSubmissionUpdated
}) => {
  // Find linked rubric (demo mode sync fallback; real mode fetches from API)
  const allRubrics = useMemo(() => (isDemoSession() ? getFacilitatorRubrics() : []), []);
  const linkedRubric = useMemo(() => {
    if (!submission || !isDemoSession()) return null;
    const asgRubricId = submission.assignmentId?.rubricId || submission.rubricId;
    return (
      allRubrics.find(r => (asgRubricId && r.id === asgRubricId) || r.assignmentId === submission.assignmentId) ||
      null
    );
  }, [allRubrics, submission]);

  const [asyncRubric, setAsyncRubric] = useState(null);

  useEffect(() => {
    const asgRubricId = submission?.assignmentId?.rubricId || submission?.rubricId;
    const asgId = submission?.assignmentId?._id || submission?.assignmentId;
    const lookupId = asgRubricId || asgId;
    if (!lookupId || isDemoSession()) {
      setAsyncRubric(null);
      return;
    }
    let isMounted = true;
    rubricApi.getRubric(lookupId)
      .then((r) => {
        if (isMounted && r) setAsyncRubric(r);
      })
      .catch(() => {
        if (isMounted && asgId && asgId !== lookupId) {
          rubricApi.getRubric(asgId)
            .then((r) => {
              if (isMounted && r) setAsyncRubric(r);
            })
            .catch(() => {});
        }
      });
    return () => { isMounted = false; };
  }, [submission?.assignmentId, submission?.rubricId]);

  const activeRubric = asyncRubric || linkedRubric;
  const criteria = useMemo(() => activeRubric?.criteria || [], [activeRubric]);

  // Evaluation Form State
  const [criterionScores, setCriterionScores] = useState({});
  const [criterionFeedback, setCriterionFeedback] = useState({});
  const [generalFeedback, setGeneralFeedback] = useState('');
  const [strengths, setStrengths] = useState('');
  const [growthAreas, setGrowthAreas] = useState('');
  const [expandedDescriptors, setExpandedDescriptors] = useState({});
  const [copiedUrl, setCopiedUrl] = useState(null);

  // Workflow states
  const [showFinalizeConfirm, setShowFinalizeConfirm] = useState(false);
  const [showReturnPrompt, setShowReturnPrompt] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [alertMessage, setAlertMessage] = useState(null);
  const [isEditingEvaluated, setIsEditingEvaluated] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [isReturning, setIsReturning] = useState(false);
  const [isRegeneratingAi, setIsRegeneratingAi] = useState(false);
  const [isUploadingEvidence, setIsUploadingEvidence] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [localAltEvidence, setLocalAltEvidence] = useState(null);
  const evidenceFileInputRef = React.useRef(null);
  const [loadedEval, setLoadedEval] = useState(null);

  useEffect(() => {
    setLocalAltEvidence(submission?.alternativeEvidence || null);
    setUploadError(null);
  }, [submission?.id, submission?.alternativeEvidence]);

  useEffect(() => {
    if (!isOpen || !submission?.id || isDemoSession()) {
      setLoadedEval(null);
      return;
    }
    if (submission.evaluation && Array.isArray(submission.evaluation.criteriaBreakdown) && submission.evaluation.criteriaBreakdown.length > 0) {
      setLoadedEval(submission.evaluation);
      return;
    }
    let active = true;
    evaluationApi.getSubmissionEvaluation(submission.id)
      .then((ev) => {
        if (active && ev) setLoadedEval(ev);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [isOpen, submission]);

  // Sync state if submission or fetched evaluation changes
  useEffect(() => {
    if (submission) {
      const ev = loadedEval || submission.evaluation || {};
      let scores = ev.criterionScores ? { ...ev.criterionScores } : {};
      let feedback = ev.criterionFeedback ? { ...ev.criterionFeedback } : {};

      if (Object.keys(scores).length === 0 && Array.isArray(ev.criteriaBreakdown) && ev.criteriaBreakdown.length > 0) {
        scores = {};
        feedback = {};
        ev.criteriaBreakdown.forEach((cb) => {
          const key = cb.id || cb.name || cb.title;
          if (key) {
            scores[key] = cb.score;
            feedback[key] = cb.feedback || '';
          }
        });
      }

      // Map criterion scores/feedback to activeRubric criterion IDs by name if needed
      if (Array.isArray(criteria) && criteria.length > 0 && Array.isArray(ev.criteriaBreakdown)) {
        criteria.forEach((crit) => {
          const matchedCb = ev.criteriaBreakdown.find(
            (cb) => cb.id === crit.id || (cb.name && crit.name && cb.name.toLowerCase() === crit.name.toLowerCase())
          );
          if (matchedCb) {
            if (scores[crit.id] === undefined && matchedCb.score !== undefined) scores[crit.id] = matchedCb.score;
            if (feedback[crit.id] === undefined && matchedCb.feedback !== undefined) feedback[crit.id] = matchedCb.feedback;
          }
        });
      }

      setCriterionScores(scores);
      setCriterionFeedback(feedback);
      setGeneralFeedback(ev.generalFeedback || ev.facilitatorComments || '');
      setStrengths(ev.strengths || '');
      setGrowthAreas(ev.growthAreas || '');
      setReturnReason(submission.returnReason || '');
      setShowFinalizeConfirm(false);
      setShowReturnPrompt(false);
      setAlertMessage(null);
      setIsEditingEvaluated(false);
    }
  }, [submission, loadedEval, criteria]);

  // Calculate real-time total score from entered criterion scores
  const calculatedTotalScore = useMemo(() => {
    return Object.values(criterionScores).reduce((sum, val) => {
      const num = Number(val);
      return !isNaN(num) ? sum + num : sum;
    }, 0);
  }, [criterionScores]);

  // Handle Escape key to close modal (guard against closing mid-request)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isFinalizing && !isSavingDraft && !isReturning) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, isFinalizing, isSavingDraft, isReturning]);

  if (!isOpen || !submission) return null;

  const maxTotalScore = activeRubric?.totalMarks || submission.maxScore || 20;

  // Deliverables stats
  const deliverables = submission.deliverables || [];
  const missingDeliverables = deliverables.filter(d => !d.isSubmitted);
  const submittedDeliverables = deliverables.filter(d => d.isSubmitted);

  // Score change handler
  const handleScoreChange = (criterionId, val, maxMarks) => {
    const parsed = val === '' ? '' : Math.min(Math.max(0, Number(val)), maxMarks);
    setCriterionScores(prev => ({
      ...prev,
      [criterionId]: parsed
    }));
  };

  const handleFeedbackChange = (criterionId, val) => {
    setCriterionFeedback(prev => ({
      ...prev,
      [criterionId]: val
    }));
  };

  const toggleDescriptors = (criterionId) => {
    setExpandedDescriptors(prev => ({
      ...prev,
      [criterionId]: !prev[criterionId]
    }));
  };

  const handleCopyLink = (url) => {
    navigator.clipboard.writeText(url);
    setCopiedUrl(url);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  // Draft Save Handler
  const handleSaveDraft = async () => {
    if (isSavingDraft || isFinalizing) return;
    const draftPayload = {
      criterionScores,
      criterionFeedback,
      generalFeedback,
      strengths,
      growthAreas,
      totalScore: calculatedTotalScore,
      maxScore: maxTotalScore,
      criteria
    };

    setIsSavingDraft(true);
    setAlertMessage(null);
    try {
      const updated = await evaluationApi.saveEvaluationDraft(submission.id, draftPayload);
      if (updated) {
        const mergedSubmission = updated.submissionId && updated.id !== submission.id
          ? {
              ...submission,
              evaluationStatus: 'IN_REVIEW',
              evaluationId: updated.evaluationId || updated.id,
              evaluation: updated.evaluation || updated
            }
          : updated;
        if (onSubmissionUpdated) await onSubmissionUpdated(mergedSubmission, { finalized: false });
        setAlertMessage({ type: 'success', text: 'Draft evaluation saved successfully. You can continue later.' });
      }
    } catch (err) {
      setAlertMessage({ type: 'warning', text: err.userFriendlyMessage || err.message || 'Failed to save evaluation draft' });
    } finally {
      setIsSavingDraft(false);
    }
  };

  // Finalize Handler
  const handleConfirmFinalize = async () => {
    if (isFinalizing) return;
    const finalPayload = {
      criterionScores,
      criterionFeedback,
      generalFeedback,
      strengths,
      growthAreas,
      totalScore: calculatedTotalScore,
      maxScore: maxTotalScore,
      criteria
    };

    setIsFinalizing(true);
    setAlertMessage(null);
    try {
      const saved = await evaluationApi.finalizeEvaluation(submission.id, finalPayload);
      if (!saved) {
        throw new Error('Evaluation finalization did not return a saved record.');
      }

      let refreshedSub = null;
      if (!isDemoSession()) {
        try {
          refreshedSub = await submissionApi.getSubmission(submission.id);
        } catch {
          refreshedSub = null;
        }
      }

      const normalizedEval = saved.evaluation || saved;
      const mergedSubmission = refreshedSub
        ? {
            ...refreshedSub,
            evaluationStatus: 'EVALUATED',
            status: 'PUBLISHED',
            evaluationId: refreshedSub.evaluationId || normalizedEval?.id || saved.evaluationId,
            score: refreshedSub.score ?? normalizedEval?.score ?? calculatedTotalScore,
            evaluation: refreshedSub.evaluation || normalizedEval
          }
        : saved.submissionId && saved.id !== submission.id
        ? {
            ...submission,
            evaluationStatus: 'EVALUATED',
            status: 'PUBLISHED',
            evaluationId: normalizedEval?.id || saved.evaluationId,
            score: normalizedEval?.score ?? calculatedTotalScore,
            evaluation: normalizedEval
          }
        : saved;

      if (onSubmissionUpdated) {
        await onSubmissionUpdated(mergedSubmission, {
          finalized: true,
          evaluation: normalizedEval
        });
      }

      setShowFinalizeConfirm(false);
      setIsEditingEvaluated(false);
      onClose();
    } catch (err) {
      setShowFinalizeConfirm(false);
      const isConflict = err?.response?.status === 409;
      if (isConflict && onSubmissionUpdated && !isDemoSession()) {
        try {
          const latestSub = await submissionApi.getSubmission(submission.id);
          if (latestSub) await onSubmissionUpdated(latestSub, { finalized: latestSub.evaluationStatus === 'EVALUATED' });
        } catch {
          // Ignore refresh error; surface original 409 message below
        }
      }
      setAlertMessage({
        type: 'warning',
        text: isConflict
          ? (err.userFriendlyMessage || err.message || 'This evaluation was already finalized. Refreshed latest state.')
          : (err.userFriendlyMessage || err.message || 'Failed to finalize evaluation. Your entered marks are preserved — please retry.')
      });
    } finally {
      setIsFinalizing(false);
    }
  };

  // Return for revision handler
  const handleConfirmReturn = async () => {
    if (isReturning) return;
    if (!returnReason.trim()) {
      alert('Please provide a reason for returning the submission.');
      return;
    }

    setIsReturning(true);
    try {
      const updated = await submissionApi.returnSubmission(submission.id, returnReason);
      if (updated) {
        if (onSubmissionUpdated) await onSubmissionUpdated(updated, { returned: true });
        setShowReturnPrompt(false);
        setAlertMessage({ type: 'warning', text: 'Submission returned to student for revision.' });
      }
    } catch (err) {
      setAlertMessage({ type: 'warning', text: err.userFriendlyMessage || err.message || 'Failed to return submission' });
    } finally {
      setIsReturning(false);
    }
  };

  const isEvaluated = submission.evaluationStatus === 'EVALUATED' && !isEditingEvaluated;
  const isReturned = submission.evaluationStatus === 'RETURNED';

  const activeAltEvidence = localAltEvidence?.ok ? localAltEvidence : (submission?.alternativeEvidence?.ok ? submission.alternativeEvidence : null);

  const handleRegenerateAiDraft = async () => {
    if (!submission?.id || isRegeneratingAi || isUploadingEvidence || isEvaluated || isDemoSession()) return;
    setIsRegeneratingAi(true);
    setAlertMessage(null);
    try {
      const regenerated = await evaluationApi.generateAiDraft(submission.id, {
        preferUploadedEvidence: Boolean(activeAltEvidence?.ok),
      });
      if (regenerated) {
        setLoadedEval(regenerated);
        if (onSubmissionUpdated) {
          await onSubmissionUpdated({
            ...submission,
            alternativeEvidence: activeAltEvidence || submission.alternativeEvidence,
            evaluation: regenerated,
            aiSuggestedMarks: regenerated.aiSuggestedMarks,
            evaluationStatus: submission.evaluationStatus === 'PENDING' ? 'AI_DRAFT_READY' : submission.evaluationStatus,
          }, { finalized: false });
        }
        setAlertMessage({
          type: 'success',
          text: activeAltEvidence
            ? 'AI draft regenerated using uploaded Figma plugin evidence.'
            : 'AI draft regenerated using the evidence-first evaluation pipeline.',
        });
      }
    } catch (err) {
      setAlertMessage({ type: 'warning', text: err.userFriendlyMessage || err.message || 'Failed to regenerate AI draft' });
    } finally {
      setIsRegeneratingAi(false);
    }
  };

  const handleUploadAlternativeEvidence = async (event) => {
    const file = event.target?.files?.[0];
    if (event.target) event.target.value = '';
    if (!file || !submission?.id || isUploadingEvidence || isRegeneratingAi || isEvaluated || isDemoSession()) return;

    setIsUploadingEvidence(true);
    setUploadError(null);
    setAlertMessage(null);

    let uploaded = null;
    try {
      uploaded = await submissionApi.uploadAlternativeEvidence(submission.id, file);
    } catch (uploadErr) {
      const msg = uploadErr.userFriendlyMessage || uploadErr.message || 'Failed to upload alternative evidence package';
      setUploadError(msg);
      setAlertMessage({ type: 'warning', text: msg });
      setIsUploadingEvidence(false);
      return;
    }

    const nextAlt = uploaded?.alternativeEvidence || null;
    if (nextAlt) {
      setLocalAltEvidence(nextAlt);
      if (onSubmissionUpdated) {
        await onSubmissionUpdated({
          ...submission,
          alternativeEvidence: nextAlt,
        }, { finalized: false });
      }
    }

    setIsUploadingEvidence(false);
    setIsRegeneratingAi(true);
    try {
      const regenerated = await evaluationApi.generateAiDraft(submission.id, { preferUploadedEvidence: true });
      if (regenerated) {
        setLoadedEval(regenerated);
        if (onSubmissionUpdated) {
          await onSubmissionUpdated({
            ...submission,
            alternativeEvidence: nextAlt || activeAltEvidence,
            evaluation: regenerated,
            aiSuggestedMarks: regenerated.aiSuggestedMarks,
            evaluationStatus: submission.evaluationStatus === 'PENDING' ? 'AI_DRAFT_READY' : submission.evaluationStatus,
          }, { finalized: false });
        }
      }
      setAlertMessage({ type: 'success', text: `Uploaded "${nextAlt?.provenance?.fileName || file.name}" and regenerated AI advisory.` });
    } catch (aiErr) {
      setAlertMessage({
        type: 'warning',
        text: `Evidence package "${nextAlt?.provenance?.fileName || file.name}" was saved, but AI regeneration failed: ${aiErr.userFriendlyMessage || aiErr.message || 'Unknown error'}`,
      });
    } finally {
      setIsRegeneratingAi(false);
    }
  };

  return (
    <div 
      onClick={(e) => { if (e.target === e.currentTarget && !isFinalizing && !isSavingDraft && !isReturning) onClose(); }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/45 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-200"
    >
      <div className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-6xl my-4 sm:my-8 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Top Header */}
        <div className="px-6 py-4 sm:py-5 border-b border-brand-border bg-[#FCFCFA] flex items-start justify-between gap-4 shrink-0">
          <div className="space-y-1.5 min-w-0">
            {/* Hierarchy Breadcrumb */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-brand-text-secondary">
              <span className="text-brand-blue bg-brand-blue-light/80 px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1">
                <Layers className="w-3 h-3" />
                {submission.courseTitle || 'UI/UX Product Design'}
              </span>
              <span>›</span>
              <span className="text-brand-text-primary font-semibold truncate">
                {submission.unitTitle || 'Curriculum Unit'}
              </span>
              <span>›</span>
              <span className="text-brand-text-secondary truncate">
                {submission.assignmentTitle}
              </span>
            </div>

            {/* Student & Status Info */}
            <div className="flex flex-wrap items-center gap-3 pt-0.5">
              <div className="flex items-center gap-2.5">
                <StudentAvatar
                  name={submission.studentName}
                  src={submission.studentAvatar}
                  sizeClass="w-7 h-7"
                  textClass="text-[10px]"
                />
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-brand-text-primary leading-tight">
                    {submission.studentName}
                  </h2>
                  <span className="text-[11px] text-brand-text-secondary block">
                    {submission.studentEmail} • {submission.studentCohort}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 pl-2 border-l border-brand-border/80">
                <Badge
                  variant={
                    submission.evaluationStatus === 'EVALUATED' ? 'success' :
                    submission.evaluationStatus === 'RETURNED' ? 'danger' :
                    submission.evaluationStatus === 'IN_REVIEW' ? 'blue' : 'warning'
                  }
                  size="sm"
                  className="font-bold text-[10px]"
                >
                  {submission.evaluationStatus.replace('_', ' ')}
                </Badge>

                {submission.score !== null && submission.score !== undefined && (
                  <span className="text-xs font-bold text-brand-blue bg-blue-50 px-2.5 py-0.5 rounded-lg border border-blue-200">
                    Final Score: {submission.score} / {maxTotalScore}
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F0F0EB] transition-colors shrink-0"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Re-evaluation Alert Banner if active */}
        {submission.hasReEvaluationRequest && (
          <div className="px-6 py-2.5 bg-purple-50 border-b border-purple-200 flex items-center justify-between text-xs text-purple-900">
            <div className="flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-purple-600 shrink-0" />
              <span>
                <strong>Re-Evaluation Request Active:</strong> {submission.reEvaluationNote || 'Student submitted a dispute or review request for this evaluation.'}
              </span>
            </div>
            <Badge variant="neutral" className="bg-purple-100 text-purple-800 text-[10px] font-bold">
              Review Requested
            </Badge>
          </div>
        )}

        {/* Inline Feedback Alerts */}
        {alertMessage && (
          <div className={`px-6 py-2.5 border-b text-xs font-medium flex items-center justify-between ${
            alertMessage.type === 'success' 
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200' 
              : 'bg-amber-50 text-amber-900 border-amber-200'
          }`}>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{alertMessage.text}</span>
            </div>
            <button onClick={() => setAlertMessage(null)} className="opacity-70 hover:opacity-100">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Modal Main Split Content */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-brand-border">
          {/* ============================================================ */}
          {/* LEFT PANEL: Student Submission & Evidence (5 Cols)          */}
          {/* ============================================================ */}
          <div className="lg:col-span-5 p-5 sm:p-6 space-y-6 overflow-y-auto bg-[#FDFDFD]">
            {/* Timestamp & Meta */}
            <div className="p-3.5 bg-[#FBFBFA] rounded-2xl border border-brand-border text-xs flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-brand-text-secondary">
                <Clock className="w-3.5 h-3.5 text-amber-500" />
                <span>Submitted: <strong className="text-brand-text-primary">{submission.submittedAtFormatted}</strong></span>
              </div>
              <span className="text-[11px] text-brand-text-secondary font-medium">
                Reviewer: <strong className="text-brand-text-primary">{submission.reviewer || 'Unassigned'}</strong>
              </span>
            </div>

            {/* Student Notes */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-brand-text-secondary flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-brand-blue" />
                Student Rationale & Notes
              </h3>
              <div className="p-4 bg-[#FBFBFA] rounded-2xl border border-brand-border text-xs text-brand-text-primary leading-relaxed">
                {submission.studentNotes ? (
                  <p className="italic">"{submission.studentNotes}"</p>
                ) : (
                  <p className="text-brand-text-secondary">No additional notes provided by student.</p>
                )}
              </div>
            </div>

            {/* Deliverables & Evidence Checklist */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-brand-text-secondary">
                  Submitted Deliverables ({submittedDeliverables.length}/{deliverables.length})
                </h3>
                {missingDeliverables.length > 0 && (
                  <span className="text-[10px] font-bold text-amber-700 bg-amber-100/70 px-2 py-0.5 rounded-md flex items-center gap-1">
                    <AlertCircle className="w-3 h-3" />
                    {missingDeliverables.length} Missing
                  </span>
                )}
              </div>

              <div className="space-y-2.5">
                {deliverables.map((del) => {
                  const isMissing = !del.isSubmitted;
                  return (
                    <div 
                      key={del.id}
                      className={`p-3.5 rounded-2xl border transition-all ${
                        isMissing 
                          ? 'bg-red-50/40 border-red-200 text-red-950' 
                          : 'bg-white border-brand-border text-brand-text-primary shadow-2xs'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5">
                          {del.type === 'figma' ? (
                            <FigmaIcon className="w-4 h-4 shrink-0 mt-0.5 text-purple-600" />
                          ) : del.type === 'figjam' ? (
                            <Layers className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                          ) : (
                            <FileText className="w-4 h-4 shrink-0 mt-0.5 text-brand-blue" />
                          )}
                          <div>
                            <h4 className="text-xs font-bold leading-tight">
                              {del.name}
                            </h4>
                            <span className="text-[10px] text-brand-text-secondary block mt-0.5">
                              {isMissing ? 'Required deliverable not submitted' : `Uploaded • ${del.submittedAt || 'on-time'}`}
                            </span>
                          </div>
                        </div>

                        <Badge
                          variant={isMissing ? 'danger' : 'success'}
                          size="sm"
                          className="font-bold text-[9px] uppercase tracking-wider shrink-0"
                        >
                          {isMissing ? 'Missing' : 'Available'}
                        </Badge>
                      </div>

                      {/* URL or Content Preview */}
                      {!isMissing && del.url && (
                        <div className="mt-2.5 pt-2.5 border-t border-brand-border/60 flex items-center justify-between gap-2">
                          <span className="text-[10px] text-brand-blue font-mono truncate max-w-[240px]">
                            {del.url}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              onClick={() => handleCopyLink(del.url)}
                              className="p-1 rounded text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F0F0EB] text-[10px] transition-colors"
                              title="Copy link"
                            >
                              {copiedUrl === del.url ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                            <a
                              href={del.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-blue hover:underline"
                            >
                              Open <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      )}

                      {/* Content Preview Box */}
                      {!isMissing && del.contentPreview && (
                        <p className="mt-2 p-2 bg-[#FBFBFA] rounded-lg border border-brand-border/70 text-[11px] text-brand-text-secondary leading-relaxed italic">
                          "{del.contentPreview}"
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Return for revision notice if active */}
            {isReturned && (
              <div className="p-4 bg-red-50 rounded-2xl border border-red-200 space-y-1.5 text-xs text-red-950">
                <span className="font-bold uppercase tracking-wider text-[10px] text-red-700 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" /> Returned For Revision
                </span>
                <p className="leading-relaxed">
                  {submission.returnReason || 'Mentor requested updates before final grading.'}
                </p>
              </div>
            )}

            {/* AI-Assisted Evidence Advisory Panel */}
            {(() => {
              const aiEval = loadedEval || submission?.evaluation || null;
              const aiFb = aiEval?.aiFeedback || {};
              const inspectionState = aiFb.inspectionState || aiEval?.inspectionMetadata?.inspectionState || '';
              const sysLimits = Array.isArray(aiFb.systemLimitations) ? aiFb.systemLimitations : [];
              const claims = Array.isArray(aiFb.studentClaims) ? aiFb.studentClaims : [];
              const verifiedStrengths = Array.isArray(aiFb.strengths) ? aiFb.strengths : [];
              const gaps = Array.isArray(aiFb.missingRequirements) ? aiFb.missingRequirements : [];
              const improvements = Array.isArray(aiFb.improvements) ? aiFb.improvements : [];
              const criterionObs = Array.isArray(aiFb.criterionObservations) ? aiFb.criterionObservations : [];
              const coverage = aiFb.coverageSummary || null;
              const relevance = aiFb.relevanceAssessment || null;
              const completionStatus = aiFb.completionStatus || aiFb.completionAssessment?.completionStatus || null;
              const qualityStatus = aiFb.qualityStatus || aiFb.qualityAssessment?.qualityStatus || null;
              const isLegacyDraft = Boolean(
                aiEval &&
                !isEvaluated &&
                (aiEval.isLegacyDraft || (!coverage && (aiEval.pipelineVersion || 1) < 2))
              );

              return (
                <div className="p-4 bg-gradient-to-br from-indigo-50/50 to-slate-50/70 rounded-2xl border border-indigo-100 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-indigo-950 font-bold">
                      <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span>Evidence-Grounded AI Advisory</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {aiEval?.inspectionMetadata?.evidenceSource === 'figma_plugin_upload' && (
                        <span
                          title={aiEval.inspectionMetadata?.provenance?.extractedAt ? `Externally supplied Figma plugin export (${new Date(aiEval.inspectionMetadata.provenance.extractedAt).toLocaleString()})` : 'Externally supplied Figma plugin export'}
                          className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-violet-50 border border-violet-200 text-violet-800"
                        >
                          Plugin Upload (Externally Supplied)
                        </span>
                      )}
                      {aiEval?.inspectionMetadata?.cacheHit && (
                        <span
                          title={aiEval.inspectionMetadata?.provenance?.originalInspectedAt ? `Cached from ${new Date(aiEval.inspectionMetadata.provenance.originalInspectedAt).toLocaleString()}` : 'Reused compatible cached Figma evidence'}
                          className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-sky-50 border border-sky-200 text-sky-800"
                        >
                          {aiEval.inspectionMetadata?.evidenceSource === 'persisted_submission_evidence' ? 'Cached (Prior Inspection)' : 'Cached Evidence'}
                        </span>
                      )}
                      {inspectionState && (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-white border border-indigo-200 text-indigo-900">
                          {inspectionState.replace(/_/g, ' ')}
                        </span>
                      )}
                      {!isEvaluated && !isDemoSession() && (
                        <>
                          <input
                            ref={evidenceFileInputRef}
                            type="file"
                            accept=".zip,.json"
                            onChange={handleUploadAlternativeEvidence}
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => evidenceFileInputRef.current?.click()}
                            disabled={isUploadingEvidence || isRegeneratingAi}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border text-[10px] font-bold disabled:opacity-50 ${
                              activeAltEvidence
                                ? 'border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                                : 'border-violet-200 text-violet-800 hover:bg-violet-50'
                            }`}
                          >
                            {isUploadingEvidence ? 'Uploading...' : (activeAltEvidence ? 'Replace Evidence' : 'Upload Alternative Evidence')}
                          </button>
                          <button
                            type="button"
                            onClick={handleRegenerateAiDraft}
                            disabled={isRegeneratingAi || isUploadingEvidence}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-indigo-200 text-[10px] font-bold text-indigo-800 hover:bg-indigo-50 disabled:opacity-50"
                          >
                            <RotateCcw className={`w-3 h-3 ${isRegeneratingAi ? 'animate-spin' : ''}`} />
                            {isRegeneratingAi ? 'Regenerating...' : (aiEval ? 'Regenerate AI Draft' : 'Generate AI Draft')}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {(activeAltEvidence || uploadError || isUploadingEvidence) && (
                    <div className={`p-2.5 rounded-xl border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                      isUploadingEvidence
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : uploadError
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}>
                      <div>
                        <span className="font-bold">
                          {isUploadingEvidence
                            ? 'Uploading Evidence Package...'
                            : uploadError
                            ? `Upload Failed: ${uploadError}`
                            : 'Evidence Uploaded'}
                        </span>
                        {activeAltEvidence && !uploadError && (
                          <span className="block text-[10px] text-emerald-800 mt-0.5">
                            {activeAltEvidence.provenance?.fileName || 'Plugin package'} • {activeAltEvidence.provenance?.frameCount ?? activeAltEvidence.evidence?.summary?.totalFramesCount ?? 0} frames • {activeAltEvidence.provenance?.screenshotCount ?? activeAltEvidence.evidence?.renderedImagesCount ?? 0} PNGs
                            {activeAltEvidence.provenance?.uploadedAt ? ` • Uploaded ${new Date(activeAltEvidence.provenance.uploadedAt).toLocaleString()}` : ''}
                            {activeAltEvidence.provenance?.bindingStatus === 'unverified_missing_file_key' ? ' • Unverified file binding (missing fileKey)' : ''}
                            {activeAltEvidence.provenance?.crossSubmissionReplayDetected ? ' • Cross-submission reuse flagged' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {Boolean(aiEval?.isStale || loadedEval?.isStale || submission?.evaluation?.isStale) && !isEvaluated && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 font-semibold text-[11px]">
                      Stale AI draft — submission evidence changed after this draft was generated. Click &ldquo;Regenerate AI Draft&rdquo; before finalizing.
                    </div>
                  )}

                  {isLegacyDraft && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold text-[11px]">
                      Legacy AI draft — generated before the evidence-first pipeline upgrade. Click &ldquo;Regenerate AI Draft&rdquo; to re-evaluate with verified Figma inspection.
                    </div>
                  )}

                  {relevance?.relevanceStatus && relevance.relevanceStatus !== 'RELEVANT' && relevance.reason && (
                    <div className={`p-2.5 rounded-xl border font-semibold text-[11px] ${
                      relevance.relevanceStatus === 'UNRELATED'
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}>
                      Assignment Relevance ({relevance.relevanceStatus.replace(/_/g, ' ')}): {relevance.reason}
                    </div>
                  )}

                      {!aiEval ? (
                    <p className="text-[11px] text-indigo-900/80 leading-relaxed">
                      No AI pre-review generated for this submission yet. Facilitators retain full authority to enter manual marks and finalize directly.
                    </p>
                  ) : (
                    <div className="space-y-2.5 text-[11px]">
                      {/* Independent Classifications & AI vs Facilitator Score Comparison */}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="p-2 rounded-xl bg-white border border-indigo-100">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                            AI Suggested Marks
                          </span>
                          <span className="text-xs font-black text-indigo-950">
                            {aiEval.aiSuggestedMarks !== null && aiEval.aiSuggestedMarks !== undefined
                              ? `${aiEval.aiSuggestedMarks} / ${aiEval.maxScore || maxTotalScore} pts`
                              : 'Abstained'}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-white border border-indigo-100">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                            Assignment Relevance
                          </span>
                          <span className={`text-xs font-bold ${
                            relevance?.relevanceStatus === 'UNRELATED'
                              ? 'text-red-700'
                              : relevance?.relevanceStatus === 'RELEVANT'
                              ? 'text-emerald-700'
                              : 'text-amber-800'
                          }`}>
                            {(relevance?.relevanceStatus || 'UNSPECIFIED').replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-white border border-indigo-100">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                            Completion Status
                          </span>
                          <span className={`text-xs font-bold ${
                            completionStatus === 'COMPLETED'
                              ? 'text-emerald-700'
                              : completionStatus === 'NOT_STARTED'
                              ? 'text-red-700'
                              : 'text-amber-800'
                          }`}>
                            {(completionStatus || 'UNSPECIFIED').replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div className="p-2 rounded-xl bg-white border border-indigo-100">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                            Quality Status
                          </span>
                          <span className={`text-xs font-bold ${
                            qualityStatus === 'HIGH_QUALITY' || qualityStatus === 'GOOD'
                              ? 'text-emerald-700'
                              : qualityStatus === 'POOR'
                              ? 'text-red-700'
                              : 'text-amber-800'
                          }`}>
                            {(qualityStatus || 'UNSPECIFIED').replace(/_/g, ' ')}
                          </span>
                        </div>
                      </div>

                      {coverage?.status === 'UNABLE_TO_ASSESS' && (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold">
                          Unable to assess — manual verification required. AI abstained from scoring without verified artifact evidence.
                        </div>
                      )}
                      {inspectionState === 'VERIFIED_EMPTY' && (
                        <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-900 font-semibold">
                          Verified empty artifact: no meaningful Figma/FigJam board content was found.
                        </div>
                      )}
                      {sysLimits.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-amber-200 text-amber-900">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-amber-700 mb-0.5">
                            System / Integration Limitation
                          </span>
                          {sysLimits[0]}
                        </div>
                      )}
                      {verifiedStrengths.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-emerald-200">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-emerald-700 mb-1">
                            Verified Strengths
                          </span>
                          <ul className="space-y-0.5 text-brand-text-primary">
                            {verifiedStrengths.map((s, i) => <li key={i}>• {s}</li>)}
                          </ul>
                        </div>
                      )}
                      {claims.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-brand-border">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-brand-text-secondary mb-1">
                            Student-Reported Claims (Unverified)
                          </span>
                          <ul className="space-y-0.5 text-brand-text-secondary">
                            {claims.map((c, i) => <li key={i} className="break-all">• {c}</li>)}
                          </ul>
                        </div>
                      )}
                      {gaps.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-brand-border">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-amber-800 mb-1">
                            Missing Deliverables &amp; Gaps
                          </span>
                          <ul className="space-y-0.5 text-amber-950">
                            {gaps.map((g, i) => <li key={i}>• {g}</li>)}
                          </ul>
                        </div>
                      )}
                      {improvements.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-indigo-100">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-indigo-800 mb-1">
                            Actionable Improvements &amp; Deficiencies
                          </span>
                          <ul className="space-y-0.5 text-brand-text-primary">
                            {improvements.map((imp, i) => <li key={i}>• {imp}</li>)}
                          </ul>
                        </div>
                      )}
                      {criterionObs.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white border border-brand-border space-y-1.5">
                          <span className="font-bold block text-[10px] uppercase tracking-wider text-brand-text-secondary">
                            Criterion-Specific AI Observations
                          </span>
                          {criterionObs.map((obs, idx) => (
                            <div key={idx} className="pt-1 first:pt-0 border-t first:border-t-0 border-brand-border/60">
                              <span className="font-bold text-brand-text-primary block">{obs.criterionName} ({obs.status})</span>
                              {Array.isArray(obs.observations) && obs.observations[0] && (
                                <p className="text-brand-text-secondary">• {obs.observations[0]}</p>
                              )}
                              {Array.isArray(obs.suggestions) && obs.suggestions[0] && (
                                <p className="text-indigo-800">→ {obs.suggestions[0]}</p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* ============================================================ */}
          {/* RIGHT PANEL: Rubric-Driven Evaluation Form (7 Cols)         */}
          {/* ============================================================ */}
          <div className="lg:col-span-7 p-5 sm:p-6 space-y-6 overflow-y-auto bg-white flex flex-col justify-between">
            <div className="space-y-6">
              {/* Facilitator Notice & Score Status Header */}
              <div className="p-4 bg-[#FBFBFA] rounded-2xl border border-brand-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                    Rubric Evaluation Framework
                  </span>
                  <h3 className="text-sm font-bold text-brand-text-primary mt-0.5">
                    {activeRubric?.title || 'Assignment Evaluation Rubric'}
                  </h3>
                </div>

                <div className="flex items-center gap-3 bg-white px-3.5 py-2 rounded-xl border border-brand-border shadow-2xs self-start sm:self-auto">
                  <Award className="w-5 h-5 text-brand-blue" />
                  <div>
                    <span className="text-[10px] text-brand-text-secondary font-semibold block leading-none">
                      Evaluator Score
                    </span>
                    <span className="text-base font-black text-brand-text-primary">
                      {calculatedTotalScore} <span className="text-xs font-normal text-brand-text-secondary">/ {maxTotalScore} pts</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Rubric Criteria List */}
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs">
                  <h4 className="font-bold uppercase tracking-wider text-brand-text-secondary">
                    Criterion Scoring & Specific Feedback
                  </h4>
                  <span className="text-[11px] text-brand-text-secondary">
                    {criteria.length} criteria defined
                  </span>
                </div>

                <div className="space-y-4">
                  {criteria.map((criterion, idx) => {
                    const currentScore = criterionScores[criterion.id] ?? criterionScores[criterion.name] ?? '';
                    const currentComment = criterionFeedback[criterion.id] ?? criterionFeedback[criterion.name] ?? '';
                    const isExpanded = !!expandedDescriptors[criterion.id];
                    const critMarks = Number(criterion.marks ?? criterion.maxMarks ?? 5);
                    const critWeight = criterion.weight || (criterion.weightage !== undefined ? `${criterion.weightage}%` : `${Math.round((critMarks / maxTotalScore) * 100)}%`);

                    return (
                      <div 
                        key={criterion.id || idx}
                        className="p-4 rounded-2xl border border-brand-border bg-[#FCFCFA] space-y-3.5 shadow-2xs"
                      >
                        {/* Criterion Header */}
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                          <div className="space-y-1 max-w-md">
                            <div className="flex items-center gap-2">
                              <span className="w-5 h-5 rounded-full bg-brand-blue-light text-brand-blue font-bold text-[10px] flex items-center justify-center shrink-0">
                                {idx + 1}
                              </span>
                              <h5 className="text-xs font-bold text-brand-text-primary">
                                {criterion.name}
                              </h5>
                              <Badge variant="blue" className="text-[9px] font-bold">
                                {critWeight}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-brand-text-secondary pl-7 leading-snug">
                              {criterion.description}
                            </p>
                          </div>

                          {/* Criterion Score Input */}
                          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto pl-7 sm:pl-0">
                            <label className="text-[11px] font-bold text-brand-text-secondary">
                              Score:
                            </label>
                            <div className="flex items-center">
                              <input
                                type="number"
                                min="0"
                                max={critMarks}
                                step={
                                  activeRubric?.scoringPrecision === 'half'
                                    ? '0.5'
                                    : activeRubric?.scoringPrecision === 'decimal'
                                      ? '0.01'
                                      : '1'
                                }
                                disabled={isEvaluated}
                                value={currentScore}
                                onChange={(e) => handleScoreChange(criterion.id, e.target.value, critMarks)}
                                placeholder="0"
                                className="w-14 px-2 py-1.5 text-center font-bold text-xs rounded-xl border border-brand-border bg-white focus:outline-none focus:border-brand-blue disabled:bg-[#F0F0EB] transition-colors"
                              />
                              <span className="text-xs font-bold text-brand-text-secondary ml-1.5">
                                / {critMarks}m
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Descriptors Accordion */}
                        {criterion.descriptors && criterion.descriptors.length > 0 && (
                          <div className="pl-7">
                            <button
                              type="button"
                              onClick={() => toggleDescriptors(criterion.id)}
                              className="text-[11px] font-semibold text-brand-blue flex items-center gap-1 hover:underline"
                            >
                              {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              {isExpanded ? 'Hide scoring anchors' : 'View scoring anchors & descriptors'}
                            </button>

                            {isExpanded && (
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2 pt-2 border-t border-brand-border/60">
                                {criterion.descriptors.map((desc, dIdx) => (
                                  <div 
                                    key={dIdx}
                                    className="p-2.5 bg-white rounded-xl border border-brand-border/80 text-[10px] space-y-1"
                                  >
                                    <div className="flex items-center justify-between font-bold">
                                      <span className="text-brand-blue">{desc.level}</span>
                                      <span className="text-brand-text-secondary">{desc.scoreRange} pts</span>
                                    </div>
                                    <p className="text-brand-text-secondary leading-tight">
                                      {desc.text}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Criterion Feedback Input */}
                        <div className="pl-7">
                          <textarea
                            rows="2"
                            disabled={isEvaluated}
                            value={currentComment}
                            onChange={(e) => handleFeedbackChange(criterion.id, e.target.value)}
                            placeholder={`Specific feedback for ${criterion.name}...`}
                            className="w-full p-2.5 text-xs rounded-xl border border-brand-border bg-white text-brand-text-primary focus:outline-none focus:border-brand-blue disabled:bg-[#F0F0EB] transition-colors"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Overall Feedback Section */}
              <div className="space-y-4 pt-2 border-t border-brand-border">
                <h4 className="text-xs font-bold uppercase tracking-wider text-brand-text-secondary">
                  Holistic Evaluation Summary
                </h4>

                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] font-bold text-brand-text-primary block mb-1">
                      Key Strengths Demonstrated
                    </label>
                    <textarea
                      rows="2"
                      disabled={isEvaluated}
                      value={strengths}
                      onChange={(e) => setStrengths(e.target.value)}
                      placeholder="e.g., Clean Figma layer naming, intuitive micro-motion physics..."
                      className="w-full p-2.5 text-xs rounded-xl border border-brand-border bg-[#FBFBFA] focus:outline-none focus:border-brand-blue disabled:bg-[#F0F0EB]"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-brand-text-primary block mb-1">
                      Actionable Growth Areas / Recommendations
                    </label>
                    <textarea
                      rows="2"
                      disabled={isEvaluated}
                      value={growthAreas}
                      onChange={(e) => setGrowthAreas(e.target.value)}
                      placeholder="e.g., Ensure public link permissions; test mobile breakpoints..."
                      className="w-full p-2.5 text-xs rounded-xl border border-brand-border bg-[#FBFBFA] focus:outline-none focus:border-brand-blue disabled:bg-[#F0F0EB]"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-brand-text-primary block mb-1">
                      Overall Evaluator Remarks
                    </label>
                    <textarea
                      rows="2"
                      disabled={isEvaluated}
                      value={generalFeedback}
                      onChange={(e) => setGeneralFeedback(e.target.value)}
                      placeholder="Comprehensive feedback explaining the score and cohort benchmarks..."
                      className="w-full p-2.5 text-xs rounded-xl border border-brand-border bg-[#FBFBFA] focus:outline-none focus:border-brand-blue disabled:bg-[#F0F0EB]"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Modal Bottom Actions */}
            <div className="pt-4 border-t border-brand-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={onClose}>
                  Close
                </Button>

                {!isEvaluated && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowReturnPrompt(true)}
                    className="text-red-600 hover:text-red-800 hover:bg-red-50 text-xs"
                  >
                    Return for Revision
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2 self-end sm:self-auto">
                {isEvaluated ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setIsEditingEvaluated(true)}
                  >
                    Edit Evaluation
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      icon={Save}
                      iconPosition="left"
                      disabled={isSavingDraft || isFinalizing}
                      onClick={handleSaveDraft}
                    >
                      {isSavingDraft ? 'Saving...' : 'Save Draft'}
                    </Button>

                    <Button
                      variant="primary"
                      size="sm"
                      icon={Send}
                      iconPosition="left"
                      disabled={isFinalizing || isSavingDraft || Boolean(aiEval?.isStale || loadedEval?.isStale || submission?.evaluation?.isStale)}
                      onClick={() => setShowFinalizeConfirm(true)}
                      className="font-bold shadow-sm"
                    >
                      {isFinalizing ? 'Finalizing...' : 'Finalize Evaluation'}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Confirmation Step Before Finalizing (Requirement 8) */}
      {showFinalizeConfirm && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <Award className="w-6 h-6" />
            </div>

            <div>
              <h3 className="text-base font-bold text-brand-text-primary">
                Finalize & Publish Evaluation?
              </h3>
              <p className="text-xs text-brand-text-secondary mt-1 leading-relaxed">
                Confirming will publish the marks and feedback directly to the student. Facilitator evaluation decisions are final.
              </p>
            </div>

            {/* Score Breakdown Confirmation */}
            <div className="p-3.5 bg-[#FBFBFA] rounded-2xl border border-brand-border space-y-2 text-xs">
              <div className="flex justify-between items-center font-bold">
                <span className="text-brand-text-secondary">Total Final Score:</span>
                <span className="text-sm text-brand-blue">{calculatedTotalScore} / {maxTotalScore} pts</span>
              </div>
              <div className="flex justify-between items-center text-[11px] text-brand-text-secondary pt-1 border-t border-brand-border/60">
                <span>Student:</span>
                <strong className="text-brand-text-primary">{submission.studentName}</strong>
              </div>
              {missingDeliverables.length > 0 && (
                <div className="p-2 bg-amber-50 rounded-lg text-[10px] text-amber-900 border border-amber-200">
                  <strong>Notice:</strong> {missingDeliverables.length} required deliverable item(s) are marked as missing.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={isFinalizing}
                onClick={() => setShowFinalizeConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={isFinalizing}
                onClick={handleConfirmFinalize}
                className="font-bold"
              >
                {isFinalizing ? 'Publishing...' : 'Confirm & Publish Result'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Return for Revision Prompt Modal */}
      {showReturnPrompt && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="w-11 h-11 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center">
              <RotateCcw className="w-6 h-6" />
            </div>

            <div>
              <h3 className="text-base font-bold text-brand-text-primary">
                Return Submission for Revision
              </h3>
              <p className="text-xs text-brand-text-secondary mt-1 leading-relaxed">
                Explain clearly why this deliverable is being returned (e.g. broken permissions, missing flow state).
              </p>
            </div>

            <textarea
              rows="3"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Provide actionable instructions for the student to resubmit..."
              className="w-full p-3 text-xs rounded-xl border border-brand-border bg-[#FBFBFA] focus:outline-none focus:border-brand-blue"
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowReturnPrompt(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleConfirmReturn}
              >
                Return Submission
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SubmissionReviewModal;
