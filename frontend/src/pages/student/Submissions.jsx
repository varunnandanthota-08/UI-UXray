import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import studentApi from '../../api/studentApi';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import { getStatusMeta } from '../../components/student/SubmissionTimeline';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { CardSkeleton } from '../../components/ui/Skeleton';
import EmptyState from '../../components/ui/EmptyState';
import { SendHorizontal, Award, AlertCircle } from 'lucide-react';

export const Submissions = () => {
  const navigate = useNavigate();
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestIdRef = useRef(0);

  const fetchSubmissions = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await studentApi.getStudentSubmissions();
      if (reqId === requestIdRef.current) {
        setSubmissions(Array.isArray(res?.data) ? res.data : []);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setError(err?.userFriendlyMessage || err?.message || 'Unable to load submissions');
      }
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchSubmissions();
    return () => { requestIdRef.current += 1; };
  }, [fetchSubmissions]);

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-brand-border p-4 sm:p-5 shadow-soft">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-brand-blue-light text-brand-blue flex items-center justify-center">
            <SendHorizontal className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
              My Submissions & Outcomes
            </h1>
            <p className="text-xs text-brand-text-secondary mt-0.5">
              Track processing status, automated checks, and published mentor grades.
            </p>
          </div>
        </div>
      </div>

      {/* Submissions List */}
      {loading ? (
        <div className="space-y-4">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : error ? (
        <EmptyState
          icon={AlertCircle}
          title="Unable to load submissions"
          description={error}
          actionLabel="Retry"
          onAction={fetchSubmissions}
        />
      ) : submissions.length === 0 ? (
        <EmptyState
          icon={SendHorizontal}
          title="No submissions yet"
          description="You have not submitted any assignments yet. Start by working on your current studio sprint."
        />
      ) : (
        <div className="space-y-4">
          {submissions.map((sub) => {
            const meta = getStatusMeta(sub.status);
            const isPublished = (sub.status === 'PUBLISHED' || sub.status === 'APPROVED' || sub.evaluationStatus === 'FINALIZED') && Boolean(sub.evaluationId);
            const hasScore = isPublished && sub.score !== null && sub.score !== undefined;
            const attemptNumber = sub.attempt || sub.attemptNumber || 1;

            return (
              <div
                key={sub.id}
                className={`bg-white rounded-2xl border border-brand-border p-4 sm:p-5 shadow-soft flex flex-col md:flex-row md:items-center justify-between gap-4 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => navigate(`/student/submissions/${sub.id}`),
                  label: `Open submission for ${sub.assignmentTitle}`,
                })}
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {sub.unitTitle && (
                      <span className="text-[11px] font-bold text-brand-blue bg-brand-blue-light px-2 py-0.5 rounded-md">
                        {sub.unitTitle}
                      </span>
                    )}
                    <Badge variant={meta.variant} size="sm" dot>
                      {meta.label}
                    </Badge>
                    <span className="text-[11px] font-semibold text-brand-text-secondary bg-[#F8F9F8] px-2 py-0.5 rounded-md border border-brand-border/60">
                      Attempt {attemptNumber}
                    </span>
                  </div>

                  <h3 className="text-base font-bold text-brand-text-primary">
                    {sub.assignmentTitle}
                  </h3>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-brand-text-secondary">
                    <span>{sub.courseTitle || 'UI/UX Product Design'}</span>
                    <span>•</span>
                    <span>Submitted: {sub.submittedAt ? new Date(sub.submittedAt).toLocaleDateString() : 'Recently'}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between md:justify-end gap-4 pt-3 md:pt-0 border-t md:border-t-0 border-brand-border/60">
                  {hasScore ? (
                    <div className="text-right">
                      <span className="text-lg font-black text-brand-blue">
                        {sub.score}
                      </span>
                      <span className="text-xs text-brand-text-secondary font-medium">
                        {' '}/ {sub.maxScore || 20}
                      </span>
                    </div>
                  ) : (
                    <div className="text-right">
                      <span className="text-xs font-semibold text-brand-text-secondary">
                        Under Review
                      </span>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <Link to={`/student/submissions/${sub.id}`}>
                      <Button variant="outline" size="sm">
                        View Submission
                      </Button>
                    </Link>

                    {isPublished && (
                      <Link to={`/student/evaluations/${sub.evaluationId}`}>
                        <Button variant="primary" size="sm" icon={Award}>
                          View Evaluation
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default Submissions;
