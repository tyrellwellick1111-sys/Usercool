import type { FreeQuotaGuardStatus, FreeTierModelId } from './types.ts';

export const DEFAULT_DAILY_FREE_QUOTA_LIMIT = 1500;
export const DEFAULT_QUOTA_WARNING_RATIO = 0.8; // 80% of daily quota limit

export function evaluateQuotaGuard(params: {
  dailyRequestsUsed: number;
  dailyRequestsLimit?: number;
  warningThreshold?: number;
  quotaErrorEncounteredToday?: boolean;
  lastSwitchedAt?: string | null;
}): FreeQuotaGuardStatus {
  const dailyRequestsLimit = Math.max(
    10,
    params.dailyRequestsLimit ?? DEFAULT_DAILY_FREE_QUOTA_LIMIT
  );
  const warningThreshold = Math.max(
    1,
    params.warningThreshold ??
      Math.round(dailyRequestsLimit * DEFAULT_QUOTA_WARNING_RATIO)
  );
  const dailyRequestsUsed = Math.max(0, params.dailyRequestsUsed);
  const quotaErrorEncounteredToday = Boolean(params.quotaErrorEncounteredToday);

  const isNearLimit = dailyRequestsUsed >= warningThreshold;
  const guardActive = isNearLimit || quotaErrorEncounteredToday;

  let notice: string | null = null;
  if (quotaErrorEncounteredToday) {
    notice =
      'Free-quota guard: quota limit reached today. Automatically switched to lighter model gemini-3.5-flash-lite to conserve requests.';
  } else if (isNearLimit) {
    notice = `Free-quota guard: daily limit is near (${dailyRequestsUsed}/${dailyRequestsLimit} requests used today). Switching to lighter model gemini-3.5-flash-lite to keep your assistant responsive.`;
  }

  return {
    dailyRequestsUsed,
    dailyRequestsLimit,
    warningThreshold,
    guardActive,
    notice,
    lastSwitchedAt: guardActive
      ? params.lastSwitchedAt ?? new Date().toISOString()
      : null,
  };
}

export function resolveModelWithQuotaGuard(params: {
  requestedModel: FreeTierModelId;
  guardStatus: Pick<FreeQuotaGuardStatus, 'guardActive' | 'notice'>;
}): {
  model: FreeTierModelId;
  switched: boolean;
  notice: string | null;
} {
  const { requestedModel, guardStatus } = params;
  if (guardStatus.guardActive && requestedModel === 'gemini-4-hydrogen') {
    return {
      model: 'gemini-3.5-flash-lite',
      switched: true,
      notice:
        guardStatus.notice ||
        'Free-quota guard active: switched to lighter model gemini-3.5-flash-lite to conserve daily quota.',
    };
  }

  return {
    model: requestedModel,
    switched: false,
    notice: null,
  };
}

export const SEARCH_GROUNDING_COOLDOWN_MS = 30 * 60 * 1000;

export const LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE =
  'Live web search is not available on the free tier.';

export const SEARCH_GROUNDING_FALLBACK_NOTICE =
  'Live web search is not available on the free tier. This answer is not from live sources and may be out of date.';

export interface SearchGroundingCooldownState {
  unavailableUntilMs: number | null;
  reason: string | null;
  failedAt: string | null;
}

export function createSearchGroundingCooldownState(): SearchGroundingCooldownState {
  return {
    unavailableUntilMs: null,
    reason: null,
    failedAt: null,
  };
}

export function getSearchGroundingCooldownRemainingMs(
  state: SearchGroundingCooldownState,
  nowMs = Date.now()
): number {
  if (
    typeof state.unavailableUntilMs !== 'number' ||
    !Number.isFinite(state.unavailableUntilMs)
  ) {
    return 0;
  }
  return Math.max(0, state.unavailableUntilMs - nowMs);
}

export function isSearchGroundingOnCooldown(
  state: SearchGroundingCooldownState,
  nowMs = Date.now()
): boolean {
  return getSearchGroundingCooldownRemainingMs(state, nowMs) > 0;
}

export function markSearchGroundingUnavailable(
  _state: SearchGroundingCooldownState,
  nowMs = Date.now(),
  reason = LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
  cooldownMs = SEARCH_GROUNDING_COOLDOWN_MS
): SearchGroundingCooldownState {
  const safeCooldown = Math.max(1_000, cooldownMs);
  return {
    unavailableUntilMs: nowMs + safeCooldown,
    reason: reason.trim() || LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
    failedAt: new Date(nowMs).toISOString(),
  };
}

export interface SearchGroundingCooldownController {
  isUnavailable: (nowMs?: number) => boolean;
  getRemainingMs: (nowMs?: number) => number;
  markUnavailable: (reason?: string, nowMs?: number) => SearchGroundingCooldownState;
  getState: (nowMs?: number) => SearchGroundingCooldownState;
  reset: () => void;
}

export function createSearchGroundingCooldownController(
  cooldownMs = SEARCH_GROUNDING_COOLDOWN_MS
): SearchGroundingCooldownController {
  let state = createSearchGroundingCooldownState();
  return {
    isUnavailable(nowMs = Date.now()) {
      if (!isSearchGroundingOnCooldown(state, nowMs)) {
        if (state.unavailableUntilMs !== null) {
          state = createSearchGroundingCooldownState();
        }
        return false;
      }
      return true;
    },
    getRemainingMs(nowMs = Date.now()) {
      return getSearchGroundingCooldownRemainingMs(state, nowMs);
    },
    markUnavailable(reason = LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE, nowMs = Date.now()) {
      state = markSearchGroundingUnavailable(state, nowMs, reason, cooldownMs);
      return { ...state };
    },
    getState(nowMs = Date.now()) {
      if (!isSearchGroundingOnCooldown(state, nowMs) && state.unavailableUntilMs !== null) {
        state = createSearchGroundingCooldownState();
      }
      return { ...state };
    },
    reset() {
      state = createSearchGroundingCooldownState();
    },
  };
}

export const serverSearchGroundingCooldown = createSearchGroundingCooldownController();
