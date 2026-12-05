/**
 * Student API Service Layer
 * Connects directly to BE-1 Express/MongoDB REST endpoints with transparent
 * fallback to mockStudentService if backend is offline or endpoints are pending.
 */

import apiClient from './apiClient';
import mockStudentService from '../services/mockStudentApi';
import { CANONICAL_COURSES } from '../data/curriculum';
import {
  fromBackendAssignment,
  toBackendSubmission,
  fromBackendSubmission,
  fromBackendRubric,
  fromBackendEvaluation,
  unwrapBackendData
} from './facilitatorApi';

export function isStudentDemoSession() {
  if (typeof window === 'undefined') return false;
  const token = localStorage.getItem('barabari_student_token');
  return typeof token === 'string' && token.startsWith('demo-token-');
}

/**
 * Validates whether an identifier matches a 24-character hexadecimal MongoDB ObjectId.
 * Prevents sending mock identifiers (e.g. 'asg-4', 'eval-asg-3') to backend endpoints that
 * expect valid ObjectIds and reject them with HTTP 400.
 */
export function isValidMongoId(id) {
  return typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id.trim());
}

/**
 * Shared status-resolution and CTA routing logic for student assignments/units.
 * Single source of truth across Dashboard, Unit Cards, Unit Overview,
 * Assignment Details, and Sidebar navigation.
 */
export function resolveAssignmentAction({
  assignmentId,
  submission,
  submissions = [],
  draft,
  hasDraft
}) {
  const sub = submission || (Array.isArray(submissions)
    ? submissions
        .filter((s) => s.assignmentId === assignmentId)
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())[0]
    : null);

  const genuineDraft = hasDraft !== undefined
    ? Boolean(hasDraft)
    : Boolean(draft && (draft.figmaUrl || draft.artifactValues));

  const isEvaluated = Boolean(
    sub &&
    (sub.status === 'PUBLISHED' || sub.status === 'APPROVED' || sub.evaluationStatus === 'FINALIZED') &&
    sub.evaluationId
  );

  const isSubmitted = Boolean(sub);

  if (isEvaluated) {
    return {
      label: 'View Evaluation',
      link: `/student/evaluations/${sub.evaluationId}`,
      state: 'PUBLISHED',
      badgeLabel: 'PUBLISHED',
      badgeVariant: 'success',
      isEvaluated: true,
      isSubmitted: true,
      hasDraft: false,
      submission: sub,
      evaluationId: sub.evaluationId
    };
  }

  if (isSubmitted) {
    const rawStatus = String(sub.status || 'SUBMITTED').toUpperCase();
    const isProcessing = rawStatus === 'PROCESSING';
    const isUnderReview = rawStatus === 'UNDER_REVIEW' || rawStatus === 'FACILITATOR_REVIEWED' || rawStatus === 'NEEDS_REVIEW';
    const displayStatus = isProcessing ? 'PROCESSING' : (isUnderReview ? 'UNDER REVIEW' : 'SUBMITTED');
    const badgeVariant = isProcessing ? 'yellow' : 'blue';

    return {
      label: 'View Submission',
      link: `/student/submissions/${sub.id}`,
      state: rawStatus,
      badgeLabel: displayStatus,
      badgeVariant,
      isEvaluated: false,
      isSubmitted: true,
      hasDraft: false,
      submission: sub,
      evaluationId: null
    };
  }

  if (genuineDraft) {
    return {
      label: 'Continue Submission',
      link: `/student/assignments/${assignmentId}/submit`,
      state: 'IN_PROGRESS',
      badgeLabel: 'IN PROGRESS',
      badgeVariant: 'warning',
      isEvaluated: false,
      isSubmitted: false,
      hasDraft: true,
      submission: null,
      evaluationId: null
    };
  }

  return {
    label: 'Submit Assignment',
    link: `/student/assignments/${assignmentId}/submit`,
    state: 'NOT_STARTED',
    badgeLabel: 'NOT STARTED',
    badgeVariant: 'neutral',
    isEvaluated: false,
    isSubmitted: false,
    hasDraft: false,
    submission: null,
    evaluationId: null
  };
}

function enrichCoursesWithAssignments(courses, assignments = [], submissions = []) {
  return courses.map((course) => {
    const courseAssignments = assignments.filter(
      (a) => !a.courseId || a.courseId === course.id
    );
    const units = (course.units || []).map((unit) => {
      const unitAsgs = courseAssignments.filter((a) => a.unitId === unit.id);
      let completedCount = 0;
      let activeCount = 0;
      const enrichedAsgs = unitAsgs.map((asg) => {
        const sub = submissions.find((s) => s.assignmentId === asg.id);
        const isEvaluated = Boolean(
          sub &&
            (sub.status === 'PUBLISHED' || sub.status === 'APPROVED' || sub.evaluationStatus === 'FINALIZED') &&
            sub.evaluationId
        );
        if (isEvaluated) completedCount += 1;
        else if (sub) activeCount += 1;
        return {
          ...asg,
          submissionId: sub?.id || null,
          evaluationId: sub?.evaluationId || null,
        };
      });

      const status =
        enrichedAsgs.length > 0 && completedCount === enrichedAsgs.length
          ? 'COMPLETED'
          : enrichedAsgs.length > 0 || activeCount > 0
          ? 'CURRENT'
          : 'NOT_STARTED';

      return {
        ...unit,
        status,
        assignments: enrichedAsgs,
      };
    });

    const completedUnits = units.filter((u) => u.status === 'COMPLETED').length;
    const totalUnits = units.length || course.totalUnits || 6;
    const progress = totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0;
    const currentUnit = units.find((u) => u.status === 'CURRENT') || units[0];

    return {
      ...course,
      totalUnits,
      completedUnits,
      progress,
      currentUnitTitle: currentUnit
        ? `Unit 0${currentUnit.unitNumber} • ${currentUnit.title}`
        : course.phase,
      units,
    };
  });
}

export const studentApi = {
  getStudentProfile: async () => {
    if (isStudentDemoSession()) {
      return mockStudentService.getStudentProfile();
    }
    const res = await apiClient.get('/auth/me', { role: 'student' });
    return { success: true, data: res.data?.user || unwrapBackendData(res) };
  },

  // Canonical Curriculum + Real Assignments/Submissions Synchronization
  getCourses: async () => {
    if (isStudentDemoSession()) {
      return mockStudentService.getCourses();
    }
    const [curRes, asgRes, subRes] = await Promise.all([
      apiClient.get('/curriculum/courses', { role: 'student' }).catch(() => null),
      studentApi.getStudentAssignments().catch(() => ({ data: [] })),
      studentApi.getStudentSubmissions().catch(() => ({ data: [] })),
    ]);
    const rawCourses = curRes ? unwrapBackendData(curRes) : null;
    const baseCourses = Array.isArray(rawCourses) && rawCourses.length > 0 ? rawCourses : CANONICAL_COURSES;
    const assignments = Array.isArray(asgRes?.data) ? asgRes.data : [];
    const submissions = Array.isArray(subRes?.data) ? subRes.data : [];
    return {
      success: true,
      data: enrichCoursesWithAssignments(baseCourses, assignments, submissions),
    };
  },

  getCourse: async (courseId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getCourse(courseId);
    }
    const [curRes, asgRes, subRes] = await Promise.all([
      apiClient.get(`/curriculum/courses/${courseId}`, { role: 'student' }).catch((err) => {
        if (err?.response?.status === 403 || err?.response?.status === 404) throw err;
        return null;
      }),
      studentApi.getStudentAssignments().catch(() => ({ data: [] })),
      studentApi.getStudentSubmissions().catch(() => ({ data: [] })),
    ]);
    const rawCourse = curRes ? unwrapBackendData(curRes) : null;
    const baseCourse = rawCourse || CANONICAL_COURSES.find((c) => c.id === courseId) || CANONICAL_COURSES[0];
    const assignments = Array.isArray(asgRes?.data) ? asgRes.data : [];
    const submissions = Array.isArray(subRes?.data) ? subRes.data : [];
    const [enriched] = enrichCoursesWithAssignments([baseCourse], assignments, submissions);
    return { success: true, data: enriched };
  },

  getUnit: async (unitId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getUnit(unitId);
    }
    const [unitRes, asgRes, subRes] = await Promise.all([
      apiClient.get(`/curriculum/units/${unitId}`, { role: 'student' }),
      studentApi.getStudentAssignments(),
      studentApi.getStudentSubmissions().catch(() => ({ data: [] })),
    ]);
    const rawUnit = unwrapBackendData(unitRes);
    const assignments = (Array.isArray(asgRes?.data) ? asgRes.data : []).filter(
      (a) => a.unitId === rawUnit.id && (!rawUnit.courseId || !a.courseId || a.courseId === rawUnit.courseId)
    );
    const submissions = Array.isArray(subRes?.data) ? subRes.data : [];
    const enrichedAsgs = assignments.map((asg) => {
      const sub = submissions.find((s) => s.assignmentId === asg.id);
      return {
        ...asg,
        submissionId: sub?.id || null,
        evaluationId: sub?.evaluationId || null,
      };
    });

    const isCompleted =
      enrichedAsgs.length > 0 &&
      enrichedAsgs.every((a) => {
        const sub = submissions.find((s) => s.assignmentId === a.id);
        return Boolean(
          sub &&
            (sub.status === 'PUBLISHED' || sub.status === 'APPROVED' || sub.evaluationStatus === 'FINALIZED') &&
            sub.evaluationId
        );
      });

    return {
      success: true,
      data: {
        ...rawUnit,
        status: isCompleted ? 'COMPLETED' : enrichedAsgs.length > 0 ? 'CURRENT' : 'NOT_STARTED',
        assignments: enrichedAsgs,
        associatedAssignment: enrichedAsgs[0] || null,
      },
    };
  },

  // Real Backend Assignments: GET /api/assignments, GET /api/assignments/:id
  getStudentAssignments: async () => {
    if (isStudentDemoSession()) {
      return mockStudentService.getStudentAssignments();
    }
    const res = await apiClient.get('/assignments', { role: 'student' });
    const raw = unwrapBackendData(res);
    const list = Array.isArray(raw) ? raw : [];
    return { success: true, data: list.map(fromBackendAssignment) };
  },

  getAssignment: async (assignmentId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getAssignment(assignmentId);
    }
    if (!isValidMongoId(assignmentId)) {
      throw new Error('Invalid assignment ID');
    }
    const res = await apiClient.get(`/assignments/${assignmentId}`, { role: 'student' });
    const raw = unwrapBackendData(res);
    return { success: true, data: fromBackendAssignment(raw) };
  },

  // Real Backend Rubric: GET /api/assignments/:assignmentId/rubric
  getAssignmentRubric: async (assignmentId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getAssignmentRubric(assignmentId);
    }
    if (!isValidMongoId(assignmentId)) {
      return { success: true, data: { criteria: [] } };
    }
    try {
      const res = await apiClient.get(`/assignments/${assignmentId}/rubric`, { role: 'student' });
      const raw = unwrapBackendData(res);
      return { success: true, data: fromBackendRubric(raw) };
    } catch (err) {
      if (err?.response?.status === 404) {
        return { success: true, data: { criteria: [] } };
      }
      throw err;
    }
  },

  // Real Backend Submissions: POST /api/assignments/:assignmentId/submissions
  submitAssignment: async (payload) => {
    const assignmentId = payload?.assignmentId;
    if (isStudentDemoSession() || !isValidMongoId(assignmentId)) {
      if (!isStudentDemoSession()) {
        throw new Error('Invalid assignment ID');
      }
      return mockStudentService.submitAssignment(payload);
    }
    const bePayload = toBackendSubmission(payload);
    const res = await apiClient.post(`/assignments/${assignmentId}/submissions`, bePayload, { role: 'student' });
    const data = unwrapBackendData(res);
    return {
      success: true,
      data: fromBackendSubmission(data),
      message: 'Assignment submitted successfully.'
    };
  },

  // Real Backend My Submission: GET /api/assignments/:assignmentId/my-submission
  getMySubmission: async (assignmentId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getMySubmission
        ? mockStudentService.getMySubmission(assignmentId)
        : { success: true, data: null };
    }
    if (!isValidMongoId(assignmentId)) {
      return { success: true, data: null };
    }
    try {
      const res = await apiClient.get(`/assignments/${assignmentId}/my-submission`, { role: 'student' });
      const data = unwrapBackendData(res);
      return { success: true, data: fromBackendSubmission(data) };
    } catch (err) {
      if (err.response?.status === 404) {
        return { success: true, data: null };
      }
      throw err;
    }
  },

  // Real Backend Student History: GET /api/submissions/student/mine
  getStudentSubmissions: async () => {
    if (isStudentDemoSession()) {
      return mockStudentService.getStudentSubmissions();
    }
    const res = await apiClient.get('/submissions/student/mine', { role: 'student' });
    const raw = unwrapBackendData(res);
    const backendRaw = Array.isArray(raw) ? raw : [];
    return { success: true, data: backendRaw.map(fromBackendSubmission) };
  },

  // Real Backend Submission Detail: GET /api/submissions/:id
  getSubmission: async (submissionId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getSubmission(submissionId);
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }
    const res = await apiClient.get(`/submissions/${submissionId}`, { role: 'student' });
    const data = unwrapBackendData(res);
    return { success: true, data: fromBackendSubmission(data) };
  },

  // Real Backend Submission Update: PUT /api/submissions/:id
  updateSubmission: async (submissionId, payload) => {
    if (isStudentDemoSession()) {
      return mockStudentService.updateSubmission
        ? mockStudentService.updateSubmission(submissionId, payload)
        : mockStudentService.getSubmission(submissionId);
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }
    const bePayload = toBackendSubmission(payload);
    const res = await apiClient.put(`/submissions/${submissionId}`, bePayload, { role: 'student' });
    return { success: true, data: fromBackendSubmission(unwrapBackendData(res)) };
  },

  getEvaluation: async (evaluationId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getEvaluation(evaluationId);
    }
    if (!isValidMongoId(evaluationId)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.get(`/evaluations/${evaluationId}`, { role: 'student' });
    return { success: true, data: fromBackendEvaluation(unwrapBackendData(res), { forStudent: true }) };
  },

  requestReEvaluation: async (payload) => {
    const evalId = payload?.evaluationId;
    if (isStudentDemoSession()) {
      return mockStudentService.requestReEvaluation(payload);
    }
    if (!isValidMongoId(evalId)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.post('/re-evaluations', payload, { role: 'student' });
    return { success: true, data: unwrapBackendData(res) };
  },

  getReEvaluation: async (evaluationId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getReEvaluation(evaluationId);
    }
    if (!isValidMongoId(evaluationId)) {
      return { success: true, data: null };
    }
    try {
      const res = await apiClient.get(`/re-evaluations/${evaluationId}`, { role: 'student' });
      return { success: true, data: unwrapBackendData(res) };
    } catch (err) {
      if (err.response && err.response.status === 404) {
        return { success: true, data: null };
      }
      throw err;
    }
  },

  updateStudentProfile: async (profileData) => {
    if (isStudentDemoSession()) {
      return mockStudentService.updateStudentProfile(profileData);
    }
    try {
      const raw = localStorage.getItem('barabari_active_student_user');
      const existing = raw ? JSON.parse(raw) : {};
      const updated = { ...existing, ...profileData };
      localStorage.setItem('barabari_active_student_user', JSON.stringify(updated));
      return { success: true, data: updated };
    } catch {
      return { success: true, data: profileData };
    }
  },

  saveDraft: async (assignmentId, draftData) => {
    if (isStudentDemoSession()) {
      return mockStudentService.saveDraft(assignmentId, draftData);
    }
    if (!isValidMongoId(assignmentId)) {
      return { success: true, data: null };
    }
    try {
      const userRaw = localStorage.getItem('barabari_active_student_user');
      const userObj = userRaw ? JSON.parse(userRaw) : null;
      const key = `barabari_student_draft_${userObj?.id || 'user'}_${assignmentId}`;
      const record = { ...draftData, assignmentId, updatedAt: new Date().toISOString() };
      localStorage.setItem(key, JSON.stringify(record));
      return { success: true, data: record };
    } catch {
      return { success: true, data: draftData };
    }
  },

  getDraft: async (assignmentId) => {
    if (isStudentDemoSession()) {
      return mockStudentService.getDraft(assignmentId);
    }
    if (!isValidMongoId(assignmentId)) {
      return { success: true, data: null };
    }
    try {
      const userRaw = localStorage.getItem('barabari_active_student_user');
      const userObj = userRaw ? JSON.parse(userRaw) : null;
      const key = `barabari_student_draft_${userObj?.id || 'user'}_${assignmentId}`;
      const raw = localStorage.getItem(key);
      return { success: true, data: raw ? JSON.parse(raw) : null };
    } catch {
      return { success: true, data: null };
    }
  }
};

export default studentApi;
