import { allVaults } from "@great-minds/client";
import {
  type IngestedDocument,
  isUuid,
  type PageParams,
  PageParamsQuery,
  SearchablePageQuery,
  SessionId,
  SourceQuery,
  Uuid,
  type Vault,
} from "@great-minds/domain";
import { Console, Effect, Option, Schema, Stream } from "effect";
import { Argument, Flag } from "effect/cli";

import { connect, type Connection } from "../connection.ts";
import { Credentials } from "../credentials.ts";
import {
  StreamEnded,
  VaultChoiceNeeded,
  VaultNameAmbiguous,
  VaultNotAccessible,
  VaultNotFound,
} from "../errors.ts";

export type ReadOptions = { readonly vault: Option.Option<string>; readonly json: boolean };

export const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));
export const printDocument = (document: IngestedDocument, json: boolean) =>
  json ? printJson(document) : Console.log(`${document.file_path}  ${document.id}`);

export const printPage = <A>(
  page: {
    readonly items: readonly A[];
    readonly pagination: { readonly offset: number; readonly total: number };
  },
  json: boolean,
  empty: string,
  line: (item: A) => string,
) =>
  Effect.gen(function* () {
    if (json) return yield* printJson(page);
    const { offset, total } = page.pagination;
    if (page.items.length === 0)
      return yield* Console.log(total === 0 ? empty : `No items at this offset (${total} total).`);
    for (const item of page.items) yield* Console.log(line(item));
    const last = offset + page.items.length;
    if (last < total || offset > 0)
      yield* Console.error(
        `(${offset + 1}-${last} of ${total}${last < total ? `; --offset ${last} shows more` : ""})`,
      );
  });

export const signedInConnection = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const signedIn = yield* credentials.signedIn;
  const connection = yield* connect(signedIn.apiUrl, signedIn.token, signedIn.socket);
  return { connection, signedIn };
});

const normalized = (value: string) => value.trim().toLowerCase();
export const isVault = (vault: Vault, wanted: string) =>
  vault.id === normalized(wanted) || normalized(vault.name) === normalized(wanted);

export const chooseVault = (connection: Connection, wanted: Option.Option<string>) =>
  Effect.gen(function* () {
    const id = Option.map(wanted, normalized);
    if (Option.isSome(wanted) && Option.isSome(id) && isUuid(id.value)) {
      const vaultId = id.value;
      const vault = yield* connection
        .use(connection.api.vaults.getVault({ params: { vault_id: vaultId } }))
        .pipe(
          Effect.catchTags({
            Forbidden: () => Effect.fail(new VaultNotAccessible({ vault: wanted.value })),
            NotFound: () => Effect.fail(new VaultNotAccessible({ vault: wanted.value })),
          }),
        );
      return vault.id;
    }
    const { items } = yield* connection.use(allVaults(connection.api));
    if (Option.isNone(wanted)) {
      const [only, ...rest] = items;
      if (only !== undefined && rest.length === 0) return only.id;
      return yield* new VaultChoiceNeeded({ count: items.length });
    }
    const [match, ...others] = items.filter((vault) => isVault(vault, wanted.value));
    if (match !== undefined && others.length === 0) return match.id;
    return yield* match === undefined
      ? new VaultNotFound({ vault: wanted.value })
      : new VaultNameAmbiguous({ vault: wanted.value, count: others.length + 1 });
  });

export const vaultConnection = (flag: Option.Option<string>) =>
  Effect.gen(function* () {
    const { connection, signedIn } = yield* signedInConnection;
    const vaultId = yield* chooseVault(
      connection,
      Option.orElse(flag, () => signedIn.vault),
    );
    return { connection, vaultId };
  });

export const lastSnapshot = <A, E, R>(snapshots: Stream.Stream<A, E, R>, what: "answer" | "run") =>
  Stream.runLast(snapshots).pipe(
    Effect.flatMap((last) =>
      Option.isSome(last) ? Effect.succeed(last.value) : Effect.fail(new StreamEnded({ what })),
    ),
  );

export type AccountListOptions = PageParams & {
  readonly search: Option.Option<string>;
  readonly json: boolean;
};

export const shortDate = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

export const vaultFlag = Flag.String("vault").pipe(
  Flag.withDescription("Vault name or id (default: gm vault use, GM_VAULT, or your only vault)"),
  Flag.optional,
);
export const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print machine-readable JSON instead of text"),
  Flag.withDefault(false),
);
export const vaultFlags = { vault: vaultFlag, json: jsonFlag };
export const pageFlags = {
  ...vaultFlags,
  limit: Flag.Int("limit").pipe(
    Flag.withSchema(Schema.toType(SourceQuery.fields.limit)),
    Flag.withDescription("How many to list (1-200)"),
    Flag.withDefault(20),
  ),
  offset: Flag.Int("offset").pipe(
    Flag.withSchema(Schema.toType(PageParamsQuery.fields.offset)),
    Flag.withDescription("Skip this many results"),
    Flag.withDefault(0),
  ),
};
export const accountListFlags = {
  limit: pageFlags.limit,
  offset: pageFlags.offset,
  search: Flag.String("search").pipe(
    Flag.withSchema(Schema.toType(SearchablePageQuery.fields.search)),
    Flag.withDescription("Only items containing this text"),
    Flag.optional,
  ),
  json: jsonFlag,
};
export const idArgument = Argument.String("id").pipe(Argument.withSchema(Uuid));
export const sourceFlags = { ...vaultFlags, source_id: idArgument };
export const proposalFlags = { ...vaultFlags, proposal_id: idArgument };
export const sessionArgument = Argument.String("id").pipe(
  Argument.withSchema(SessionId),
  Argument.withDescription("Session id (from gm sessions or gm ask)"),
);
export const jobIdFlag = Flag.String("job-id").pipe(
  Flag.withSchema(Uuid),
  Flag.withDescription("New UUID; reuse for this same request after a lost response"),
  Flag.optional,
);
