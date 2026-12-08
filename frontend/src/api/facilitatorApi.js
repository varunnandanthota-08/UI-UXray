/**
 * Facilitator API Service Layer
 *
 * Provides a clean abstraction between Facilitator UI modules and the backend REST API.
 * Uses transparent adapter fallback to mockFacilitatorData when the backend is offline,
 * during development/demo mode, or when specific endpoints are not yet deployed.
 *
 * IMPORTANT PRODUCT RULE:
 * The facilitator remains the sole grading authority. AI is advisory only.
 * No API method here may automatically finalize, approve, or alter scores autonomously.
 */

import apiClient from './apiClient';
import { CANONICAL_COURSES, getCanonicalUnitMeta } from '../data/curriculum';
import {
  getFacilitatorAssignments,
  createFacilitatorAssignment as mockCreateAssignment,
  updateFacilitatorAssignment as mockUpdateAssignment,
  toggleAssignmentStatus as mockToggleAssignmentStatus,
  deleteFacilitatorAssignment as mockDeleteAssignment,
  getFacilitatorRubrics,
  createFacilitatorRubric as mockCreateRubric,
  updateFacilitatorRubric as mockUpdateRubric,
  toggleRubricStatus as mockToggleRubricStatus,
  deleteFacilitatorRubric as mockDeleteRubric,
  getFacilitatorSubmissions,
  saveFacilitatorSubmissions,
  finalizeEvaluation as mockFinalizeEvaluation,
  returnSubmissionForRevision as mockReturnSubmission,
  getFacilitatorEvaluations,
  getEvaluationById as mockGetEvaluationById,
  getReEvaluationRequests as mockGetReEvaluationRequests,
  approveReEvaluation as mockApproveReEvaluation,
  rejectReEvaluation as mockRejectReEvaluation,
  finalizeReEvaluation as mockFinalizeReEvaluation,
  getFacilitatorBatches,
  createFacilitatorBatch as mockCreateFacilitatorBatch,
  updateFacilitatorBatch as mockUpdateFacilitatorBatch,
  getFacilitatorSettings,
  saveFacilitatorSettings,
  resetFacilitatorSettings,
  DEFAULT_FACILITATOR_SETTINGS,
  mockFacilitatorUser
} from '../data/mockFacilitatorData';

/**
 * Normalization & Status Mapping Helpers
 */
export function notifyFacilitatorDataChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('barabari_facilitator_data_changed'));
  }
}

function getStoredFacilitatorProfile() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('barabari_facilitator_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function buildRealSettingsFromUser(userObj = {}) {
  const defaults = JSON.parse(JSON.stringify(DEFAULT_FACILITATOR_SETTINGS));
  return {
    profile: {
      name: userObj.name || '',
      email: userObj.email || '',
      role: userObj.role || 'Lead Design Facilitator',
      cohort: userObj.cohort || 'Cohort 4 • UI/UX Product Design',
      organization: userObj.organization || 'Barabari Collective Design Studio',
      bio: userObj.bio || '',
      officeHours: userObj.officeHours || '',
      avatar: userObj.avatar || ''
    },
    evaluation: defaults.evaluation,
    notifications: defaults.notifications,
    interface: defaults.interface
  };
}

function getRealSettingsKey() {
  const user = getStoredFacilitatorProfile();
  return `barabari_facilitator_prefs_${user?.id || user?._id || 'default'}`;
}

export function deduplicateClientSubmissions(list = []) {
  const valid = (Array.isArray(list) ? list : []).filter(
    (s) => s && String(s.status || '').toUpperCase() !== 'DRAFT'
  );
  const sorted = [...valid].sort((a, b) => {
    const ta = a.submittedAt ? new Date(a.submittedAt).getTime() : 0;
    const tb = b.submittedAt ? new Date(b.submittedAt).getTime() : 0;
    if (tb !== ta) return tb - ta;
    const aEval = a.evaluationStatus === 'EVALUATED' ? 1 : 0;
    const bEval = b.evaluationStatus === 'EVALUATED' ? 1 : 0;
    return bEval - aEval;
  });
  const seen = new Set();
  const out = [];
  for (const s of sorted) {
    const stuId = String(s.studentId || '');
    const asgId = String(s.assignmentId || '');
    const key = `${stuId}::${asgId}`;
    if (stuId && asgId) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(s);
  }
  return out;
}

export function parseStructuredFacilitatorComments(rawComments = '') {
  if (!rawComments || typeof rawComments !== 'string') {
    return { generalFeedback: '', strengths: '', growthAreas: '' };
  }
  const sections = rawComments.split(/\n{2,}/);
  const generalParts = [];
  let strengths = '';
  let growthAreas = '';
  for (const block of sections) {
    const trimmed = block.trim();
    if (/^Strengths:/i.test(trimmed)) {
      strengths = trimmed.replace(/^Strengths:\s*/i, '').trim();
    } else if (/^Growth Areas:/i.test(trimmed)) {
      growthAreas = trimmed.replace(/^Growth Areas:\s*/i, '').trim();
    } else if (trimmed) {
      generalParts.push(trimmed);
    }
  }
  return {
    generalFeedback: generalParts.join('\n\n'),
    strengths,
    growthAreas,
  };
}

export function fromBackendBatch(b) {
  if (!b) return null;
  const id = b._id || b.id;
  const items = Array.isArray(b.items)
    ? b.items.map((item) => {
        const submission = item.submission ? fromBackendSubmission(item.submission) : null;
        const evaluation = item.evaluation ? fromBackendEvaluation(item.evaluation) : (submission?.evaluation || null);
        const derivedStatus =
          item.derivedStatus ||
          (evaluation?.evaluationStatus === 'FINALIZED' || submission?.evaluationStatus === 'EVALUATED'
            ? 'FINALIZED'
            : item.aiStatus === 'failed'
            ? 'FAILED'
            : item.aiStatus === 'processing'
            ? 'PROCESSING'
            : item.aiStatus === 'review_required' || evaluation
            ? 'REVIEW_REQUIRED'
            : 'PENDING');

        return {
          ...item,
          submissionId: item.submissionId || submission?.id || '',
          reevaluationRequestId: item.reevaluationRequestId || item.reEvaluation?.id || null,
          studentId: item.studentId || submission?.studentId || '',
          status: derivedStatus,
          derivedStatus,
          aiStatus: item.aiStatus || 'pending',
          errorMessage: item.errorMessage || '',
          errorCategory: item.errorCategory || '',
          errorDetails: item.errorDetails || '',
          submission,
          evaluation,
          reEvaluation: item.reEvaluation || null,
        };
      })
    : [];

  return {
    ...b,
    id,
    _id: id,
    batchMode: b.batchMode === 'reevaluation' ? 'reevaluation' : 'initial',
    assignmentId: b.assignmentId?._id || b.assignmentId || '',
    rubricId: b.rubricId?._id || b.rubricId || null,
    items,
    totalSelected: b.totalSelected ?? items.length,
    finalizedCount: b.finalizedCount ?? items.filter((i) => i.derivedStatus === 'FINALIZED').length,
    remainingCount: b.remainingCount ?? items.filter((i) => i.derivedStatus !== 'FINALIZED').length,
    failedCount: b.failedCount ?? items.filter((i) => i.derivedStatus === 'FAILED').length,
    status: b.status ? String(b.status).toUpperCase() : 'REVIEW_REQUIRED',
    createdAtFormatted: b.createdAt
      ? new Date(b.createdAt).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : 'Recently',
  };
}

export function isValidMongoId(id) {
  return typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id.trim());
}

export function isDemoSession() {
  if (typeof window === 'undefined') return false;
  const token = localStorage.getItem('barabari_facilitator_token');
  return typeof token === 'string' && token.startsWith('demo-token-');
}

export function unwrapBackendData(res) {
  const body = res && typeof res === 'object' && 'data' in res ? res.data : res;
  if (body && typeof body === 'object' && !Array.isArray(body) && 'success' in body && 'data' in body) {
    return body.data;
  }
  return body;
}

export function mapBackendStatusToFrontend(status) {
  if (!status) return 'DRAFT';
  const s = String(status).toLowerCase();
  if (s === 'active' || s === 'published') return 'PUBLISHED';
  if (s === 'closed') return 'CLOSED';
  return 'DRAFT';
}

export function mapFrontendStatusToBackend(status) {
  if (!status) return 'draft';
  const s = String(status).toUpperCase();
  if (s === 'PUBLISHED' || s === 'ACTIVE') return 'active';
  if (s === 'CLOSED') return 'closed';
  return 'draft';
}

export function mapBackendSubmissionStatus(status) {
  if (!status) return { status: 'DRAFT', evaluationStatus: 'DRAFT' };
  const s = String(status).toLowerCase();
  switch (s) {
    case 'submitted':
      return { status: 'SUBMITTED', evaluationStatus: 'PENDING_REVIEW' };
    case 'processing':
      return { status: 'PROCESSING', evaluationStatus: 'IN_REVIEW' };
    case 'ai_review_complete':
      return { status: 'AUTOMATED_ANALYSIS_COMPLETE', evaluationStatus: 'IN_REVIEW' };
    case 'facilitator_review':
      return { status: 'FACILITATOR_REVIEWED', evaluationStatus: 'IN_REVIEW' };
    case 'evaluated':
      return { status: 'PUBLISHED', evaluationStatus: 'EVALUATED' };
    case 'draft':
    default:
      return { status: 'DRAFT', evaluationStatus: 'DRAFT' };
  }
}

export function fromBackendAssignment(b) {
  if (!b) return null;
  const id = b._id || b.id;
  const deadlineStr = b.deadline || b.dueDate;
  let dueDate = '';
  let dueDateFormatted = '';
  if (deadlineStr) {
    try {
      const d = new Date(deadlineStr);
      dueDate = d.toISOString().split('T')[0];
      dueDateFormatted = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      dueDate = deadlineStr;
      dueDateFormatted = deadlineStr;
    }
  }

  const requirements = Array.isArray(b.requirements)
    ? b.requirements.map((req, idx) => {
        if (typeof req === 'object' && req !== null) {
          const reqId = req.requirementId || req.id || `req-${idx + 1}`;
          return {
            id: reqId,
            requirementId: reqId,
            title: req.title || '',
            description: req.description || '',
            required: req.required !== false,
            completed: Boolean(req.completed),
          };
        }
        const str = String(req);
        const reqId = `req-${idx + 1}`;
        const colonIdx = str.indexOf(':');
        if (colonIdx !== -1) {
          return {
            id: reqId,
            requirementId: reqId,
            title: str.slice(0, colonIdx).trim(),
            description: str.slice(colonIdx + 1).trim(),
            required: true,
            completed: false,
          };
        }
        return {
          id: reqId,
          requirementId: reqId,
          title: str,
          description: '',
          required: true,
          completed: false,
        };
      })
    : [];

  const unitMeta = getCanonicalUnitMeta(b.unitId || 'unit-4', b.courseId || 'course-uiux-101');

  return {
    ...b,
    id,
    _id: id,
    rubricId: b.rubricId?._id || b.rubricId || null,
    title: b.title || '',
    description: b.description || '',
    instructions: b.instructions || '',
    submissionInstructions: b.instructions || '',
    figmaGuidance: b.instructions || '',
    totalMarks: Number(b.totalMarks ?? 20),
    maxScore: Number(b.totalMarks ?? 20),
    deadline: b.deadline,
    dueDate,
    dueDateFormatted,
    status: mapBackendStatusToFrontend(b.status),
    requirements,
    courseId: b.courseId || unitMeta.courseId,
    courseTitle: b.courseTitle || unitMeta.courseTitle,
    cohort: b.cohort || unitMeta.cohort,
    unitId: b.unitId || unitMeta.unitId,
    unitNumber: b.unitNumber ?? unitMeta.unitNumber,
    unitTitle: b.unitTitle || unitMeta.unitTitle,
    sprint: b.assignmentType || b.sprint || `Sprint 0${b.unitNumber ?? unitMeta.unitNumber}`,
    phase: b.phase || unitMeta.phase,
    totalEnrolled: b.totalEnrolled ?? 28,
    submittedCount: b.submittedCount ?? 0,
    evaluatedCount: b.evaluatedCount ?? 0,
    pendingReviewCount: b.pendingReviewCount ?? 0,
  };
}

export function toBackendAssignment(f) {
  if (!f) return {};
  const status = mapFrontendStatusToBackend(f.status);
  const rawDeadline = f.deadline || f.dueDate;
  let deadline = rawDeadline;
  if (rawDeadline) {
    try {
      deadline = new Date(rawDeadline).toISOString();
    } catch {
      deadline = new Date(Date.now() + 7 * 86400000).toISOString();
    }
  } else {
    deadline = new Date(Date.now() + 7 * 86400000).toISOString();
  }

  const requirements = Array.isArray(f.requirements)
    ? f.requirements
        .map((r) => {
          if (typeof r === 'string') return r.trim();
          if (r && r.title) {
            return r.description ? `${r.title.trim()}: ${r.description.trim()}` : r.title.trim();
          }
          return '';
        })
        .filter(Boolean)
    : [];

  const totalMarks = Number(f.totalMarks ?? f.maxScore ?? 20);
  const unitMeta = getCanonicalUnitMeta(f.unitId || 'unit-4', f.courseId || 'course-uiux-101');

  const payload = {
    title: (f.title || '').trim(),
    description: (f.description || '').trim(),
    instructions: (f.submissionInstructions || f.instructions || f.figmaGuidance || '').trim(),
    requirements,
    assignmentType: f.sprint || f.assignmentType || `Sprint 0${unitMeta.unitNumber}`,
    courseId: unitMeta.courseId,
    courseTitle: f.courseTitle || unitMeta.courseTitle,
    cohort: f.cohort || unitMeta.cohort,
    unitId: unitMeta.unitId,
    unitNumber: unitMeta.unitNumber,
    unitTitle: f.unitTitle || unitMeta.unitTitle,
    phase: f.phase || unitMeta.phase,
    totalMarks: totalMarks > 0 ? totalMarks : 20,
    deadline,
    status,
  };

  if (f.rubricId !== undefined) {
    payload.rubricId = isValidMongoId(f.rubricId) ? f.rubricId : (f.rubricId === null || f.rubricId === '' ? null : undefined);
    if (payload.rubricId === undefined) delete payload.rubricId;
  }

  return payload;
}

export function fromBackendSubmission(s) {
  if (!s) return null;
  const id = s._id || s.id;
  const assignmentObj = s.assignmentId && typeof s.assignmentId === 'object' ? s.assignmentId : null;
  const assignmentId = assignmentObj?._id || assignmentObj?.id || s.assignmentId;
  const assignmentTitle = assignmentObj?.title || s.assignmentTitle || 'Studio Assignment';
  const maxScore = assignmentObj?.totalMarks || s.maxScore || 20;

  const studentObj = s.studentId && typeof s.studentId === 'object' ? s.studentId : null;
  const studentId = studentObj?._id || studentObj?.id || s.studentId;
  const studentName = studentObj?.name || s.studentName || 'Student';
  const studentEmail = studentObj?.email || s.studentEmail || '';

  const submittedAt = s.submittedAt || s.createdAt;
  let submittedAtFormatted = 'Recently';
  if (submittedAt) {
    try {
      submittedAtFormatted = new Date(submittedAt).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      submittedAtFormatted = String(submittedAt);
    }
  }

  const { status, evaluationStatus } = mapBackendSubmissionStatus(s.status);
  const normalizedEval = s.evaluation ? fromBackendEvaluation(s.evaluation) : null;
  const resolvedEvalId =
    (typeof s.evaluationId === 'object' ? s.evaluationId?._id || s.evaluationId?.id : s.evaluationId) ||
    normalizedEval?.id ||
    null;
  const isApproved =
    String(s.status || '').toLowerCase() === 'evaluated' ||
    normalizedEval?.evaluationStatus === 'FINALIZED' ||
    normalizedEval?.status === 'FINALIZED';
  const resolvedScore =
    s.score !== undefined && s.score !== null
      ? Number(s.score)
      : isApproved && normalizedEval
      ? normalizedEval.score
      : null;

  const deliverables = Array.isArray(s.deliverables) && s.deliverables.length > 0
    ? s.deliverables
    : [
        s.figmaUrl && { id: 'del-figma', name: 'Figma Prototype File', type: 'figma', url: s.figmaUrl, isSubmitted: true },
        s.figjamUrl && { id: 'del-figjam', name: 'FigJam User Flow & Journey Map', type: 'figjam', url: s.figjamUrl, isSubmitted: true },
        s.canvaUrl && { id: 'del-canva', name: 'Canva Design Presentation', type: 'canva', url: s.canvaUrl, isSubmitted: true },
        s.prototypeUrl && { id: 'del-proto', name: 'Interactive Prototype Link', type: 'prototype', url: s.prototypeUrl, isSubmitted: true },
        s.researchNotes && { id: 'del-res', name: 'Design Research Notes', type: 'notes', content: s.researchNotes, isSubmitted: true },
        s.persona && { id: 'del-persona', name: 'Target User Persona', type: 'persona', content: s.persona, isSubmitted: true },
        s.userFlow && { id: 'del-flow', name: 'User Flow Architecture', type: 'flow', content: s.userFlow, isSubmitted: true }
      ].filter(Boolean);

  return {
    ...s,
    id,
    _id: id,
    assignmentId,
    assignmentTitle,
    maxScore,
    studentId,
    studentName,
    studentEmail,
    studentAvatar: studentObj?.avatar || (typeof s.studentAvatar === 'string' && /^(https?:\/\/|data:image\/|\/)/i.test(s.studentAvatar) ? s.studentAvatar : ''),
    submittedAt,
    submittedAtFormatted,
    status: isApproved ? 'PUBLISHED' : (s.status ? status : 'SUBMITTED'),
    evaluationStatus: s.evaluationStatus || (isApproved ? 'EVALUATED' : evaluationStatus),
    evaluationId: resolvedEvalId,
    evaluation: normalizedEval || undefined,
    score: resolvedScore,
    deliverables,
    studentNotes: s.additionalNotes || s.researchNotes || s.studentNotes || '',
    figmaUrl: s.figmaUrl || '',
    figjamUrl: s.figjamUrl || '',
    canvaUrl: s.canvaUrl || '',
    prototypeUrl: s.prototypeUrl || '',
    researchNotes: s.researchNotes || '',
    persona: s.persona || '',
    userFlow: s.userFlow || '',
    additionalNotes: s.additionalNotes || '',
    alternativeEvidence: s.alternativeEvidence || null,
    courseTitle: assignmentObj?.courseTitle || s.courseTitle || 'UI/UX Product Design',
    unitId: assignmentObj?.unitId || s.unitId || 'unit-4',
    unitTitle: assignmentObj?.unitTitle || s.unitTitle || getCanonicalUnitMeta(assignmentObj?.unitId || s.unitId || 'unit-4').unitTitle,
    reviewer: s.reviewer || normalizedEval?.reviewer || 'Facilitator'
  };
}

export function toBackendSubmission(f) {
  if (!f) return {};
  const artifacts = f.artifacts || {};

  const researchParts = [
    artifacts.prototypeOverview,
    artifacts.interviewSurprises,
    artifacts.autoLayoutNotes,
    artifacts.motionType,
    artifacts.interactiveState
  ].filter(Boolean);

  const payload = {};
  const figma = f.figmaUrl || artifacts.figmaUrl;
  if (figma) payload.figmaUrl = figma.trim();

  const figjam = f.figjamUrl || artifacts.figJamUrl || artifacts.figjamUrl;
  if (figjam) payload.figjamUrl = figjam.trim();

  const canva = f.canvaUrl || artifacts.canvaUrl;
  if (canva) payload.canvaUrl = canva.trim();

  const proto = f.prototypeUrl || artifacts.prototypeUrl;
  if (proto) payload.prototypeUrl = proto.trim();

  const notes = f.researchNotes || (researchParts.length > 0 ? researchParts.join('\n\n') : '');
  if (notes) payload.researchNotes = notes.trim();

  const persona = f.persona || artifacts.personaDoc;
  if (persona) payload.persona = persona.trim();

  const flow = f.userFlow || artifacts.userFlowDoc;
  if (flow) payload.userFlow = flow.trim();

  const additional = f.additionalNotes || (Array.isArray(f.completedRequirements) && f.completedRequirements.length > 0
    ? `Completed: ${f.completedRequirements.join(', ')}`
    : '');
  if (additional) payload.additionalNotes = additional.trim();

  return payload;
}

export function fromBackendRubric(r) {
  if (!r) return null;
  const id = r._id || r.id;
  const totalMarks = Number(r.totalMarks ?? 20);
  const totalWeightage = Number(r.totalWeightage ?? 100);
  const assignmentObj = r.assignmentId && typeof r.assignmentId === 'object' ? r.assignmentId : null;
  const assignmentId = assignmentObj?._id || assignmentObj?.id || r.assignmentId || null;
  const assignmentTitle = assignmentObj?.title || r.assignmentTitle || (assignmentId ? 'Linked Assignment' : 'Reusable Library Rubric');

  return {
    ...r,
    id,
    _id: id,
    title: r.title || r.name || (assignmentObj?.title ? `${assignmentObj.title} Rubric` : 'Evaluation Rubric'),
    description: r.description || '',
    assignmentId,
    assignmentTitle,
    totalMarks,
    maxScore: totalMarks,
    totalWeightage,
    status: r.status ? String(r.status).toUpperCase() : 'PUBLISHED',
    criteria: Array.isArray(r.criteria)
      ? r.criteria.map((c, idx) => {
          const maxMarks = Number(c.maxMarks ?? c.marks ?? 5);
          const weightageVal = c.weightage !== undefined
            ? Number(c.weightage)
            : (c.weight ? Number(String(c.weight).replace('%', '')) : Math.round((maxMarks / (totalMarks || 1)) * 100));
          const weight = `${weightageVal}%`;

          return {
            ...c,
            id: c._id || c.id || `crit-${idx + 1}`,
            _id: c._id || c.id || `crit-${idx + 1}`,
            name: c.name || c.criterionName || c.title || `Criterion ${idx + 1}`,
            title: c.name || c.criterionName || c.title || `Criterion ${idx + 1}`,
            description: c.description || '',
            maxMarks,
            marks: maxMarks,
            weightage: weightageVal,
            weight,
            checks: Array.isArray(c.checks) ? c.checks : [],
            descriptors: Array.isArray(c.descriptors) ? c.descriptors : []
          };
        })
      : []
  };
}

export function toBackendRubric(r) {
  if (!r) return {};
  const count = (r.criteria && r.criteria.length) || 1;
  const criteria = Array.isArray(r.criteria)
    ? r.criteria.map((c, idx) => {
        const weightage = c.weightage !== undefined
          ? Number(c.weightage)
          : (c.weight ? Number(String(c.weight).replace('%', '')) : Math.round(100 / count));
        const maxMarks = Number(c.maxMarks ?? c.marks ?? c.maximumMarks ?? 5);
        return {
          name: (c.name || c.criterionName || c.title || `Criterion ${idx + 1}`).trim(),
          description: (c.description || '').trim(),
          maxMarks,
          weightage,
          checks: Array.isArray(c.checks) ? c.checks : (c.requirements || [])
        };
      })
    : [];

  const payload = {
    criteria,
    status: r.status || 'PUBLISHED',
  };

  if (r.title !== undefined || r.name !== undefined) {
    payload.title = String(r.title ?? r.name ?? '').trim();
  }
  if (r.description !== undefined) {
    payload.description = String(r.description || '').trim();
  }
  if (isValidMongoId(r.assignmentId)) {
    payload.assignmentId = r.assignmentId;
  }

  return payload;
}

export function mapBackendEvaluationStatus(status) {
  if (!status) return 'DRAFT';
  const s = String(status).toLowerCase();
  switch (s) {
    case 'approved':
      return 'FINALIZED';
    case 'ai_review_complete':
    case 'facilitator_review':
      return 'IN_REVIEW';
    case 'draft':
    default:
      return 'DRAFT';
  }
}

export function fromBackendEvaluation(raw, { forStudent = false } = {}) {
  if (!raw) return null;
  const e = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) && (raw.data._id || raw.data.id || raw.data.criteriaResults || raw.data.status) ? raw.data : raw;
  const id = e._id || e.id;
  const submissionId = e.submissionId?._id || e.submissionId;
  const assignmentId = e.assignmentId?._id || e.assignmentId;
  const studentId = e.studentId?._id || e.studentId;

  const isApproved = e.status === 'approved';
  // Final facilitator marks are the authorized score. Students only see approved final marks.
  const score = isApproved
    ? (e.finalMarks ?? e.facilitatorMarks ?? 0)
    : (forStudent ? 0 : (e.facilitatorMarks ?? e.aiSuggestedMarks ?? null));

  const maxScore = Number(e.assignmentId?.totalMarks || 20);
  const percentage = score !== null && maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;

  const status = mapBackendEvaluationStatus(e.status);

  const criteriaBreakdown = Array.isArray(e.criteriaResults)
    ? e.criteriaResults.map((cr, idx) => ({
        id: cr.criterionId || cr._id || `crit-${idx + 1}`,
        title: cr.criterionName || `Criterion ${idx + 1}`,
        name: cr.criterionName || `Criterion ${idx + 1}`,
        assessable: cr.assessable !== false && cr.awardedMarks !== null && cr.awardedMarks !== undefined,
        score: cr.awardedMarks ?? null,
        maxScore: cr.maxMarks ?? 5,
        status: cr.automatedStatus || 'PASS',
        requiredEvidence: cr.requiredEvidence || '',
        availableEvidence: cr.availableEvidence || '',
        evidenceRefs: Array.isArray(cr.evidenceRefs) ? cr.evidenceRefs : [],
        confidence: cr.confidence || '',
        feedback: cr.facilitatorComment || (forStudent ? '' : cr.automatedNotes) || '',
        evidence: {
          available: Boolean(cr.automatedNotes),
          component: cr.criterionName,
          observations: cr.automatedNotes ? [cr.automatedNotes] : []
        }
      }))
    : [];

  const parsedComments = parseStructuredFacilitatorComments(e.facilitatorComments || '');
  const strengthsList = !forStudent && Array.isArray(e.aiFeedback?.strengths) && e.aiFeedback.strengths.length > 0
    ? e.aiFeedback.strengths
    : parsedComments.strengths
    ? parsedComments.strengths.split(/\n+/).map(s => s.trim()).filter(Boolean)
    : [];
  const improvementsList = !forStudent && Array.isArray(e.aiFeedback?.improvements) && e.aiFeedback.improvements.length > 0
    ? e.aiFeedback.improvements
    : parsedComments.growthAreas
    ? parsedComments.growthAreas.split(/\n+/).map(s => s.trim()).filter(Boolean)
    : [];

  const feedbackSections = {
    generalFeedback: parsedComments.generalFeedback || e.facilitatorComments || '',
    facilitatorComments: parsedComments.generalFeedback || e.facilitatorComments || '',
    strengths: parsedComments.strengths || (!forStudent ? e.aiFeedback?.strengths?.join('\n') : '') || '',
    growthAreas: parsedComments.growthAreas || (!forStudent ? (e.aiFeedback?.improvements?.join('\n') || e.aiFeedback?.missingRequirements?.join('\n')) : '') || '',
    whatWentWell: strengthsList.length > 0 ? strengthsList : (e.facilitatorComments ? [e.facilitatorComments] : []),
    whatNeedsImprovement: improvementsList,
    whyItMatters: 'Criterion-level rubric feedback reflects the design standards for this sprint.',
    suggestedImprovements: improvementsList
  };

  const evaluatedDate = e.reviewedAt || e.updatedAt || e.createdAt;
  const evaluatedAtFormatted = evaluatedDate
    ? new Date(evaluatedDate).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      })
    : 'Recently';

  const hasActiveReEval = !forStudent && Boolean(e.reEvaluation?.isRequested);
  const hasResolvedReEval =
    e.reEvaluation?.status === 'COMPLETED' ||
    (Array.isArray(e.versions) && e.versions.length > 0 && isApproved && !hasActiveReEval);

  const effectiveUiStatus = hasActiveReEval
    ? 'RE_EVALUATION_REQUESTED'
    : hasResolvedReEval
    ? 'RE_EVALUATED'
    : isApproved
    ? 'FINALIZED'
    : (forStudent ? 'IN_REVIEW' : status);

  const mappedVersions = Array.isArray(e.versions)
    ? e.versions.map((v, vIdx) => {
        const vCriteria = Array.isArray(v.criteriaResults) ? v.criteriaResults : [];
        const vDate = v.reviewedAt || v.updatedAt || v.createdAt;
        return {
          versionNumber: v.versionNumber || vIdx + 1,
          score: v.finalMarks ?? 0,
          reviewer: v.reviewedBy?.name || 'Facilitator',
          evaluatedAt: vDate
            ? new Date(vDate).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })
            : null,
          generalFeedback: v.facilitatorComments || '',
          criteriaBreakdown: vCriteria.map((cr, idx) => ({
            id: cr.criterionId || cr._id || `crit-${idx + 1}`,
            name: cr.criterionName || `Criterion ${idx + 1}`,
            title: cr.criterionName || `Criterion ${idx + 1}`,
            score: cr.awardedMarks ?? 0,
            maxScore: cr.maxMarks ?? 10,
            feedback: cr.facilitatorComment || '',
          })),
          criterionScores: vCriteria.reduce((acc, cr) => {
            acc[cr.criterionId || cr.criterionName] = cr.awardedMarks;
            return acc;
          }, {}),
          criterionFeedback: vCriteria.reduce((acc, cr) => {
            acc[cr.criterionId || cr.criterionName] = cr.facilitatorComment || '';
            return acc;
          }, {}),
        };
      })
    : [];

  const baseResult = {
    ...e,
    id,
    _id: id,
    submissionId,
    assignmentId,
    studentId,
    score,
    maxScore,
    totalScore: score,
    percentage,
    status: effectiveUiStatus,
    evaluationStatus: effectiveUiStatus,
    gradeBadge: percentage >= 85 ? 'Exemplary' : percentage >= 70 ? 'Proficient' : 'Needs Revision',
    studentName: e.studentId?.name || 'Student',
    studentEmail: e.studentId?.email || '',
    studentAvatar: e.studentId?.avatar || '',
    reviewer: e.reviewedBy?.name || e.facilitatorName || 'Facilitator',
    assignmentTitle: e.assignmentId?.title || 'Studio Deliverable',
    unitTitle: e.assignmentId?.unitTitle || getCanonicalUnitMeta(e.assignmentId?.unitId || 'unit-4').unitTitle,
    courseTitle: e.assignmentId?.courseTitle || 'UI/UX Product Design',
    facilitator: {
      name: e.reviewedBy?.name || e.facilitatorName || 'Facilitator',
      role: 'Lead Facilitator',
      avatar: e.reviewedBy?.avatar || ''
    },
    criteriaBreakdown,
    criterionScores: (Array.isArray(e.criteriaResults) ? e.criteriaResults : []).reduce((acc, cr) => {
      acc[cr.criterionId || cr.criterionName] = cr.awardedMarks;
      return acc;
    }, {}),
    criterionFeedback: (Array.isArray(e.criteriaResults) ? e.criteriaResults : []).reduce((acc, cr) => {
      acc[cr.criterionId || cr.criterionName] = cr.facilitatorComment;
      return acc;
    }, {}),
    feedbackSections,
    generalFeedback: feedbackSections.generalFeedback,
    strengths: feedbackSections.strengths,
    growthAreas: feedbackSections.growthAreas,
    evaluatedAt: evaluatedAtFormatted,
    evaluationDate: evaluatedAtFormatted,
    finalizedAt: evaluatedAtFormatted,
    reviewedAt: e.reviewedAt,
    versions: mappedVersions,
    reEvaluation: e.reEvaluation || null,
  };

  // For students, never expose raw AI suggested marks or internal AI prompts
  if (!forStudent) {
    baseResult.aiSuggestedMarks = e.aiSuggestedMarks;
    baseResult.aiFeedback = e.aiFeedback;
    baseResult.pipelineVersion = e.pipelineVersion || (e.aiFeedback?.coverageSummary ? 2 : 1);
    baseResult.isLegacyDraft =
      !isApproved &&
      Boolean(e.aiFeedback || e.aiSuggestedMarks !== undefined) &&
      !e.aiFeedback?.coverageSummary &&
      (e.pipelineVersion || 1) < 2;
  }

  return baseResult;
}

export function toBackendEvaluation(data = {}, linkedCriteria = [], totalMarks = 20, isFinal = false) {
  const status = isFinal ? 'approved' : 'draft';
  const finalMarks = Number(data.totalScore ?? data.score ?? data.finalMarks ?? data.facilitatorMarks ?? 0);

  let criteriaResults = [];
  const criteriaToMap = (Array.isArray(linkedCriteria) && linkedCriteria.length > 0)
    ? linkedCriteria
    : (Array.isArray(data.criteria) && data.criteria.length > 0 ? data.criteria : []);

  if (criteriaToMap.length > 0) {
    criteriaResults = criteriaToMap.map((crit, idx) => {
      const critId = crit._id || crit.id || `crit-${idx + 1}`;
      const awarded = data.criterionScores?.[critId] !== undefined
        ? Number(data.criterionScores[critId])
        : Number(data.criterionScores?.[crit.name] ?? (crit.maxMarks || crit.marks || 5));
      const comment = data.criterionFeedback?.[critId] || data.criterionFeedback?.[crit.name] || '';
      const maxMarks = Number(crit.maxMarks ?? crit.marks ?? 5);
      const weightage = crit.weightage !== undefined
        ? Number(crit.weightage)
        : (crit.weight ? Number(String(crit.weight).replace('%', '')) : Math.round(100 / criteriaToMap.length));

      const resObj = {
        criterionName: crit.name || crit.title || `Criterion ${idx + 1}`,
        description: crit.description || '',
        maxMarks,
        awardedMarks: Number.isFinite(awarded) && awarded >= 0 ? awarded : 0,
        weightage,
        facilitatorComment: comment,
      };
      if (crit._id && String(crit._id).length === 24) {
        resObj.criterionId = crit._id;
      }
      return resObj;
    });
  } else if (data.criterionScores && Object.keys(data.criterionScores).length > 0) {
    criteriaResults = Object.entries(data.criterionScores).map(([key, score], idx) => ({
      criterionName: `Criterion ${idx + 1}`,
      maxMarks: 5,
      awardedMarks: Number(score) || 0,
      weightage: Math.round(100 / Object.keys(data.criterionScores).length),
      facilitatorComment: data.criterionFeedback?.[key] || ''
    }));
  }

  const comments = [
    data.generalFeedback,
    data.strengths ? `Strengths: ${data.strengths}` : '',
    data.growthAreas ? `Growth Areas: ${data.growthAreas}` : ''
  ].filter(Boolean).join('\n\n');

  const payload = {
    status,
    facilitatorMarks: finalMarks,
    finalMarks: isFinal ? finalMarks : undefined,
    facilitatorComments: comments || data.facilitatorComments || '',
    criteriaResults: criteriaResults.length > 0 ? criteriaResults : undefined,
  };

  if (data.aiSuggestedMarks !== undefined) {
    payload.aiSuggestedMarks = Number(data.aiSuggestedMarks);
  }
  if (data.aiFeedback) {
    payload.aiFeedback = data.aiFeedback;
  }

  return payload;
}

function isNetworkError(error) {
  return !error?.response || error.code === 'ERR_NETWORK' || error.code === 'ECONNABORTED' || error.code === 'ECONNREFUSED';
}

async function withFallbackAuth(apiCall, mockCall, opName) {
  try {
    const response = await apiCall();
    if (response?.data) return response.data;
  } catch (error) {
    if (!isNetworkError(error)) {
      throw error;
    }
    console.warn(`[Facilitator Auth] ${opName} backend unavailable. Initializing authenticated demo persona.`);
    return mockCall();
  }
  return mockCall();
}

export const facilitatorApi = {
  // =========================================================================
  // 1. AUTHENTICATION & PROFILE
  // =========================================================================
  login: async (email, password) => {
    return withFallbackAuth(
      () => apiClient.post('/auth/login', { email, password }),
      () => {
        const activeUser = {
          ...mockFacilitatorUser,
          email: email || mockFacilitatorUser.email
        };
        localStorage.setItem('barabari_facilitator_token', 'demo-token-rohan-2026');
        localStorage.setItem('barabari_facilitator_user', JSON.stringify(activeUser));
        return { user: activeUser, token: 'demo-token-rohan-2026' };
      },
      'Facilitator Login'
    );
  },

  getProfile: async () => {
    if (isDemoSession()) {
      const settings = getFacilitatorSettings();
      return settings.profile || mockFacilitatorUser;
    }
    const res = await apiClient.get('/auth/me', { role: 'facilitator' });
    const data = unwrapBackendData(res);
    return data?.user || data || getStoredFacilitatorProfile();
  },

  updateProfile: async (profileData) => {
    if (isDemoSession()) {
      const settings = getFacilitatorSettings();
      const updatedSettings = {
        ...settings,
        profile: {
          ...settings.profile,
          ...profileData
        }
      };
      saveFacilitatorSettings(updatedSettings);
      return updatedSettings.profile;
    }
    const currentSettings = await facilitatorApi.getSettings();
    const updatedSettings = {
      ...currentSettings,
      profile: {
        ...currentSettings.profile,
        ...profileData
      }
    };
    await facilitatorApi.saveSettings(updatedSettings);
    return updatedSettings.profile;
  },

  // =========================================================================
  // 2. ASSIGNMENTS (Real backend: /api/assignments)
  // =========================================================================
  getAssignments: async () => {
    if (isDemoSession()) {
      return getFacilitatorAssignments();
    }
    const res = await apiClient.get('/assignments', { role: 'facilitator' });
    const raw = unwrapBackendData(res);
    const list = Array.isArray(raw) ? raw : [];
    return list.map(fromBackendAssignment);
  },

  getAssignment: async (assignmentId) => {
    if (isDemoSession()) {
      const assignments = getFacilitatorAssignments();
      return assignments.find(a => a.id === assignmentId) || null;
    }
    if (!isValidMongoId(assignmentId)) {
      return null;
    }
    const res = await apiClient.get(`/assignments/${assignmentId}`, { role: 'facilitator' });
    return fromBackendAssignment(unwrapBackendData(res));
  },

  createAssignment: async (assignmentData) => {
    if (isDemoSession()) {
      const created = mockCreateAssignment(assignmentData);
      notifyFacilitatorDataChanged();
      return created;
    }
    const payload = toBackendAssignment(assignmentData);
    const res = await apiClient.post('/assignments', payload, { role: 'facilitator' });
    const created = fromBackendAssignment(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return created;
  },

  updateAssignment: async (id, assignmentData) => {
    if (isDemoSession()) {
      const updated = mockUpdateAssignment(id, assignmentData);
      notifyFacilitatorDataChanged();
      return updated;
    }
    if (!isValidMongoId(id)) {
      throw new Error('Invalid assignment ID');
    }
    const payload = toBackendAssignment(assignmentData);
    const res = await apiClient.put(`/assignments/${id}`, payload, { role: 'facilitator' });
    const updated = fromBackendAssignment(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return updated;
  },

  saveAssignment: async (assignmentData) => {
    if (assignmentData.id && !assignmentData.id.startsWith('temp-')) {
      return facilitatorApi.updateAssignment(assignmentData.id, assignmentData);
    }
    return facilitatorApi.createAssignment(assignmentData);
  },

  toggleAssignmentStatus: async (assignmentId, nextStatus) => {
    if (isDemoSession()) {
      const updated = mockToggleAssignmentStatus(assignmentId, nextStatus);
      notifyFacilitatorDataChanged();
      return updated;
    }
    if (!isValidMongoId(assignmentId)) {
      throw new Error('Invalid assignment ID');
    }
    const res = await apiClient.put(`/assignments/${assignmentId}`, {
      status: mapFrontendStatusToBackend(nextStatus)
    }, { role: 'facilitator' });
    const updated = fromBackendAssignment(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return updated;
  },

  deleteAssignment: async (assignmentId) => {
    if (isDemoSession()) {
      const out = mockDeleteAssignment(assignmentId);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(assignmentId)) {
      throw new Error('Invalid assignment ID');
    }
    const res = await apiClient.delete(`/assignments/${assignmentId}`, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  getCourses: async () => {
    if (isDemoSession()) {
      return CANONICAL_COURSES;
    }
    const res = await apiClient.get('/curriculum/courses', { role: 'facilitator' });
    const data = unwrapBackendData(res);
    return Array.isArray(data) ? data : CANONICAL_COURSES;
  },

  // =========================================================================
  // 3. RUBRICS (Real backend: /api/rubrics and /api/assignments/:assignmentId/rubric)
  // =========================================================================
  getRubrics: async () => {
    if (isDemoSession()) {
      return getFacilitatorRubrics();
    }
    const res = await apiClient.get('/rubrics', { role: 'facilitator' });
    const raw = unwrapBackendData(res);
    const list = Array.isArray(raw) ? raw : [];
    return list.map(fromBackendRubric);
  },

  getRubric: async (rubricOrAssignmentId) => {
    if (isDemoSession()) {
      const rubrics = getFacilitatorRubrics();
      return rubrics.find(r => r.id === rubricOrAssignmentId || r.assignmentId === rubricOrAssignmentId) || null;
    }
    if (!isValidMongoId(rubricOrAssignmentId)) {
      return null;
    }
    try {
      const res = await apiClient.get(`/rubrics/${rubricOrAssignmentId}`, { role: 'facilitator' });
      return fromBackendRubric(unwrapBackendData(res));
    } catch (err) {
      if (err?.response?.status === 404) {
        const res = await apiClient.get(`/assignments/${rubricOrAssignmentId}/rubric`, { role: 'facilitator' });
        return fromBackendRubric(unwrapBackendData(res));
      }
      throw err;
    }
  },

  createRubric: async (rubricData) => {
    if (isDemoSession()) {
      const created = mockCreateRubric(rubricData);
      notifyFacilitatorDataChanged();
      return created;
    }
    const payload = toBackendRubric(rubricData);
    const res = await apiClient.post('/rubrics', payload, { role: 'facilitator' });
    const created = fromBackendRubric(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return created;
  },

  updateRubric: async (id, rubricData) => {
    if (isDemoSession()) {
      const updated = mockUpdateRubric(id, rubricData);
      notifyFacilitatorDataChanged();
      return updated;
    }
    if (!isValidMongoId(id)) {
      throw new Error('Invalid rubric ID');
    }
    const payload = toBackendRubric(rubricData);
    const res = await apiClient.put(`/rubrics/${id}`, payload, { role: 'facilitator' });
    const updated = fromBackendRubric(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return updated;
  },

  saveRubric: async (rubricData) => {
    if (rubricData.id && !rubricData.id.startsWith('temp-')) {
      return facilitatorApi.updateRubric(rubricData.id, rubricData);
    }
    return facilitatorApi.createRubric(rubricData);
  },

  toggleRubricStatus: async (rubricId, nextStatus) => {
    if (isDemoSession()) {
      const updated = mockToggleRubricStatus(rubricId, nextStatus);
      notifyFacilitatorDataChanged();
      return updated;
    }
    if (!isValidMongoId(rubricId)) {
      throw new Error('Invalid rubric ID');
    }
    const res = await apiClient.patch(`/rubrics/${rubricId}/status`, { status: nextStatus }, { role: 'facilitator' });
    const updated = fromBackendRubric(unwrapBackendData(res));
    notifyFacilitatorDataChanged();
    return updated;
  },

  deleteRubric: async (rubricOrAssignmentId) => {
    if (isDemoSession()) {
      const out = mockDeleteRubric(rubricOrAssignmentId);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(rubricOrAssignmentId)) {
      throw new Error('Invalid rubric ID');
    }
    const res = await apiClient.delete(`/rubrics/${rubricOrAssignmentId}`, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  // =========================================================================
  // 4. SUBMISSIONS & GRADING QUEUE (Backend: /api/assignments/:id/submissions, /api/submissions/:id)
  // =========================================================================
  getSubmissions: async (params = {}) => {
    if (isDemoSession()) {
      let subs = getFacilitatorSubmissions();
      if (params.assignmentId && params.assignmentId !== 'ALL') {
        subs = subs.filter(s => s.assignmentId === params.assignmentId);
      }
      if (params.status && params.status !== 'ALL') {
        subs = subs.filter(s => s.evaluationStatus === params.status);
      }
      return subs;
    }

    if (params.assignmentId && params.assignmentId !== 'ALL') {
      if (!isValidMongoId(params.assignmentId)) {
        return [];
      }
      const res = await apiClient.get(`/assignments/${params.assignmentId}/submissions`, { role: 'facilitator' });
      const raw = unwrapBackendData(res);
      const list = Array.isArray(raw) ? raw : [];
      return deduplicateClientSubmissions(list.map(fromBackendSubmission));
    }

    // Real-backend mode: retrieve facilitator's assignments then their submissions
    const asgRes = await apiClient.get('/assignments', { role: 'facilitator' });
    const rawAsgs = unwrapBackendData(asgRes);
    const assignments = Array.isArray(rawAsgs) ? rawAsgs : [];
    if (assignments.length === 0) return [];

    const batches = await Promise.all(
      assignments.map(async (asg) => {
        const asgId = asg._id || asg.id;
        if (!isValidMongoId(asgId)) return [];
        try {
          const res = await apiClient.get(`/assignments/${asgId}/submissions`, { role: 'facilitator' });
          const rawSubs = unwrapBackendData(res);
          const list = Array.isArray(rawSubs) ? rawSubs : [];
          return list.map(s => fromBackendSubmission({ ...s, assignmentId: asg }));
        } catch (err) {
          if (err?.response?.status === 404) return [];
          throw err;
        }
      })
    );
    const flattened = deduplicateClientSubmissions(batches.flat());
    if (params.status && params.status !== 'ALL') {
      return flattened.filter(s => s.evaluationStatus === params.status);
    }
    return flattened;
  },

  getSubmission: async (submissionId) => {
    if (isDemoSession()) {
      const subs = getFacilitatorSubmissions();
      return subs.find(s => s.id === submissionId) || null;
    }
    if (!isValidMongoId(submissionId)) {
      return null;
    }
    const res = await apiClient.get(`/submissions/${submissionId}`, { role: 'facilitator' });
    return fromBackendSubmission(unwrapBackendData(res));
  },

  returnSubmission: async (submissionId, reason) => {
    if (isDemoSession()) {
      const out = mockReturnSubmission(submissionId, reason);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }
    const res = await apiClient.post(`/submissions/${submissionId}/return`, { reason }, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  uploadAlternativeEvidence: async (submissionId, file) => {
    if (isDemoSession()) {
      throw new Error('Alternative evidence upload requires a live backend session');
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }
    if (!file) {
      throw new Error('Please choose a .zip or .json Figma plugin evidence package');
    }

    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const base64Data = btoa(binary);

    const res = await apiClient.post(
      `/submissions/${submissionId}/alternative-evidence`,
      {
        fileName: file.name,
        contentType: file.type || 'application/octet-stream',
        base64Data,
      },
      { role: 'facilitator', timeout: 60000 }
    );
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  // =========================================================================
  // 5. EVALUATIONS (Real backend: POST /submissions/:id/ai-draft, POST /submissions/:id/evaluation, GET /submissions/:id/evaluation, PUT /evaluations/:id)
  // =========================================================================
  generateAiDraft: async (submissionId, options = {}) => {
    if (isDemoSession()) {
      return {
        aiSuggestedMarks: 17,
        score: 17,
        aiFeedback: {
          strengths: [
            'Clear interactive workflow with proper Figma layout hierarchy',
            'Thorough mapping of user decision paths and interaction branches',
            'Strong visual hierarchy and consistent spacing'
          ],
          missingRequirements: [
            'Further explore edge cases and accessibility contrast ratios (WCAG AAA)'
          ],
          improvements: [
            'Include annotated states for hover, error, and empty views in primary wireframes'
          ],
          criterionObservations: []
        },
        criteriaBreakdown: []
      };
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }
    const res = await apiClient.post(
      `/submissions/${submissionId}/ai-draft`,
      {
        preferUploadedEvidence: Boolean(options?.preferUploadedEvidence),
        forceRefresh: Boolean(options?.forceRefresh),
      },
      { role: 'facilitator', timeout: 90000 }
    );
    return fromBackendEvaluation(unwrapBackendData(res));
  },

  getSubmissionEvaluation: async (submissionId) => {
    if (isDemoSession()) {
      const evals = getFacilitatorEvaluations();
      return evals.find(e => e.submissionId === submissionId) || null;
    }
    if (!isValidMongoId(submissionId)) {
      return null;
    }
    try {
      const res = await apiClient.get(`/submissions/${submissionId}/evaluation`, { role: 'facilitator' });
      return fromBackendEvaluation(unwrapBackendData(res));
    } catch (err) {
      if (err?.response?.status === 404) return null;
      throw err;
    }
  },

  saveEvaluationDraft: async (submissionId, draftData = {}) => {
    if (isDemoSession()) {
      const submissions = getFacilitatorSubmissions();
      const index = submissions.findIndex(s => s.id === submissionId);
      if (index === -1) return null;
      const updated = {
        ...submissions[index],
        evaluationStatus: 'IN_REVIEW',
        evaluation: {
          ...(submissions[index].evaluation || {}),
          ...draftData,
          status: 'IN_REVIEW'
        }
      };
      submissions[index] = updated;
      saveFacilitatorSubmissions(submissions);
      notifyFacilitatorDataChanged();
      return updated;
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }

    let existingId = null;
    try {
      const checkRes = await apiClient.get(`/submissions/${submissionId}/evaluation`, { role: 'facilitator' });
      const checkData = unwrapBackendData(checkRes);
      if (checkData?._id || checkData?.id) {
        existingId = checkData._id || checkData.id;
      }
    } catch {
      existingId = null;
    }

    let criteria = draftData.criteria || [];
    if (criteria.length === 0) {
      try {
        const checkSub = await apiClient.get(`/submissions/${submissionId}`, { role: 'facilitator' });
        const subData = unwrapBackendData(checkSub);
        const asgId = subData?.assignmentId?._id || subData?.assignmentId;
        if (asgId && isValidMongoId(asgId)) {
          const rRes = await apiClient.get(`/assignments/${asgId}/rubric`, { role: 'facilitator' });
          const rData = unwrapBackendData(rRes);
          if (rData?.criteria) criteria = rData.criteria;
        }
      } catch {
        // criteria fallback handled by toBackendEvaluation
      }
    }
    const payload = toBackendEvaluation(draftData, criteria, draftData.maxScore || 20, false);

    let res;
    if (existingId) {
      res = await apiClient.put(`/evaluations/${existingId}`, payload, { role: 'facilitator' });
    } else {
      try {
        res = await apiClient.post(`/submissions/${submissionId}/evaluation`, payload, { role: 'facilitator' });
      } catch (postErr) {
        if (postErr.response?.status === 409) {
          const fetchRes = await apiClient.get(`/submissions/${submissionId}/evaluation`, { role: 'facilitator' });
          const fetchData = unwrapBackendData(fetchRes);
          const foundId = fetchData?._id || fetchData?.id;
          res = await apiClient.put(`/evaluations/${foundId}`, payload, { role: 'facilitator' });
        } else {
          throw postErr;
        }
      }
    }
    notifyFacilitatorDataChanged();
    const savedEval = fromBackendEvaluation(unwrapBackendData(res));
    return {
      ...savedEval,
      submissionId,
      evaluationId: savedEval.id,
      evaluationStatus: 'IN_REVIEW',
      evaluation: savedEval
    };
  },

  finalizeEvaluation: async (submissionId, evaluationData = {}) => {
    if (isDemoSession()) {
      const out = mockFinalizeEvaluation(submissionId, evaluationData);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(submissionId)) {
      throw new Error('Invalid submission ID');
    }

    let existingId = null;
    try {
      const checkRes = await apiClient.get(`/submissions/${submissionId}/evaluation`, { role: 'facilitator' });
      const checkData = unwrapBackendData(checkRes);
      if (checkData?._id || checkData?.id) {
        existingId = checkData._id || checkData.id;
      }
    } catch {
      existingId = null;
    }

    let criteria = evaluationData.criteria || [];
    if (criteria.length === 0) {
      try {
        const checkSub = await apiClient.get(`/submissions/${submissionId}`, { role: 'facilitator' });
        const subData = unwrapBackendData(checkSub);
        const asgId = subData?.assignmentId?._id || subData?.assignmentId;
        if (asgId && isValidMongoId(asgId)) {
          const rRes = await apiClient.get(`/assignments/${asgId}/rubric`, { role: 'facilitator' });
          const rData = unwrapBackendData(rRes);
          if (rData?.criteria) criteria = rData.criteria;
        }
      } catch {
        // criteria fallback handled by toBackendEvaluation
      }
    }
    const payload = toBackendEvaluation(evaluationData, criteria, evaluationData.maxScore || 20, true);

    let res;
    if (existingId) {
      res = await apiClient.put(`/evaluations/${existingId}`, payload, { role: 'facilitator' });
    } else {
      try {
        res = await apiClient.post(`/submissions/${submissionId}/evaluation`, payload, { role: 'facilitator' });
      } catch (postErr) {
        if (postErr.response?.status === 409) {
          const fetchRes = await apiClient.get(`/submissions/${submissionId}/evaluation`, { role: 'facilitator' });
          const fetchData = unwrapBackendData(fetchRes);
          const foundId = fetchData?._id || fetchData?.id;
          res = await apiClient.put(`/evaluations/${foundId}`, payload, { role: 'facilitator' });
        } else {
          throw postErr;
        }
      }
    }
    notifyFacilitatorDataChanged();
    const savedEval = fromBackendEvaluation(unwrapBackendData(res));
    return {
      ...savedEval,
      submissionId,
      evaluationId: savedEval.id,
      status: 'PUBLISHED',
      evaluationStatus: 'EVALUATED',
      score: savedEval.score,
      evaluation: savedEval
    };
  },

  getEvaluations: async (params = {}) => {
    if (isDemoSession()) {
      let evals = getFacilitatorEvaluations();
      if (params.assignmentId && params.assignmentId !== 'ALL') {
        evals = evals.filter(e => e.assignmentId === params.assignmentId);
      }
      if (params.status && params.status !== 'ALL') {
        evals = evals.filter(e => e.status === params.status);
      }
      return evals;
    }

    const asgRes = await apiClient.get('/assignments', { role: 'facilitator' });
    const rawAsgs = unwrapBackendData(asgRes);
    const assignments = Array.isArray(rawAsgs) ? rawAsgs : [];
    if (assignments.length === 0) return [];

    const evalsList = [];
    for (const asg of assignments) {
      const asgId = asg._id || asg.id;
      if (!isValidMongoId(asgId)) continue;
      let subs = [];
      try {
        const subRes = await apiClient.get(`/assignments/${asgId}/submissions`, { role: 'facilitator' });
        const rawSubs = unwrapBackendData(subRes);
        subs = Array.isArray(rawSubs) ? rawSubs : [];
      } catch (err) {
        if (err?.response?.status === 404) continue;
        throw err;
      }

      for (const sub of subs) {
        const subId = sub._id || sub.id;
        if (!isValidMongoId(subId)) continue;
        try {
          const evRes = await apiClient.get(`/submissions/${subId}/evaluation`, { role: 'facilitator' });
          const evData = unwrapBackendData(evRes);
          if (evData) {
            evalsList.push(fromBackendEvaluation({
              ...evData,
              assignmentId: asg,
              studentId: sub.studentId
            }));
          }
        } catch (err) {
          if (err?.response?.status === 404) continue;
          throw err;
        }
      }
    }

    let evals = evalsList;
    if (params.assignmentId && params.assignmentId !== 'ALL') {
      evals = evals.filter(e => e.assignmentId === params.assignmentId);
    }
    if (params.status && params.status !== 'ALL') {
      evals = evals.filter(e => e.status === params.status);
    }
    return evals;
  },

  getEvaluation: async (evaluationId) => {
    if (isDemoSession()) {
      return mockGetEvaluationById(evaluationId);
    }
    if (!isValidMongoId(evaluationId)) {
      return null;
    }
    try {
      const res = await apiClient.get(`/evaluations/${evaluationId}`, { role: 'facilitator' });
      return fromBackendEvaluation(unwrapBackendData(res));
    } catch (err) {
      if (err?.response?.status === 404) {
        const res = await apiClient.get(`/submissions/${evaluationId}/evaluation`, { role: 'facilitator' });
        return fromBackendEvaluation(unwrapBackendData(res));
      }
      throw err;
    }
  },

  updateEvaluation: async (id, updates) => {
    if (isDemoSession()) {
      return mockGetEvaluationById(id);
    }
    if (!isValidMongoId(id)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.put(`/evaluations/${id}`, updates, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return fromBackendEvaluation(unwrapBackendData(res));
  },

  getReEvaluationRequests: async () => {
    if (isDemoSession()) {
      return mockGetReEvaluationRequests();
    }
    const res = await apiClient.get('/re-evaluations', { role: 'facilitator' });
    const data = unwrapBackendData(res);
    return Array.isArray(data) ? data : [];
  },

  approveReEvaluation: async (evaluationId, facilitatorNotes = '') => {
    if (isDemoSession()) {
      const out = mockApproveReEvaluation(evaluationId, facilitatorNotes);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(evaluationId)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.post(`/re-evaluations/${evaluationId}/approve`, { facilitatorNotes }, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  rejectReEvaluation: async (evaluationId, declineReason) => {
    if (isDemoSession()) {
      const out = mockRejectReEvaluation(evaluationId, declineReason);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(evaluationId)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.post(`/re-evaluations/${evaluationId}/reject`, { declineReason }, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  finalizeReEvaluation: async (evaluationId, resolutionData) => {
    if (isDemoSession()) {
      const out = mockFinalizeReEvaluation(evaluationId, resolutionData);
      notifyFacilitatorDataChanged();
      return out;
    }
    if (!isValidMongoId(evaluationId)) {
      throw new Error('Invalid evaluation ID');
    }
    const res = await apiClient.post(`/re-evaluations/${evaluationId}/finalize`, resolutionData, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  runAiReevaluation: async (requestId, options = {}) => {
    if (isDemoSession()) {
      throw new Error('AI re-evaluation is only available in live backend mode.');
    }
    if (!isValidMongoId(requestId)) {
      throw new Error('Invalid re-evaluation request ID');
    }
    const res = await apiClient.post(
      `/re-evaluations/${requestId}/ai-reassess`,
      {
        preferUploadedEvidence: Boolean(options?.preferUploadedEvidence),
        forceRefresh: Boolean(options?.forceRefresh),
      },
      { role: 'facilitator', timeout: 90000 }
    );
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  // =========================================================================
  // 6. BATCH EVALUATION ASSISTANT (Durable MongoDB persistence in real mode)
  // =========================================================================
  getBatches: async (params = {}) => {
    if (isDemoSession()) {
      return getFacilitatorBatches();
    }
    const query = params?.assignmentId && isValidMongoId(params.assignmentId)
      ? `?assignmentId=${params.assignmentId}`
      : '';
    const res = await apiClient.get(`/batches${query}`, { role: 'facilitator' });
    const raw = unwrapBackendData(res);
    const list = Array.isArray(raw) ? raw : [];
    return list.map(fromBackendBatch);
  },

  getBatch: async (batchId) => {
    if (isDemoSession()) {
      const list = getFacilitatorBatches();
      return list.find(b => b.id === batchId) || null;
    }
    if (!isValidMongoId(batchId)) return null;
    const res = await apiClient.get(`/batches/${batchId}`, { role: 'facilitator' });
    return fromBackendBatch(unwrapBackendData(res));
  },

  createBatch: async (batchData) => {
    if (isDemoSession()) {
      return mockCreateFacilitatorBatch(batchData);
    }
    const res = await apiClient.post('/batches', {
      assignmentId: batchData.assignmentId,
      submissionIds: batchData.submissionIds,
      reevaluationRequestIds: batchData.reevaluationRequestIds,
      batchMode: batchData.batchMode || 'initial',
      batchName: batchData.batchName
    }, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return fromBackendBatch(unwrapBackendData(res));
  },

  updateBatch: async (batchId, updates) => {
    if (isDemoSession()) {
      return mockUpdateFacilitatorBatch(batchId, updates);
    }
    if (!isValidMongoId(batchId)) {
      throw new Error('Invalid batch ID');
    }
    const res = await apiClient.patch(`/batches/${batchId}`, updates, { role: 'facilitator' });
    return fromBackendBatch(unwrapBackendData(res));
  },

  processBatchItem: async (batchId, submissionId, options = {}) => {
    if (isDemoSession()) {
      return null;
    }
    if (!isValidMongoId(batchId) || !isValidMongoId(submissionId)) {
      throw new Error('Invalid batch or submission ID');
    }
    try {
      const res = await apiClient.post(
        `/batches/${batchId}/process-item`,
        {
          submissionId,
          reevaluationRequestId: options?.reevaluationRequestId || undefined,
          preferUploadedEvidence: Boolean(options?.preferUploadedEvidence),
          forceRefresh: Boolean(options?.forceRefresh),
        },
        { role: 'facilitator', timeout: 90000 }
      );
      notifyFacilitatorDataChanged();
      return fromBackendBatch(unwrapBackendData(res));
    } catch (err) {
      const hydrated = err?.response?.data?.data ? fromBackendBatch(err.response.data.data) : null;
      const wrapped = new Error(err?.response?.data?.message || err.userFriendlyMessage || err.message || 'AI evaluation failed');
      wrapped.batch = hydrated;
      wrapped.errorCategory = err?.response?.data?.errorCategory || '';
      wrapped.errorDetails = err?.response?.data?.errorDetails || '';
      wrapped.response = err?.response;
      throw wrapped;
    }
  },

  startBatch: async (batchId, options = {}) => {
    if (isDemoSession()) return null;
    if (!isValidMongoId(batchId)) throw new Error('Invalid batch ID');
    const res = await apiClient.post(
      `/batches/${batchId}/start`,
      {
        includeFailed: Boolean(options?.includeFailed),
        preferUploadedEvidence: Boolean(options?.preferUploadedEvidence),
        forceRefresh: Boolean(options?.forceRefresh),
      },
      { role: 'facilitator' }
    );
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  getBatchProgress: async (batchId) => {
    if (isDemoSession()) return null;
    if (!isValidMongoId(batchId)) throw new Error('Invalid batch ID');
    const res = await apiClient.get(`/batches/${batchId}/progress`, { role: 'facilitator' });
    return unwrapBackendData(res);
  },

  pauseBatch: async (batchId) => {
    if (isDemoSession()) return null;
    if (!isValidMongoId(batchId)) throw new Error('Invalid batch ID');
    const res = await apiClient.post(`/batches/${batchId}/pause`, {}, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  resumeBatch: async (batchId) => {
    if (isDemoSession()) return null;
    if (!isValidMongoId(batchId)) throw new Error('Invalid batch ID');
    const res = await apiClient.post(`/batches/${batchId}/resume`, {}, { role: 'facilitator' });
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  retryBatch: async (batchId, options = {}) => {
    if (isDemoSession()) return null;
    if (!isValidMongoId(batchId)) throw new Error('Invalid batch ID');
    const res = await apiClient.post(
      `/batches/${batchId}/retry`,
      {
        submissionIds: Array.isArray(options?.submissionIds) ? options.submissionIds : undefined,
        preferUploadedEvidence: Boolean(options?.preferUploadedEvidence),
        forceRefresh: Boolean(options?.forceRefresh),
      },
      { role: 'facilitator' }
    );
    notifyFacilitatorDataChanged();
    return unwrapBackendData(res);
  },

  // =========================================================================
  // 7. SETTINGS & PREFERENCES (User-scoped real profile/prefs; mock only in demo mode)
  // =========================================================================
  getSettings: async () => {
    if (isDemoSession()) {
      return getFacilitatorSettings();
    }
    const storedUser = getStoredFacilitatorProfile() || {};
    const base = buildRealSettingsFromUser(storedUser);
    try {
      const raw = localStorage.getItem(getRealSettingsKey());
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      return {
        profile: { ...base.profile, ...(parsed.profile || {}) },
        evaluation: { ...base.evaluation, ...(parsed.evaluation || {}) },
        notifications: { ...base.notifications, ...(parsed.notifications || {}) },
        interface: { ...base.interface, ...(parsed.interface || {}) }
      };
    } catch {
      return base;
    }
  },

  saveSettings: async (settings) => {
    if (isDemoSession()) {
      saveFacilitatorSettings(settings);
      return settings;
    }
    try {
      localStorage.setItem(getRealSettingsKey(), JSON.stringify(settings));
      if (settings.profile) {
        const storedUser = getStoredFacilitatorProfile();
        if (storedUser) {
          localStorage.setItem(
            'barabari_facilitator_user',
            JSON.stringify({ ...storedUser, ...settings.profile })
          );
        }
      }
    } catch {
      // ignore storage errors
    }
    return settings;
  },

  resetSettings: async () => {
    if (isDemoSession()) {
      return resetFacilitatorSettings();
    }
    const storedUser = getStoredFacilitatorProfile() || {};
    const fresh = buildRealSettingsFromUser(storedUser);
    try {
      localStorage.setItem(getRealSettingsKey(), JSON.stringify(fresh));
    } catch {
      // ignore storage errors
    }
    return fresh;
  }
};

export default facilitatorApi;
