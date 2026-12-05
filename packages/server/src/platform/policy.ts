export const SMALL_FAN_OUT = 4;

export const RECONCILER_PAGE = 100;

export const RECONCILE_EVERY = {
  dispatch: "5 seconds",
  cleanup: "1 minute",
  retention: "1 hour",
} as const;

export const LAST_USED_RESOLUTION_MS = 60 * 1000;

export const STAGED_UPLOAD_LIFETIME_MS = 24 * 60 * 60 * 1000;

export const EMBEDDING_BATCH = 50;
