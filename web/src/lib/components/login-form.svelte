<script lang="ts">
  import { goto, replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import {
    browserSupportsWebAuthn,
    browserSupportsWebAuthnAutofill,
    startAuthentication,
    WebAuthnAbortService,
  } from "@simplewebauthn/browser";
  import { onMount } from "svelte";

  import { api, run } from "#lib/api/app.ts";
  import { loginWithCode, loginWithLink, requestCode } from "#lib/api/auth.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import { domainErrorDetail } from "@great-minds/client";
  import { Opening } from "#lib/components/ui/feedback/index.ts";
  import Gathering from "#lib/components/gathering.svelte";
  import { Alert, AlertDescription } from "#lib/components/ui/alert/index.ts";
  import { Label } from "#lib/components/ui/label/index.ts";
  import { providerSignInUrl, useSignInMethods } from "#lib/hooks/use-sign-in-methods.svelte.ts";

  type Step = "email" | "code";

  const next = $derived.by(() => {
    const target = page.url.searchParams.get("next") ?? "/";
    return target.startsWith("/") && !target.startsWith("//") ? target : "/";
  });

  const methods = useSignInMethods();
  const provider = $derived(methods.data?.oidc ?? null);
  const codeSignIn = $derived(methods.data?.codes ?? true);
  const emailSignIn = $derived(methods.data?.email ?? true);
  const passkeysSupported = $derived((methods.data?.passkey ?? false) && browserSupportsWebAuthn());
  const notice = $derived.by(() => {
    const access = page.url.searchParams.get("access");
    if (access === "pending")
      return "Your sign-in worked. A server admin needs to approve your access before you can use Great Minds.";
    if (access === "denied") return "You don't have access to this Great Minds server.";
    if (page.url.searchParams.get("error") === "oidc")
      return `Signing in with ${provider?.name ?? "your account"} didn't work. Try again.`;
    return "";
  });

  let step = $state<Step>("email");
  let email = $state("");
  let code = $state("");
  let error = $state("");
  let loading = $state(false);
  let passkeyLoading = $state(false);
  let active = true;
  let autofillStarted = false;

  async function authenticateWithPasskey(
    useBrowserAutofill: boolean,
    shouldContinue: () => boolean = () => true,
  ): Promise<void> {
    const optionsJSON = await run(api.auth.passkeyAuthenticationOptions());
    if (!shouldContinue()) return;
    const response = await startAuthentication({
      optionsJSON,
      useBrowserAutofill,
    });
    await run(api.auth.verifyPasskey({ payload: response }));
    await auth.signedIn();
    await goto(next);
  }

  // Aborted conditional requests wedge Safari's WebAuthn state until reload.
  const isSafari = (() => {
    const agent = navigator.userAgent;
    return agent.includes("Safari/") && !/Chrome\/|CriOS\/|Edg\/|Android/.test(agent);
  })();

  $effect(() => {
    if (!passkeysSupported || isSafari || autofillStarted) return;
    autofillStarted = true;
    void browserSupportsWebAuthnAutofill()
      .then((supported) =>
        supported && active ? authenticateWithPasskey(true, () => active) : undefined,
      )
      .catch((reason: unknown) => {
        console.warn("Conditional passkey sign-in ended", reason);
      });
  });

  onMount(() => {
    const link = new URLSearchParams(page.url.hash.slice(1)).get("link");
    if (link !== null) {
      replaceState(`${page.url.pathname}${page.url.search}`, {});
      loading = true;
      void loginWithLink(link)
        .then(() => auth.signedIn())
        .then(() => goto(next))
        .catch((reason: unknown) => {
          if (active) error = domainErrorDetail(reason) ?? "This sign-in link didn't work.";
        })
        .finally(() => {
          if (active) loading = false;
        });
    }
    return () => {
      active = false;
      WebAuthnAbortService.cancelCeremony();
    };
  });

  async function handleRequestCode(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    loading = true;
    try {
      if (!emailSignIn) {
        step = "code";
        return;
      }
      await requestCode(email);
      step = "code";
    } catch (reason) {
      error = domainErrorDetail(reason) ?? "Failed to send code. Check your email and try again.";
    } finally {
      loading = false;
    }
  }

  async function handleVerifyCode(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    loading = true;
    try {
      await loginWithCode(email, code);
      await auth.signedIn();
      await goto(next);
    } catch (reason) {
      error = domainErrorDetail(reason) ?? "Invalid or expired code.";
    } finally {
      loading = false;
    }
  }

  async function handleResend(): Promise<void> {
    error = "";
    loading = true;
    try {
      await requestCode(email);
      code = "";
    } catch (reason) {
      error = domainErrorDetail(reason) ?? "Failed to send code. Check your email and try again.";
    } finally {
      loading = false;
    }
  }

  function handleBack(): void {
    step = "email";
    code = "";
    error = "";
  }

  async function handlePasskeySignIn(): Promise<void> {
    if (passkeyLoading) return;
    passkeyLoading = true;
    try {
      await authenticateWithPasskey(false);
    } catch (reason) {
      console.warn("Passkey sign-in ended", reason);
    } finally {
      passkeyLoading = false;
    }
  }
</script>

{#if methods.isLoading}
  <Opening />
{:else}
  <div class="flex h-dvh flex-col overflow-y-auto bg-ink">
    <div class="m-auto w-full max-w-sm shrink-0 space-y-8 px-6 py-8">
      <div class="text-center">
        <h1 class="text-warm">
          <Gathering motion="open" class="size-[66px]" />
          <span class="sr-only">Great Minds</span>
          <span
            class="wordmark mx-auto mt-4 block aspect-[5932/840] w-[170px] max-w-full bg-current"
          ></span>
        </h1>
        {#if codeSignIn}
          <p class="mt-2 text-small text-warm-faint">
            {step === "email"
              ? "Enter your email to sign in"
              : emailSignIn
                ? `Code sent to ${email}`
                : `Enter the sign-in code your server's operator gave you for ${email}`}
          </p>
        {/if}
      </div>

      {#if notice && !error}
        <p class="text-center text-small text-warm-faint">{notice}</p>
      {/if}

      {#if error || methods.isError}
        <Alert variant="destructive" class="rounded-sm border-red-400/25 bg-red-400/5">
          <AlertDescription class="text-center text-small text-red-400/90">
            {error || "Couldn’t load this server’s sign-in options. Reload the page to try again."}
          </AlertDescription>
        </Alert>
      {/if}

      {#if provider !== null}
        <a
          href={providerSignInUrl(next)}
          class="block w-full rounded-sm bg-gold px-4 py-3 text-center font-mono text-small font-semibold text-primary-foreground transition-colors hover:bg-gold-hover"
        >
          Sign in
        </a>
      {/if}

      {#if !codeSignIn}
        {#if passkeysSupported}
          <button
            type="button"
            onclick={() => void handlePasskeySignIn()}
            disabled={passkeyLoading}
            class="w-full py-2 text-center font-mono text-caption tracking-[0.04em] text-warm-faint transition-colors hover:text-warm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:opacity-50"
          >
            {passkeyLoading ? "waiting for passkey…" : "sign in with a passkey"}
          </button>
        {/if}
      {:else if step === "email"}
        <form onsubmit={handleRequestCode} class="space-y-4">
          <Label for="login-email" class="sr-only">Email address</Label>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="login-email"
            type="email"
            bind:value={email}
            placeholder="you@example.com"
            required
            autofocus
            autocomplete="username webauthn"
            class="w-full rounded-sm border border-ink-border bg-ink-raised px-4 py-3 font-mono text-small text-warm placeholder:text-warm-ghost outline-none focus:border-gold-dim"
          />
          <button
            type="submit"
            disabled={loading}
            class="w-full rounded-sm bg-gold px-4 py-3 font-mono text-small text-primary-foreground font-semibold hover:bg-gold-hover disabled:opacity-50 transition-colors"
          >
            {loading ? "Sending..." : emailSignIn ? "Send code" : "Continue"}
          </button>
        </form>
        {#if passkeysSupported}
          <button
            type="button"
            onclick={() => void handlePasskeySignIn()}
            disabled={passkeyLoading}
            class="mt-4 w-full py-2 text-center font-mono text-caption tracking-[0.04em] text-warm-faint transition-colors hover:text-warm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:opacity-50"
          >
            {passkeyLoading ? "waiting for passkey…" : "sign in with a passkey"}
          </button>
        {/if}
      {:else}
        <form onsubmit={handleVerifyCode} class="space-y-4">
          <Label for="login-code" class="sr-only">Verification code</Label>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="login-code"
            type="text"
            bind:value={code}
            placeholder="6-digit code"
            required
            autofocus
            maxlength={6}
            inputmode="numeric"
            pattern="[0-9]*"
            class="w-full rounded-sm border border-ink-border bg-ink-raised px-4 py-3 font-mono text-small text-warm text-center tracking-[0.5em] placeholder:tracking-normal placeholder:text-warm-ghost outline-none focus:border-gold-dim"
          />
          <button
            type="submit"
            disabled={loading}
            class="w-full rounded-sm bg-gold px-4 py-3 font-mono text-small text-primary-foreground font-semibold hover:bg-gold-hover disabled:opacity-50 transition-colors"
          >
            {loading ? "Verifying..." : "Sign in"}
          </button>
          {#if emailSignIn}
            <button
              type="button"
              onclick={() => void handleResend()}
              disabled={loading}
              class="w-full text-center text-caption text-warm-faint hover:text-warm transition-colors disabled:opacity-50"
            >
              Send a new code
            </button>
          {/if}
          <button
            type="button"
            onclick={handleBack}
            class="w-full text-center text-caption text-warm-faint hover:text-warm transition-colors"
          >
            Use a different email
          </button>
        </form>
      {/if}
    </div>
  </div>
{/if}

<style>
  .wordmark {
    mask: url("./great-minds.svg") center / contain no-repeat;
  }
</style>
