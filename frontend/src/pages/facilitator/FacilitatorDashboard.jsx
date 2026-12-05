import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useFacilitatorAuth } from '../../context/FacilitatorAuthContext';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { submissionApi } from '../../api/submissionApi';
import { assignmentApi } from '../../api/assignmentApi';
import { evaluationApi } from '../../api/evaluationApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { 
  getFacilitatorAssignments,
  getFacilitatorSubmissions,
  mockUpcomingMilestones,
  mockRubricCriteriaHealth 
} from '../../data/mockFacilitatorData';
import { 
  Plus, 
  Inbox, 
  ArrowRight, 
  CheckCircle2, 
  TrendingUp, 
  Calendar,
  Layers,
  AlertCircle,
  RotateCcw
} from 'lucide-react';

export const FacilitatorDashboard = () => {
  const { facilitator } = useFacilitatorAuth();
  const navigate = useNavigate();
  const isDemo = isDemoSession();
  const [activeTab, setActiveTab] = useState('ALL');
  const [allSubmissions, setAllSubmissions] = useState(() => (
    isDemo ? getFacilitatorSubmissions() : []
  ));
  const [assignments, setAssignments] = useState(() => (
    isDemo ? getFacilitatorAssignments() : []
  ));
  const [evaluations, setEvaluations] = useState([]);
  const [isLoading, setIsLoading] = useState(!isDemo);
  const [apiError, setApiError] = useState(null);
  const requestIdRef = useRef(0);

  const fetchDashboardData = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!isDemo) setIsLoading(true);
    setApiError(null);
    try {
      const [subs, asgs, evals] = await Promise.all([
        submissionApi.getSubmissions(),
        assignmentApi.getAssignments(),
        evaluationApi.getEvaluations()
      ]);
      if (reqId !== requestIdRef.current) return;
      setAllSubmissions(Array.isArray(subs) ? subs : []);
      setAssignments(Array.isArray(asgs) ? asgs : []);
      setEvaluations(Array.isArray(evals) ? evals : []);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setApiError(err.userFriendlyMessage || err.message || 'Unable to load dashboard data.');
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [isDemo]);

  useEffect(() => {
    fetchDashboardData();
    return () => {
      requestIdRef.current += 1;
    };
  }, [fetchDashboardData]);

  const recentSubmissions = allSubmissions.slice(0, 6);

  const pendingReviewsCount = allSubmissions.filter((s) => {
    const st = s.evaluationStatus || s.status;
    return st === 'PENDING_REVIEW' || st === 'IN_REVIEW';
  }).length;

  const evaluatedCount = allSubmissions.filter((s) => {
    const st = s.evaluationStatus || s.status;
    return st === 'EVALUATED' || st === 'PUBLISHED';
  }).length;

  const activeAssignmentsCount = assignments.filter(
    (a) => a.status === 'PUBLISHED' || a.status === 'ACTIVE'
  ).length;

  const scoredSubmissions = allSubmissions.filter(
    (s) => typeof s.score === 'number' && (s.maxScore || 20) > 0
  );
  const cohortAverage = scoredSubmissions.length > 0
    ? `${(
        scoredSubmissions.reduce((acc, s) => acc + (s.score / (s.maxScore || 20)) * 100, 0) /
        scoredSubmissions.length
      ).toFixed(1)}%`
    : '—';

  const uniqueStudentCount = new Set(
    allSubmissions.map((s) => s.studentId || s.studentEmail || s.studentName).filter(Boolean)
  ).size;

  const rubricCriteriaHealth = useMemo(() => {
    if (isDemo) return mockRubricCriteriaHealth;
    const stats = {};
    evaluations.forEach((ev) => {
      (ev.criteriaBreakdown || []).forEach((cr) => {
        const name = cr.title || cr.name;
        const max = Number(cr.maxScore || 5);
        const score = Number(cr.score);
        if (!name || !Number.isFinite(score) || max <= 0) return;
        if (!stats[name]) stats[name] = { name, totalPct: 0, count: 0 };
        stats[name].totalPct += (score / max) * 100;
        stats[name].count += 1;
      });
    });
    return Object.values(stats)
      .slice(0, 5)
      .map((item) => ({
        name: item.name,
        averageScore: Math.round(item.totalPct / item.count)
      }));
  }, [isDemo, evaluations]);

  const upcomingMilestones = useMemo(() => {
    if (isDemo) return mockUpcomingMilestones;
    return assignments
      .filter((a) => a.status === 'PUBLISHED' || a.status === 'ACTIVE' || a.status === 'DRAFT')
      .slice(0, 4)
      .map((a) => ({
        id: a.id,
        title: a.title,
        type: a.status === 'DRAFT' ? 'DRAFT_SPRINT' : 'SUBMISSION_CUTOFF',
        badgeVariant: a.status === 'DRAFT' ? 'neutral' : 'warning',
        course: a.unitTitle || a.courseTitle || 'Cohort 4',
        date: a.dueDateFormatted || a.dueDate || 'TBD'
      }));
  }, [isDemo, assignments]);

  const dashboardMetrics = [
    { label: 'Total Assignments', value: isLoading ? null : assignments.length, sublabel: 'Curriculum sprints', color: 'text-brand-text-primary', path: '/facilitator/assignments' },
    { label: 'Active Assignments', value: isLoading ? null : activeAssignmentsCount, sublabel: 'Open for submissions', color: 'text-brand-blue', path: '/facilitator/assignments' },
    { label: 'Pending Reviews', value: isLoading ? null : pendingReviewsCount, sublabel: 'Awaiting mentor grading', color: 'text-brand-warning', path: '/facilitator/submissions' },
    { label: 'Evaluated Submissions', value: isLoading ? null : evaluatedCount, sublabel: 'Published outcomes', color: 'text-brand-success', path: '/facilitator/evaluations' },
    { label: 'Active Students', value: isLoading ? null : (isDemo ? 28 : uniqueStudentCount), sublabel: 'Cohort 4 Studio', color: 'text-brand-text-primary', path: null },
    { label: 'Cohort Average', value: isLoading ? null : cohortAverage, sublabel: 'Overall grade trend', color: 'text-brand-blue', path: null },
  ];

  const evaluatedPercent = allSubmissions.length > 0
    ? Math.round((evaluatedCount / allSubmissions.length) * 100)
    : 0;

  const filteredSubmissions = activeTab === 'ALL'
    ? recentSubmissions
    : activeTab === 'PENDING'
    ? recentSubmissions.filter(s => s.status === 'PENDING_REVIEW' || s.status === 'IN_REVIEW' || s.evaluationStatus === 'PENDING_REVIEW' || s.evaluationStatus === 'IN_REVIEW')
    : recentSubmissions.filter(s => s.status === 'EVALUATED' || s.evaluationStatus === 'EVALUATED');

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Page Header matching Barabari Facilitator pattern */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <Badge variant="warning" size="sm">
              FACILITATOR WORKSPACE
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Studio Lead: {facilitator?.name || 'Facilitator'}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Mentor Dashboard
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Manage published assignments, review student submissions, and evaluate rubric scoring for Cohort 4.
          </p>
        </div>

        {/* Quick Action CTAs */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 shrink-0">
          <Link to="/facilitator/submissions">
            <Button variant="outline" size="md" icon={Inbox} iconPosition="left" className="h-10 whitespace-nowrap">
              {isLoading ? 'Review Queue' : `Review Queue (${pendingReviewsCount})`}
            </Button>
          </Link>
          <Link to="/facilitator/assignments">
            <Button variant="primary" size="md" icon={Plus} iconPosition="left" className="h-10 whitespace-nowrap">
              Create Assignment
            </Button>
          </Link>
        </div>
      </div>

      {apiError && (
        <div className="flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-amber-200 bg-amber-50 text-xs text-amber-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{apiError}</span>
          </div>
          <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={fetchDashboardData}>
            Retry
          </Button>
        </div>
      )}

      {/* Metric Cards Grid (6 compact cards matching LMS design) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3 md:gap-4">
        {dashboardMetrics.map((m, idx) => (
          <div
            key={idx}
            className={`min-w-0 bg-white rounded-2xl border border-brand-border p-4 shadow-soft flex flex-col justify-between ${
              m.path ? CLICKABLE_CARD_CLASSES : ''
            }`}
            {...(m.path
              ? getInteractiveCardProps({
                  onActivate: () => navigate(m.path),
                  label: `Open ${m.label}`,
                })
              : {})}
          >
            <span className="text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider block">
              {m.label}
            </span>
            <div className="mt-2">
              {m.value === null ? (
                <div className="h-8 w-12 rounded-lg bg-[#EFEFEA] animate-pulse my-0.5" />
              ) : (
                <span className={`text-2xl md:text-3xl font-black block ${m.color}`}>
                  {m.value}
                </span>
              )}
              <span className="text-[10px] text-brand-text-secondary font-medium mt-0.5 block">
                {m.sublabel}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Content Grid Row 1: Published Assignments & Rubric Analytics */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Published Assignments */}
        <div className="lg:col-span-7">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-bold text-brand-blue uppercase tracking-wider bg-brand-blue-light px-2.5 py-1 rounded-full">
                    Cohort 4 Sprints
                  </span>
                  <h3 className="text-lg font-bold text-brand-text-primary mt-1.5">
                    Published Assignments
                  </h3>
                </div>
                <Link to="/facilitator/assignments" className="text-xs font-semibold text-brand-blue hover:underline">
                  Manage All →
                </Link>
              </div>

              <div className="space-y-3.5 mt-4">
                {isLoading ? (
                  <div className="p-6 text-center text-xs text-brand-text-secondary">Loading assignments...</div>
                ) : assignments.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center space-y-2">
                    <p className="text-xs font-semibold text-brand-text-primary">No assignments created yet</p>
                    <p className="text-[11px] text-brand-text-secondary">Create your first studio assignment to start collecting submissions.</p>
                  </div>
                ) : assignments.map((asg) => {
                  const totalEnrolled = asg.totalEnrolled > 0 ? asg.totalEnrolled : 0;
                  const percentSubmitted = totalEnrolled > 0 ? Math.round((asg.submittedCount / totalEnrolled) * 100) : 0;
                  const isUpcoming = asg.status === 'UPCOMING';

                  return (
                    <div
                      key={asg.id}
                      className={`p-4 rounded-2xl border border-brand-border bg-white space-y-3 shadow-2xs ${CLICKABLE_CARD_CLASSES}`}
                      {...getInteractiveCardProps({
                        onActivate: () => navigate(`/facilitator/submissions?assignmentId=${asg.id}`),
                        label: `Open submissions for ${asg.title}`,
                      })}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-brand-text-primary">
                              {asg.title}
                            </span>
                            <Badge
                              variant={asg.status === 'ACTIVE' || asg.status === 'PUBLISHED' ? 'yellow' : 'neutral'}
                              size="sm"
                              dot={asg.status === 'ACTIVE' || asg.status === 'PUBLISHED'}
                            >
                              {asg.status}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-brand-text-secondary">
                            {asg.sprint} • Due: <strong>{asg.dueDateFormatted || asg.dueDate}</strong> • Max Marks: <strong>{asg.maxScore}</strong>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Link to="/facilitator/assignments">
                            <Button variant="outline" size="sm">
                              Specs
                            </Button>
                          </Link>
                          {!isUpcoming && (
                            <Link to={`/facilitator/submissions?assignmentId=${asg.id}`}>
                              <Button
                                variant={asg.pendingReviewCount > 0 ? 'primary' : 'outline'}
                                size="sm"
                                icon={ArrowRight}
                                iconPosition="right"
                              >
                                {asg.pendingReviewCount > 0 ? `Review (${asg.pendingReviewCount})` : 'Submissions'}
                              </Button>
                            </Link>
                          )}
                        </div>
                      </div>

                      {/* Submission Progress bar */}
                      <div className="space-y-1.5 pt-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-brand-text-secondary">
                            Submissions: <strong>{asg.submittedCount} / {totalEnrolled}</strong> received ({percentSubmitted}%)
                          </span>
                          <span className="text-brand-text-secondary font-medium">
                            {asg.evaluatedCount} Evaluated • {asg.pendingReviewCount} Pending
                          </span>
                        </div>
                        <div className="w-full bg-[#EFEFEA] h-2 rounded-full overflow-hidden flex">
                          <div
                            className="bg-brand-success h-full transition-all"
                            style={{ width: `${totalEnrolled > 0 ? (asg.evaluatedCount / totalEnrolled) * 100 : 0}%` }}
                            title={`${asg.evaluatedCount} Evaluated`}
                          />
                          <div
                            className="bg-brand-warning h-full transition-all"
                            style={{ width: `${totalEnrolled > 0 ? (asg.pendingReviewCount / totalEnrolled) * 100 : 0}%` }}
                            title={`${asg.pendingReviewCount} Pending Review`}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-brand-border/60 flex items-center justify-between text-xs text-brand-text-secondary">
              <span>Cohort 4 • UI/UX Product Design Studio</span>
              <Link to="/facilitator/rubrics" className="font-semibold text-brand-blue hover:underline">
                View Evaluation Rubrics →
              </Link>
            </div>
          </Card>
        </div>

        {/* Right Column (5 cols): Evaluation Overview & Rubric Criteria Health */}
        <div className="lg:col-span-5">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                    Evaluation & Rubric Health
                  </h3>
                  <p className="text-[11px] text-brand-text-secondary mt-0.5">
                    Cohort scoring benchmarks across evaluated rubrics
                  </p>
                </div>
                <TrendingUp className="w-4 h-4 text-brand-success" />
              </div>

              {/* Review Queue Summary Box */}
              <div className="p-3.5 bg-brand-blue-light/60 rounded-2xl border border-brand-blue/15 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-brand-blue block">Cohort Turnaround:</span>
                  <span className="text-[11px] text-brand-text-secondary">
                    {isLoading ? 'Syncing evaluation status...' : allSubmissions.length > 0 ? 'Human-verified grading cadence' : 'Awaiting cohort submissions'}
                  </span>
                </div>
                <span className="font-black text-brand-text-primary text-sm tracking-wide">
                  {isLoading ? '—' : `${evaluatedCount} / ${allSubmissions.length} Evaluated (${evaluatedPercent}%)`}
                </span>
              </div>

              {/* Rubric Criteria Benchmark Progress */}
              <div className="space-y-3 pt-1">
                <p className="text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  Criterion Performance Average
                </p>
                {isLoading ? (
                  <div className="space-y-2.5 animate-pulse">
                    <div className="h-4 bg-[#EFEFEA] rounded w-full" />
                    <div className="h-4 bg-[#EFEFEA] rounded w-5/6" />
                  </div>
                ) : rubricCriteriaHealth.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-brand-border text-center text-xs text-brand-text-secondary">
                    No finalized rubric evaluations recorded yet.
                  </div>
                ) : rubricCriteriaHealth.map((item, idx) => (
                  <div key={idx} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-brand-text-primary truncate max-w-[200px]">
                        {item.name}
                      </span>
                      <span className="font-bold text-brand-blue">{item.averageScore}%</span>
                    </div>
                    <div className="w-full bg-[#EFEFEA] h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-brand-blue h-full rounded-full transition-all"
                        style={{ width: `${item.averageScore}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Academic Rigor Statement */}
            <div className="p-3 bg-[#FBFBFA] rounded-xl border border-brand-border/70 text-[11px] text-brand-text-secondary space-y-1">
              <p className="font-semibold text-brand-text-primary flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-brand-success" />
                <span>Mentor Evaluation Standard</span>
              </p>
              <p className="leading-snug">
                Mentors retain sole authority to adjust marks and give qualitative critique. Rubric scores are never finalized autonomously by AI.
              </p>
            </div>
          </Card>
        </div>
      </div>

      {/* Content Grid Row 2: Recent Submissions Review Queue & Upcoming Deadlines */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Recent Submissions (Review Queue) */}
        <div className="lg:col-span-7">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                    Recent Submissions (Review Queue)
                  </h3>
                  <p className="text-[11px] text-brand-text-secondary mt-0.5">
                    Student deliverables requiring mentor assessment & rubric scoring
                  </p>
                </div>

                {/* Filter Tabs */}
                <div className="flex items-center gap-1 bg-[#F4F4F0] p-1 rounded-xl text-xs font-semibold">
                  <button
                    onClick={() => setActiveTab('ALL')}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      activeTab === 'ALL' ? 'bg-white text-brand-text-primary shadow-xs' : 'text-brand-text-secondary hover:text-brand-text-primary'
                    }`}
                  >
                    All
                  </button>
                  <button
                    onClick={() => setActiveTab('PENDING')}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      activeTab === 'PENDING' ? 'bg-white text-brand-text-primary shadow-xs' : 'text-brand-text-secondary hover:text-brand-text-primary'
                    }`}
                  >
                    Pending
                  </button>
                  <button
                    onClick={() => setActiveTab('EVALUATED')}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      activeTab === 'EVALUATED' ? 'bg-white text-brand-text-primary shadow-xs' : 'text-brand-text-secondary hover:text-brand-text-primary'
                    }`}
                  >
                    Evaluated
                  </button>
                </div>
              </div>

              {/* Submissions List */}
              <div className="space-y-2.5">
                {isLoading ? (
                  <div className="p-6 text-center text-xs text-brand-text-secondary">Loading submissions...</div>
                ) : filteredSubmissions.length === 0 ? (
                  <div className="p-6 rounded-xl border border-dashed border-brand-border text-center text-xs text-brand-text-secondary">
                    No submissions in this queue view yet.
                  </div>
                ) : filteredSubmissions.map((sub) => {
                  const rawSubStatus = sub.evaluationStatus || sub.status || 'PENDING_REVIEW';
                  const isPending = rawSubStatus === 'PENDING_REVIEW';
                  const isInReview = rawSubStatus === 'IN_REVIEW';

                  return (
                    <div
                      key={sub.id}
                      className={`p-3.5 bg-white rounded-xl border border-brand-border/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs ${CLICKABLE_CARD_CLASSES}`}
                      {...getInteractiveCardProps({
                        onActivate: () => navigate(`/facilitator/submissions?assignmentId=${sub.assignmentId || 'ALL'}`),
                        label: `Review submission by ${sub.studentName}`,
                      })}
                    >
                      <div className="flex items-center gap-3">
                        {sub.studentAvatar && /^(https?:\/\/|data:|\/)/.test(sub.studentAvatar) ? (
                          <img
                            src={sub.studentAvatar}
                            alt={sub.studentName}
                            className="w-10 h-10 rounded-full object-cover ring-2 ring-brand-border shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-brand-blue-light text-brand-blue font-bold text-xs flex items-center justify-center ring-2 ring-brand-border shrink-0">
                            {sub.studentAvatar || (sub.studentName ? sub.studentName.slice(0, 2).toUpperCase() : 'ST')}
                          </div>
                        )}
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-xs text-brand-text-primary">
                              {sub.studentName}
                            </span>
                            {sub.studentId && (
                              <span className="text-[10px] font-semibold text-brand-text-secondary">
                                {String(sub.studentId).slice(0, 12)}
                              </span>
                            )}
                            <Badge
                              variant={isPending ? 'warning' : isInReview ? 'yellow' : 'success'}
                              size="sm"
                              dot={isPending || isInReview}
                            >
                              {rawSubStatus.replace('_', ' ')}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-brand-text-secondary">
                            {sub.assignmentTitle} • <span className="font-medium">{sub.relativeTime || sub.submittedAtFormatted || 'Recently'}</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {sub.score !== undefined && sub.score !== null ? (
                          <div className="text-right mr-1">
                            <span className="font-extrabold text-brand-blue text-sm">
                              {sub.score} / {sub.maxScore || 20}
                            </span>
                            <span className="text-[10px] text-brand-text-secondary block">Published</span>
                          </div>
                        ) : null}

                        <Link to={`/facilitator/submissions?assignmentId=${sub.assignmentId || 'ALL'}`}>
                          <Button
                            variant={isPending ? 'primary' : 'outline'}
                            size="sm"
                            icon={ArrowRight}
                            iconPosition="right"
                          >
                            {isPending ? 'Assess' : isInReview ? 'Resume' : 'Inspect'}
                          </Button>
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <Link
              to="/facilitator/submissions"
              className="mt-3 block text-center text-xs font-semibold text-brand-blue hover:underline py-1"
            >
              Open Complete Review Queue ({allSubmissions.length} Submissions) →
            </Link>
          </Card>
        </div>

        {/* Right Column (5 cols): Upcoming Deadlines & Studio Schedule */}
        <div className="lg:col-span-5">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                    Studio Milestones & Deadlines
                  </h3>
                  <p className="text-[11px] text-brand-text-secondary mt-0.5">
                    Critical cutoff dates & mentor critique schedule
                  </p>
                </div>
                <Calendar className="w-4 h-4 text-brand-blue" />
              </div>

              <div className="space-y-3">
                {isLoading ? (
                  <div className="space-y-2.5 animate-pulse">
                    <div className="h-14 bg-[#EFEFEA] rounded-2xl w-full" />
                    <div className="h-14 bg-[#EFEFEA] rounded-2xl w-full" />
                  </div>
                ) : upcomingMilestones.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center text-xs text-brand-text-secondary">
                    No upcoming assignment deadlines yet.
                  </div>
                ) : upcomingMilestones.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3.5 rounded-2xl border border-brand-border bg-[#F9FAF9] flex items-center justify-between gap-3 text-xs hover:bg-white ${CLICKABLE_CARD_CLASSES}`}
                    {...getInteractiveCardProps({
                      onActivate: () => navigate('/facilitator/assignments'),
                      label: `Open assignment ${m.title}`,
                    })}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-brand-text-primary truncate max-w-[200px]">
                          {m.title}
                        </span>
                        <Badge variant={m.badgeVariant} size="sm">
                          {m.type.replace(/_/g, ' ')}
                        </Badge>
                      </div>
                      <span className="text-[11px] text-brand-text-secondary block">
                        {m.course} • <strong className="text-brand-text-primary">{m.date}</strong>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Action Bar */}
            <div className="pt-4 border-t border-brand-border flex items-center justify-between">
              <Link to="/facilitator/assignments">
                <Button variant="outline" size="sm" icon={Plus} iconPosition="left">
                  New Assignment
                </Button>
              </Link>
              <Link to="/facilitator/batch-evaluation">
                <Button variant="outline" size="sm" icon={Layers} iconPosition="left">
                  Batch Assistant
                </Button>
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default FacilitatorDashboard;
