import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  BookOpen,
  SendHorizontal,
  Award,
  User,
  X,
} from 'lucide-react';
import studentApi from '../../api/studentApi';
import { resolveMobileSubmitTarget } from '../../utils/studentNavigation';

export const StudentMobileNav = () => {
  const navigate = useNavigate();
  const [assignments, setAssignments] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const chooserRef = useRef(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      studentApi.getStudentAssignments(),
      studentApi.getStudentSubmissions(),
    ])
      .then(([asgRes, subRes]) => {
        if (!active) return;
        setAssignments(Array.isArray(asgRes?.data) ? asgRes.data : []);
        setSubmissions(Array.isArray(subRes?.data) ? subRes.data : []);
        setLoadError(null);
        setIsLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err?.userFriendlyMessage || 'Unable to load eligible assignments.');
        setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRetryLoad = () => {
    setIsLoading(true);
    setLoadError(null);
    Promise.all([
      studentApi.getStudentAssignments(),
      studentApi.getStudentSubmissions(),
    ])
      .then(([asgRes, subRes]) => {
        setAssignments(Array.isArray(asgRes?.data) ? asgRes.data : []);
        setSubmissions(Array.isArray(subRes?.data) ? subRes.data : []);
        setLoadError(null);
      })
      .catch((err) => {
        setLoadError(err?.userFriendlyMessage || 'Unable to load eligible assignments.');
      })
      .finally(() => {
        setIsLoading(false);
      });
  };

  useEffect(() => {
    if (!chooserOpen) return;
    const handleOutside = (e) => {
      if (chooserRef.current && !chooserRef.current.contains(e.target)) {
        setChooserOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setChooserOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [chooserOpen]);

  const submitTarget = resolveMobileSubmitTarget(assignments, submissions);

  const handleSubmitClick = () => {
    if (isLoading || loadError) {
      setChooserOpen((prev) => !prev);
      return;
    }
    if (submitTarget.mode === 'single') {
      setChooserOpen(false);
      navigate(submitTarget.path);
      return;
    }
    if (submitTarget.mode === 'multiple') {
      setChooserOpen((prev) => !prev);
      return;
    }
    setChooserOpen(false);
    navigate('/student/courses');
  };

  const navLinkClass = ({ isActive }) =>
    `flex flex-col items-center justify-center p-1.5 rounded-xl text-[10px] font-medium transition-colors min-w-[44px] min-h-[44px] ${
      isActive ? 'text-brand-blue font-bold' : 'text-brand-text-secondary hover:text-brand-text-primary'
    }`;

  return (
    <>
      {chooserOpen && (isLoading || loadError || submitTarget.mode === 'multiple') && (
        <div
          ref={chooserRef}
          role="dialog"
          aria-label="Assignment submission quick access"
          className="md:hidden fixed inset-x-3 bottom-20 z-50 bg-white rounded-2xl border border-brand-border shadow-card p-3 space-y-2 animate-in fade-in slide-in-from-bottom-2 duration-150"
        >
          {isLoading ? (
            <div className="flex items-center justify-between gap-2 px-1 py-1 text-xs text-brand-text-secondary">
              <span>Checking eligible assignments...</span>
              <button
                type="button"
                onClick={() => setChooserOpen(false)}
                aria-label="Close assignment status"
                className="p-1.5 rounded-lg text-brand-text-secondary hover:text-brand-text-primary min-w-[44px] min-h-[44px] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : loadError ? (
            <div className="space-y-2 px-1 py-1">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-red-700 font-medium">{loadError}</p>
                <button
                  type="button"
                  onClick={() => setChooserOpen(false)}
                  aria-label="Close error message"
                  className="p-1 rounded-lg text-brand-text-secondary hover:text-brand-text-primary shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRetryLoad}
                  className="px-3 py-2 rounded-xl bg-brand-blue text-white text-xs font-semibold min-h-[44px]"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChooserOpen(false);
                    navigate('/student/courses');
                  }}
                  className="px-3 py-2 rounded-xl border border-brand-border text-xs font-semibold text-brand-text-primary min-h-[44px]"
                >
                  View Courses
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-1 pb-1 border-b border-brand-border">
                <span className="text-xs font-bold text-brand-text-primary">
                  Select Assignment to Submit ({submitTarget.eligibleAssignments.length})
                </span>
                <button
                  type="button"
                  onClick={() => setChooserOpen(false)}
                  aria-label="Close assignment chooser"
                  className="p-1 rounded-lg text-brand-text-secondary hover:text-brand-text-primary"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-brand-border/50">
                {submitTarget.eligibleAssignments.map((asg) => (
                  <button
                    key={asg.id}
                    type="button"
                    onClick={() => {
                      setChooserOpen(false);
                      navigate(`/student/assignments/${asg.id}/submit`);
                    }}
                    className="w-full text-left px-2 py-2.5 rounded-xl hover:bg-[#F7F7F4] transition-colors flex items-center justify-between gap-2 min-h-[44px]"
                  >
                    <span className="text-xs font-semibold text-brand-text-primary truncate">
                      {asg.sprint ? `${asg.sprint}: ` : ''}
                      {asg.title}
                    </span>
                    <span className="text-[11px] font-bold text-brand-blue shrink-0">Submit →</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur border-t border-brand-border px-2 py-1.5 flex items-center justify-around">
        <NavLink to="/student/dashboard" className={navLinkClass}>
          {({ isActive }) => (
            <>
              <LayoutDashboard className={`w-5 h-5 mb-0.5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
              <span>Home</span>
            </>
          )}
        </NavLink>

        <NavLink to="/student/courses" className={navLinkClass}>
          {({ isActive }) => (
            <>
              <BookOpen className={`w-5 h-5 mb-0.5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
              <span>Courses</span>
            </>
          )}
        </NavLink>

        <button
          type="button"
          onClick={handleSubmitClick}
          aria-expanded={submitTarget.mode === 'multiple' ? chooserOpen : undefined}
          className="flex flex-col items-center justify-center p-1.5 rounded-xl text-[10px] font-medium text-brand-text-primary -mt-3 min-w-[44px] min-h-[44px]"
        >
          <div className="w-10 h-10 rounded-full bg-brand-yellow flex items-center justify-center shadow-md mb-0.5 text-brand-text-primary">
            <SendHorizontal className="w-5 h-5" />
          </div>
          <span>Submit</span>
        </button>

        <NavLink to="/student/submissions" className={navLinkClass}>
          {({ isActive }) => (
            <>
              <Award className={`w-5 h-5 mb-0.5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
              <span>Results</span>
            </>
          )}
        </NavLink>

        <NavLink to="/student/profile" className={navLinkClass}>
          {({ isActive }) => (
            <>
              <User className={`w-5 h-5 mb-0.5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
              <span>Profile</span>
            </>
          )}
        </NavLink>
      </nav>
    </>
  );
};

export default StudentMobileNav;
