export const SET_ASIDE_AFTER = 3;

export const SET_ASIDE_MESSAGE = `set aside after ${SET_ASIDE_AFTER} failed attempts; retried when their input changes`;

export type Failures = { readonly failed: string[]; readonly setAside: string[] };

export const noFailures = (): Failures => ({ failed: [], setAside: [] });

export const sortedFailures = (failures: Failures): Failures => ({
  failed: failures.failed.toSorted(),
  setAside: failures.setAside.toSorted(),
});
