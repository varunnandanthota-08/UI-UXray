/**
 * Shared accessible clickable-card props helper.
 *
 * Ensures an entire card/container acts as a keyboard-accessible click target
 * while allowing nested interactive controls (links, buttons, inputs, selects,
 * checkboxes, nested interactive cards) and text selection to operate cleanly
 * without triggering parent navigation.
 */

const INTERACTIVE_CHILD_SELECTOR =
  'a, button, input, select, textarea, option, label, [role="button"], [role="link"], [role="menuitem"], [data-card-interactive-stop="true"]';

export const CLICKABLE_CARD_CLASSES =
  'cursor-pointer transition-all duration-200 hover:shadow-card hover:border-[#D5D5CE] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2';

export function hasActiveTextSelection() {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  const selection = window.getSelection();
  return Boolean(selection && selection.toString().trim().length > 0);
}

export function shouldIgnoreCardClick(event) {
  if (!event || event.defaultPrevented) return true;
  if (typeof event.button === 'number' && event.button !== 0) return true;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return true;
  if (hasActiveTextSelection()) return true;

  const target = event.target;
  const current = event.currentTarget;
  if (target && current && target !== current && typeof target.closest === 'function') {
    const closestInteractive = target.closest(INTERACTIVE_CHILD_SELECTOR);
    if (closestInteractive && closestInteractive !== current) {
      return true;
    }
  }
  return false;
}

export function getInteractiveCardProps({ onActivate, label, role = 'link' }) {
  if (typeof onActivate !== 'function') return {};

  return {
    role,
    tabIndex: 0,
    'aria-label': label,
    onClick: (e) => {
      if (shouldIgnoreCardClick(e)) return;
      e.stopPropagation();
      onActivate(e);
    },
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        onActivate(e);
      }
    },
  };
}

export default getInteractiveCardProps;
