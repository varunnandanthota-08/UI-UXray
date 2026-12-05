/**
 * Targeted cleanup utility for stale assignment/evaluation test records in localStorage.
 * Preserves authentication tokens, user profiles, account preferences, and cohort settings.
 */

export const TEST_DATA_RESET_EPOCH_KEY = 'barabari_test_data_reset_epoch';
export const CURRENT_TEST_DATA_RESET_EPOCH = '2026-12-04-clean-v1';

const STALE_EXACT_KEYS = [
  'barabari_facilitator_assignments_v1',
  'barabari_facilitator_rubrics_v1',
  'barabari_facilitator_submissions_v1',
  'barabari_facilitator_evaluations_v1',
  'barabari_facilitator_batches_v1',
  'barabari_mock_submissions',
  'barabari_mock_reevaluations',
];

const STALE_PREFIXES = [
  'barabari_mock_drafts_',
  'barabari_student_draft_',
  'barabari_facilitator_read_notifications_',
];

export function clearAssignmentTestStorage() {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return 0;
  }
  let removed = 0;
  try {
    STALE_EXACT_KEYS.forEach((key) => {
      if (localStorage.getItem(key) !== null) {
        localStorage.removeItem(key);
        removed += 1;
      }
    });

    const keysToDelete = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && STALE_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToDelete.push(k);
      }
    }
    keysToDelete.forEach((k) => {
      localStorage.removeItem(k);
      removed += 1;
    });
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return removed;
}

/**
 * Runs a targeted one-time reset per reset epoch so stale browser test records
 * from prior QA runs do not linger across refreshes, without touching auth tokens
 * or user settings/preferences.
 */
export function runOneTimeTestDataReset() {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return false;
  }
  try {
    const applied = localStorage.getItem(TEST_DATA_RESET_EPOCH_KEY);
    if (applied === CURRENT_TEST_DATA_RESET_EPOCH) {
      return false;
    }
    clearAssignmentTestStorage();
    localStorage.setItem(TEST_DATA_RESET_EPOCH_KEY, CURRENT_TEST_DATA_RESET_EPOCH);
    return true;
  } catch {
    return false;
  }
}

export default runOneTimeTestDataReset;
