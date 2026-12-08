/**
 * Pure helpers for resolving eligible student submission targets without hardcoded mock IDs.
 */

export function getEligibleSubmitAssignments(assignments = [], submissions = []) {
  const asgList = Array.isArray(assignments) ? assignments : [];
  const subList = Array.isArray(submissions) ? submissions : [];

  return asgList.filter((asg) => {
    if (!asg || !asg.id) return false;
    const statusLower = String(asg.status || '').toLowerCase();
    if (statusLower === 'closed' || statusLower === 'archived' || statusLower === 'draft') {
      return false;
    }

    const matchingSubs = subList.filter((s) => String(s.assignmentId) === String(asg.id));
    if (matchingSubs.length === 0) return true;

    const hasActiveOrFinalSubmission = matchingSubs.some((s) => {
      const st = String(s.status || '').toUpperCase();
      return st !== 'DRAFT' && st !== 'RETURNED';
    });
    return !hasActiveOrFinalSubmission;
  });
}

export function resolveMobileSubmitTarget(assignments = [], submissions = []) {
  const eligible = getEligibleSubmitAssignments(assignments, submissions);
  if (eligible.length === 1) {
    return {
      mode: 'single',
      path: `/student/assignments/${eligible[0].id}/submit`,
      eligibleAssignments: eligible,
    };
  }
  if (eligible.length > 1) {
    return {
      mode: 'multiple',
      path: '/student/courses',
      eligibleAssignments: eligible,
    };
  }
  return {
    mode: 'none',
    path: '/student/courses',
    eligibleAssignments: [],
  };
}
