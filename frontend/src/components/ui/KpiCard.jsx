import React from 'react';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';

/**
 * Compact, consistent KPI summary card used across Facilitator & Student dashboards and queues.
 */
export const KpiCard = ({
  label,
  value,
  sublabel,
  valueClassName = 'text-brand-text-primary',
  isLoading = false,
  onClick,
  ariaLabel,
  className = '',
}) => {
  const interactiveProps =
    typeof onClick === 'function'
      ? getInteractiveCardProps({ onActivate: onClick, label: ariaLabel || `Open ${label}` })
      : {};

  return (
    <div
      className={`min-w-0 bg-white rounded-2xl border border-brand-border p-3.5 sm:p-4 shadow-soft flex flex-col justify-between ${
        onClick ? CLICKABLE_CARD_CLASSES : ''
      } ${className}`}
      {...interactiveProps}
    >
      <span className="text-[10px] sm:text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider block leading-tight">
        {label}
      </span>
      <div className="mt-1.5">
        {isLoading || value === null ? (
          <div className="h-7 w-12 rounded-lg bg-[#EFEFEA] animate-pulse my-0.5" />
        ) : (
          <span className={`text-xl sm:text-2xl font-black block leading-tight ${valueClassName}`}>
            {value}
          </span>
        )}
        {sublabel && (
          <span className="text-[10px] text-brand-text-secondary font-medium mt-0.5 block truncate">
            {sublabel}
          </span>
        )}
      </div>
    </div>
  );
};

export default KpiCard;
