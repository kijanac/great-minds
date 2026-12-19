<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import AccountMenu from "#lib/components/account-menu.svelte";
  import type { FileIngestBatch, Uuid } from "@great-minds/domain";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import { useQueryClient } from "@tanstack/svelte-query";
  import { onDestroy, untrack } from "svelte";

  import { errorMessage, newUuid } from "@great-minds/client";
  import { run } from "#lib/api/app.ts";
  import { hashFiles, type HashedFile } from "#lib/api/ingest.ts";
  import { cancelJob, requestCompile, retryUrlJob, startUrlJob } from "#lib/api/jobs.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import RunOutcome from "#lib/components/run-outcome.svelte";
  import { LoadingState } from "#lib/components/ui/feedback/index.ts";
  import RunProgress from "#lib/components/run-progress.svelte";
  import { Alert, AlertDescription } from "#lib/components/ui/alert/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { fileIngestDrafts, forgetUpload } from "#lib/hooks/file-ingest-drafts.svelte.ts";
  import { useActiveJobs } from "#lib/hooks/use-active-job.svelte.ts";
  import {
    fileIngestKey,
    missingUploadFiles,
    useFileIngestBatch,
    useFileUpload,
    useUploadState,
  } from "#lib/hooks/use-file-ingest.svelte.ts";
  import { useJobSSE } from "#lib/hooks/use-job-sse.svelte.ts";
  import { useMe } from "#lib/hooks/use-me.svelte.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let {
    routeJobId = null,
    routeVaultId = null,
  }: { routeJobId?: Uuid | null; routeVaultId?: Uuid | null } = $props();
  // Old run URLs can still use their saved upload draft or the vault at entry.
  const runVault = untrack(() =>
    routeJobId === null
      ? null
      : (routeVaultId ??
        fileIngestDrafts().find(({ batchId }) => batchId === routeJobId)?.vaultId ??
        activeVault.id),
  );

  const queryClient = useQueryClient();
  const vaults = useVaults();
  const me = useMe();
  let pageError = $state<string | null>(null);
  let resolverStarted = false;
  let actionError = $state<string | null>(null);
  let readingFiles = $state(false);
  let picker: HTMLInputElement;
  let navigationEpoch = 0;

  beforeNavigate(({ shallow, type }) => {
    if (!shallow || type !== "goto") navigationEpoch += 1;
  });
  onDestroy(() => {
    navigationEpoch += 1;
  });

  const upload = useUploadState(runVault, () => routeJobId);
  const sendUpload = useFileUpload();
  const draft = $derived(
    fileIngestDrafts().find(
      ({ batchId, vaultId }) => batchId === routeJobId && vaultId === runVault,
    ),
  );
  const batchQuery = useFileIngestBatch(
    () => runVault,
    () => routeJobId,
    () => vaults.isFetched && !upload.running,
    ownsBatch,
  );
  const fileBatch = $derived(batchQuery.data ?? null);
  const lookupError = $derived(
    batchQuery.error ? errorMessage(batchQuery.error, "Couldn’t check this upload.") : null,
  );
  const resolveError = $derived(pageError ?? (!draft && !fileBatch ? lookupError : null));
  const urlParam = $derived(page.url.searchParams.get("url"));
  const viewingActiveJobs = $derived(!routeJobId && !urlParam);
  const activeJobs = useActiveJobs(() =>
    viewingActiveJobs ? (routeVaultId ?? activeVault.id) : null,
  );
  const jobVaultId = $derived(fileBatch || (batchQuery.data === null && !draft) ? runVault : null);
  const canManage = $derived(fileBatch ? ownsBatch(fileBatch) : ownsVault(jobVaultId));

  const progress = useJobSSE(
    () => routeJobId,
    () => jobVaultId,
  );
  const job = $derived(progress.snapshot);
  const firstErrored = $derived(job?.track.find((stage) => stage.status === "failed"));
  const runError = $derived(progress.overallError ?? resolveError);
  const retryUrl = $derived(job?.trigger === "url" && job.phase === "source_ingest");
  const retryLabel = $derived.by(() => {
    if (progress.overallCancelled) return "Run again";
    if (retryUrl) return "Retry URL";
    return firstErrored?.key === "upload" ? "Compile saved files" : "Run again";
  });
  const stopped = $derived(Boolean(runError) || progress.overallCancelled);
  const uploading = $derived(
    fileBatch?.status === "uploading" && !progress.overallDone && !stopped,
  );
  const missing = $derived(fileBatch ? missingUploadFiles(fileBatch) : []);
  const missingHashes = $derived(new Set(missing.map((file) => file.hash)));
  const retryFiles = $derived(upload.files.filter((file) => missingHashes.has(file.hash)));
  const transferErrors = $derived(new Map(upload.failures.map(({ hash, error }) => [hash, error])));
  const uploadError = $derived(upload.error ?? lookupError);
  const uploadStatus = $derived.by(() => {
    if (readingFiles) return "Checking selected files…";
    if (!fileBatch && upload.running) return "Starting upload…";
    if (!fileBatch && batchQuery.isPending) return "Checking upload…";
    if (!upload.running) return null;
    return missing.length === 0 ? "Finishing upload…" : "Uploading files…";
  });

  function ownsVault(vaultId: Uuid | null) {
    return (
      auth.userId !== null &&
      vaults.data?.some((vault) => vault.id === vaultId && vault.owner_id === auth.userId) === true
    );
  }

  function ownsBatch(batch: FileIngestBatch) {
    return batch.created_by === auth.userId && ownsVault(batch.vault_id);
  }

  function openOutcomeArticle(filePath: string) {
    void goto(vaultHref(`/doc/${filePath}`, jobVaultId));
  }

  function captureRouteOwnership() {
    const epoch = navigationEpoch;
    const href = page.url.href;
    const userId = auth.userId;
    return () => navigationEpoch === epoch && page.url.href === href && auth.userId === userId;
  }

  $effect(() => {
    const currentUrl = urlParam;
    const vaultId = routeVaultId ?? activeVault.id;
    if (resolverStarted || routeJobId || !vaultId || !currentUrl || !vaults.isFetched) return;
    resolverStarted = true;
    const ownsResolver = captureRouteOwnership();
    if (!ownsVault(vaultId)) {
      pageError = "Only vault owners can add sources or update this vault.";
      return;
    }

    void (async () => {
      try {
        const job = await run(startUrlJob(vaultId, currentUrl));
        await queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "active-job"] });
        if (!ownsResolver()) return;
        await goto(vaultHref(`/pipeline/runs/${job.id}`, vaultId), { replace: true });
      } catch (error) {
        if (ownsResolver()) pageError = errorMessage(error, "Job unavailable");
      }
    })();
  });

  function startAgain() {
    if (!draft || !ownsVault(draft.vaultId) || upload.running) return;
    actionError = null;
    sendUpload.retryStart(draft, upload.files);
  }

  async function discardAttempt() {
    if (!draft || !auth.userId || upload.running) return;
    try {
      forgetUpload(auth.userId, draft.batchId);
      await goto("/", { replace: true });
    } catch {
      actionError = "Couldn’t discard this attempt. Try again.";
    }
  }

  function uploadFiles(files: readonly HashedFile[]) {
    if (!canManage || !fileBatch || !uploading || upload.running) return;
    actionError = null;
    sendUpload.advance(fileBatch, files);
  }

  async function reselectFiles() {
    const selected = Array.from(picker.files ?? []);
    picker.value = "";
    if (selected.length === 0 || readingFiles || upload.running || !fileBatch || !canManage) return;
    const ownsSelection = captureRouteOwnership();
    readingFiles = true;
    actionError = null;
    try {
      const hashed = await run(hashFiles(selected));
      if (!ownsSelection()) return;
      const files = hashed.filter((file) => missingHashes.has(file.hash));
      if (files.length > 0) uploadFiles([...retryFiles, ...files]);
      else actionError = "None of the selected files match the files still missing.";
    } catch (error) {
      if (ownsSelection()) actionError = errorMessage(error, "Couldn’t read the selected files.");
    } finally {
      readingFiles = false;
    }
  }

  async function cancel() {
    const id = routeJobId;
    const userId = auth.userId;
    const vaultId = jobVaultId;
    if (!canManage || !id || !vaultId) return;
    const ownsAction = captureRouteOwnership();
    actionError = null;
    try {
      await run(cancelJob(vaultId, id));
      void queryClient.invalidateQueries({ queryKey: fileIngestKey(vaultId, id, userId) });
      void queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "active-job"] });
    } catch (error) {
      if (ownsAction()) actionError = errorMessage(error, "Couldn’t cancel this run.");
    }
  }

  async function retry() {
    const vaultId = jobVaultId;
    if (!canManage || !vaultId || !routeJobId) return;
    const ownsAction = captureRouteOwnership();
    actionError = null;
    const nextId = newUuid();
    try {
      const job = await run(
        retryUrl ? retryUrlJob(vaultId, routeJobId, nextId) : requestCompile(vaultId, nextId),
      );
      if (ownsAction())
        await goto(vaultHref(`/pipeline/runs/${job.id}`, vaultId), { replace: true });
    } catch (error) {
      if (ownsAction()) actionError = errorMessage(error, "Couldn’t start a new run.");
    }
  }
</script>

<svelte:head>
  <title>Pipeline | Great Minds</title>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden">
  <header class="flex shrink-0 items-center gap-4 border-b border-ink-subtle px-1.5 py-1.5 md:px-4">
    <Button
      variant="ghost"
      size="icon-xs"
      onclick={() => void goto("/")}
      aria-label="back to home"
      class="size-11 text-muted-foreground hover:bg-transparent hover:text-gold"
    >
      <ArrowLeft size={14} />
    </Button>
    {#if canManage && !resolveError && (progress.running || uploading)}
      <Button
        variant="ghost"
        size="xs"
        onclick={() => void cancel()}
        class="ml-auto h-auto rounded-sm px-3 py-1 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-warm-ghost hover:bg-transparent hover:text-red-400/90"
      >
        cancel
      </Button>
    {/if}
    <div class="ml-auto">
      <AccountMenu />
    </div>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    <main class="mx-auto max-w-[640px] px-4 pt-10 pb-20 md:px-10">
      {#if actionError}
        <Alert variant="destructive" class="mb-8 rounded-sm border-red-400/25 bg-red-400/5">
          <AlertDescription
            class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-red-400/90"
          >
            {actionError}
          </AlertDescription>
        </Alert>
      {/if}

      {#snippet actionButton(label: string, action: () => void, disabled = false)}
        <Button
          variant="outline"
          size="xs"
          onclick={action}
          {disabled}
          class="h-auto rounded-sm border-gold-dim px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold uppercase hover:bg-gold/10"
        >
          {label}
        </Button>
      {/snippet}

      {#if viewingActiveJobs}
        <h1 class="mb-6 font-serif text-[length:var(--text-title)] text-warm">Active runs</h1>
        {#if activeJobs.entries.length > 0}
          <ul class="divide-y divide-ink-subtle border-y border-ink-subtle">
            {#each activeJobs.entries as entry (entry.id)}
              <li>
                <a
                  href={entry.href}
                  class="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 py-3 text-warm-dim hover:text-gold [overflow-wrap:anywhere]"
                >
                  <span class="font-serif text-[length:var(--text-body)]">{entry.title}</span>
                  <span class="font-mono text-[length:var(--text-chrome)] text-warm-ghost">
                    {entry.detail}
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        {/if}
        <div class="mt-4 font-mono text-[length:var(--text-chrome)] text-warm-faint">
          {#if activeJobs.query.isError}
            <p class="mb-3" role="alert">Couldn’t load active runs.</p>
            {@render actionButton("Try again", () => void activeJobs.query.refetch())}
          {:else if activeJobs.query.isPending}
            <p role="status">Loading runs…</p>
          {:else if activeJobs.entries.length === 0}
            <p>No active runs.</p>
          {:else if activeJobs.query.hasNextPage}
            {@render actionButton(
              "Load more",
              () => void activeJobs.query.fetchNextPage(),
              activeJobs.query.isFetching,
            )}
          {/if}
        </div>
      {:else if routeJobId && !draft && !uploading && !job && !resolveError && !progress.streamError}
        <LoadingState label="Opening run…" />
      {:else if draft || uploading}
        {#if uploadStatus}
          <p role="status" class="mb-6 font-serif text-[length:var(--text-body)] text-warm-dim">
            {uploadStatus}
          </p>
        {:else}
          <section class="mb-8 rounded-sm border border-gold-dim bg-ink-raised p-5">
            <h1 class="mb-2 font-serif text-[length:var(--text-body)] text-warm-dim">
              {!fileBatch
                ? "Upload not confirmed"
                : missing.length === 0
                  ? "Ready to finish"
                  : "Upload paused"}
            </h1>
            {#if fileBatch}
              <p class="mb-3 font-mono text-[length:var(--text-chrome)] text-warm-faint">
                {fileBatch.files.length - missing.length} of {fileBatch.files.length} files received
              </p>
              {#if missing.length > 0}
                <ul
                  aria-label="Missing files"
                  class="mb-4 max-h-48 space-y-1 overflow-y-auto font-mono text-[length:var(--text-chrome)] text-warm-faint"
                >
                  {#each missing as file (file.hash)}
                    {@const error = transferErrors.get(file.hash)}
                    <li class="[overflow-wrap:anywhere]">
                      {file.name}{error ? ` · ${error}` : ""}
                    </li>
                  {/each}
                </ul>
              {/if}
            {/if}
            {#if uploadError}
              <p
                role="alert"
                class="mb-4 font-mono text-[length:var(--text-chrome)] text-red-400/90 [overflow-wrap:anywhere]"
              >
                {uploadError}
              </p>
            {/if}
            <div class="flex flex-wrap gap-3">
              {#if draft}
                {#if ownsVault(draft.vaultId)}
                  {@render actionButton("Retry starting upload", startAgain, !me.canUseModels)}
                {/if}
                <Button variant="ghost" size="xs" onclick={() => void discardAttempt()}
                  >Discard attempt</Button
                >
              {:else if canManage}
                {#if missing.length === 0}
                  {@render actionButton("Finish upload", () => uploadFiles([]), !me.canUseModels)}
                {:else}
                  {#if retryFiles.length > 0}
                    {@render actionButton("Retry upload", () => uploadFiles(retryFiles))}
                  {/if}
                  {@render actionButton("Reselect files", () => picker.click())}
                {/if}
              {/if}
            </div>
          </section>
        {/if}
      {/if}
      <input type="file" multiple hidden bind:this={picker} onchange={() => void reselectFiles()} />

      {#if progress.streamError && !resolveError}
        <div class="mb-8 rounded-sm border border-gold-dim bg-ink-raised p-5">
          <p
            class="mb-4 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost"
          >
            Lost touch with this run: {progress.streamError}
          </p>
          <Button
            variant="ghost"
            size="xs"
            onclick={() => progress.reconnect()}
            class="h-auto rounded-sm px-3 py-1 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold hover:bg-transparent hover:text-gold-hover"
          >
            reconnect
          </Button>
        </div>
      {/if}

      {#snippet browseLibrary()}
        <Button
          variant="ghost"
          size="xs"
          onclick={() => void goto("/library")}
          class="h-auto rounded-sm px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-warm-ghost uppercase hover:bg-transparent hover:text-warm-faint"
        >
          Browse the library
        </Button>
      {/snippet}

      {#if stopped}
        {#snippet stoppedActions()}
          <div class="mb-8 flex flex-wrap items-center gap-3">
            {#if resolveError && lookupError}
              {@render actionButton("Try again", () => void batchQuery.refetch())}
            {:else if !resolveError && canManage && (progress.overallCancelled || fileBatch?.status !== "uploading")}
              {@render actionButton(retryLabel, () => void retry(), !me.canUseModels)}
            {/if}
            {@render browseLibrary()}
          </div>
        {/snippet}
        <div class="mb-10">
          {#if resolveError || (runError && fileBatch?.status === "uploading")}
            <h1
              class="mt-1 mb-6 font-serif text-[length:var(--text-title)] leading-[1.25] text-warm"
            >
              {resolveError ? "Couldn’t load this run" : "Upload stopped"}
            </h1>
            {@render stoppedActions()}
          {:else}
            <RunOutcome
              outcome={job?.outcome ?? null}
              vaultId={jobVaultId}
              onOpen={openOutcomeArticle}
              stopped={runError
                ? { kind: "failed", stage: firstErrored?.title ?? null }
                : { kind: "cancelled", stage: null }}
              actions={stoppedActions}
            />
          {/if}
          {#if runError}
            <details>
              <summary
                class="cursor-pointer font-mono text-[length:var(--text-chrome)] text-warm-ghost hover:text-warm-faint"
              >
                Details
              </summary>
              <p
                class="mt-2 font-mono text-[length:var(--text-chrome)] text-red-400/90 [overflow-wrap:anywhere]"
              >
                {runError}
              </p>
            </details>
          {/if}
        </div>
      {:else if progress.overallDone}
        <div class="motion-safe:animate-[slide-up_0.3s_ease-out]">
          <RunOutcome
            outcome={job?.outcome ?? null}
            vaultId={jobVaultId}
            onOpen={openOutcomeArticle}
          />
          <Button
            variant="outline"
            size="sm"
            onclick={() => void goto("/library")}
            class="mt-1 mb-10 rounded-sm border-gold-dim font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold uppercase hover:bg-gold/10"
          >
            Browse the library
          </Button>
        </div>
      {/if}

      {#if job && job.track.length > 0}
        <RunProgress
          track={job.track}
          running={progress.running && !uploading}
          startedAt={job.created_at}
          completedAt={progress.overallDone ? job.completed_at : null}
          waitingUntil={job.waiting_until ?? null}
        />
      {/if}
    </main>
  </div>
</div>
