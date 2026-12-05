/**
 * Canonical Curriculum Source of Truth
 * Shared identically by Facilitator and Student portals and aligned with backend/config/curriculum.js.
 */

export const DEFAULT_COURSE_ID = 'course-uiux-101';
export const DEFAULT_COHORT = 'Cohort 4';

export const CANONICAL_COURSES = [
  {
    id: 'course-uiux-101',
    title: 'UI/UX Product Design',
    code: 'BC-UIUX-101',
    cohort: 'Cohort 4',
    phase: 'Cohort 4 • UI/UX Product Design',
    description:
      'Master human-centered product design, design systems, generative research, and high-fidelity interactive prototyping.',
    totalUnits: 6,
    facilitator: {
      name: 'Rohan Mehta',
      role: 'Lead Design Facilitator',
      avatar:
        'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=150&auto=format&fit=crop&q=80',
    },
    units: [
      {
        id: 'unit-1',
        unitNumber: 1,
        title: 'Generative User Research & Problem Discovery',
        shortTitle: 'Generative User Research',
        phase: 'Research & Empathy',
        description:
          'Interviewing users, uncovering cognitive biases, diagnosing root friction, and building actionable personas.',
        objective:
          'Learn how to listen without leading, uncover unarticulated friction, and document unexpected behavioral patterns.',
      },
      {
        id: 'unit-2',
        unitNumber: 2,
        title: 'Information Architecture & Journey Mapping',
        shortTitle: 'Information Architecture',
        phase: 'Information Architecture',
        description:
          'User journeys, service blueprints, identifying friction drop-offs, and micro-flows.',
        objective:
          'Develop rigorous heuristic analysis capabilities and visual journey mapping skills.',
      },
      {
        id: 'unit-3',
        unitNumber: 3,
        title: 'Visual Design Rigor & Pixel Recreation',
        shortTitle: 'Visual Design Rigor',
        phase: 'Visual Execution',
        description:
          'Design tokens, typography scales, 8pt spatial rhythm, nested auto-layout, and pixel precision.',
        objective:
          'Achieve mastery over Figma auto-layout, spacing variables, component typography, and pixel fidelity.',
      },
      {
        id: 'unit-4',
        unitNumber: 4,
        title: 'Interactive Prototyping & Motion Easing',
        shortTitle: 'Interactive Prototyping',
        phase: 'Phase 2 • Interactive Prototyping',
        description:
          'State transitions, smart animation, gestures, micro-feedback, and interactive prototype routing.',
        objective:
          'Demonstrate functional interaction design, purpose-driven micro-motion, and robust prototype navigation.',
      },
      {
        id: 'unit-5',
        unitNumber: 5,
        title: 'Design Systems & Component Libraries',
        shortTitle: 'Design Systems',
        phase: 'Phase 3 • Design Systems',
        description:
          'Multi-brand component tokens, accessible states, slot architecture, and reusable component documentation.',
        objective:
          'Establish scalable semantic tokens, accessible component variants, and design system usage guidelines.',
      },
      {
        id: 'unit-6',
        unitNumber: 6,
        title: 'AI Product Design & Capstone',
        shortTitle: 'AI Product & Capstone',
        phase: 'Phase 4 • Product Capstone',
        description:
          'Design hand-off, edge cases, responsive breakpoint choreography, and AI-native product launch readiness.',
        objective:
          'Master responsive storytelling, value proposition hierarchy, and production readiness.',
      },
    ],
  },
];

export function findCanonicalCourse(courseId = DEFAULT_COURSE_ID) {
  return CANONICAL_COURSES.find((c) => c.id === courseId) || CANONICAL_COURSES[0];
}

export function findCanonicalUnit(unitId, courseId = null) {
  if (!unitId) return null;
  const courses = courseId
    ? [CANONICAL_COURSES.find((c) => c.id === courseId)].filter(Boolean)
    : CANONICAL_COURSES;
  for (const course of courses) {
    const unitIndex = course.units.findIndex((u) => u.id === unitId);
    if (unitIndex !== -1) {
      return { course, unit: course.units[unitIndex], unitIndex };
    }
  }
  return null;
}

export function getCanonicalUnitMeta(unitId = 'unit-4', courseId = DEFAULT_COURSE_ID) {
  const found = findCanonicalUnit(unitId, courseId) || findCanonicalUnit('unit-4');
  return {
    courseId: found.course.id,
    courseTitle: found.course.title,
    cohort: found.course.cohort,
    unitId: found.unit.id,
    unitNumber: found.unit.unitNumber,
    unitTitle: found.unit.title,
    phase: found.unit.phase,
  };
}
