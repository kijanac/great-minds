<script lang="ts">
  import { goto } from "$app/navigation";
  import { errorDetails, uploadKind, type Uuid } from "@great-minds/domain";
  import { Effect } from "effect";
  import Plus from "@lucide/svelte/icons/plus";
  import Upload from "@lucide/svelte/icons/upload";
  import { onMount } from "svelte";

  import { checkDupes, hashFile, type HashedFile } from "#lib/api/ingest.ts";
  import { vaultHref } from "#lib/vault-selection.ts";
  import { run } from "#lib/api/app.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import { errorMessage, newUuid } from "@great-minds/client";
  import { useFileUpload } from "#lib/hooks/use-file-ingest.svelte.ts";
  import type { DroppedFile } from "#lib/types.ts";

  const HASH_CONCURRENCY = 4;
  const upload = useFileUpload();

  interface FileBase {
    id: Uuid;
    file: File;
    path: string;
  }
  interface CheckingFile extends FileBase {
    status: "checking";
    selected: true;
  }

  interface HashedIngestableFile extends FileBase {
    status: "unique" | "duplicate-in-batch" | "duplicate-in-vault";
    hash: HashedFile["hash"];
    selected: boolean;
  }

  interface UnsupportedFile extends FileBase {
    status: "unsupported";
    selected: false;
  }
  interface FailedFile extends FileBase {
    status: "error";
    selected: false;
    error: string;
  }

  type IngestableFile = CheckingFile | HashedIngestableFile | UnsupportedFile | FailedFile;

  function isHashedFile(file: IngestableFile): file is HashedIngestableFile {
    return (
      file.status === "unique" ||
      file.status === "duplicate-in-batch" ||
      file.status === "duplicate-in-vault"
    );
  }

  let {
    pipelineHref,
    vaultId,
    vaultName,
    locked = false,
  }: {
    pipelineHref: string | null;
    vaultId: Uuid;
    vaultName: string;
    locked?: boolean;
  } = $props();

  function isSelectableFile(file: IngestableFile): file is HashedIngestableFile {
    return file.status === "unique";
  }

  let expanded = $state(false);
  let isDragOver = $state(false);
  let touch = $state(false);

  $effect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const update = () => (touch = query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  });
  let url = $state("");
  let files = $state<IngestableFile[]>([]);
  let dragCounter = 0;
  let hashRunId = 0;
  let checkingVault = $state(false);
  let creatingBatch = $state(false);
  let importError = $state<string | null>(null);
  let showInVault = $state(false);
  let zone: HTMLDivElement;
  const canOpen = $derived(pipelineHref !== null || !locked);
  const hasFiles = $derived(files.length > 0);
  const selectedFiles = $derived(
    files.filter((file): file is HashedIngestableFile => isSelectableFile(file) && file.selected),
  );
  const selectedCount = $derived(selectedFiles.length);
  const checkingCount = $derived(files.filter((file) => file.status === "checking").length);
  const dupBatchCount = $derived(
    files.filter((file) => file.status === "duplicate-in-batch").length,
  );
  const dupVaultCount = $derived(
    files.filter((file) => file.status === "duplicate-in-vault").length,
  );
  const unsupportedCount = $derived(files.filter((file) => file.status === "unsupported").length);
  const selectedSize = $derived(selectedFiles.reduce((total, file) => total + file.file.size, 0));
  const sharedFolder = $derived(commonFolder(files.map((file) => file.path)));
  const shownFiles = $derived(
    showInVault ? files : files.filter((file) => file.status !== "duplicate-in-vault"),
  );
  const showZone = $derived(expanded && !hasFiles);
  const showReview = $derived(expanded && hasFiles);
  let reviewHeight = $state(0);
  const frameHeight = $derived(!expanded ? 56 : hasFiles ? reviewHeight + 2 : 332);
  const summary = $derived(
    [
      dupVaultCount > 0 ? `${dupVaultCount} already in the library` : null,
      dupBatchCount > 0 ? `${dupBatchCount} repeated` : null,
      unsupportedCount > 0 ? `${unsupportedCount} can’t be read` : null,
      checkingCount > 0
        ? `checking ${checkingCount}`
        : checkingVault
          ? "checking the library"
          : null,
    ]
      .filter((part) => part !== null)
      .join(" · "),
  );
  const paneClass = (visible: boolean) =>
    visible
      ? "opacity-100 transition-opacity delay-200 duration-[250ms]"
      : "pointer-events-none opacity-0 transition-opacity duration-100";

  function commonFolder(paths: readonly string[]): string {
    const folders = paths.map((path) => path.split("/").slice(0, -1));
    const [first, ...rest] = folders;
    if (first === undefined) return "";
    let depth = 0;
    while (depth < first.length && rest.every((folder) => folder[depth] === first[depth]))
      depth += 1;
    return depth === 0 ? "" : `${first.slice(0, depth).join("/")}/`;
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function supportsUpload(file: File): boolean {
    return uploadKind(file.name, file.type) !== null;
  }

  async function filesFromDrop(dataTransfer: DataTransfer): Promise<DroppedFile[]> {
    const entries = Array.from(dataTransfer.items)
      .map((item) => item.webkitGetAsEntry?.())
      .filter((entry): entry is FileSystemEntry => entry != null);

    if (entries.length > 0) return collectAll(entries, "");
    return Array.from(dataTransfer.files).map((file) => ({
      file,
      path: file.name,
    }));
  }

  function readFailure(kind: "file" | "folder", path: string, cause: unknown): Error {
    return new Error(`Unable to read ${kind} ${path}: ${errorDetails(cause).message}`);
  }

  function readFileEntry(entry: FileSystemFileEntry, path: string): Promise<File> {
    return new Promise((resolve, reject) =>
      entry.file(resolve, (cause) => reject(readFailure("file", path, cause))),
    );
  }

  function readDirectoryBatch(
    reader: FileSystemDirectoryReader,
    path: string,
  ): Promise<FileSystemEntry[]> {
    return new Promise((resolve, reject) =>
      reader.readEntries(resolve, (cause) => reject(readFailure("folder", path, cause))),
    );
  }

  async function collectAll(entries: FileSystemEntry[], prefix: string): Promise<DroppedFile[]> {
    const results: DroppedFile[] = [];
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isFile) {
        const file = await readFileEntry(entry as FileSystemFileEntry, path);
        results.push({ file, path });
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const children: FileSystemEntry[] = [];
        let batch: FileSystemEntry[];
        do {
          batch = await readDirectoryBatch(reader, path);
          children.push(...batch);
        } while (batch.length > 0);
        results.push(...(await collectAll(children, path)));
      }
    }
    return results;
  }

  function initialIngestable(dropped: DroppedFile[]): IngestableFile[] {
    return dropped.map(({ file, path }) => {
      const base = { id: newUuid(), file, path };
      return supportsUpload(file)
        ? { ...base, status: "checking", selected: true }
        : { ...base, status: "unsupported", selected: false };
    });
  }

  function close(event?: Event) {
    event?.stopPropagation();
    expanded = false;
    files = [];
    checkingVault = false;
    importError = null;
    showInVault = false;
    hashRunId += 1;
    url = "";
  }

  onMount(() => {
    let dragDepth = 0;
    const handleMouseDown = (event: MouseEvent) => {
      if (expanded && zone && !zone.contains(event.target as Node)) close();
    };
    const handleKeydown = (event: KeyboardEvent) => {
      if (expanded && event.key === "Escape") close();
    };
    const handleDragEnter = (event: DragEvent) => {
      event.preventDefault();
      dragDepth += 1;
      if (dragDepth > 0 && !expanded && !locked) expanded = true;
    };
    const handleDragLeave = (event: DragEvent) => {
      event.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
    };
    const handleDragOver = (event: DragEvent) => event.preventDefault();
    // Deliberately do not stop propagation. The innermost drop handler must
    // receive the DataTransfer before this document-level cleanup runs.
    const handleDocumentDrop = (event: DragEvent) => {
      event.preventDefault();
      dragDepth = 0;
    };

    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeydown);
    document.addEventListener("dragenter", handleDragEnter);
    document.addEventListener("dragleave", handleDragLeave);
    document.addEventListener("dragover", handleDragOver);
    document.addEventListener("drop", handleDocumentDrop);
    return () => {
      hashRunId += 1;
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeydown);
      document.removeEventListener("dragenter", handleDragEnter);
      document.removeEventListener("dragleave", handleDragLeave);
      document.removeEventListener("dragover", handleDragOver);
      document.removeEventListener("drop", handleDocumentDrop);
    };
  });

  function applyHash(
    current: IngestableFile[],
    id: Uuid,
    hash: HashedFile["hash"],
  ): IngestableFile[] {
    const duplicate = current.some(
      (file) => file.id !== id && isHashedFile(file) && file.hash === hash,
    );
    return current.map((file) =>
      file.id === id && file.status === "checking"
        ? {
            ...file,
            hash,
            status: duplicate ? "duplicate-in-batch" : "unique",
            selected: !duplicate,
          }
        : file,
    );
  }

  async function runHashingPipeline(initial: IngestableFile[], selectedVaultId: Uuid) {
    hashRunId += 1;
    const runId = hashRunId;

    await run(
      Effect.forEach(
        initial,
        (item) =>
          Effect.promise(async () => {
            if (hashRunId !== runId || item.status !== "checking") return;
            try {
              const hash = await hashFile(item.file);
              if (hashRunId !== runId) return;
              files = applyHash(files, item.id, hash);
            } catch (error) {
              if (hashRunId !== runId) return;
              files = files.map((file) =>
                file.id === item.id && file.status === "checking"
                  ? {
                      ...file,
                      status: "error",
                      selected: false,
                      error: errorMessage(error, "hash failed"),
                    }
                  : file,
              );
            }
          }),
        { concurrency: HASH_CONCURRENCY, discard: true },
      ),
    );
    if (hashRunId !== runId) return;

    const hashes = files.filter(isHashedFile).map((file) => file.hash);
    if (hashes.length === 0) return;
    checkingVault = true;
    try {
      const existing = await run(checkDupes(selectedVaultId, [...new Set(hashes)]));
      if (hashRunId !== runId || existing.size === 0) return;
      files = files.map((file) =>
        isHashedFile(file) && existing.has(file.hash)
          ? { ...file, status: "duplicate-in-vault", selected: false }
          : file,
      );
    } catch (error) {
      if (hashRunId === runId)
        importError = errorMessage(error, "Couldn’t check which files are already in this vault.");
    } finally {
      if (hashRunId === runId) checkingVault = false;
    }
  }

  function startWithFiles(dropped: DroppedFile[]) {
    if (dropped.length === 0) return;
    checkingVault = false;
    importError = null;
    const initial = initialIngestable(dropped);
    files = initial;
    void runHashingPipeline(initial, vaultId);
  }

  async function handleDrop(event: DragEvent) {
    event.preventDefault();
    dragCounter = 0;
    isDragOver = false;
    if (event.dataTransfer === null) return;
    try {
      startWithFiles(await filesFromDrop(event.dataTransfer));
    } catch (error) {
      importError = errorMessage(error, "Unable to read dropped items");
    }
  }

  function handleBrowse() {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = true;
    input.hidden = true;
    // In the DOM so the document owns it while the native dialog is open;
    // an unreferenced detached input can be GC'd before change fires.
    document.body.appendChild(input);
    input.onchange = () => {
      const picked = Array.from(input.files ?? []);
      input.remove();
      startWithFiles(
        picked.map((file) => ({
          file,
          path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
        })),
      );
    };
    input.oncancel = () => input.remove();
    input.click();
  }

  function submitUrl() {
    const trimmed = url.trim();
    if (trimmed) void goto(vaultHref(`/pipeline?url=${encodeURIComponent(trimmed)}`, vaultId));
  }

  function toggleSelected(id: Uuid) {
    files = files.map((file) =>
      file.id === id && isSelectableFile(file) ? { ...file, selected: !file.selected } : file,
    );
  }

  async function confirm() {
    const uploadFiles: HashedFile[] = selectedFiles.map((item) => ({
      file: item.file,
      hash: item.hash,
    }));
    const userId = auth.userId;
    if (uploadFiles.length === 0 || creatingBatch || locked || userId === null) return;

    creatingBatch = true;
    importError = null;
    try {
      const batchId = upload.begin(userId, vaultId, uploadFiles);
      await goto(vaultHref(`/pipeline/runs/${batchId}`, vaultId));
    } catch {
      importError = "Couldn’t open this upload. Try again.";
    } finally {
      creatingBatch = false;
    }
  }

  function handleCircleClick() {
    if (pipelineHref) void goto(pipelineHref);
    else expanded = true;
  }

  function statusLabel(status: IngestableFile["status"]): string {
    switch (status) {
      case "checking":
        return "checking…";
      case "unique":
        return "new";
      case "duplicate-in-batch":
        return "repeated";
      case "duplicate-in-vault":
        return "in library";
      case "unsupported":
        return "can’t read";
      case "error":
        return "error";
    }
  }
</script>

<div
  role="group"
  class="flex w-full flex-col items-center"
  bind:this={zone}
  ondragenter={expanded
    ? (event) => {
        event.preventDefault();
        dragCounter += 1;
        isDragOver = true;
      }
    : undefined}
  ondragover={expanded ? (event) => event.preventDefault() : undefined}
  ondragleave={expanded
    ? (event) => {
        event.preventDefault();
        dragCounter -= 1;
        if (dragCounter <= 0) {
          dragCounter = 0;
          isDragOver = false;
        }
      }
    : undefined}
  ondrop={expanded ? handleDrop : undefined}
>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex - the frame is a keyboard button only while closed -->
  <div
    role={expanded ? undefined : "button"}
    tabindex={expanded ? undefined : canOpen ? 0 : -1}
    aria-disabled={!expanded && !canOpen ? true : undefined}
    aria-expanded={expanded}
    aria-label={expanded ? "add sources" : pipelineHref ? "updating, open the run" : "add sources"}
    onclick={expanded || !canOpen ? undefined : handleCircleClick}
    onkeydown={(event) => {
      if (!expanded && canOpen && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        handleCircleClick();
      }
    }}
    style:height={`${frameHeight}px`}
    class={`relative overflow-hidden border border-dashed text-gold transition-[width,height,border-radius,background-color,border-color] duration-[450ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
      expanded
        ? `w-full cursor-default rounded-[4px] ${isDragOver ? "border-gold bg-ink-raised" : "border-ink-border bg-transparent"}`
        : `w-14 rounded-[28px] ${pipelineHref ? "border-transparent" : "border-gold"} ${canOpen ? "cursor-pointer hover:bg-ink-raised" : "cursor-default opacity-45"}`
    }`}
  >
    <span
      aria-hidden="true"
      class={`pointer-events-none absolute -inset-px rounded-full border border-dashed border-gold transition-opacity duration-200 motion-reduce:animate-none ${
        pipelineHref && !expanded ? "animate-[spin_6s_linear_infinite] opacity-100" : "opacity-0"
      }`}
    ></span>
    <span
      aria-hidden="true"
      class={`absolute inset-0 grid place-items-center transition-opacity duration-100 ${expanded ? "opacity-0" : "opacity-100"}`}
    >
      <Plus class="size-[18px]" strokeWidth={1.3} />
    </span>

    <div
      inert={!showZone}
      class={`absolute inset-0 grid content-center justify-items-center gap-3 px-7 pt-7 pb-[22px] text-center ${paneClass(showZone)}`}
    >
      <button
        type="button"
        onclick={handleBrowse}
        disabled={isDragOver}
        class="group grid justify-items-center gap-3 text-gold"
      >
        <span
          class="grid size-[72px] place-items-center rounded-full border border-dashed border-gold transition-colors group-hover:bg-ink-raised group-disabled:group-hover:bg-transparent"
        >
          <Upload class="size-5" strokeWidth={1.3} />
        </span>
        <span class="font-serif text-[length:var(--text-heading)] text-warm">
          {isDragOver
            ? `Drop to add to ${vaultName}`
            : touch
              ? "Add files"
              : "Drop files or a folder"}
        </span>
      </button>
      {#if !isDragOver}
        {#if !touch}
          <p class="font-mono text-[length:var(--text-chrome)] text-muted-foreground">
            or <button
              type="button"
              onclick={handleBrowse}
              class="text-gold-muted underline underline-offset-[3px] hover:text-gold"
              >choose files</button
            >
          </p>
        {/if}
        <form
          class="flex w-[min(460px,100%)] gap-1.5 rounded-sm border border-ink-subtle py-1 pr-1 pl-3 focus-within:border-ink-border"
          onsubmit={(event) => {
            event.preventDefault();
            submitUrl();
          }}
        >
          <input
            bind:value={url}
            placeholder="or paste a link"
            class="min-w-0 flex-1 border-0 bg-transparent py-1.5 font-mono text-[length:var(--text-chrome)] text-warm caret-gold outline-none placeholder:text-muted-foreground"
          />
          <button
            type="submit"
            disabled={!url.trim()}
            class="min-h-[30px] rounded-sm border border-ink-border px-2.5 font-mono text-[length:var(--text-caption)] font-medium tracking-[0.1em] text-gold uppercase hover:bg-ink-raised disabled:opacity-45"
            >Add</button
          >
        </form>
        <button
          type="button"
          onclick={close}
          class="min-h-9 font-mono text-[length:var(--text-caption)] tracking-[0.06em] text-muted-foreground hover:text-gold"
          >close</button
        >
      {/if}
      {#if importError && !hasFiles}
        <p
          role="alert"
          class="[overflow-wrap:anywhere] font-mono text-[length:var(--text-chrome)] text-destructive"
        >
          {importError}
        </p>
      {/if}
    </div>

    <div inert={!showReview} class={`absolute inset-x-0 top-0 ${paneClass(showReview)}`}>
      <div bind:clientHeight={reviewHeight} class="text-left text-warm-dim">
        <div
          class="flex flex-wrap items-baseline justify-between gap-x-4 px-5 pt-[18px] pb-1 max-md:flex-col"
        >
          <span class="font-serif text-[length:var(--text-heading)] text-warm"
            >{files.length} file{files.length === 1 ? "" : "s"}</span
          >
          <span class="font-mono text-[length:var(--text-chrome)] text-muted-foreground"
            >{formatSize(selectedSize)}</span
          >
        </div>
        <p
          class="min-h-[1.6em] px-5 pb-3 font-mono text-[length:var(--text-chrome)] text-muted-foreground"
        >
          {summary}
        </p>
        <ul class="max-h-[236px] overflow-y-auto border-t border-ink-subtle">
          {#each shownFiles as item (item.id)}
            {@const name = item.path.slice(sharedFolder.length)}
            <li
              class={`flex items-center gap-3 border-b border-ink-subtle px-5 py-1.5 last:border-b-0 ${isSelectableFile(item) ? "" : "opacity-60"}`}
            >
              <input
                type="checkbox"
                checked={item.selected}
                disabled={!isSelectableFile(item)}
                onchange={() => toggleSelected(item.id)}
                aria-label={isSelectableFile(item)
                  ? item.selected
                    ? `Exclude ${name}`
                    : `Include ${name}`
                  : `${name}: ${statusLabel(item.status)}`}
                class="size-4 shrink-0 accent-gold disabled:cursor-not-allowed"
              />
              <span
                class="min-w-0 flex-1 truncate font-serif text-[length:var(--text-small)]"
                title={item.path}>{name}</span
              >
              <span
                class="w-16 shrink-0 text-right font-mono text-[length:var(--text-chrome)] text-warm-ghost max-md:hidden"
                >{formatSize(item.file.size)}</span
              >
              <span
                class={`w-24 shrink-0 truncate font-mono text-[length:var(--text-chrome)] max-md:w-20 ${item.status === "checking" ? "animate-[pulse-fade_1.6s_ease-in-out_infinite] text-gold-dim" : "text-gold-muted"}`}
                title={item.status === "error" ? item.error : statusLabel(item.status)}
                >{statusLabel(item.status)}</span
              >
            </li>
          {/each}
        </ul>
        {#if dupVaultCount > 0}
          <p
            class="border-t border-ink-subtle px-5 py-2 font-mono text-[length:var(--text-chrome)] text-muted-foreground"
          >
            {dupVaultCount} already in the library left out ·
            <button
              type="button"
              onclick={() => (showInVault = !showInVault)}
              class="text-gold-muted underline underline-offset-[3px] hover:text-gold"
              >{showInVault ? "hide" : "show"}</button
            >
          </p>
        {/if}
        {#if importError && hasFiles}
          <p
            role="alert"
            class="px-5 pt-3 text-center [overflow-wrap:anywhere] font-mono text-[length:var(--text-chrome)] text-destructive"
          >
            {importError}
          </p>
        {/if}
        <div class="flex flex-wrap items-center justify-center gap-4 px-5 pt-3.5 pb-4">
          <button
            type="button"
            onclick={() => void confirm()}
            disabled={selectedCount === 0 || checkingCount > 0 || checkingVault || creatingBatch}
            class="rounded-sm bg-gold px-4 py-[9px] font-mono text-[length:var(--text-chrome)] font-medium tracking-[0.1em] text-primary-foreground uppercase hover:bg-gold-hover disabled:bg-interactive-ghost disabled:text-muted-foreground"
          >
            {creatingBatch ? "Starting…" : `Add ${selectedCount}`}
          </button>
          <button
            type="button"
            onclick={handleBrowse}
            class="min-h-9 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-muted-foreground hover:text-gold"
            >change files</button
          >
          <button
            type="button"
            onclick={close}
            class="min-h-9 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-muted-foreground hover:text-gold"
            >close</button
          >
        </div>
      </div>
    </div>
  </div>

  <p
    class={`mt-2 font-mono text-[length:var(--text-caption)] tracking-[0.08em] text-muted-foreground transition-opacity duration-200 ${expanded ? "opacity-0" : "opacity-100"}`}
  >
    {#if pipelineHref}
      updating · <a
        href={pipelineHref}
        class="text-gold-muted underline decoration-ink-border underline-offset-[3px] hover:text-gold"
        >open</a
      >
    {:else}
      add sources
    {/if}
  </p>
</div>
