export function useSettledText(text: () => string, delay = 250) {
  let settled = $state(text().trim());
  $effect(() => {
    const next = text().trim();
    const timeout = window.setTimeout(() => (settled = next), delay);
    return () => window.clearTimeout(timeout);
  });
  return {
    get value() {
      return settled;
    },
  };
}
