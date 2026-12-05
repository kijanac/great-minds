import { Context, Effect, Layer, Option, type Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AppConfig } from "./config.ts";

const SEND_TIMEOUT = "10 seconds";

type EmailMessage = {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
};

type MailerShape = {
  readonly configured: boolean;
  readonly send: (message: EmailMessage) => Effect.Effect<void>;
};

export class Mailer extends Context.Service<Mailer, MailerShape>()("@great-minds/server/Mailer") {}

const sendWithResend = (
  client: HttpClient.HttpClient,
  apiKey: Redacted.Redacted<string>,
  fromEmail: string,
  message: EmailMessage,
) =>
  Effect.gen(function* () {
    const response = yield* client.execute(
      HttpClientRequest.post("https://api.resend.com/emails").pipe(
        HttpClientRequest.bearerToken(apiKey),
        HttpClientRequest.bodyJsonUnsafe({
          from: fromEmail,
          to: [message.to],
          subject: message.subject,
          text: message.body,
        }),
      ),
    );
    if (response.status < 200 || response.status > 299) {
      return yield* Effect.die(new Error(`Resend returned ${response.status}`));
    }
  }).pipe(Effect.timeout(SEND_TIMEOUT), Effect.orDie);

export const MailerLive = Layer.effect(
  Mailer,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const client = yield* HttpClient.HttpClient;
    const resend = Option.all([config.resendApiKey, config.resendFromEmail]);
    return Option.match(resend, {
      onNone: () => ({
        configured: false,
        send: () =>
          Effect.die(
            new Error("Email is not set up: RESEND_API_KEY and RESEND_FROM_EMAIL are required"),
          ),
      }),
      onSome: ([apiKey, fromEmail]) => ({
        configured: true,
        send: (message) => sendWithResend(client, apiKey, fromEmail, message),
      }),
    }) satisfies MailerShape;
  }),
);

export const makeTestMailer = () => {
  const sent: EmailMessage[] = [];
  const settings = { configured: true };
  return {
    sent,
    settings,
    layer: Layer.succeed(Mailer, {
      get configured() {
        return settings.configured;
      },
      send: (message) =>
        Effect.sync(() => {
          sent.push(message);
        }),
    }),
  };
};
