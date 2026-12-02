<script lang="ts">
  import { page } from "$app/state";

  import { API_BASE } from "#lib/api/base-url.ts";

  const LENGTH = 8;
  const normalize = (value: string) =>
    value
      .toUpperCase()
      .replace(/[^A-Z]/g, "")
      .slice(0, LENGTH);

  const failures: Record<string, string> = {
    not_found: "That code wasn't found. Check it against your terminal and try again.",
    expired: "That code has expired. Run gm login again for a new one.",
    used: "That code has already been used. Run gm login again for a new one.",
  };

  const status = $derived(page.url.searchParams.get("status"));
  const failure = $derived(
    failures[page.url.searchParams.get("reason") ?? ""] ??
      "Sign-in didn't finish. Run gm login again.",
  );

  let code = $state("");
  let caret = $state(0);
  let focused = $state(false);
  let input = $state<HTMLInputElement | null>(null);

  function submit() {
    if (code.length !== LENGTH) return;
    const formatted = `${code.slice(0, 4)}-${code.slice(4)}`;
    window.location.assign(`${API_BASE}/oauth/device?user_code=${encodeURIComponent(formatted)}`);
  }

  function select(index: number) {
    if (!input) return;
    const at = Math.max(0, Math.min(index, code.length));
    input.setSelectionRange(at, at < code.length ? at + 1 : at);
    caret = at;
  }

  function onInput() {
    if (!input) return;
    const before = normalize(input.value.slice(0, input.selectionStart ?? 0)).length;
    code = normalize(input.value);
    input.value = code;
    select(Math.min(before, LENGTH));
  }

  function onKeydown(event: KeyboardEvent) {
    if (!input) return;
    const at = input.selectionStart ?? 0;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      select(at - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      select(at + 1);
    } else if (event.key === "Backspace" && input.selectionStart === input.selectionEnd && at > 0) {
      event.preventDefault();
      code = code.slice(0, at - 1) + code.slice(at);
      input.value = code;
      select(at - 1);
    } else if (event.key === "Enter") {
      submit();
    }
  }

  const slotClass =
    "flex h-12 w-9 items-center justify-center rounded-sm border bg-ink-raised font-mono text-[22px] text-warm";
</script>

<svelte:head>
  <title>Sign in | Great Minds</title>
</svelte:head>

<div class="flex h-dvh items-center justify-center bg-ink">
  <div class="w-full max-w-sm space-y-6 px-6">
    {#if status === "approved"}
      <h1 class="font-serif text-title text-gold-muted">Signed in.</h1>
      <p class="text-small text-warm-faint">You can close this tab and return to your terminal.</p>
    {:else if status === "cancelled"}
      <h1 class="font-serif text-title text-warm">Sign-in cancelled.</h1>
    {:else}
      <h1 class="font-serif text-title text-warm">Sign in</h1>
      {#if status === "error"}
        <p role="alert" class="text-small text-red-400/90">{failure}</p>
      {:else}
        <p class="text-small text-warm-faint">Enter the code shown in your terminal.</p>
      {/if}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions - the hidden input handles keys -->
      <div
        class="relative flex items-center justify-center gap-1.5"
        onmousedown={(event) => {
          event.preventDefault();
          input?.focus();
        }}
      >
        <input
          bind:this={input}
          value={code}
          oninput={onInput}
          onkeydown={onKeydown}
          onfocus={() => (focused = true)}
          onblur={() => (focused = false)}
          onselect={() => (caret = input?.selectionStart ?? 0)}
          autocomplete="one-time-code"
          autocapitalize="characters"
          spellcheck="false"
          aria-label="Code from your terminal"
          class="pointer-events-none absolute inset-0 opacity-0"
        />
        {#each Array.from({ length: LENGTH }, (_, index) => index) as index (index)}
          {#if index === 4}
            <span class="px-0.5 font-mono text-warm-ghost">–</span>
          {/if}
          <button
            type="button"
            tabindex="-1"
            aria-hidden="true"
            onmousedown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              input?.focus();
              select(index);
            }}
            class={`${slotClass} ${focused && index === Math.min(caret, LENGTH - 1) ? "border-gold ring-1 ring-gold" : "border-ink-border"}`}
          >
            {code[index] ?? ""}
          </button>
        {/each}
      </div>
      <button
        type="button"
        disabled={code.length < LENGTH}
        onclick={submit}
        class="w-full rounded-sm bg-gold px-4 py-3 font-mono text-small font-semibold text-primary-foreground transition-colors hover:bg-gold-hover disabled:opacity-50"
      >
        Continue
      </button>
    {/if}
  </div>
</div>
