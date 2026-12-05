export const initialized = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) throw new Error(`${label} is not initialized`);
  return value;
};
