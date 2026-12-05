import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import FilterToolbar from '../../components/ui/FilterToolbar';
import KpiCard from '../../components/ui/KpiCard';
import SubmissionReviewModal from '../../components/facilitator/SubmissionReviewModal';
import StudentAvatar from '../../components/ui/StudentAvatar';
import { submissionApi } from '../../api/submissionApi';
import { assignmentApi } from '../../api/assignmentApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { CANONICAL_COURSES } from '../../data/curriculum';
import { 
  getFacilitatorSubmissions, 
  getFacilitatorAssignments
} from '../../data/mockFacilitatorData';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import { 
  Calendar, 
  Award, 
  Layers,
  Inbox,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  UserCheck
} from 'lucide-react';

export const FacilitatorSubmissions = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const assignmentIdParam = searchParams.get('assignmentId') || 'ALL';

  // Submissions data
  const [submissions, setSubmissions] = useState(() => {
    return isDemoSession() ? getFacilitatorSubmissions() : [];
  });
  const [assignments, setAssignments] = useState(() => {
    return isDemoSession() ? getFacilitatorAssignments() : [];
  });
  const [isLoading, setIsLoading] = useState(!isDemoSession());
  const [apiError, setApiError] = useState(null);
  const [successNotice, setSuccessNotice] = useState(null);
  const currentCourse = CANONICAL_COURSES[0];
  const requestIdRef = useRef(0);

  // Filter & Search states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAssignment, setSelectedAssignment] = useState(assignmentIdParam);
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [filterReEvalOnly, setFilterReEvalOnly] = useState(false);
  const [viewMode, setViewMode] = useState('TABLE'); // 'TABLE' or 'CARDS'

  // Review Modal state
  const [selectedSubmission, setSelectedSubmission] = useState(null);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);

  // Sync data via API adapter
  const fetchData = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!isDemoSession()) setIsLoading(true);
    setApiError(null);
    try {
      const [subsData, asgsData] = await Promise.all([
        submissionApi.getSubmissions(),
        assignmentApi.getAssignments()
      ]);
      if (reqId !== requestIdRef.current) return;
      setSubmissions(Array.isArray(subsData) ? subsData : []);
      setAssignments(Array.isArray(asgsData) ? asgsData : []);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setApiError(err.userFriendlyMessage || err.message || 'Failed to sync queue with server');
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    return () => { requestIdRef.current += 1; };
  }, [fetchData]);

  // Sync if assignmentId query parameter changes in URL
  useEffect(() => {
    if (assignmentIdParam) {
      setSelectedAssignment(assignmentIdParam);
    }
  }, [assignmentIdParam]);

  // Filter logic
  const filteredSubmissions = useMemo(() => {
    return submissions.filter((sub) => {
      // Search match
      const query = searchQuery.toLowerCase().trim();
      const matchesSearch = !query || 
        sub.studentName?.toLowerCase().includes(query) ||
        sub.studentEmail?.toLowerCase().includes(query) ||
        sub.assignmentTitle?.toLowerCase().includes(query) ||
        sub.unitTitle?.toLowerCase().includes(query);

      // Assignment match
      const matchesAssignment = selectedAssignment === 'ALL' || sub.assignmentId === selectedAssignment;

      // Evaluation Status match
      const matchesStatus = selectedStatus === 'ALL' || sub.evaluationStatus === selectedStatus;

      // Re-evaluation match
      const matchesReEval = !filterReEvalOnly || sub.hasReEvaluationRequest;

      return matchesSearch && matchesAssignment && matchesStatus && matchesReEval;
    });
  }, [submissions, searchQuery, selectedAssignment, selectedStatus, filterReEvalOnly]);

  // Counts
  const totalCount = submissions.length;
  const pendingCount = submissions.filter(s => s.evaluationStatus === 'PENDING_REVIEW').length;
  const inReviewCount = submissions.filter(s => s.evaluationStatus === 'IN_REVIEW').length;
  const evaluatedCount = submissions.filter(s => s.evaluationStatus === 'EVALUATED').length;
  const reEvalCount = submissions.filter(s => s.hasReEvaluationRequest).length;

  // Handlers
  const handleOpenReview = (submission) => {
    setSelectedSubmission(submission);
    setIsReviewModalOpen(true);
  };

  const handleSubmissionUpdated = async (updatedSub, meta = {}) => {
    const targetId = updatedSub.submissionId || updatedSub.id;
    setSubmissions(prev => prev.map(s => (s.id === targetId ? { ...s, ...updatedSub, id: s.id } : s)));
    setSelectedSubmission(prev => (prev && prev.id === targetId ? { ...prev, ...updatedSub, id: prev.id } : updatedSub));
    if (meta?.finalized) {
      setSuccessNotice('Evaluation finalized and published to the student portal.');
      setTimeout(() => setSuccessNotice(null), 5000);
      await fetchData();
    }
  };

  const handleAssignmentFilterChange = (val) => {
    setSelectedAssignment(val);
    if (val === 'ALL') {
      searchParams.delete('assignmentId');
      setSearchParams(searchParams);
    } else {
      setSearchParams({ assignmentId: val });
    }
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setSelectedAssignment('ALL');
    setSelectedStatus('ALL');
    setFilterReEvalOnly(false);
    searchParams.delete('assignmentId');
    setSearchParams(searchParams);
  };

  const hasActiveFilters = searchQuery !== '' || selectedAssignment !== 'ALL' || selectedStatus !== 'ALL' || filterReEvalOnly;

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Top Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 pb-1">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Badge variant="warning" size="sm">
              FACILITATOR GRADING
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Cohort Queue • {currentCourse?.title}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Submissions & Grading Queue
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Review student deliverables, inspect Figma file evidence, apply rubric criterion scores, and publish qualitative feedback.
          </p>
        </div>

        {/* Re-evaluation indicator badge if any requests exist */}
        {reEvalCount > 0 && (
          <button
            onClick={() => setFilterReEvalOnly(prev => !prev)}
            className={`px-3.5 py-2 rounded-2xl border text-xs font-bold transition-colors flex items-center gap-2 shrink-0 ${
              filterReEvalOnly
                ? 'bg-purple-100 border-purple-300 text-purple-900 shadow-2xs'
                : 'bg-purple-50/80 border-purple-200 text-purple-800 hover:bg-purple-100'
            }`}
          >
            <RotateCcw className="w-4 h-4 text-purple-600" />
            <span>{reEvalCount} Re-Evaluation Request{reEvalCount > 1 ? 's' : ''}</span>
          </button>
        )}
      </div>

      {/* Success Banner after modal close */}
      {successNotice && (
        <div className="flex items-center justify-between gap-3 p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 font-semibold animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successNotice}</span>
          </div>
          <button onClick={() => setSuccessNotice(null)} className="text-emerald-700 hover:text-emerald-900 font-bold text-sm px-1.5">×</button>
        </div>
      )}

      {/* API Notice / Error Banner if any when data already exists */}
      {apiError && submissions.length > 0 && (
        <div className="flex items-center justify-between p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{apiError}</span>
          </div>
          <button onClick={() => setApiError(null)} className="text-amber-700 hover:text-amber-900 font-bold text-sm px-1.5">×</button>
        </div>
      )}

      {/* Human Evaluator Authority Banner */}
      <div className="p-3.5 bg-blue-50/70 rounded-2xl border border-blue-200/80 flex items-start gap-3">
        <UserCheck className="w-4 h-4 text-brand-blue shrink-0 mt-0.5" />
        <div className="space-y-0.5 text-xs">
          <h4 className="font-bold text-brand-blue">
            Human Evaluator Decision Authority
          </h4>
          <p className="text-blue-900 leading-relaxed">
            Final evaluation scores and qualitative feedback are entered and authorized exclusively by the facilitator. Automated tooling serves as advisory evidence and never assigns autonomous grades.
          </p>
        </div>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiCard label="Total Submissions" value={totalCount} isLoading={isLoading} />
        <KpiCard label="Pending Review" value={pendingCount} valueClassName="text-brand-warning" isLoading={isLoading} />
        <KpiCard label="In Review (Drafts)" value={inReviewCount} valueClassName="text-brand-blue" isLoading={isLoading} />
        <KpiCard label="Evaluated & Published" value={evaluatedCount} valueClassName="text-emerald-600" isLoading={isLoading} />
      </div>

      {/* Filter and Search Toolbar */}
      <FilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search student name, email..."
        searchAriaLabel="Search student submissions"
        selects={[
          {
            key: 'assignment',
            ariaLabel: 'Filter by Assignment',
            value: selectedAssignment,
            onChange: handleAssignmentFilterChange,
            className: 'max-w-[240px]',
            options: [
              { value: 'ALL', label: 'All Assignments' },
              ...assignments.map((a) => ({ value: a.id, label: `${a.sprint}: ${a.title}` })),
            ],
          },
        ]}
        tabs={[
          { value: 'ALL', label: 'All', count: totalCount },
          { value: 'PENDING_REVIEW', label: 'Pending', count: pendingCount },
          { value: 'IN_REVIEW', label: 'In Review', count: inReviewCount },
          { value: 'EVALUATED', label: 'Evaluated', count: evaluatedCount },
          { value: 'RETURNED', label: 'Returned' },
        ]}
        activeTab={selectedStatus}
        onTabChange={setSelectedStatus}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={handleClearFilters}
        resultCount={filteredSubmissions.length}
        totalCount={totalCount}
        resultLabel="submissions"
        activeFilterSummary={
          selectedAssignment !== 'ALL' ? (
            <>
              <Layers className="w-3 h-3 shrink-0" />
              <span className="truncate">
                Assignment: {assignments.find((a) => a.id === selectedAssignment)?.title || selectedAssignment}
              </span>
            </>
          ) : null
        }
      />

      {/* Main Submissions Content */}
      {isLoading ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-brand-blue border-t-transparent animate-spin" />
            <p className="text-xs font-semibold text-brand-text-secondary">Loading cohort submissions...</p>
          </div>
        </Card>
      ) : apiError ? (
        <Card className="p-8 text-center shadow-soft border-red-200 bg-red-50/40">
          <div className="max-w-md mx-auto space-y-3">
            <div className="w-10 h-10 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <AlertCircle className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-bold text-red-900">
              Unable to load submissions
            </h3>
            <p className="text-xs text-red-700 leading-relaxed">
              {apiError}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchData}
              className="mt-2 text-xs border-red-300 text-red-800 hover:bg-red-100"
            >
              Retry
            </Button>
          </div>
        </Card>
      ) : filteredSubmissions.length === 0 ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="max-w-sm mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-brand-blue-light text-brand-blue flex items-center justify-center mx-auto">
              <Inbox className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-brand-text-primary">
              {hasActiveFilters ? 'No submissions match criteria' : 'No submissions yet'}
            </h3>
            <p className="text-xs text-brand-text-secondary leading-relaxed">
              {hasActiveFilters
                ? 'Try clearing active filters or search terms to see all cohort submissions.'
                : 'No student submissions have been submitted for your assignments yet.'}
            </p>
            {hasActiveFilters && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearFilters}
                className="mt-2"
              >
                Clear Filters
              </Button>
            )}
          </div>
        </Card>
      ) : viewMode === 'TABLE' ? (
        /* Table View */
        <Card className="w-full max-w-full !p-0 shadow-soft overflow-hidden">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[920px] text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-brand-border bg-[#FCFCFA] text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  <th className="py-2.5 px-4 min-w-[180px]">Student</th>
                  <th className="py-2.5 px-3.5 min-w-[220px]">Assignment &amp; Unit</th>
                  <th className="py-2.5 px-3.5 min-w-[130px]">Submitted</th>
                  <th className="py-2.5 px-3.5 min-w-[115px]">Deliverables</th>
                  <th className="py-2.5 px-3.5 min-w-[130px]">Evaluation Status</th>
                  <th className="py-2.5 px-3.5 min-w-[85px]">Score</th>
                  <th className="py-2.5 px-4 min-w-[140px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-border/60">
                {filteredSubmissions.map((sub) => {
                  const isEvaluated = sub.evaluationStatus === 'EVALUATED';
                  const isInReview = sub.evaluationStatus === 'IN_REVIEW';
                  const isReturned = sub.evaluationStatus === 'RETURNED';
                  const deliverables = sub.deliverables || [];
                  const missingCount = deliverables.filter(d => !d.isSubmitted).length;
                  const unitNum = sub.unitNumber || (sub.unitId && String(sub.unitId).match(/\d+/)?.[0]) || '';
                  const unitCodeLabel = unitNum ? `UNIT ${String(unitNum).padStart(2, '0')}` : 'UNIT';
                  const fullUnitTitle = sub.unitTitle || 'Curriculum Unit';

                  return (
                    <tr 
                      key={sub.id}
                      className="hover:bg-[#FCFCFA] transition-colors group align-middle"
                    >
                      {/* Student Profile */}
                      <td className="py-3 px-4 align-middle">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <StudentAvatar
                            name={sub.studentName}
                            src={sub.studentAvatar}
                            sizeClass="w-8 h-8"
                            textClass="text-[11px]"
                          />
                          <div className="min-w-0 flex-1">
                            <h4 
                              onClick={() => handleOpenReview(sub)}
                              className="text-xs font-bold text-brand-text-primary group-hover:text-brand-blue cursor-pointer transition-colors truncate"
                              title={sub.studentName}
                            >
                              {sub.studentName}
                            </h4>
                            <span className="text-[11px] text-brand-text-secondary block truncate" title={sub.studentEmail}>
                              {sub.studentEmail}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Assignment & Unit */}
                      <td className="py-3 px-4 align-middle">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                              {unitCodeLabel}
                            </span>
                            <span
                              className="text-[11px] text-brand-text-secondary truncate font-medium min-w-0"
                              title={fullUnitTitle}
                            >
                              {fullUnitTitle}
                            </span>
                          </div>
                          <h5 className="text-xs font-semibold text-brand-text-primary truncate block" title={sub.assignmentTitle}>
                            {sub.assignmentTitle}
                          </h5>
                        </div>
                      </td>

                      {/* Submitted Date */}
                      <td className="py-3 px-3.5 text-brand-text-secondary align-middle">
                        {(() => {
                          const raw = sub.submittedAtFormatted || '';
                          const parts = raw.split(',');
                          const datePart = parts.slice(0, 2).join(',').trim() || raw || 'Recently';
                          const timePart = parts.slice(2).join(',').trim();
                          return (
                            <div className="flex items-start gap-1.5 leading-tight">
                              <Calendar className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <span className="font-medium text-brand-text-primary block whitespace-nowrap">
                                  {datePart}
                                </span>
                                {timePart && (
                                  <span className="text-[10px] text-brand-text-secondary block whitespace-nowrap">
                                    {timePart}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })()}
                      </td>

                      {/* Deliverables Status */}
                      <td className="py-3 px-3.5 whitespace-nowrap align-middle">
                        <div className="space-y-1">
                          <span className="text-[11px] font-semibold text-brand-text-primary block">
                            {deliverables.length - missingCount}/{deliverables.length} Items
                          </span>
                          {missingCount > 0 ? (
                            <span className="text-[10px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" /> {missingCount} Missing
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Complete
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Evaluation Status */}
                      <td className="py-3 px-3.5 whitespace-nowrap align-middle">
                        <div className="space-y-1">
                          <Badge
                            variant={
                              isEvaluated ? 'success' :
                              isReturned ? 'danger' :
                              isInReview ? 'blue' : 'warning'
                            }
                            size="sm"
                            dot={isEvaluated || isInReview}
                          >
                            {(sub.evaluationStatus || 'PENDING_REVIEW').replace('_', ' ')}
                          </Badge>

                          {sub.hasReEvaluationRequest && (
                            <span className="text-[9px] font-bold text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded block">
                              Re-Eval Active
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Score */}
                      <td className="py-3 px-3.5 whitespace-nowrap align-middle">
                        {isEvaluated && sub.score !== null ? (
                          <div className="flex items-center gap-1 font-bold text-brand-blue">
                            <Award className="w-3.5 h-3.5 shrink-0" />
                            <span>{sub.score}/{sub.maxScore || 20}</span>
                          </div>
                        ) : isInReview && sub.evaluation?.totalScore > 0 ? (
                          <span className="text-[11px] font-bold text-amber-600">
                            Draft: {sub.evaluation.totalScore}
                          </span>
                        ) : (
                          <span className="text-[11px] text-brand-text-secondary font-medium">
                            Not Graded
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right whitespace-nowrap align-middle">
                        <Button
                          variant={isEvaluated ? 'outline' : 'primary'}
                          size="sm"
                          onClick={() => handleOpenReview(sub)}
                          className="font-bold text-xs whitespace-nowrap"
                        >
                          {isEvaluated ? 'Inspect Result' : isInReview ? 'Resume Review' : 'Review & Grade'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        /* Cards View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredSubmissions.map((sub) => {
            const isEvaluated = sub.evaluationStatus === 'EVALUATED';
            const isInReview = sub.evaluationStatus === 'IN_REVIEW';
            const isReturned = sub.evaluationStatus === 'RETURNED';
            const deliverables = sub.deliverables || [];
            const missingCount = deliverables.filter(d => !d.isSubmitted).length;

            return (
              <Card 
                key={sub.id}
                hover
                className={`p-5 shadow-soft flex flex-col justify-between space-y-4 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => handleOpenReview(sub),
                  label: `Review submission by ${sub.studentName}`,
                  role: 'button',
                })}
              >
                <div className="space-y-3">
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <StudentAvatar
                        name={sub.studentName}
                        src={sub.studentAvatar}
                        sizeClass="w-9 h-9"
                        textClass="text-xs"
                      />
                      <div>
                        <h4 
                          onClick={() => handleOpenReview(sub)}
                          className="text-xs font-bold text-brand-text-primary hover:text-brand-blue cursor-pointer transition-colors"
                        >
                          {sub.studentName}
                        </h4>
                        <span className="text-[10px] text-brand-text-secondary block">
                          {sub.studentCohort}
                        </span>
                      </div>
                    </div>

                    <Badge
                      variant={
                        isEvaluated ? 'success' :
                        isReturned ? 'danger' :
                        isInReview ? 'blue' : 'warning'
                      }
                      size="sm"
                    >
                      {(sub.evaluationStatus || 'PENDING_REVIEW').replace('_', ' ')}
                    </Badge>
                  </div>

                  {/* Assignment Pill */}
                  <div className="p-2.5 bg-[#FBFBFA] rounded-xl border border-brand-border space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue block">
                      {sub.unitTitle ? sub.unitTitle.split(':')[0] : 'Unit'}
                    </span>
                    <p className="text-xs font-semibold text-brand-text-primary truncate">
                      {sub.assignmentTitle}
                    </p>
                  </div>

                  {/* Deliverables summary */}
                  <div className="flex items-center justify-between text-[11px] pt-1">
                    <span className="text-brand-text-secondary font-medium">Deliverables:</span>
                    {missingCount > 0 ? (
                      <span className="text-[10px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded-md flex items-center gap-1">
                        <AlertCircle className="w-3 h-3" /> {missingCount} Missing
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> Complete
                      </span>
                    )}
                  </div>

                  {/* Re-evaluation flag */}
                  {sub.hasReEvaluationRequest && (
                    <div className="p-2 bg-purple-50 rounded-xl border border-purple-200 text-[10px] text-purple-900 flex items-center gap-1.5">
                      <RotateCcw className="w-3 h-3 text-purple-600 shrink-0" />
                      <span>Re-evaluation review requested</span>
                    </div>
                  )}
                </div>

                {/* Card Footer */}
                <div className="pt-3 border-t border-brand-border/60 flex items-center justify-between">
                  <div>
                    {isEvaluated && sub.score !== null ? (
                      <span className="text-xs font-bold text-brand-blue flex items-center gap-1">
                        <Award className="w-3.5 h-3.5" />
                        {sub.score} / {sub.maxScore || 20} pts
                      </span>
                    ) : (
                      <span className="text-[11px] text-brand-text-secondary">
                        {(sub.submittedAtFormatted || 'Recently').split(',')[0]}
                      </span>
                    )}
                  </div>

                  <Button
                    variant={isEvaluated ? 'outline' : 'primary'}
                    size="sm"
                    onClick={() => handleOpenReview(sub)}
                    className="text-xs font-bold"
                  >
                    {isEvaluated ? 'Inspect' : 'Grade'}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Submission Review and Grading Modal */}
      <SubmissionReviewModal
        isOpen={isReviewModalOpen}
        onClose={() => {
          setIsReviewModalOpen(false);
          setSelectedSubmission(null);
        }}
        submission={selectedSubmission}
        onSubmissionUpdated={handleSubmissionUpdated}
      />
    </div>
  );
};

export default FacilitatorSubmissions;
