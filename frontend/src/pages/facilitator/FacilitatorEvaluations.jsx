import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import Card from '../../components/ui/Card';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import FilterToolbar from '../../components/ui/FilterToolbar';
import KpiCard from '../../components/ui/KpiCard';
import EvaluationDetailModal from '../../components/facilitator/EvaluationDetailModal';
import StudentAvatar from '../../components/ui/StudentAvatar';
import { evaluationApi } from '../../api/evaluationApi';
import { assignmentApi } from '../../api/assignmentApi';
import { rubricApi } from '../../api/rubricApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { computeEvaluationAverageSummary, resolveEvaluationMaxScore } from '../../utils/analyticsHelpers';
import { CANONICAL_COURSES } from '../../data/curriculum';
import { 
  getFacilitatorEvaluations, 
  getFacilitatorAssignments,
  getFacilitatorRubrics
} from '../../data/mockFacilitatorData';
import { 
  Calendar, 
  Award, 
  Layers, 
  RotateCcw, 
  Eye, 
  History, 
  ShieldCheck,
  AlertCircle,
  Sparkles
} from 'lucide-react';

export const FacilitatorEvaluations = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const assignmentIdParam = searchParams.get('assignmentId') || 'ALL';
  const statusParam = searchParams.get('status') || 'ALL';

  // State
  const isDemo = isDemoSession();
  const [evaluations, setEvaluations] = useState(() => (isDemo ? getFacilitatorEvaluations() : []));
  const [assignments, setAssignments] = useState(() => (isDemo ? getFacilitatorAssignments() : []));
  const [rubrics, setRubrics] = useState(() => (isDemo ? getFacilitatorRubrics() : []));
  const [isLoading, setIsLoading] = useState(!isDemo);
  const [apiError, setApiError] = useState(null);
  const currentCourse = CANONICAL_COURSES[0];
  const requestIdRef = useRef(0);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAssignment, setSelectedAssignment] = useState(assignmentIdParam);
  const [selectedStatus, setSelectedStatus] = useState(statusParam);
  const [viewMode, setViewMode] = useState('TABLE');

  // Inspection Modal
  const [viewingEvaluation, setViewingEvaluation] = useState(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [aiRunningId, setAiRunningId] = useState(null);
  const [aiRequestError, setAiRequestError] = useState(null);

  const handleRunAiReevaluation = async (reqItem) => {
    const requestId = reqItem?.reEvaluation?.id || reqItem?.submissionId || reqItem?.id;
    if (!requestId || aiRunningId) return;
    setAiRunningId(requestId);
    setAiRequestError(null);
    try {
      await evaluationApi.runAiReevaluation(requestId);
      await fetchData();
    } catch (err) {
      setAiRequestError(err?.userFriendlyMessage || err?.message || 'AI re-evaluation failed.');
    } finally {
      setAiRunningId(null);
    }
  };

  // Sync data via API adapter
  const fetchData = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!isDemoSession()) setIsLoading(true);
    setApiError(null);
    try {
      const [evalsData, asgsData, rubsData] = await Promise.all([
        evaluationApi.getEvaluations(),
        assignmentApi.getAssignments(),
        rubricApi.getRubrics()
      ]);
      if (reqId === requestIdRef.current) {
        setEvaluations(Array.isArray(evalsData) ? evalsData : []);
        setAssignments(Array.isArray(asgsData) ? asgsData : []);
        setRubrics(Array.isArray(rubsData) ? rubsData : []);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setApiError(err.userFriendlyMessage || err.message || 'Failed to sync evaluations with server');
      }
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    return () => { requestIdRef.current += 1; };
  }, [fetchData]);

  // Sync with URL query params
  useEffect(() => {
    if (assignmentIdParam) setSelectedAssignment(assignmentIdParam);
    if (statusParam) setSelectedStatus(statusParam);
  }, [assignmentIdParam, statusParam]);

  // Filtered evaluations
  const filteredEvaluations = useMemo(() => {
    return evaluations.filter((ev) => {
      const query = searchQuery.toLowerCase().trim();
      const matchesSearch = !query || 
        ev.studentName?.toLowerCase().includes(query) ||
        ev.studentEmail?.toLowerCase().includes(query) ||
        ev.assignmentTitle?.toLowerCase().includes(query) ||
        ev.unitTitle?.toLowerCase().includes(query);

      const matchesAssignment = selectedAssignment === 'ALL' || ev.assignmentId === selectedAssignment;
      const matchesStatus = selectedStatus === 'ALL' || ev.status === selectedStatus;

      return matchesSearch && matchesAssignment && matchesStatus;
    });
  }, [evaluations, searchQuery, selectedAssignment, selectedStatus]);

  // Counts & metrics
  const totalCount = evaluations.length;
  const finalizedCount = evaluations.filter(e => e.status === 'FINALIZED').length;
  const reEvalRequestedCount = evaluations.filter(e => e.status === 'RE_EVALUATION_REQUESTED' || e.reEvaluation?.status === 'REQUESTED').length;
  const reEvaluatedCount = evaluations.filter(e => e.status === 'RE_EVALUATED').length;

  const averageScoreSummary = useMemo(() => {
    return computeEvaluationAverageSummary(evaluations);
  }, [evaluations]);

  // Active re-evaluation requests list
  const activeReEvalRequests = useMemo(() => {
    return evaluations.filter(e => e.reEvaluation?.isRequested && e.reEvaluation.status !== 'COMPLETED');
  }, [evaluations]);

  // Handlers
  const handleOpenDetail = (ev) => {
    setViewingEvaluation(ev);
    setIsDetailModalOpen(true);
  };

  const handleAssignmentFilterChange = (val) => {
    setSelectedAssignment(val);
    if (val === 'ALL') {
      searchParams.delete('assignmentId');
    } else {
      searchParams.set('assignmentId', val);
    }
    setSearchParams(searchParams);
  };

  const handleStatusFilterChange = (val) => {
    setSelectedStatus(val);
    if (val === 'ALL') {
      searchParams.delete('status');
    } else {
      searchParams.set('status', val);
    }
    setSearchParams(searchParams);
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setSelectedAssignment('ALL');
    setSelectedStatus('ALL');
    searchParams.delete('assignmentId');
    searchParams.delete('status');
    setSearchParams(searchParams);
  };

  const hasActiveFilters = searchQuery !== '' || selectedAssignment !== 'ALL' || selectedStatus !== 'ALL';

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Top Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Badge variant="blue" size="sm">
              FEEDBACK AUDIT & RECORDS
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Cohort Grades • {currentCourse?.title}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Completed Evaluations & Audit
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Audit finalized rubric grades, qualitative mentor feedback, and version history. Facilitators retain exclusive assessment authority.
          </p>
        </div>

        {/* Link to submissions queue */}
        <Link to="/facilitator/submissions">
          <Button variant="outline" size="md">
            View Active Grading Queue
          </Button>
        </Link>
      </div>

      {/* API Notice / Error Banner if any */}
      {apiError && (
        <div className="flex items-center justify-between gap-3 p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{apiError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={fetchData}>
              Retry
            </Button>
            <button onClick={() => setApiError(null)} className="text-amber-700 hover:text-amber-900 font-bold text-sm px-1.5">×</button>
          </div>
        </div>
      )}

      {/* Human Evaluator Authority Banner */}
      <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200/80 flex items-start gap-3.5">
        <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs">
          <h4 className="font-bold text-emerald-950">
            Immutable Finalized Assessment Records
          </h4>
          <p className="text-emerald-900 leading-relaxed">
            Finalized evaluations are preserved as official cohort records. Grades cannot be arbitrarily edited from the audit view; all revisions require a formal re-evaluation cycle preserving version history.
          </p>
        </div>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiCard
          label="Evaluated Submissions"
          value={totalCount}
          sublabel={`${finalizedCount} finalized records`}
          isLoading={isLoading}
        />
        <KpiCard
          label="Average Score"
          value={averageScoreSummary.averagePercent !== null ? `${averageScoreSummary.averagePercent}%` : 'Unavailable'}
          sublabel={
            averageScoreSummary.validCount > 0
              ? `Across ${averageScoreSummary.validCount} scored`
              : 'No valid scores'
          }
          valueClassName="text-brand-blue"
          isLoading={isLoading}
        />
        <KpiCard
          label="Re-Evaluation Requests"
          value={reEvalRequestedCount}
          sublabel={selectedStatus === 'RE_EVALUATION_REQUESTED' ? 'Showing active' : 'Click to filter'}
          valueClassName={reEvalRequestedCount > 0 ? 'text-purple-600' : 'text-brand-text-secondary'}
          isLoading={isLoading}
          onClick={() =>
            handleStatusFilterChange(
              selectedStatus === 'RE_EVALUATION_REQUESTED' ? 'ALL' : 'RE_EVALUATION_REQUESTED'
            )
          }
          ariaLabel={`Filter by Re-Evaluation Requests (${reEvalRequestedCount})`}
          className={selectedStatus === 'RE_EVALUATION_REQUESTED' ? 'border-purple-500 ring-2 ring-purple-200' : ''}
        />
        <KpiCard
          label="Re-Evaluated (Resolved)"
          value={reEvaluatedCount}
          valueClassName="text-emerald-600"
          isLoading={isLoading}
        />
      </div>

      {/* Active Re-evaluations Section */}
      {(activeReEvalRequests.length > 0 || selectedStatus === 'RE_EVALUATION_REQUESTED') && (
        <Card className="p-5 border-purple-200 bg-purple-50/40 shadow-soft space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-purple-600" />
              <h3 className="text-sm font-bold text-purple-950">
                Active Re-Evaluation Requests ({activeReEvalRequests.length})
              </h3>
            </div>
            <span className="text-[11px] text-purple-800 font-semibold">
              {activeReEvalRequests.length > 0 ? 'Action Required' : 'All Clear'}
            </span>
          </div>

          {aiRequestError && (
            <div className="mb-3 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between">
              <span>{aiRequestError}</span>
              <button type="button" onClick={() => setAiRequestError(null)} className="text-red-500 hover:text-red-700 font-bold px-1">×</button>
            </div>
          )}
          {activeReEvalRequests.length === 0 ? (
            <p className="text-xs text-purple-900/80 py-2">
              No active re-evaluation requests at this time.
            </p>
          ) : (
          <div className="space-y-3">
            {activeReEvalRequests.map((req) => (
              <div 
                key={req.id}
                className={`p-4 bg-white rounded-2xl border border-purple-200 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => navigate(`/facilitator/evaluations/re-evaluation/${req.submissionId || req.id}`),
                  label: `Open re-evaluation request for ${req.studentName}`,
                })}
              >
                <div className="space-y-1 max-w-2xl min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <StudentAvatar
                      name={req.studentName}
                      src={req.studentAvatar}
                      sizeClass="w-6 h-6"
                      textClass="text-[10px]"
                    />
                    <strong className="text-xs text-brand-text-primary">
                      {req.studentName}
                    </strong>
                    <span className="text-[11px] text-brand-text-secondary">
                      • {req.assignmentTitle}
                    </span>
                    <Badge variant="warning" size="sm" className="text-[9px] font-bold">
                      Original: {req.score} / {req.maxScore || 20} pts
                    </Badge>
                    {req.reEvaluation?.aiStatus === 'completed' && req.reEvaluation?.aiAdvisory && (
                      <Badge variant="info" size="sm" className="text-[9px] font-bold bg-indigo-50 text-indigo-700 border-indigo-200">
                        AI Advisory: {req.reEvaluation.aiAdvisory.suggestedTotalMarks} / {req.reEvaluation.aiAdvisory.totalMaxMarks || req.maxScore || 20} pts ({req.reEvaluation.aiAdvisory.appealAssessment})
                      </Badge>
                    )}
                    {req.reEvaluation?.aiStatus === 'failed' && (
                      <Badge variant="danger" size="sm" className="text-[9px] font-bold">
                        AI Advisory Failed
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-purple-950 italic pl-8 leading-relaxed">
                    "{req.reEvaluation?.reason}"
                  </p>
                  <span className="text-[10px] text-brand-text-secondary pl-8 block">
                    Requested: {req.reEvaluation?.requestedAt}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-end md:self-auto shrink-0">
                  {!isDemo && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={aiRunningId === (req.reEvaluation?.id || req.submissionId || req.id)}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRunAiReevaluation(req);
                      }}
                      className="text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                      leftIcon={<Sparkles size={13} />}
                    >
                      {aiRunningId === (req.reEvaluation?.id || req.submissionId || req.id)
                        ? 'Running AI...'
                        : req.reEvaluation?.aiStatus === 'completed'
                        ? 'Regenerate AI Advisory'
                        : 'Run AI Re-Evaluation'}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenDetail(req);
                    }}
                    className="text-xs"
                  >
                    View Original
                  </Button>
                  <Link
                    to={`/facilitator/evaluations/re-evaluation/${req.submissionId || req.id}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      variant="primary"
                      size="sm"
                      className="text-xs font-bold shadow-sm"
                    >
                      Review Request
                    </Button>
                  </Link>
                </div>
              </div>
            ))}
          </div>
          )}
        </Card>
      )}

      {/* Filter and Search Toolbar */}
      <FilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search student, email..."
        searchAriaLabel="Search evaluations"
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
          { value: 'FINALIZED', label: 'Finalized', count: finalizedCount },
          { value: 'RE_EVALUATION_REQUESTED', label: 'Re-Eval Active', count: reEvalRequestedCount },
          { value: 'RE_EVALUATED', label: 'Re-Evaluated', count: reEvaluatedCount },
        ]}
        activeTab={selectedStatus}
        onTabChange={handleStatusFilterChange}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={handleClearFilters}
        resultCount={filteredEvaluations.length}
        totalCount={totalCount}
        resultLabel="records"
        activeFilterSummary={
          selectedAssignment !== 'ALL' ? (
            <>
              <Layers className="w-3 h-3 shrink-0" />
              <span className="truncate">
                {assignments.find((a) => a.id === selectedAssignment)?.title || selectedAssignment}
              </span>
            </>
          ) : null
        }
      />

      {/* Main Evaluations Content */}
      {isLoading ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-brand-blue border-t-transparent animate-spin" />
            <p className="text-xs font-semibold text-brand-text-secondary">Loading evaluations...</p>
          </div>
        </Card>
      ) : apiError && evaluations.length === 0 ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="max-w-sm mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-brand-text-primary">
              Unable to load evaluations
            </h3>
            <p className="text-xs text-brand-text-secondary leading-relaxed">
              {apiError}
            </p>
            <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={fetchData}>
              Retry
            </Button>
          </div>
        </Card>
      ) : filteredEvaluations.length === 0 ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="max-w-sm mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-brand-blue-light text-brand-blue flex items-center justify-center mx-auto">
              <Award className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-brand-text-primary">
              No evaluation records found
            </h3>
            <p className="text-xs text-brand-text-secondary leading-relaxed">
              {hasActiveFilters
                ? 'Try resetting the filters or clearing the search bar to view all cohort evaluations.'
                : 'No submissions have been finalized for evaluation yet.'}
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
        <Card className="!p-0 shadow-soft overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-brand-border bg-[#FCFCFA] text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  <th className="py-3.5 px-5">Student</th>
                  <th className="py-3.5 px-4">Assignment & Unit</th>
                  <th className="py-3.5 px-4">Evaluated Date</th>
                  <th className="py-3.5 px-4">Final Score</th>
                  <th className="py-3.5 px-4">Audit Status</th>
                  <th className="py-3.5 px-4">Reviewer</th>
                  <th className="py-3.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-border/60">
                {filteredEvaluations.map((ev) => {
                  const isReEval = ev.status === 'RE_EVALUATION_REQUESTED' || ev.reEvaluation?.status === 'REQUESTED';
                  const isReEvaluated = ev.status === 'RE_EVALUATED';
                  const versionsCount = ev.versions?.length || 1;

                  return (
                    <tr 
                      key={ev.id}
                      className="hover:bg-[#FCFCFA] transition-colors group"
                    >
                      {/* Student Profile */}
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-3">
                          <StudentAvatar
                            name={ev.studentName}
                            src={ev.studentAvatar}
                            sizeClass="w-8 h-8"
                            textClass="text-[11px]"
                          />
                          <div>
                            <h4 
                              onClick={() => handleOpenDetail(ev)}
                              className="text-xs font-bold text-brand-text-primary group-hover:text-brand-blue cursor-pointer transition-colors"
                            >
                              {ev.studentName}
                            </h4>
                            <span className="text-[11px] text-brand-text-secondary block">
                              {ev.studentEmail}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Assignment & Unit */}
                      <td className="py-4 px-4 max-w-xs">
                        <div className="space-y-0.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2 py-0.5 rounded-full inline-block">
                            {ev.unitTitle ? ev.unitTitle.split(':')[0] : 'Unit'}
                          </span>
                          <h5 className="text-xs font-semibold text-brand-text-primary truncate block mt-1">
                            {ev.assignmentTitle}
                          </h5>
                        </div>
                      </td>

                      {/* Evaluated Date */}
                      <td className="py-4 px-4 whitespace-nowrap text-brand-text-secondary">
                        <div className="flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-amber-500" />
                          <span className="font-medium text-brand-text-primary">
                            {ev.evaluationDate}
                          </span>
                        </div>
                      </td>

                      {/* Score & Percentage */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        {(() => {
                          const resolvedMax = resolveEvaluationMaxScore(ev);
                          const hasValidScore = ev.score !== null && ev.score !== undefined && Number.isFinite(Number(ev.score));
                          const pct =
                            ev.percentage ??
                            (hasValidScore && resolvedMax ? Math.round((Number(ev.score) / resolvedMax) * 100) : null);
                          return (
                            <div className="flex items-center gap-1.5">
                              <Award className="w-4 h-4 text-brand-blue" />
                              <span className="font-bold text-brand-text-primary text-xs">
                                {hasValidScore
                                  ? resolvedMax
                                    ? `${ev.score} / ${resolvedMax}`
                                    : `${ev.score} pts`
                                  : 'Unavailable'}
                              </span>
                              {pct !== null && (
                                <span className="text-[11px] text-brand-text-secondary font-medium">
                                  ({pct}%)
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>

                      {/* Audit Status & Versions */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="space-y-1">
                          <Badge
                            variant={
                              isReEvaluated ? 'blue' :
                              isReEval ? 'warning' : 'success'
                            }
                            size="sm"
                          >
                            {ev.status.replace(/_/g, ' ')}
                          </Badge>

                          {versionsCount > 1 && (
                            <span className="text-[10px] font-bold text-brand-blue bg-blue-50 px-1.5 py-0.5 rounded block flex items-center gap-1">
                              <History className="w-2.5 h-2.5" /> v{versionsCount} (Resolved)
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Reviewer */}
                      <td className="py-4 px-4 whitespace-nowrap text-brand-text-secondary text-xs">
                        {ev.reviewer || 'Facilitator'}
                      </td>

                      {/* Actions */}
                      <td className="py-4 px-5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={Eye}
                            onClick={() => handleOpenDetail(ev)}
                            title="Audit Evaluation"
                            aria-label="Audit Evaluation"
                          />

                          {isReEval ? (
                            <Link to={`/facilitator/evaluations/re-evaluation/${ev.submissionId || ev.id}`}>
                              <Button
                                variant="primary"
                                size="sm"
                                className="font-bold text-xs"
                              >
                                Handle Re-Eval
                              </Button>
                            </Link>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenDetail(ev)}
                              className="text-xs"
                            >
                              Inspect
                            </Button>
                          )}
                        </div>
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
          {filteredEvaluations.map((ev) => {
            const isReEval = ev.status === 'RE_EVALUATION_REQUESTED' || ev.reEvaluation?.status === 'REQUESTED';
            const isReEvaluated = ev.status === 'RE_EVALUATED';
            const versionsCount = ev.versions?.length || 1;

            return (
              <Card 
                key={ev.id}
                hover
                className={`p-5 shadow-soft flex flex-col justify-between space-y-4 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => handleOpenDetail(ev),
                  label: `Inspect evaluation for ${ev.studentName}`,
                  role: 'button',
                })}
              >
                <div className="space-y-3">
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <StudentAvatar
                        name={ev.studentName}
                        src={ev.studentAvatar}
                        sizeClass="w-9 h-9"
                        textClass="text-xs"
                      />
                      <div>
                        <h4 
                          onClick={() => handleOpenDetail(ev)}
                          className="text-xs font-bold text-brand-text-primary hover:text-brand-blue cursor-pointer transition-colors"
                        >
                          {ev.studentName}
                        </h4>
                        <span className="text-[10px] text-brand-text-secondary block">
                          {ev.studentCohort}
                        </span>
                      </div>
                    </div>

                    <Badge
                      variant={
                        isReEvaluated ? 'blue' :
                        isReEval ? 'warning' : 'success'
                      }
                      size="sm"
                    >
                      {ev.status.replace(/_/g, ' ')}
                    </Badge>
                  </div>

                  {/* Assignment Pill */}
                  <div className="p-2.5 bg-[#FBFBFA] rounded-xl border border-brand-border space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue block">
                      {ev.unitTitle ? ev.unitTitle.split(':')[0] : 'Unit'}
                    </span>
                    <p className="text-xs font-semibold text-brand-text-primary truncate">
                      {ev.assignmentTitle}
                    </p>
                  </div>

                  {/* Score & Versions */}
                  <div className="p-3 bg-white rounded-xl border border-brand-border flex items-center justify-between">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                        Final Score
                      </span>
                      {(() => {
                        const resolvedMax = resolveEvaluationMaxScore(ev);
                        const hasValidScore = ev.score !== null && ev.score !== undefined && Number.isFinite(Number(ev.score));
                        const pct =
                          ev.percentage ??
                          (hasValidScore && resolvedMax ? Math.round((Number(ev.score) / resolvedMax) * 100) : null);
                        return (
                          <span className="text-base font-black text-brand-blue flex items-center gap-1.5 mt-0.5">
                            <Award className="w-4 h-4" />
                            {hasValidScore
                              ? resolvedMax
                                ? `${ev.score} / ${resolvedMax} pts${pct !== null ? ` (${pct}%)` : ''}`
                                : `${ev.score} pts (Max unavailable)`
                              : 'Unavailable'}
                          </span>
                        );
                      })()}
                    </div>

                    {versionsCount > 1 && (
                      <span className="text-[10px] font-bold text-brand-blue bg-blue-50 px-2 py-1 rounded-lg border border-blue-200 flex items-center gap-1">
                        <History className="w-3 h-3" /> v{versionsCount}
                      </span>
                    )}
                  </div>
                </div>

                {/* Card Footer */}
                <div className="pt-3 border-t border-brand-border/60 flex items-center justify-between text-[11px]">
                  <span className="text-brand-text-secondary">
                    {ev.evaluationDate}
                  </span>

                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenDetail(ev)}
                      className="text-xs"
                    >
                      Inspect
                    </Button>

                    {isReEval && (
                      <Link to={`/facilitator/evaluations/re-evaluation/${ev.submissionId || ev.id}`}>
                        <Button
                          variant="primary"
                          size="sm"
                          className="font-bold text-xs"
                        >
                          Re-Eval
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Evaluation Detail Audit Modal */}
      <EvaluationDetailModal
        isOpen={isDetailModalOpen}
        onClose={() => {
          setIsDetailModalOpen(false);
          setViewingEvaluation(null);
        }}
        evaluation={viewingEvaluation}
        rubrics={rubrics}
      />
    </div>
  );
};

export default FacilitatorEvaluations;
