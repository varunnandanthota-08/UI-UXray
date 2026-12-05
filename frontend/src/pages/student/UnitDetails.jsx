import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import studentApi, { resolveAssignmentAction } from '../../api/studentApi';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import { ArrowLeft, Calendar, Clock, ArrowRight, Award, CheckCircle2, BookOpen, AlertCircle } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { CardSkeleton } from '../../components/ui/Skeleton';
import EmptyState from '../../components/ui/EmptyState';

export const UnitDetails = () => {
  const { unitId } = useParams();
  const navigate = useNavigate();
  const [unit, setUnit] = useState(null);
  const [submissions, setSubmissions] = useState([]);
  const [draftsMap, setDraftsMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestIdRef = useRef(0);

  const fetchUnitAndSubmissions = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const [unitRes, subRes] = await Promise.all([
        studentApi.getUnit(unitId),
        studentApi.getStudentSubmissions()
      ]);
      if (reqId !== requestIdRef.current) return;
      const unitData = unitRes.data;
      setUnit(unitData);
      setSubmissions(subRes.data || []);

      const unitAsgs = Array.isArray(unitData?.assignments)
        ? unitData.assignments
        : (unitData?.associatedAssignment ? [unitData.associatedAssignment] : []);

      if (unitAsgs.length > 0) {
        const entries = await Promise.all(
          unitAsgs.map((a) =>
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
        setError(err?.userFriendlyMessage || err?.message || 'Unable to load unit overview');
      }
    } finally {
      if (reqId === requestIdRef.current) setLoading(false);
    }
  }, [unitId]);

  useEffect(() => {
    fetchUnitAndSubmissions();
    return () => { requestIdRef.current += 1; };
  }, [fetchUnitAndSubmissions]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-20 bg-white rounded-2xl animate-pulse" />
        <CardSkeleton />
      </div>
    );
  }

  if (error || !unit) {
    return (
      <div className="space-y-6">
        <div>
          <Link
            to="/student/courses"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-text-secondary hover:text-brand-text-primary transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Courses</span>
          </Link>
        </div>
        <EmptyState
          icon={AlertCircle}
          title="Unable to load unit"
          description={error || 'Unit overview could not be found.'}
          actionLabel="Retry"
          onAction={fetchUnitAndSubmissions}
        />
      </div>
    );
  }

  const unitAssignments = Array.isArray(unit.assignments)
    ? unit.assignments
    : (unit.associatedAssignment ? [unit.associatedAssignment] : []);

  const assignmentEntries = unitAssignments.map((asg) => ({
    asg,
    action: resolveAssignmentAction({
      assignmentId: asg.id,
      submissions,
      draft: draftsMap[asg.id],
      hasDraft: asg.hasDraft,
    }),
  }));

  const isCompleted =
    (assignmentEntries.length > 0 && assignmentEntries.every((e) => e.action.isEvaluated)) ||
    unit.status === 'COMPLETED';
  const isCurrent =
    !isCompleted &&
    (unit.status === 'CURRENT' ||
      unit.status === 'IN_PROGRESS' ||
      assignmentEntries.some((e) => e.action.isSubmitted || e.action.hasDraft || e.asg));

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      {/* Back link */}
      <div>
        <Link
          to={`/student/courses/${unit.courseId || 'course-uiux-101'}`}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-text-secondary hover:text-brand-text-primary transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Course</span>
        </Link>
      </div>

      {/* Unit Header Card */}
      <div className="bg-white rounded-3xl border border-brand-border p-6 md:p-8 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-brand-blue uppercase tracking-wider bg-brand-blue-light px-2.5 py-1 rounded-full">
              Unit 0{unit.unitNumber}
            </span>
            <span className="text-xs font-semibold text-brand-text-secondary">
              Phase: {unit.phase || unit.coursePhase || 'UI Fundamentals'}
            </span>
          </div>

          <Badge
            variant={isCompleted ? 'success' : isCurrent ? 'yellow' : 'neutral'}
            size="md"
            dot
          >
            {isCompleted ? 'Completed' : isCurrent ? 'Current' : 'Not Started'}
          </Badge>
        </div>

        <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
          {unit.title}
        </h1>

        <p className="text-xs md:text-sm text-brand-text-secondary leading-relaxed max-w-3xl">
          {unit.description}
        </p>

        {/* Learning Objectives Box */}
        <div className="p-4 bg-[#F8F9F8] rounded-2xl border border-brand-border/70 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-brand-blue uppercase tracking-wider">
            <BookOpen className="w-4 h-4" />
            <span>Learning Objective • What you will learn</span>
          </div>
          <p className="text-xs text-brand-text-primary leading-relaxed">
            {unit.objective || 'Master fundamental principles of user experience design, spatial rhythm, and interactive prototyping.'}
          </p>
        </div>
      </div>

      {/* Associated Assignments List (supports multiple assignments per unit) */}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-brand-blue" />
            <h2 className="text-base font-bold text-brand-text-primary">
              Associated Studio Assignments ({assignmentEntries.length})
            </h2>
          </div>
        </div>

        {assignmentEntries.length === 0 ? (
          <div className="bg-white rounded-3xl border border-dashed border-brand-border p-8 text-center space-y-2">
            <p className="text-sm font-bold text-brand-text-primary">
              No published assignments in this unit yet
            </p>
            <p className="text-xs text-brand-text-secondary">
              Published assignments created by your facilitator for Unit 0{unit.unitNumber} will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {assignmentEntries.map(({ asg, action }) => (
              <div
                key={asg.id}
                className={`bg-white rounded-3xl border-2 border-brand-yellow/80 p-6 md:p-8 shadow-card space-y-5 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => navigate(`/student/assignments/${asg.id}`),
                  label: `Open assignment ${asg.title}`,
                })}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div>
                    <span className="text-[10px] font-bold text-brand-blue uppercase tracking-wider bg-brand-blue-light px-2.5 py-1 rounded-full">
                      Unit 0{unit.unitNumber} • {asg.sprint || asg.phase || 'Studio Sprint'}
                    </span>
                    <h3 className="text-xl md:text-2xl font-black text-brand-text-primary mt-2">
                      {asg.title}
                    </h3>
                    <p className="text-xs text-brand-text-secondary mt-1.5 leading-relaxed max-w-2xl">
                      {asg.description}
                    </p>
                  </div>

                  <div className="p-3.5 bg-[#F9FAF9] rounded-2xl border border-brand-border text-center shrink-0 min-w-[130px]">
                    <span className="text-[11px] text-brand-text-secondary block">Maximum Score</span>
                    <span className="text-xl font-black text-brand-blue mt-0.5 block">
                      {asg.maxScore || asg.maxMarks || asg.totalMarks || 20} Marks
                    </span>
                  </div>
                </div>

                {/* Requirements Summary */}
                {Array.isArray(asg.requirements) && asg.requirements.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-brand-border/60">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-brand-text-secondary">
                      Requirements Summary:
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {asg.requirements.slice(0, 4).map((req, i) => (
                        <div key={req.id || i} className="flex items-center gap-2 p-2 bg-[#F9FAF9] rounded-xl text-xs text-brand-text-primary">
                          <CheckCircle2 className="w-3.5 h-3.5 text-brand-blue shrink-0" />
                          <span className="truncate">{req.title}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Assignment Action Bar */}
                <div className="pt-4 border-t border-brand-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-brand-text-secondary">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-brand-warning" />
                      <span>Deadline: <strong className="text-brand-text-primary">{asg.dueDateFormatted || asg.dueDate || asg.deadline}</strong></span>
                    </div>
                    <span>•</span>
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-4 h-4 text-brand-text-secondary" />
                      <span>Status: <strong className="text-brand-text-primary">{action.badgeLabel}</strong></span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Link to={`/student/assignments/${asg.id}`}>
                      <Button variant="outline" size="md">
                        Assignment Specs
                      </Button>
                    </Link>
                    <Link to={action.link}>
                      <Button variant="primary" size="md" icon={action.isEvaluated ? Award : ArrowRight} iconPosition="right">
                        {action.label}
                      </Button>
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Next / Previous Unit Navigation */}
      <div className="pt-5 pb-2 border-t border-brand-border flex items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center justify-start min-w-0">
          {unit.previousUnit && (
            <Link to={`/student/units/${unit.previousUnit.id}`}>
              <Button
                variant="outline"
                size="md"
                icon={ArrowLeft}
                iconPosition="left"
                className="h-11 px-3.5 sm:px-5 rounded-xl text-xs sm:text-sm whitespace-nowrap"
              >
                Previous Unit
              </Button>
            </Link>
          )}
        </div>

        <div className="flex items-center justify-end min-w-0">
          {unit.nextUnit ? (
            <Link to={`/student/units/${unit.nextUnit.id}`}>
              <Button
                variant="primary"
                size="md"
                icon={ArrowRight}
                iconPosition="right"
                className="h-11 px-3.5 sm:px-5 rounded-xl text-xs sm:text-sm whitespace-nowrap"
              >
                Next Unit
              </Button>
            </Link>
          ) : unit.isLastUnit ? (
            <Link to={`/student/courses/${unit.courseId || 'course-uiux-101'}`}>
              <Button
                variant="primary"
                size="md"
                className="h-11 px-3.5 sm:px-5 rounded-xl text-xs sm:text-sm whitespace-nowrap"
              >
                Complete Course
              </Button>
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default UnitDetails;
