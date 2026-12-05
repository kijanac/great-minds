import { browser } from "$app/env";

export type Theme = "light" | "dark";

const STORAGE_KEY = "theme";

const storage = (() => {
  try {
    return browser ? window.localStorage : null;
  } catch {
    return null;
  }
})();

function applyTheme(value: Theme): void {
  document.documentElement.classList.toggle("dark", value === "dark");
  document.documentElement.classList.toggle("light", value === "light");
  // Drop app.html's pre-paint inline background; with stylesheets loaded,
  // body's token-driven bg-background propagates to the canvas.
  document.documentElement.style.removeProperty("background-color");
}

class ThemeState {
  private system = $state<Theme>("light");
  private override = $state<Theme | null>(null);
  current = $derived(this.override ?? this.system);

  initialize(): () => void {
    if (!browser) return () => {};
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const syncSystem = () => {
      this.system = preference.matches ? "dark" : "light";
      applyTheme(this.current);
    };
    const syncStorage = () => {
      const stored = storage?.getItem(STORAGE_KEY);
      this.override = stored === "light" || stored === "dark" ? stored : null;
      applyTheme(this.current);
    };
    this.system = preference.matches ? "dark" : "light";
    syncStorage();
    preference.addEventListener("change", syncSystem);
    window.addEventListener("storage", syncStorage);
    return () => {
      preference.removeEventListener("change", syncSystem);
      window.removeEventListener("storage", syncStorage);
    };
  }

  toggle(): void {
    const next = this.current === "dark" ? "light" : "dark";
    this.override = next === this.system ? null : next;
    if (this.override === null) storage?.removeItem(STORAGE_KEY);
    else storage?.setItem(STORAGE_KEY, this.override);
    applyTheme(this.current);
  }
}

export const theme = new ThemeState();
