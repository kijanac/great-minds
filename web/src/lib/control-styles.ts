export const FILTER_CHIP_CLASS =
  "rounded-sm border-control-border px-3 font-mono text-[length:var(--text-chrome)] font-normal tracking-[0.08em] text-warm-ghost hover:border-gold-dim hover:bg-transparent hover:text-warm-faint focus-visible:ring-0 data-pressed:border-gold-dim data-pressed:bg-control-active data-pressed:text-control-active-foreground aria-pressed:border-gold-dim aria-pressed:bg-control-active aria-pressed:text-control-active-foreground data-[state=on]:border-gold-dim data-[state=on]:bg-control-active data-[state=on]:text-control-active-foreground";

export const POPOVER_SURFACE_CLASS =
  "rounded-sm border border-control-border bg-control-popover text-control-popover-foreground shadow-none ring-0";

export const COMMAND_TRIGGER_CLASS =
  "group relative flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-warm-ghost outline-gold before:absolute before:inset-[5px] before:rounded-[4px] hover:text-gold hover:before:bg-control-active focus-visible:outline-2 active:before:bg-control-active aria-expanded:text-gold aria-expanded:before:bg-control-active motion-safe:transition-colors motion-safe:before:transition-colors [&_svg]:relative [&_svg]:size-[19px] [&_svg]:stroke-[1.75]";

const MENU_SURFACE_CLASS =
  "z-50 max-w-[calc(100vw-1rem)] border border-menu-rule bg-menu text-warm outline-none motion-safe:data-[state=open]:animate-[menu-in_180ms_cubic-bezier(.22,1,.36,1)]";

export const COMMAND_MENU_CLASS = `${MENU_SURFACE_CLASS} w-46 rounded-[6px] p-[5px] font-mono text-[13px] leading-[1.4] tracking-[0.015em] shadow-[0_2px_4px_#180f0409,0_8px_24px_#170e0317] [&_[data-variant=default]_svg]:text-warm-ghost`;

export const CHOICE_MENU_CLASS = `${MENU_SURFACE_CLASS} w-[12.375rem] rounded-[3px] px-2 py-[7px] font-serif text-[15px] leading-normal shadow-[0_2px_3px_#1c120715,0_10px_24px_#1c12071c] [&_svg]:text-gold`;

export const MENU_ITEM_CLASS =
  "flex min-h-11 cursor-pointer items-center gap-3 rounded-[3px] px-3 py-1 wrap-anywhere outline-hidden select-none data-highlighted:bg-control-active data-highlighted:text-gold data-disabled:pointer-events-none data-disabled:opacity-50 motion-safe:transition-colors [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

export const SETTINGS_ACTION_CLASS =
  "h-auto min-h-11 gap-1.5 rounded-sm px-2 py-1 font-mono text-[length:var(--text-chrome)] font-normal tracking-[0.03em] text-gold hover:bg-control-active hover:text-gold-hover max-[361px]:text-[10px]";

export const SETTINGS_EMPTY_CLASS =
  "border-t border-menu-rule py-3 font-serif text-small leading-normal text-warm-dim italic";

export const SETTINGS_FIELD_LABEL_CLASS =
  "mb-2 block font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase";

export const SETTINGS_LIST_CLASS =
  "divide-y divide-ink-border/60 border-t border-menu-rule border-b border-b-ink-border/60";

export const DESTRUCTIVE_ACTION_CLASS =
  "border border-red-400/30 bg-red-400/10 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-red-400 hover:bg-red-400/20 disabled:opacity-40";

export const DIALOG_DESCRIPTION_CLASS =
  "font-serif text-[length:var(--text-small)] leading-relaxed text-warm-dim";
