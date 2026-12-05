import React, { useEffect, useRef } from 'react';
import { Bell, Check, CheckCheck, Inbox, RotateCcw, ArrowRight, AlertCircle } from 'lucide-react';

export const NotificationPopover = ({
  isOpen,
  onToggle,
  onClose,
  notifications = [],
  readIds = [],
  isLoading = false,
  error = null,
  onRetry,
  onMarkAsRead,
  onMarkAllAsRead,
  onNavigate,
}) => {
  const containerRef = useRef(null);
  const bellButtonRef = useRef(null);

  const unreadCount = notifications.filter((n) => !readIds.includes(n.id)).length;

  // Close on click outside or Escape key
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        onClose();
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
        bellButtonRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  return (
    <div className="relative" ref={containerRef}>
      <button
        ref={bellButtonRef}
        type="button"
        onClick={onToggle}
        className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F7F7F4] transition-colors relative focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2"
        title="Studio Notifications"
        aria-label={
          unreadCount > 0
            ? `Studio Notifications (${unreadCount} unread)`
            : 'Studio Notifications (no unread notifications)'
        }
        aria-expanded={isOpen}
        aria-haspopup="true"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 bg-brand-warning text-white text-[10px] font-bold rounded-full ring-2 ring-white flex items-center justify-center leading-none"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          role="region"
          aria-label="Studio notifications"
          className="fixed inset-x-3 top-16 sm:inset-x-auto sm:absolute sm:right-0 sm:top-auto sm:mt-2 w-auto sm:w-96 bg-white rounded-2xl shadow-card border border-brand-border z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-brand-border bg-[#FCFCFA] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-bold text-brand-text-primary uppercase tracking-wider">
                Notifications
              </h3>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-brand-yellow-light text-[#946F00]">
                  {unreadCount} unread
                </span>
              )}
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllAsRead}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue-dark focus:outline-none focus-visible:underline"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>Mark all read</span>
              </button>
            )}
          </div>

          {/* Body */}
          <div className="max-h-80 overflow-y-auto divide-y divide-brand-border/60">
            {isLoading ? (
              <div className="p-6 text-center space-y-2">
                <div className="w-5 h-5 rounded-full border-2 border-brand-blue border-t-transparent animate-spin mx-auto" />
                <p className="text-xs text-brand-text-secondary">Loading notifications...</p>
              </div>
            ) : error ? (
              <div className="p-5 text-center space-y-2">
                <AlertCircle className="w-5 h-5 text-brand-error mx-auto" />
                <p className="text-xs text-brand-error font-medium">{error}</p>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="text-xs font-semibold text-brand-blue hover:underline"
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : notifications.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <div className="w-10 h-10 rounded-2xl bg-[#F4F4F0] text-brand-text-secondary flex items-center justify-center mx-auto">
                  <Bell className="w-5 h-5" />
                </div>
                <p className="text-xs font-bold text-brand-text-primary">
                  No notifications
                </p>
                <p className="text-[11px] text-brand-text-secondary leading-relaxed">
                  You have no pending submissions or re-evaluation requests right now.
                </p>
              </div>
            ) : (
              notifications.map((item) => {
                const isRead = readIds.includes(item.id);
                const isReEval = item.type === 'RE_EVALUATION';
                const Icon = isReEval ? RotateCcw : Inbox;

                return (
                  <div
                    key={item.id}
                    className={`p-3.5 transition-colors flex items-start gap-3 ${
                      isRead
                        ? 'bg-white hover:bg-[#FBFBFA]'
                        : 'bg-brand-blue-light/35 hover:bg-brand-blue-light/55'
                    }`}
                  >
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                        isReEval
                          ? 'bg-purple-50 text-purple-600'
                          : isRead
                          ? 'bg-[#F4F4F0] text-brand-text-secondary'
                          : 'bg-brand-yellow-light text-[#946F00]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>

                    <button
                      type="button"
                      onClick={() => onNavigate(item)}
                      className="flex-1 text-left min-w-0 focus:outline-none focus-visible:underline"
                    >
                      <div className="flex items-center gap-1.5">
                        {!isRead && (
                          <span
                            aria-label="Unread"
                            className="w-2 h-2 rounded-full bg-brand-blue shrink-0"
                          />
                        )}
                        <p
                          className={`text-xs truncate ${
                            isRead
                              ? 'font-medium text-brand-text-secondary'
                              : 'font-bold text-brand-text-primary'
                          }`}
                        >
                          {item.title}
                        </p>
                      </div>
                      <p className="text-[11px] text-brand-text-secondary truncate mt-0.5">
                        {item.subtitle}
                      </p>
                      <div className="flex items-center gap-1.5 mt-1 text-[10px] text-brand-text-secondary">
                        <span>{item.timestamp}</span>
                        <span>•</span>
                        <span className="text-brand-blue font-semibold inline-flex items-center gap-0.5">
                          Open <ArrowRight className="w-2.5 h-2.5" />
                        </span>
                      </div>
                    </button>

                    {!isRead && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onMarkAsRead(item.id);
                        }}
                        title="Mark as read"
                        aria-label={`Mark notification "${item.title}" as read`}
                        className="p-1.5 rounded-lg text-brand-text-secondary hover:text-brand-blue hover:bg-white transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-2.5 border-t border-brand-border bg-[#FCFCFA] flex items-center justify-between text-[11px] text-brand-text-secondary">
            <span>Derived from active queue</span>
            <button
              type="button"
              onClick={() => onNavigate({ link: '/facilitator/submissions' })}
              className="font-semibold text-brand-blue hover:underline focus:outline-none focus-visible:underline"
            >
              Review Queue →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default NotificationPopover;
