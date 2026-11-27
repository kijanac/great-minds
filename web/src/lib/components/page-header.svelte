<script lang="ts">
  import { page } from "$app/state";
  import type { Snippet } from "svelte";

  let {
    title,
    detail,
    trailing,
  }: {
    title?: string;
    detail?: Snippet;
    trailing?: Snippet;
  } = $props();

  const sections = [
    { href: "/", label: "home" },
    { href: "/library", label: "library" },
    { href: "/workbook", label: "workbook" },
  ];
  const current = (href: string) =>
    href === "/" ? page.url.pathname === "/" : page.url.pathname.startsWith(href);
</script>

<header
  class="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-ink-subtle px-4 pt-4 pb-3 md:px-6"
>
  <div class="flex min-w-0 items-center gap-4">
    <nav
      aria-label="sections"
      class="flex items-center gap-4 font-mono text-[length:var(--text-chrome)] tracking-[0.14em] uppercase"
    >
      {#each sections as section (section.href)}
        <a
          href={section.href}
          aria-current={current(section.href) ? "page" : undefined}
          class={current(section.href)
            ? "text-gold"
            : "text-muted-foreground transition-colors hover:text-gold"}>{section.label}</a
        >
      {/each}
    </nav>
    {#if title}
      <span
        class="hidden min-w-0 truncate font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase md:inline"
      >
        {title}
      </span>
    {/if}
    {@render detail?.()}
  </div>

  {@render trailing?.()}
</header>
