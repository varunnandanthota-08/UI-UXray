import React from 'react';
import { LayoutGrid, List, RotateCcw, Search, X } from 'lucide-react';

/**
 * Reusable compact filter toolbar for Facilitator and Student list/audit pages.
 * Keeps controls aligned at a consistent h-9 (36px) height with natural wrapping.
 */
export const FilterToolbar = ({
  searchQuery = '',
  onSearchChange,
  searchPlaceholder = 'Search...',
  searchAriaLabel = 'Search records',
  selects = [],
  tabs = [],
  activeTab,
  onTabChange,
  viewMode,
  onViewModeChange,
  viewOptions = [
    { value: 'TABLE', label: 'Table View', icon: List },
    { value: 'CARDS', label: 'Grid View', icon: LayoutGrid },
  ],
  hasActiveFilters = false,
  onResetFilters,
  resultCount,
  totalCount,
  resultLabel = 'records',
  activeFilterSummary = null,
  extraControls = null,
  className = '',
}) => {
  return (
    <div
      className={`bg-white rounded-2xl border border-brand-border p-3.5 sm:p-4 shadow-soft space-y-2.5 ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {typeof onSearchChange === 'function' && (
          <div className="relative flex-1 min-w-[200px] sm:max-w-xs lg:max-w-sm">
            <Search className="w-3.5 h-3.5 text-brand-text-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchAriaLabel}
              className={`w-full h-11 sm:h-9 pl-8 pr-8 rounded-xl border text-xs font-medium text-brand-text-primary placeholder:text-brand-text-secondary/60 focus:outline-none focus:border-brand-blue transition-colors ${
                searchQuery
                  ? 'border-brand-blue/50 bg-blue-50/20'
                  : 'border-brand-border bg-[#FBFBFA]'
              }`}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-brand-text-secondary hover:text-brand-text-primary p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {Array.isArray(selects) &&
          selects.map((sel) => {
            const isFiltered = sel.value && sel.value !== (sel.defaultValue ?? 'ALL');
            return (
              <select
                key={sel.key || sel.ariaLabel}
                value={sel.value}
                onChange={(e) => sel.onChange(e.target.value)}
                aria-label={sel.ariaLabel}
                className={`h-11 sm:h-9 px-3 rounded-xl border text-xs font-semibold max-w-full min-w-0 truncate focus:outline-none focus:border-brand-blue transition-colors ${
                  isFiltered
                    ? 'border-brand-blue/60 bg-brand-blue-light/40 text-brand-blue'
                    : 'border-brand-border bg-[#FBFBFA] text-brand-text-primary'
                } ${sel.className || ''}`}
              >
                {sel.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            );
          })}

        {Array.isArray(tabs) && tabs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 bg-[#F4F4F0] p-1 rounded-xl">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => onTabChange?.(tab.value)}
                  className={`min-h-[44px] sm:min-h-0 h-11 sm:h-7 px-3 sm:px-2.5 rounded-lg text-[11px] font-semibold transition-all inline-flex items-center gap-1.5 whitespace-nowrap ${
                    isActive
                      ? 'bg-white text-brand-blue shadow-2xs'
                      : 'text-brand-text-secondary hover:text-brand-text-primary'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                        isActive
                          ? 'bg-brand-blue-light text-brand-blue'
                          : 'bg-black/5 text-brand-text-secondary'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {extraControls}

        {hasActiveFilters && typeof onResetFilters === 'function' && (
          <button
            type="button"
            onClick={onResetFilters}
            className="h-11 sm:h-9 px-3 sm:px-2.5 rounded-xl border border-brand-border bg-white text-xs font-semibold text-brand-text-secondary hover:text-brand-warning hover:border-amber-300 transition-colors inline-flex items-center gap-1.5 shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Filters</span>
          </button>
        )}

        {typeof onViewModeChange === 'function' && (
          <div className="flex items-center min-h-[44px] sm:min-h-0 sm:h-9 bg-[#F4F4F0] p-1 rounded-xl shrink-0 sm:ml-auto">
            {viewOptions.map((opt) => {
              const Icon = opt.icon;
              const isActive = viewMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onViewModeChange(opt.value)}
                  title={opt.label}
                  aria-label={opt.label}
                  className={`min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 h-11 sm:h-7 w-11 sm:w-8 rounded-lg flex items-center justify-center transition-all ${
                    isActive
                      ? 'bg-white text-brand-blue shadow-2xs'
                      : 'text-brand-text-secondary hover:text-brand-text-primary'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {(typeof resultCount === 'number' || activeFilterSummary) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-brand-text-secondary pt-2 border-t border-brand-border/50">
          {typeof resultCount === 'number' && (
            <span>
              Showing <strong className="text-brand-text-primary font-semibold">{resultCount}</strong>
              {typeof totalCount === 'number' ? ` of ${totalCount}` : ''} {resultLabel}
            </span>
          )}
          {activeFilterSummary && (
            <div className="text-brand-blue font-medium flex items-center gap-1.5 min-w-0 truncate">
              {activeFilterSummary}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default FilterToolbar;
