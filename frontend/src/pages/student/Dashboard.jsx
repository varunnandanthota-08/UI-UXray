import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import studentApi, { resolveAssignmentAction, isStudentDemoSession } from '../../api/studentApi';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import AssignmentDonutChart from '../../components/student/AssignmentDonutChart';
import UnitProgressTimeline from '../../components/student/UnitProgressTimeline';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { CardSkeleton } from '../../components/ui/Skeleton';
import EmptyState from '../../components/ui/EmptyState';
import { 
  ArrowRight, 
  TrendingUp,
  AlertCircle
} from 'lucide-react';

export const Dashboard = () => {
  const { student, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [courses, setCourses] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [draftsMap, setDraftsMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestIdRef = useRef(0);

  const fetchData = useCallback(async () => {
    if (!isAuthenticated) return;
    const reqId = ++requestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const [courseRes, asgRes, subRes] = await Promise.all([
        studentApi.getCourses(),
        studentApi.getStudentAssignments(),
        studentApi.getStudentSubmissions(),
      ]);
      if (reqId !== requestIdRef.current) return;
      const asgList = asgRes.data || [];
      setCourses(courseRes.data || []);
      setAssignments(asgList);
      setSubmissions(subRes.data || []);

      if (asgList.length > 0) {
        const entries = await Promise.all(
          asgList.map((a) =>
            studentApi.getDraft(a.id).then((r) => [a.id, r?.data || null]).catch(() => [a.id, null])
          )
        );
        if (reqId === requestIdRef.current) {
          setDraftsMap(Object.fromEntries(entries));
        }
      } else {
        setDraftsMap({});
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setError(err?.userFriendlyMessage || err?.message || 'Unable to load dashboard data');
      }
    } finally {
      if (reqId === requestIdRef.current) setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    fetchData();
    return () => { requestIdRef.current += 1; };
  }, [fetchData]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-20 bg-white rounded-2xl animate-pulse" />
        <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-24 bg-white rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <EmptyState
        icon={AlertCircle}
        title="Unable to load dashboard"
        description={error}
        actionLabel="Retry"
        onAction={fetchData}
      />
    );
  }

  const primaryCourse = courses[0] || {};
  const units = primaryCourse.units || [];

  const assignmentEntries = assignments.map((asg) => ({
    asg,
    action: resolveAssignmentAction({
      assignmentId: asg.id,
      submissions,
      draft: draftsMap[asg.id],
      hasDraft: asg.hasDraft,
    }),
  }));

  const primaryEntry =
    assignmentEntries.find((e) => !e.action.isEvaluated && !e.action.isSubmitted) ||
    assignmentEntries[0] ||
    null;

  const heroActionLabel = primaryEntry ? primaryEntry.action.label : 'Browse Courses';
  const heroActionLink = primaryEntry ? primaryEntry.action.link : '/student/courses';

  const evaluatedSubmissions = submissions.filter(
    (s) => s.status === 'PUBLISHED' || s.status === 'APPROVED' || s.evaluationStatus === 'FINALIZED'
  );

  const evaluatedCount = assignmentEntries.filter((e) => e.action.isEvaluated).length;
  const underReviewCount = assignmentEntries.filter(
    (e) => e.action.isSubmitted && !e.action.isEvaluated
  ).length;
  const inProgressCount = assignmentEntries.filter(
    (e) => !e.action.isSubmitted && e.action.hasDraft
  ).length;
  const notStartedCount = Math.max(
    0,
    assignments.length - evaluatedCount - underReviewCount - inProgressCount
  );

  const totalUnits = primaryCourse.totalUnits || units.length || 6;
  const completedUnits = units.filter((u) => u.status === 'COMPLETED').length;
  const curriculumPercent = totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0;

  const metrics = [
    { label: 'Total Assignments', value: assignments.length, color: 'text-brand-text-primary' },
    { label: 'Completed', value: evaluatedCount + underReviewCount, color: 'text-brand-blue' },
    { label: 'In Progress', value: inProgressCount, color: 'text-brand-warning' },
    { label: 'Not Started', value: notStartedCount, color: 'text-brand-text-secondary' },
    { label: 'Under Evaluation', value: underReviewCount, color: 'text-[#946F00]' },
    { label: 'Published Results', value: evaluatedCount, color: 'text-brand-success' }
  ];

  const chartData = [
    { label: 'Completed', count: evaluatedCount, color: '#344499' },
    { label: 'In Progress', count: inProgressCount, color: '#FFCC33' },
    { label: 'Under Evaluation', count: underReviewCount, color: '#C88700' },
    { label: 'Not Started', count: notStartedCount, color: '#D5D5CE' }
  ];

  const upcomingEntries = assignmentEntries
    .filter((e) => !e.action.isEvaluated)
    .slice(0, 5);
  const displayEntries = upcomingEntries.length > 0 ? upcomingEntries : assignmentEntries.slice(0, 5);

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Page Header matching Facilitator Dashboard structure */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Badge variant="STUDENT" size="sm">
              STUDENT
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Welcome, {student?.name?.split(' ')[0] || 'Student'}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Student Dashboard
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Track your learning progress, assignments, submissions and published evaluations.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <Link to="/student/profile">
            <Button variant="outline" size="md">
              Edit Profile
            </Button>
          </Link>
          <Link to={heroActionLink}>
            <Button variant="primary" size="md" icon={ArrowRight} iconPosition="right">
              {heroActionLabel}
            </Button>
          </Link>
        </div>
      </div>

      {/* Metric Cards (Compact grid matching Facilitator Dashboard) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3 md:gap-4">
        {metrics.map((m, idx) => (
          <div
            key={idx}
            className="min-w-0 bg-white rounded-2xl border border-brand-border p-4 shadow-soft hover:shadow-card transition-all flex flex-col justify-between"
          >
            <span className="text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider block">
              {m.label}
            </span>
            <span className={`text-2xl md:text-3xl font-black mt-2 block ${m.color}`}>
              {m.value}
            </span>
          </div>
        ))}
      </div>

      {/* Main Content Area: Row 1 (Program Progression & Assignment Status Visual) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Program Progression */}
        <div className="lg:col-span-7">
          <Card
            hover
            className={`p-6 md:p-7 space-y-4 h-full flex flex-col justify-between ${CLICKABLE_CARD_CLASSES}`}
            {...getInteractiveCardProps({
              onActivate: () => navigate(`/student/courses/${primaryCourse.id || 'course-uiux-101'}`),
              label: `Open course ${primaryCourse.title || 'UI/UX Product Design'}`,
            })}
          >
            <div>
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-bold text-brand-blue uppercase tracking-wider bg-brand-blue-light px-2.5 py-1 rounded-full">
                    Program Progression
                  </span>
                  <h3 className="text-lg font-bold text-brand-text-primary mt-1.5">
                    {primaryCourse.title || 'UI/UX Product Design'}
                  </h3>
                </div>
                <Link to={`/student/courses/${primaryCourse.id || 'course-uiux-101'}`} className="text-xs font-semibold text-brand-blue hover:underline">
                  Course Details →
                </Link>
              </div>

              <div className="space-y-2 pt-3">
                <div className="flex justify-between text-xs">
                  <span className="text-brand-text-secondary font-medium">Overall Curriculum Completion</span>
                  <span className="font-bold text-brand-text-primary">
                    {curriculumPercent}% ({completedUnits} / {totalUnits} Units Completed)
                  </span>
                </div>
                <div className="w-full bg-[#EFEFEA] h-2.5 rounded-full overflow-hidden">
                  <div
                    className="bg-brand-yellow h-full rounded-full transition-all duration-500"
                    style={{ width: `${curriculumPercent}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-brand-text-secondary font-medium">
                  <span>✓ {completedUnits} Units Completed</span>
                  <span>○ {Math.max(0, totalUnits - completedUnits)} Units Remaining</span>
                </div>
              </div>
            </div>

            {/* Visually Connected Unit Progress Timeline */}
            <div className="pt-4 border-t border-brand-border/60">
              <UnitProgressTimeline units={units} />
            </div>
          </Card>
        </div>

        {/* Right Column (5 cols): Assignment Status Visual */}
        <div className="lg:col-span-5">
          <Card className="p-6 shadow-soft space-y-3 h-full flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                Assignment Status Visual
              </h3>
              <p className="text-[11px] text-brand-text-secondary mt-0.5">
                Distribution across {assignments.length} published sprint{assignments.length === 1 ? '' : 's'}
              </p>
            </div>

            <AssignmentDonutChart data={chartData} />
          </Card>
        </div>
      </div>

      {/* Main Content Area: Row 2 (Upcoming Assignments & Recent Evaluations) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Upcoming Assignments */}
        <div className="lg:col-span-7">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                  Upcoming Assignments
                </h3>
                <p className="text-[11px] text-brand-text-secondary mt-0.5">
                  Studio sprints and scheduled delivery milestones
                </p>
              </div>
              <Link to={`/student/courses/${primaryCourse.id || 'course-uiux-101'}`} className="text-xs font-semibold text-brand-blue hover:underline">
                View All →
              </Link>
            </div>

            {displayEntries.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center space-y-1">
                <p className="text-xs font-bold text-brand-text-primary">
                  No published assignments yet
                </p>
                <p className="text-[11px] text-brand-text-secondary">
                  Published assignments from your facilitator will appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {displayEntries.map(({ asg, action }) => {
                  const primaryLabel =
                    action.isSubmitted || action.hasDraft || action.isEvaluated
                      ? action.label
                      : 'Open Assignment';
                  const primaryLink =
                    action.isSubmitted || action.hasDraft || action.isEvaluated
                      ? action.link
                      : `/student/assignments/${asg.id}`;
                  const primaryVariant = action.isSubmitted || action.hasDraft ? 'primary' : 'outline';

                  return (
                    <div
                      key={asg.id}
                      className={`p-4 rounded-2xl border border-brand-border bg-white transition-all grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_130px_auto] md:items-center gap-3 md:gap-4 shadow-2xs ${CLICKABLE_CARD_CLASSES}`}
                      {...getInteractiveCardProps({
                        onActivate: () => navigate(`/student/assignments/${asg.id}`),
                        label: `Open assignment ${asg.title}`,
                      })}
                    >
                      {/* 1. Assignment Information */}
                      <div className="min-w-0 space-y-1">
                        <h4 className="text-xs font-bold text-brand-text-primary leading-snug truncate">
                          {asg.title}
                        </h4>
                        <p className="text-[11px] text-brand-text-secondary truncate">
                          {asg.unitTitle || 'UI/UX Design'} • Due: {asg.dueDateFormatted || asg.dueDate || asg.deadline} • {asg.maxScore || asg.maxMarks || asg.totalMarks || 20} Marks
                        </p>
                      </div>

                      {/* 2. Status Column */}
                      <div className="flex items-center md:justify-start">
                        <Badge
                          variant={action.badgeVariant}
                          size="sm"
                          dot={action.badgeVariant !== 'neutral'}
                          className="whitespace-nowrap"
                        >
                          {action.badgeLabel}
                        </Badge>
                      </div>

                      {/* 3. Actions Column */}
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-start md:justify-end gap-2 md:min-w-[215px]">
                        <Link to={`/student/assignments/${asg.id}`}>
                          <Button variant="outline" size="sm" className="h-9 px-3 whitespace-nowrap">
                            Specs
                          </Button>
                        </Link>
                        <Link to={primaryLink}>
                          <Button
                            variant={primaryVariant}
                            size="sm"
                            icon={ArrowRight}
                            iconPosition="right"
                            className="h-9 px-3.5 whitespace-nowrap"
                          >
                            {primaryLabel}
                          </Button>
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right Column (5 cols): Recent Evaluations */}
        <div className="lg:col-span-5">
          <Card className="p-6 md:p-7 shadow-soft space-y-4 h-full flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-brand-text-primary uppercase tracking-wider">
                    Recent Evaluations
                  </h3>
                  <p className="text-[11px] text-brand-text-secondary mt-0.5">
                    Verified mentor scores and published feedback
                  </p>
                </div>
                <TrendingUp className="w-4 h-4 text-brand-success" />
              </div>

              {evaluatedSubmissions.length === 0 && !isStudentDemoSession() ? (
                <div className="p-6 rounded-2xl border border-dashed border-brand-border text-center space-y-1">
                  <p className="text-xs font-bold text-brand-text-primary">
                    No published evaluations yet
                  </p>
                  <p className="text-[11px] text-brand-text-secondary">
                    Finalized scores and mentor feedback will appear here once your submissions are evaluated.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {evaluatedSubmissions.slice(0, 3).map((evSub) => (
                    <div
                      key={evSub.id}
                      className={`p-3 bg-[#F9FAF9] rounded-xl border border-brand-border/80 flex items-center justify-between text-xs gap-2 hover:bg-white ${CLICKABLE_CARD_CLASSES}`}
                      {...getInteractiveCardProps({
                        onActivate: () => navigate(`/student/evaluations/${evSub.evaluationId || evSub.id}`),
                        label: `View evaluation for ${evSub.assignmentTitle}`,
                      })}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <span className="font-bold text-brand-text-primary truncate block">
                          {evSub.assignmentTitle}
                        </span>
                        <div className="flex items-center gap-2 text-[10px] text-brand-text-secondary">
                          <span>{evSub.submittedAtFormatted || 'Evaluated'}</span>
                          <span>•</span>
                          <Badge variant="PUBLISHED" size="sm">
                            PUBLISHED
                          </Badge>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {evSub.score !== null && evSub.score !== undefined && (
                          <span className="font-extrabold text-brand-blue text-sm">
                            {evSub.score} / {evSub.maxScore || 20}
                          </span>
                        )}
                        <Link
                          to={`/student/evaluations/${evSub.evaluationId || evSub.id}`}
                          className="text-brand-blue font-semibold hover:underline text-[11px]"
                        >
                          Inspect →
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <Link
              to="/student/submissions"
              className="mt-3 block text-center text-xs font-semibold text-brand-blue hover:underline py-1"
            >
              View All Evaluations & Submissions →
            </Link>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
