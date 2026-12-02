<script lang="ts">
  import { type Passkey, type Uuid } from "@great-minds/domain";
  import Plus from "@lucide/svelte/icons/plus";
  import { startRegistration, WebAuthnAbortService } from "@simplewebauthn/browser";
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import { errorMessage } from "@great-minds/client";
  import { registerPasskey } from "#lib/api/passkeys.ts";
  import AccessRow from "#lib/components/access-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import SignOutDialog, { type SignOutTarget } from "#lib/components/sign-out-dialog.svelte";
  import { Alert, AlertDescription } from "#lib/components/ui/alert/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import {
    DESTRUCTIVE_ACTION_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { formatShortDate } from "#lib/utils.ts";

  const queryClient = useQueryClient();
  const passkeysQuery = createQuery(() => ({
    queryKey: ["passkeys"],
    queryFn: () => run(api.auth.listPasskeys()),
  }));
  const remove = createMutation(() => ({
    mutationFn: (id: Uuid) => run(api.auth.deletePasskey({ params: { id } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["passkeys"] });
      await offerSignOut();
    },
  }));

  let naming = $state(false);
  let name = $state("");
  let adding = $state(false);
  let cancelled = false;
  let addError = $state<string | null>(null);
  let deleteOpen = $state(false);
  let selected = $state<Passkey | null>(null);
  let signOut = $state<SignOutTarget | null>(null);
  let confirmedUntil = $state<Date | null>(null);

  async function offerSignOut(): Promise<void> {
    const browsers = await run(api.auth.listWebSessions()).catch(() => null);
    if (browsers === null || !browsers.sessions.some((session) => !session.current)) return;
    confirmedUntil = browsers.confirmed_until;
    signOut = { kind: "others" };
  }

  function defaultPasskeyName(): string {
    const agent = navigator.userAgent;
    const browser = agent.includes("Edg/")
      ? "Edge"
      : agent.includes("Firefox/")
        ? "Firefox"
        : agent.includes("Chrome/") || agent.includes("CriOS/")
          ? "Chrome"
          : agent.includes("Safari/")
            ? "Safari"
            : "Browser";
    const os = /iPhone|iPad/.test(agent)
      ? "iOS"
      : agent.includes("Mac OS")
        ? "macOS"
        : agent.includes("Windows")
          ? "Windows"
          : agent.includes("Android")
            ? "Android"
            : agent.includes("Linux")
              ? "Linux"
              : "this device";
    return `${browser} on ${os}`;
  }

  function startNaming(): void {
    naming = true;
    name = defaultPasskeyName();
    addError = null;
  }

  // Safari: no modal or pause between the gesture and credentials.create().
  async function addPasskey(): Promise<void> {
    const trimmed = name.trim();
    if (adding || !trimmed) return;
    adding = true;
    cancelled = false;
    addError = null;
    try {
      const optionsJSON = await run(api.auth.passkeyRegisterOptions());
      const response = await startRegistration({ optionsJSON });
      await registerPasskey(trimmed, response);
      await queryClient.invalidateQueries({ queryKey: ["passkeys"] });
      naming = false;
      await offerSignOut();
    } catch (error) {
      if (!cancelled) {
        addError = errorMessage(error, "We couldn't add this passkey. Please try again.");
      }
    } finally {
      adding = false;
    }
  }

  function cancelAdd(): void {
    if (adding) {
      cancelled = true;
      WebAuthnAbortService.cancelCeremony();
      return;
    }
    naming = false;
  }

  function askToDelete(passkey: Passkey): void {
    selected = passkey;
    deleteOpen = true;
  }

  async function confirmDelete(): Promise<void> {
    if (selected === null || remove.isPending) return;
    await remove.mutateAsync(selected.id);
    deleteOpen = false;
    selected = null;
  }
</script>

<SettingsSection title="Passkeys">
  {#snippet action()}
    {#if !naming}
      <Button variant="ghost" onclick={startNaming} class={SETTINGS_ACTION_CLASS}>
        <Plus class="size-3" />
        add passkey
      </Button>
    {/if}
  {/snippet}

  {#if naming}
    <div class="mb-4 flex items-center gap-2">
      <input
        class="flex-1 max-w-[320px] border-0 border-b border-b-gold-dim bg-transparent py-[3px] font-serif text-[length:var(--text-small)] text-warm-dim caret-gold outline-none transition-colors placeholder:text-interactive-dim focus:border-b-gold"
        placeholder="name this passkey"
        bind:value={name}
        disabled={adding}
        onkeydown={(e) => {
          if (e.key === "Enter") void addPasskey();
          if (e.key === "Escape") naming = false;
        }}
      />
      <Button
        variant="outline"
        size="sm"
        onclick={() => void addPasskey()}
        disabled={adding || !name.trim()}
        class="h-auto rounded-sm border-ink-border px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-muted-foreground hover:border-gold-dim hover:text-gold disabled:opacity-25"
      >
        {adding ? "waiting…" : "create"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onclick={cancelAdd}
        class="h-auto px-2 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost hover:bg-transparent hover:text-warm-faint"
      >
        cancel
      </Button>
    </div>
  {/if}

  {#if addError}
    <Alert variant="destructive" class="mb-4 rounded-sm border-red-400/25 bg-red-400/5">
      <AlertDescription
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-red-400/90"
      >
        {addError}
      </AlertDescription>
    </Alert>
  {/if}

  {#if passkeysQuery.isLoading}
    <p class={SETTINGS_EMPTY_CLASS}>loading…</p>
  {:else if (passkeysQuery.data ?? []).length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>no passkeys yet</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each passkeysQuery.data ?? [] as passkey (passkey.id)}
        <AccessRow
          name={passkey.name}
          summary={passkey.last_used_at
            ? `last used ${formatShortDate(passkey.last_used_at)}`
            : "never used"}
          details={[{ label: "added", value: formatShortDate(passkey.created_at) }]}
          removeText="delete passkey"
          onRemove={() => askToDelete(passkey)}
        />
      {/each}
    </ul>
  {/if}
</SettingsSection>

<AlertDialog.Root bind:open={deleteOpen}>
  <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
    <AlertDialog.Header>
      <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
        Delete this passkey?
      </AlertDialog.Title>
      <AlertDialog.Description
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-warm-ghost"
      >
        {selected?.name ?? "This passkey"} will no longer work for signing in. Other passkeys and email
        sign-in will still be available.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel
        disabled={remove.isPending}
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]"
      >
        keep passkey
      </AlertDialog.Cancel>
      <AlertDialog.Action
        disabled={remove.isPending}
        onclick={(event) => {
          event.preventDefault();
          void confirmDelete();
        }}
        class={DESTRUCTIVE_ACTION_CLASS}
      >
        {remove.isPending ? "deleting…" : "delete passkey"}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<SignOutDialog bind:target={signOut} {confirmedUntil} />
