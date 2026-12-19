<script lang="ts">
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { money, monthName, shiftMonth, total } from "#lib/usage.ts";
  import PageHeader from "#lib/components/page-header.svelte";
  import UsageReport from "#lib/components/usage-report.svelte";
  import { ErrorState, LoadingState } from "#lib/components/ui/feedback/index.ts";
  import { useUsage } from "#lib/hooks/use-usage.svelte.ts";
  const usage = useUsage();
  const month = $derived(usage.view.month);
</script>

<svelte:head><title>Usage | Great Minds</title></svelte:head>
<div class="flex h-dvh flex-col overflow-hidden">
  <PageHeader />
  <main class="min-h-0 flex-1 overflow-y-scroll">
    <div class="mx-auto max-w-[740px] px-5 pt-6 pb-24 md:px-10 md:pt-12">
      <div class="flex items-center justify-between">
        <h1 class="editorial-title">Usage</h1>
        {#if usage.view.canAdmin}
          <nav
            aria-label="Usage scope"
            class="flex divide-x divide-ink-border font-mono text-[13px] text-warm-faint"
          >
            {#each ["Personal", "Admin"] as name}
              <button
                class="relative cursor-pointer px-3 text-gold last:pr-0 after:absolute after:-inset-y-3 after:inset-x-0 aria-pressed:font-bold aria-[pressed=false]:text-warm-faint"
                aria-pressed={usage.view.admin === (name === "Admin")}
                onclick={() =>
                  usage.change({ scope: name === "Admin" ? "admin" : "", by: "", day: "" })}
                >{name}</button
              >
            {/each}
          </nav>
        {/if}
      </div>
      <p class="mt-1 mb-6 font-mono text-[12px] text-warm-faint md:mb-8 md:text-[13px]">
        {usage.view.admin ? "All accounts" : "Your account"} · recorded AI costs
      </p>
      <div class="border-t border-warm pt-2">
        <div
          class="-ml-3 flex flex-wrap items-center text-[18px] tracking-tight min-[360px]:text-[21px] md:text-[25px]"
        >
          <button
            class="grid size-11 shrink-0 cursor-pointer place-items-center text-gold disabled:opacity-30"
            disabled={month === "1000-01"}
            aria-label="Previous month"
            onclick={() => usage.change({ month: shiftMonth(month, -1), day: "" })}
            ><ChevronLeft size={17} /></button
          >
          <h2 class="w-[5.85em] shrink-0 text-center" aria-live="polite">{monthName(month)}</h2>
          <button
            class="grid size-11 shrink-0 cursor-pointer place-items-center text-gold disabled:cursor-default disabled:opacity-30"
            disabled={month === usage.current}
            aria-label="Next month"
            onclick={() => usage.change({ month: shiftMonth(month, 1), day: "" })}
            ><ChevronRight size={17} /></button
          >
          {#if usage.query.data}<span
              class="ml-auto max-w-full shrink-0 text-right tabular-nums wrap-anywhere"
              >{money(total(usage.query.data.entries))}</span
            >{/if}
        </div>
      </div>
      {#if usage.query.isError}<ErrorState
          message="Couldn’t load usage."
          onRetry={() => void usage.query.refetch()}
        />
      {:else if usage.query.data}<UsageReport
          data={usage.query.data}
          view={usage.view}
          change={usage.change}
        />
      {:else}<LoadingState label="Loading usage…" />{/if}
    </div>
  </main>
</div>
