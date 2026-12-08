import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useFacilitatorAuth } from '../../context/FacilitatorAuthContext';
import NotificationPopover from './NotificationPopover';
import { submissionApi } from '../../api/submissionApi';
import { facilitatorApi } from '../../api/facilitatorApi';
import { 
  HelpCircle, 
  LogOut, 
  ChevronDown, 
  Settings, 
  LayoutDashboard,
  BarChart3,
  ArrowUpRight
} from 'lucide-react';

export const FacilitatorNavbar = () => {
  const { facilitator, logout } = useFacilitatorAuth();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState(null);
  const profileRef = useRef(null);
  const profileButtonRef = useRef(null);
  const navigate = useNavigate();

  const readStorageKey = `barabari_facilitator_read_notifications_${facilitator?.id || 'default'}`;
  const [readIds, setReadIds] = useState(() => {
    try {
      const raw = localStorage.getItem(readStorageKey);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(readStorageKey);
      setReadIds(raw ? JSON.parse(raw) : []);
    } catch {
      setReadIds([]);
    }
  }, [readStorageKey]);

  const persistReadIds = useCallback(
    (nextIds) => {
      setReadIds(nextIds);
      try {
        localStorage.setItem(readStorageKey, JSON.stringify(nextIds));
      } catch {
        // ignore storage errors
      }
    },
    [readStorageKey]
  );

  const notifRequestRef = useRef(0);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e) => {
      if (profileRef.current && !profileRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
        profileButtonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [dropdownOpen]);

  const loadNotifications = useCallback(async () => {
    if (!facilitator) {
      setNotifications([]);
      setNotifLoading(false);
      return;
    }
    const reqId = ++notifRequestRef.current;
    setNotifLoading(true);
    setNotifError(null);
    try {
      const settings = await facilitatorApi.getSettings().catch(() => null);
      const prefs = settings?.notifications || {};
      const [subs, reEvals] = await Promise.all([
        submissionApi.getSubmissions(),
        facilitatorApi.getReEvaluationRequests().catch(() => [])
      ]);
      if (reqId !== notifRequestRef.current) return;

      const items = [];

      if (prefs.newSubmissionAlerts !== false && Array.isArray(subs)) {
        subs.forEach((sub) => {
          const evalStatus = sub.evaluationStatus || sub.status;
          if (evalStatus === 'PENDING_REVIEW' || evalStatus === 'IN_REVIEW') {
            items.push({
              id: `sub-${sub.id}`,
              type: 'SUBMISSION',
              title:
                evalStatus === 'IN_REVIEW'
                  ? `Draft review pending: ${sub.studentName}`
                  : `New submission from ${sub.studentName}`,
              subtitle: sub.assignmentTitle || 'Studio Assignment',
              timestamp: sub.submittedAtFormatted || sub.relativeTime || 'Pending review',
              link: sub.assignmentId
                ? `/facilitator/submissions?assignmentId=${sub.assignmentId}`
                : '/facilitator/submissions',
            });
          }
        });
      }

      if (prefs.reEvaluationAlerts !== false && Array.isArray(reEvals)) {
        reEvals.forEach((req) => {
          const isActive =
            req.reEvaluation?.isRequested ||
            req.status === 'REQUESTED' ||
            req.status === 'UNDER_REVIEW' ||
            req.status === 'RE_EVALUATION_REQUESTED';
          if (isActive) {
            const subId = req.submissionId?._id || req.submissionId || req.id;
            items.push({
              id: `reeval-${subId}`,
              type: 'RE_EVALUATION',
              title: `Re-evaluation requested by ${req.studentName || 'Student'}`,
              subtitle: req.assignmentTitle || 'Studio Assignment',
              timestamp: req.reEvaluation?.requestedAt || 'Pending review',
              link: `/facilitator/evaluations/re-evaluation/${subId}`,
            });
          }
        });
      }

      setNotifications(items);
    } catch (err) {
      if (reqId !== notifRequestRef.current) return;
      setNotifError(err.userFriendlyMessage || err.message || 'Unable to load notifications');
    } finally {
      if (reqId === notifRequestRef.current) setNotifLoading(false);
    }
  }, [facilitator]);

  useEffect(() => {
    loadNotifications();
    const handleRefresh = () => loadNotifications();
    window.addEventListener('barabari_facilitator_data_changed', handleRefresh);
    return () => {
      notifRequestRef.current += 1;
      window.removeEventListener('barabari_facilitator_data_changed', handleRefresh);
    };
  }, [loadNotifications]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setDropdownOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dropdownOpen]);

  const handleMarkAsRead = (id) => {
    if (!readIds.includes(id)) {
      persistReadIds([...readIds, id]);
    }
  };

  const handleMarkAllAsRead = () => {
    const allIds = notifications.map((n) => n.id);
    const merged = Array.from(new Set([...readIds, ...allIds]));
    persistReadIds(merged);
  };

  const handleNotificationNavigate = (item) => {
    if (item?.id) {
      handleMarkAsRead(item.id);
    }
    setNotifOpen(false);
    if (item?.link) {
      navigate(item.link);
    }
  };

  const handleLogout = async () => {
    const res = await logout();
    const warn = res && res.serverRevoked === false ? '&logoutWarning=revocation_failed' : '';
    navigate(`/login?role=facilitator${warn}`);
  };

  return (
    <header className="sticky top-0 z-40 bg-white border-b border-brand-border h-16 shrink-0">
      <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-5 md:px-6 h-full flex items-center justify-between">
        {/* Left: Barabari Branding & Facilitator Badge */}
        <div className="flex items-center gap-4 md:gap-6">
          <Link to="/facilitator/dashboard" className="flex items-center gap-2.5 group">
            <div className="w-9 h-9 rounded-xl bg-brand-yellow flex items-center justify-center font-bold text-brand-text-primary text-lg shadow-sm group-hover:scale-105 transition-transform">
              B
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-base tracking-tight text-brand-blue leading-none">
                Barabari LMS
              </span>
              <span className="text-[11px] font-medium text-brand-text-secondary mt-0.5">
                Facilitator Portal
              </span>
            </div>
          </Link>

          {/* Active Cohort Pill */}
          <div className="hidden lg:flex items-center gap-2 px-3 py-1 bg-brand-yellow-light/70 rounded-full border border-amber-200/80 text-xs text-[#946F00] font-semibold">
            <span className="w-2 h-2 rounded-full bg-brand-yellow" />
            <span>Cohort 4 • UI/UX Product Design</span>
          </div>
        </div>

        {/* Right: Actions, Notifications & Facilitator Identity */}
        <div className="flex items-center gap-2.5 md:gap-3.5 shrink-0">
          {/* Switch to Student Portal View */}
          <Link
            to="/student/dashboard"
            className="hidden sm:inline-flex h-9 items-center gap-1.5 px-3 text-xs font-semibold text-brand-blue hover:text-brand-blue-dark hover:bg-brand-blue-light/60 rounded-xl transition-colors border border-brand-blue/20 whitespace-nowrap"
            title="Preview student-facing experience"
          >
            <span>Student View</span>
            <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
          </Link>

          {/* Help / Facilitator Guide Link */}
          <a
            href="https://barabaricollective.in"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden sm:inline-flex h-9 items-center gap-1.5 px-2.5 text-xs font-medium text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F7F7F4] rounded-xl transition-colors whitespace-nowrap"
          >
            <HelpCircle className="w-4 h-4 text-brand-text-secondary shrink-0" />
            <span>Facilitator Guide</span>
          </a>

          {/* Notifications Indicator & Popover */}
          <NotificationPopover
            isOpen={notifOpen}
            onToggle={() => {
              setDropdownOpen(false);
              setNotifOpen((prev) => {
                const next = !prev;
                if (next) loadNotifications();
                return next;
              });
            }}
            onClose={() => setNotifOpen(false)}
            notifications={notifications}
            readIds={readIds}
            isLoading={notifLoading}
            error={notifError}
            onRetry={loadNotifications}
            onMarkAsRead={handleMarkAsRead}
            onMarkAllAsRead={handleMarkAllAsRead}
            onNavigate={handleNotificationNavigate}
          />

          {/* Separator */}
          <div className="h-6 w-px bg-brand-border hidden sm:block shrink-0" />

          {/* Facilitator Identity Dropdown */}
          {facilitator ? (
            <div
              className="relative"
              ref={profileRef}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setDropdownOpen(false);
              }}
            >
              <button
                ref={profileButtonRef}
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  setDropdownOpen(!dropdownOpen);
                }}
                className="h-10 flex items-center gap-2.5 pl-2.5 pr-1.5 rounded-full hover:bg-[#F7F7F4] border border-transparent hover:border-brand-border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue shrink-0"
                aria-expanded={dropdownOpen}
                aria-haspopup="menu"
              >
                <div className="text-right hidden sm:flex flex-col justify-center">
                  <p className="text-xs font-bold text-brand-text-primary leading-tight">
                    {facilitator.name}
                  </p>
                  <p className="text-[10px] text-brand-text-secondary font-medium leading-tight">
                    {facilitator.role || 'Lead Facilitator'}
                  </p>
                </div>
                {facilitator.avatar && /^(https?:\/\/|data:|\/)/.test(facilitator.avatar) ? (
                  <img
                    src={facilitator.avatar}
                    alt={facilitator.name}
                    className="w-8 h-8 rounded-full object-cover ring-2 ring-brand-yellow shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-brand-yellow-light text-[#946F00] font-bold text-xs flex items-center justify-center ring-2 ring-brand-yellow shrink-0">
                    {facilitator.name ? facilitator.name.slice(0, 2).toUpperCase() : 'FA'}
                  </div>
                )}
                <ChevronDown className={`w-3.5 h-3.5 text-brand-text-secondary transition-transform shrink-0 ${dropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {dropdownOpen && (
                <div className="fixed inset-x-3 top-16 sm:inset-x-auto sm:absolute sm:right-0 sm:top-auto sm:mt-2 w-auto sm:w-60 bg-white rounded-2xl shadow-card border border-brand-border py-2 z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                    <div className="px-4 py-2.5 border-b border-brand-border">
                      <p className="text-xs font-semibold text-brand-text-primary">
                        {facilitator.name}
                      </p>
                      <p className="text-[11px] text-brand-text-secondary truncate mt-0.5">
                        {facilitator.email}
                      </p>
                      <span className="inline-block mt-1.5 px-2 py-0.5 bg-brand-yellow-light text-[#946F00] text-[10px] font-bold rounded-full uppercase tracking-wider">
                        {facilitator.facilitatorId || 'FACILITATOR'}
                      </span>
                    </div>

                    <div className="py-1">
                      <Link
                        to="/facilitator/dashboard"
                        onClick={() => setDropdownOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-xs text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F7F7F4]"
                      >
                        <LayoutDashboard className="w-4 h-4" />
                        <span>Mentor Dashboard</span>
                      </Link>
                      <Link
                        to="/facilitator/analytics"
                        onClick={() => setDropdownOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-xs text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F7F7F4]"
                      >
                        <BarChart3 className="w-4 h-4" />
                        <span>Analytics & Insights</span>
                      </Link>
                      <Link
                        to="/facilitator/settings"
                        onClick={() => setDropdownOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-xs text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F7F7F4]"
                      >
                        <Settings className="w-4 h-4" />
                        <span>Profile & Studio Settings</span>
                      </Link>
                    </div>

                    <div className="pt-1 border-t border-brand-border">
                      <button
                        onClick={handleLogout}
                        className="w-full flex items-center gap-2.5 px-4 py-2 text-xs text-brand-error hover:bg-brand-error-bg transition-colors font-medium"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
              )}
            </div>
          ) : (
            <Link
              to="/login?role=facilitator"
              className="text-xs font-semibold px-4 py-2 bg-brand-yellow text-brand-text-primary rounded-xl hover:bg-brand-yellow-hover transition-colors"
            >
              Sign In
            </Link>
          )}
        </div>
      </div>
    </header>
  );
};

export default FacilitatorNavbar;
