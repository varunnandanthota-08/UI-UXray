import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { FacilitatorAuthProvider } from './context/FacilitatorAuthContext';

// Common Auth & Shell Layouts
import CommonLogin from './pages/auth/Login';
import CommonSignup from './pages/auth/Signup';
import StudentLayout from './components/student/StudentLayout';
import FacilitatorLayout from './components/facilitator/FacilitatorLayout';

// Lazy-loaded Student Pages
const Dashboard = lazy(() => import('./pages/student/Dashboard'));
const Courses = lazy(() => import('./pages/student/Courses'));
const CourseDetails = lazy(() => import('./pages/student/CourseDetails'));
const UnitDetails = lazy(() => import('./pages/student/UnitDetails'));
const AssignmentDetails = lazy(() => import('./pages/student/AssignmentDetails'));
const SubmitAssignment = lazy(() => import('./pages/student/SubmitAssignment'));
const Submissions = lazy(() => import('./pages/student/Submissions'));
const SubmissionDetails = lazy(() => import('./pages/student/SubmissionDetails'));
const EvaluationDetails = lazy(() => import('./pages/student/EvaluationDetails'));
const ReEvaluation = lazy(() => import('./pages/student/ReEvaluation'));
const Profile = lazy(() => import('./pages/student/Profile'));

// Lazy-loaded Facilitator Pages
const FacilitatorDashboard = lazy(() => import('./pages/facilitator/FacilitatorDashboard'));
const FacilitatorAssignments = lazy(() => import('./pages/facilitator/FacilitatorAssignments'));
const FacilitatorRubrics = lazy(() => import('./pages/facilitator/FacilitatorRubrics'));
const FacilitatorSubmissions = lazy(() => import('./pages/facilitator/FacilitatorSubmissions'));
const FacilitatorEvaluations = lazy(() => import('./pages/facilitator/FacilitatorEvaluations'));
const FacilitatorReEvaluation = lazy(() => import('./pages/facilitator/FacilitatorReEvaluation'));
const FacilitatorBatchEvaluation = lazy(() => import('./pages/facilitator/FacilitatorBatchEvaluation'));
const FacilitatorAnalytics = lazy(() => import('./pages/facilitator/FacilitatorAnalytics'));
const FacilitatorSettings = lazy(() => import('./pages/facilitator/FacilitatorSettings'));

class ChunkErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-brand-bg flex items-center justify-center p-6">
          <div className="max-w-sm w-full bg-white border border-brand-border rounded-2xl p-6 text-center space-y-3 shadow-sm">
            <h2 className="text-base font-bold text-brand-text-primary">Failed to load page module</h2>
            <p className="text-xs text-brand-text-secondary">
              A network interruption or updated deployment prevented this view from loading.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-brand-yellow text-brand-text-primary text-xs font-bold hover:opacity-90 transition-opacity"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function RouteLoadingFallback() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center p-6">
      <div className="flex flex-col items-center gap-2.5">
        <div className="w-8 h-8 rounded-xl bg-brand-yellow flex items-center justify-center font-black text-brand-text-primary text-base shadow-sm animate-pulse">
          B
        </div>
        <span className="text-xs font-semibold text-brand-text-secondary">Loading view...</span>
      </div>
    </div>
  );
}

function App() {
  return (
    <AuthProvider>
      <FacilitatorAuthProvider>
        <BrowserRouter>
          <ChunkErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
            {/* ============================================================ */}
            {/* COMMON AUTHENTICATION (STUDENT & FACILITATOR)                */}
            {/* ============================================================ */}
            <Route path="/login" element={<CommonLogin />} />
            <Route path="/signup" element={<CommonSignup />} />

            {/* PRESERVE LEGACY LOGIN ROUTES WITH REDIRECTION               */}
            <Route path="/student/login" element={<Navigate to="/login?role=student" replace />} />
            <Route path="/facilitator/login" element={<Navigate to="/login?role=facilitator" replace />} />

            {/* ============================================================ */}
            {/* STUDENT ROUTE SPACE                                          */}
            {/* ============================================================ */}
            <Route path="/student" element={<StudentLayout />}>
              <Route index element={<Navigate to="/student/dashboard" replace />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="profile" element={<Profile />} />

              {/* Courses & Units */}
              <Route path="courses" element={<Courses />} />
              <Route path="courses/:courseId" element={<CourseDetails />} />
              <Route path="units/:unitId" element={<UnitDetails />} />

              {/* Assignments & Submissions */}
              <Route path="assignments/:assignmentId" element={<AssignmentDetails />} />
              <Route path="assignments/:assignmentId/submit" element={<SubmitAssignment />} />

              {/* Submissions Tracking & Status */}
              <Route path="submissions" element={<Submissions />} />
              <Route path="submissions/:submissionId" element={<SubmissionDetails />} />

              {/* Evaluations & Re-evaluation */}
              <Route path="evaluations/:evaluationId" element={<EvaluationDetails />} />
              <Route path="re-evaluation/:evaluationId" element={<ReEvaluation />} />

              {/* Student 404 safety */}
              <Route path="*" element={<Navigate to="/student/dashboard" replace />} />
            </Route>

            {/* ============================================================ */}
            {/* FACILITATOR ROUTE SPACE                                      */}
            {/* ============================================================ */}
            <Route path="/facilitator" element={<FacilitatorLayout />}>
              <Route index element={<Navigate to="/facilitator/dashboard" replace />} />
              <Route path="dashboard" element={<FacilitatorDashboard />} />
              <Route path="assignments" element={<FacilitatorAssignments />} />
              <Route path="submissions" element={<FacilitatorSubmissions />} />
              <Route path="rubrics" element={<FacilitatorRubrics />} />
              <Route path="evaluations" element={<FacilitatorEvaluations />} />
              <Route path="evaluations/re-evaluation/:submissionId" element={<FacilitatorReEvaluation />} />
              <Route path="batch-evaluation" element={<FacilitatorBatchEvaluation />} />
              <Route path="analytics" element={<FacilitatorAnalytics />} />
              <Route path="settings" element={<FacilitatorSettings />} />

              {/* Facilitator 404 safety */}
              <Route path="*" element={<Navigate to="/facilitator/dashboard" replace />} />
            </Route>

            {/* Root / Default fallback */}
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
              </Routes>
            </Suspense>
          </ChunkErrorBoundary>
        </BrowserRouter>
      </FacilitatorAuthProvider>
    </AuthProvider>
  );
}

export default App;
