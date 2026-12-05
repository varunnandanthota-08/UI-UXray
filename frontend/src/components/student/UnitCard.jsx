import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, ArrowRight, Award } from 'lucide-react';
import Badge from '../ui/Badge';
import Card from '../ui/Card';
import Button from '../ui/Button';
import studentApi, { resolveAssignmentAction } from '../../api/studentApi';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';

export const UnitCard = ({ unit, submissions: passedSubmissions }) => {
  const navigate = useNavigate();
  const [submissions, setSubmissions] = useState(passedSubmissions || []);
  const [draftsMap, setDraftsMap] = useState({});

  const unitAssignments = useMemo(() => {
    if (Array.isArray(unit?.assignments)) return unit.assignments;
    if (unit?.assignmentId) {
      return [
        {
          id: unit.assignmentId,
          title: unit.assignmentTitle,
          maxScore: unit.marks,
          dueDateFormatted: unit.deadline,
          dueDate: unit.deadline,
          hasDraft: unit.hasDraft,
        },
      ];
    }
    return [];
  }, [unit]);

  useEffect(() => {
    if (Array.isArray(passedSubmissions)) {
      setSubmissions(passedSubmissions);
    } else if (unitAssignments.length > 0) {
      studentApi.getStudentSubmissions().then((res) => {
        setSubmissions(res.data || []);
      }).catch(() => {});
    }
  }, [passedSubmissions, unitAssignments.length]);

  useEffect(() => {
    if (unitAssignments.length === 0) return;
    let isMounted = true;
    Promise.all(
      unitAssignments.map((asg) =>
        studentApi.getDraft(asg.id).then((res) => [asg.id, res?.data || null]).catch(() => [asg.id, null])
      )
    ).then((entries) => {
      if (isMounted) {
        setDraftsMap(Object.fromEntries(entries));
      }
    });
    return () => { isMounted = false; };
  }, [unitAssignments]);

  const assignmentActions = unitAssignments.map((asg) => ({
    assignment: asg,
    action: resolveAssignmentAction({
      assignmentId: asg.id,
      submissions,
      draft: draftsMap[asg.id],
      hasDraft: asg.hasDraft,
    }),
  }));

  const primaryAction = assignmentActions[0]?.action || {
    isEvaluated: false,
    isSubmitted: false,
    hasDraft: false,
    badgeLabel: 'NOT STARTED',
    badgeVariant: 'neutral',
  };

  const isCompleted =
    (assignmentActions.length > 0 && assignmentActions.every((item) => item.action.isEvaluated)) ||
    unit.status === 'COMPLETED';
  const isCurrent =
    !isCompleted &&
    (unit.status === 'CURRENT' ||
      unit.status === 'IN_PROGRESS' ||
      assignmentActions.some((item) => item.action.isSubmitted || item.action.hasDraft || item.assignment));

  const getStatusBadge = () => {
    if (isCompleted) {
      return (
        <Badge variant="success" size="sm" dot>
          Completed
        </Badge>
      );
    }
    if (assignmentActions.some((item) => item.action.isSubmitted)) {
      const submittedItem = assignmentActions.find((item) => item.action.isSubmitted);
      return (
        <Badge variant={submittedItem.action.badgeVariant} size="sm" dot>
          {submittedItem.action.badgeLabel}
        </Badge>
      );
    }
    if (assignmentActions.some((item) => item.action.hasDraft)) {
      return (
        <Badge variant="yellow" size="sm" dot>
          In Progress
        </Badge>
      );
    }
    if (isCurrent) {
      return (
        <Badge variant="yellow" size="sm" dot>
          Current
        </Badge>
      );
    }
    if (primaryAction.isEvaluated) {
      return (
        <Badge variant="success" size="sm" dot>
          Completed
        </Badge>
      );
    }
    return (
      <Badge variant="neutral" size="sm" dot>
        Not Started
      </Badge>
    );
  };

  return (
    <Card
      hover
      className={`relative overflow-hidden group space-y-4 ${CLICKABLE_CARD_CLASSES}`}
      {...getInteractiveCardProps({
        onActivate: () => navigate(`/student/units/${unit.id}`),
        label: `Open Unit 0${unit.unitNumber}: ${unit.title}`,
      })}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          {/* Status Icon */}
          <div
            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold transition-colors ${
              isCompleted
                ? 'bg-brand-success text-white'
                : isCurrent
                ? 'bg-brand-blue text-white ring-4 ring-brand-blue-light'
                : 'bg-[#F4F4F0] text-brand-text-secondary border border-brand-border'
            }`}
          >
            {isCompleted ? (
              <Check className="w-4 h-4 stroke-[3]" />
            ) : isCurrent ? (
              <span className="w-2.5 h-2.5 rounded-full bg-brand-yellow" />
            ) : (
              <span>0{unit.unitNumber}</span>
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="text-[11px] font-bold text-brand-blue uppercase tracking-wider">
                Unit 0{unit.unitNumber}
              </span>
              {getStatusBadge()}
              {assignmentActions.length > 0 && (
                <span className="text-[10px] font-semibold text-brand-text-secondary bg-[#F4F4F0] px-2 py-0.5 rounded-full">
                  {assignmentActions.length} Assignment{assignmentActions.length === 1 ? '' : 's'}
                </span>
              )}
            </div>

            <h4 className="text-base font-bold text-brand-text-primary group-hover:text-brand-blue transition-colors">
              {unit.title}
            </h4>

            <p className="text-xs text-brand-text-secondary mt-1 leading-relaxed max-w-2xl">
              {unit.description}
            </p>

            {unit.objective && (
              <p className="text-[11px] text-brand-text-secondary/90 mt-1 italic">
                Objective: {unit.objective}
              </p>
            )}
          </div>
        </div>

        {/* Top right unit link */}
        <Link
          to={`/student/units/${unit.id}`}
          className="text-xs font-semibold text-brand-blue hover:underline inline-flex items-center gap-1 self-start sm:self-auto shrink-0"
        >
          <span>Unit Overview</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Associated Assignments List (supports multiple assignments per unit) */}
      {assignmentActions.length > 0 ? (
        <div className="space-y-2.5">
          {assignmentActions.map(({ assignment: asg, action }) => (
            <div
              key={asg.id}
              className={`p-4 bg-[#F9FAF9] rounded-2xl border border-brand-border/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs hover:bg-white hover:border-[#D5D5CE] transition-all ${CLICKABLE_CARD_CLASSES}`}
              {...getInteractiveCardProps({
                onActivate: () => navigate(`/student/assignments/${asg.id}`),
                label: `Open assignment ${asg.title}`,
              })}
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Award className="w-4 h-4 text-brand-blue shrink-0" />
                  <Link
                    to={`/student/assignments/${asg.id}`}
                    className="font-bold text-brand-text-primary hover:text-brand-blue transition-colors truncate"
                  >
                    {asg.title}
                  </Link>
                  <Badge variant={action.badgeVariant} size="sm" dot={action.badgeVariant !== 'neutral'}>
                    {action.badgeLabel}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-brand-text-secondary text-[11px]">
                  {(asg.maxScore || asg.maxMarks || asg.totalMarks) && (
                    <span>
                      Max Marks: <strong>{asg.maxScore || asg.maxMarks || asg.totalMarks}</strong>
                    </span>
                  )}
                  {(asg.dueDateFormatted || asg.dueDate || asg.deadline) && (
                    <>
                      <span>•</span>
                      <span>
                        Due: <strong>{asg.dueDateFormatted || asg.dueDate || asg.deadline}</strong>
                      </span>
                    </>
                  )}
                  {action.isEvaluated && action.submission?.score !== null && action.submission?.score !== undefined ? (
                    <>
                      <span>•</span>
                      <span className="text-brand-blue font-bold">
                        Evaluated: {action.submission.score} / {action.submission.maxScore || asg.maxScore || 20}
                      </span>
                    </>
                  ) : action.isSubmitted ? (
                    <>
                      <span>•</span>
                      <span className="text-brand-text-secondary font-medium">
                        Status: <strong className="text-brand-text-primary">{action.badgeLabel}</strong>
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                <Link to={`/student/assignments/${asg.id}`}>
                  <Button variant="outline" size="sm">
                    Specs
                  </Button>
                </Link>
                <Link to={action.link}>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={action.isEvaluated ? Award : ArrowRight}
                    iconPosition="right"
                  >
                    {action.label}
                  </Button>
                </Link>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-3.5 bg-[#FBFBFA] rounded-2xl border border-dashed border-brand-border text-[11px] text-brand-text-secondary">
          No published assignments in this unit yet.
        </div>
      )}
    </Card>
  );
};

export default UnitCard;
