<script lang="ts">
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import type { Usage } from "@great-minds/domain";
  import { daily, ledger, money, monthName, shiftMonth, total, type Line } from "#lib/usage.ts";
  import UsageChart from "./usage-chart.svelte";
  let {
    data,
    view,
    current,
    change,
  }: {
    data: Usage;
    view: { month: string; by: string; tabs: string[]; day: number; admin: boolean };
    current: string;
    change: (values: Record<string, string>) => void;
  } = $props();
  const month = $derived(view.month);
  const previous = $derived(shiftMonth(month, -1));
  const day = $derived(
    Number.isInteger(view.day) && view.day > 0 && view.day <= data.days ? view.day : 0,
  );
  const rows = $derived(ledger(data, month, view.by, day));
  const series = $derived(daily(data));
  const select = (value: number) => change({ day: value ? String(value) : "" });
</script>

<section aria-label="Monthly totals" class="border-t border-warm pt-2">
  <div class="-ml-3 flex items-center text-[21px] tracking-tight md:text-[25px]">
    <button
      class="grid size-11 cursor-pointer place-items-center text-gold disabled:opacity-30"
      disabled={month === "1000-01"}
      aria-label="Previous month"
      onclick={() => change({ month: previous, day: "" })}><ChevronLeft size={17} /></button
    >
    <h2>{monthName(month)}</h2>
    <button
      class="grid size-11 cursor-pointer place-items-center text-gold disabled:cursor-default disabled:opacity-30"
      disabled={month === current}
      aria-label="Next month"
      onclick={() => change({ month: shiftMonth(month, 1), day: "" })}
      ><ChevronRight size={17} /></button
    >
    <span class="ml-auto">{money(total(data.entries))}</span>
  </div>
  <div
    class="flex flex-wrap justify-between gap-x-3 font-mono text-[12px] text-warm-faint md:text-[13px]"
  >
    <span>{monthName(month, true)} 1–{data.days}, {month.slice(0, 4)}</span><span
      >{monthName(previous, true)} 1–{data.previous_days} · {money(data.previous_micros)}</span
    >
  </div>
  <UsageChart {series} {day} month={monthName(month, true)} {select} />
</section>
<nav
  aria-label="Group by"
  class="flex flex-wrap justify-between gap-x-2 border-b border-ink-border font-mono text-[12px] text-warm-faint min-[380px]:justify-start min-[380px]:gap-x-5 min-[380px]:text-[13px] md:text-sm"
>
  {#each view.tabs as tab}
    <button
      aria-pressed={tab === view.by}
      class="-mb-px min-h-11 cursor-pointer border-b-2 border-transparent hover:text-gold aria-pressed:border-gold aria-pressed:font-bold aria-pressed:text-gold"
      onclick={() => change({ by: tab })}>{tab}</button
    >
  {/each}
</nav>
{#if day}
  <div class="flex items-center justify-between border-b border-ink-border font-mono text-[13px]">
    <span aria-live="polite"
      >{monthName(month, true)}
      {day} · {money(series[day - 1].research + series[day - 1].updates)}</span
    ><button class="min-h-11 cursor-pointer text-gold" onclick={() => select(0)}>All days ×</button>
  </div>
{/if}
{#snippet lines(items: Line[], depth = 0)}
  {#each items as item}
    {#if item.children.length}
      <details class="border-ink-subtle not-first:border-t">
        <summary
          class="flex min-h-11 cursor-pointer items-center gap-2 py-2 hover:text-gold"
          class:primary={depth === 0}
        >
          <ChevronRight
            class="-ml-0.5 size-4 shrink-0 text-gold motion-safe:transition-transform"
          /><span class="min-w-0 flex-1 wrap-anywhere">{item.label}</span><span
            class="font-mono text-[0.86em]">{money(item.micros, depth > 0)}</span
          >
        </summary>
        <div class="pb-2 pl-5 text-[13px] text-warm-faint md:pl-6 md:text-[14px]">
          {#if item.label === "Vault updates" && view.by === "Activity"}<p
              class="pb-2 leading-relaxed italic"
            >
              Updates count toward the vault owner, whoever started them. Only work recorded in this
              period is shown.
            </p>{/if}
          {@render lines(item.children, depth + 1)}
        </div>
      </details>
    {:else}
      <div class="flex min-h-9 items-center justify-between gap-2 py-1">
        <span class="wrap-anywhere">{item.label}</span><span class="font-mono text-[0.93em]"
          >{money(item.micros, true)}</span
        >
      </div>
    {/if}
  {/each}
{/snippet}
{#key [view.admin, month, view.by, day].join(":")}
  {#if view.by === "Conversations"}
    <p class="py-4 text-sm leading-relaxed text-warm-faint italic">
      Only reply costs linked to your available conversations. Older costs, searches and titles
      aren’t included.
    </p>
  {:else if view.by === "Models"}
    <p class="py-4 text-sm leading-relaxed text-warm-faint italic">
      Earlier Ask records can combine several models. They appear under Unattributed.
    </p>
  {/if}
  {#if rows.length}
    {#if view.by === "People"}<p class="py-4 text-sm leading-relaxed text-warm-faint italic">
        Vault updates count toward the owner, even when someone else started them.
      </p>{/if}
    <div>{@render lines(rows)}</div>
    <div class="flex items-center justify-between border-t border-warm py-4 pl-[22px]">
      <i>{view.by === "Conversations" ? "Linked replies" : day ? "Day total" : "Total"}</i><span
        class="font-mono text-sm font-bold">{money(total(rows))}</span
      >
    </div>
  {:else}<p class="py-8 text-center text-sm text-warm-faint italic">
      {view.by === "Conversations" ? "No linked replies" : "No costs recorded"} this {day
        ? "day"
        : "month"}.
    </p>{/if}
{/key}
<details class="text-sm leading-relaxed text-warm-faint">
  <summary class="flex min-h-11 cursor-pointer items-center gap-2 font-mono text-[13px] text-gold"
    ><ChevronRight size={15} /> What’s counted?</summary
  >
  <p>
    These are recorded costs in USD, not a bill. Research includes Ask, generated titles and
    searches, including searches inside Ask. Vault updates count toward the owner’s account. Vaults
    you can’t open are grouped together.
  </p>
  <p class="mt-3">
    Days use UTC. Some costs come from provider reports, others from token prices. Delayed or
    missing costs can change these amounts. Hosting and external search fees aren’t included.
  </p>
</details>

<style>
  summary::-webkit-details-marker {
    display: none;
  }
  details[open] > summary {
    color: var(--gold);
  }
  details[open] > summary > :global(svg) {
    transform: rotate(90deg);
  }
  .primary {
    min-height: 54px;
    font-size: 16px;
  }
  @media (min-width: 640px) {
    .primary {
      min-height: 57px;
      font-size: 17px;
    }
  }
</style>
