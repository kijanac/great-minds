import { followReply, newUuid, replyRequest } from "@great-minds/client";
import { type CreateReplyResponse, type ReplySource, SessionId, Uuid } from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, Option, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { type Connection } from "../connection.ts";
import { ReplyNotCompleted } from "../errors.ts";
import {
  idArgument,
  lastSnapshot,
  type ReadOptions,
  vaultConnection,
  vaultFlags,
} from "./shared.ts";

const describeStep = (source: ReplySource) => {
  switch (source.type) {
    case "search":
      return source.scope === "web"
        ? `searching the web for "${source.label}"`
        : `searching for "${source.label}"`;
    case "query":
      return `filtering sources: ${source.label}`;
    case "links":
      return `following links from ${source.title ?? source.label}`;
    case "article":
    case "raw":
      return `reading ${source.title ?? source.label}`;
  }
};

const followAnswer = (
  connection: Connection,
  vaultId: Uuid,
  created: CreateReplyResponse,
  json: boolean,
) =>
  Effect.gen(function* () {
    yield* Console.error(
      `reply ${created.reply_id}  (stop: gm reply stop ${created.reply_id} --vault ${vaultId})`,
    );
    yield* Console.error(
      `session ${created.session_id}  (follow up: gm ask --vault ${vaultId} --session ${created.session_id} "…")`,
    );
    const shown = new Set<string>();
    const reply = yield* lastSnapshot(
      connection.follow(followReply(connection.api, vaultId, created.reply_id)).pipe(
        Stream.tap((snapshot) =>
          Effect.forEach(
            snapshot.sources,
            (source) => {
              const key = `${source.type}\u0000${source.label}`;
              if (source.pending === true || shown.has(key)) return Effect.void;
              shown.add(key);
              return Console.error(`  ${describeStep(source)}`);
            },
            { discard: true },
          ),
        ),
      ),
      "answer",
    );
    if (json) yield* printJson(reply);
    if (reply.status !== "completed")
      return yield* new ReplyNotCompleted({ status: reply.status, error: reply.error });
    if (!json) {
      yield* Console.log(reply.answer.trim());
      const cited = reply.citations;
      if (cited.length > 0) {
        yield* Console.log("");
        yield* Console.log("Sources:");
        for (const citation of cited)
          yield* Console.log(`  [${citation.n}] ${citation.label}  ${citation.path}`);
      }
    }
  });

export const ask = (
  input: ReadOptions & { readonly question: string; readonly session: Option.Option<SessionId> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const created = yield* connection.use(
      connection.api.replies.createReply({
        params: { vault_id: vaultId },
        payload: replyRequest({
          question: input.question,
          exchangeId: newUuid(),
          originScope: "vault",
          conversation: Option.isSome(input.session)
            ? { kind: "existing", id: input.session.value }
            : { kind: "new", idempotencyKey: newUuid() },
        }),
      }),
    );
    yield* followAnswer(connection, vaultId, created, input.json);
  });

export const stopReply = (input: ReadOptions & { readonly reply: Uuid }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    yield* connection.use(
      connection.api.replies.stopReply({ params: { vault_id: vaultId, reply_id: input.reply } }),
    );
    yield* input.json
      ? printJson({ reply_id: input.reply })
      : Console.log(`Stop requested for ${input.reply}.`);
  });

export const retryReply = (
  input: ReadOptions & { readonly reply: Uuid; readonly replyId: Option.Option<Uuid> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const replyId = Option.getOrElse(input.replyId, newUuid);
    yield* Console.error(
      `Retry request ${replyId} (reuse --reply-id ${replyId} if its response is lost)`,
    );
    const created = yield* connection.use(
      connection.api.replies.retryReply({
        params: { vault_id: vaultId, reply_id: input.reply },
        payload: { reply_id: replyId },
      }),
    );
    yield* followAnswer(connection, vaultId, created, input.json);
  });

export const askCommands = [
  Command.make(
    "ask",
    {
      question: Argument.String("question").pipe(Argument.withDescription("Your question")),
      session: Flag.String("session").pipe(
        Flag.withSchema(SessionId),
        Flag.withDescription("Continue an earlier session (its id is printed before waiting)"),
        Flag.optional,
      ),
      ...vaultFlags,
    },
    ask,
  ).pipe(
    Command.withDescription(
      "Ask the vault a question; shows the agent's steps as it works, then the answer and its sources",
    ),
  ),
  Command.make("reply").pipe(
    Command.withDescription("Stop or retry one of your replies"),
    Command.withSubcommands([
      Command.make("stop", { reply: idArgument, ...vaultFlags }, stopReply).pipe(
        Command.withDescription("Request a stop; already settled replies are unchanged"),
      ),
      Command.make(
        "retry",
        {
          reply: idArgument,
          replyId: Flag.String("reply-id").pipe(
            Flag.withSchema(Uuid),
            Flag.withDescription("New UUID; reuse for this same retry after a lost response"),
            Flag.optional,
          ),
          ...vaultFlags,
        },
        retryReply,
      ).pipe(Command.withDescription("Retry a failed reply and follow its answer")),
    ]),
  ),
];
