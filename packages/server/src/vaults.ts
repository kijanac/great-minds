import {
  type TransactionClient,
  VaultFiles,
  vaultMemberships,
  vaults,
  wikiArticles,
} from "@great-minds/database";
import {
  type Email,
  Forbidden,
  newUuid,
  type PageParams,
  type Uuid,
  type Vault,
  type VaultConfig,
  type VaultConfigUpdate,
  type VaultDetail,
  type VaultPage,
  type VaultRename,
  type Validation,
} from "@great-minds/domain";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Option } from "effect";
import { parseDocument } from "yaml";

import { StructuredLogger } from "./logging.ts";
import { oneTotal, pageEnvelope } from "./pagination.ts";
import { ContentStorage, vaultOwner } from "./storage.ts";
import {
  credentialVaults,
  lockOwnedVault,
  memberRole,
  ownedFile,
  VaultAccessService,
  vaultRow,
} from "./vault-access.ts";
import { invalidConfig, readVaultConfig, VAULT_CONFIG_PATH } from "./vault-config.ts";
import { liveArticleConditions } from "./wiki-articles.ts";

type VaultsServiceShape = {
  readonly createVault: (
    userId: Uuid,
    input: {
      readonly name: string;
      readonly thematic_hint?: string;
      readonly kinds?: readonly string[];
    },
  ) => Effect.Effect<Vault, Forbidden>;
  readonly listVaults: (userId: Uuid, params: PageParams) => Effect.Effect<VaultPage>;
  readonly getVaultDetail: (userId: Uuid, vaultId: Uuid) => Effect.Effect<VaultDetail, Forbidden>;
  readonly renameVault: (
    userId: Uuid,
    vaultId: Uuid,
    input: VaultRename,
  ) => Effect.Effect<void, Forbidden>;
  readonly getVaultConfig: (
    userId: Uuid,
    vaultId: Uuid,
  ) => Effect.Effect<VaultConfig, Forbidden | Validation>;
  readonly updateVaultConfig: (
    userId: Uuid,
    vaultId: Uuid,
    input: VaultConfigUpdate,
  ) => Effect.Effect<VaultConfig, Forbidden | Validation>;
};

export class VaultsService extends Context.Service<VaultsService, VaultsServiceShape>()(
  "@great-minds/server/VaultsService",
) {}

export const defaultVaultConfigText = `name: "Personal Vault"

# Idea-level kind taxonomy. Constrains what the extract LLM can classify
# ideas as; "other" is always accepted as fallback.
kinds:
  - person
  - event
  - organization
  - concept

# Optional free-text steer prepended to reduce's prompt. Shapes how the
# reducer frames canonical topics (e.g. "prefer events and debates over
# biographical framings"). Empty string disables the steer.
thematic_hint: ""

# Answer-time policy: may query answers draw on the open web for facts the
# knowledge base doesn't contain? Web results are cited as external links,
# never blended into the knowledge base's own voice. (Requires PARALLEL_API_KEY.)
web_search: false

# Optional extra metadata fields. Extraction fills each declared field for
# every document, alongside the universal title, precis, author,
# published_date, genre and tags, and each can be filtered on when querying
# sources. A "string" field holds one value, a "list" field several.
# Example:
#
# metadata:
#   region:
#     type: string
#     description: the country or region the document is mainly about
#   people:
#     type: list
#     description: the people the document discusses at length
`;

const insertVault = (
  tx: TransactionClient,
  input: { readonly vaultId: Uuid; readonly name: string; readonly ownerId: Uuid },
) =>
  Effect.gen(function* () {
    const rows = yield* tx
      .insert(vaults)
      .values({ id: input.vaultId, name: input.name, ownerId: input.ownerId })
      .returning();
    yield* tx.insert(vaultMemberships).values({
      id: newUuid(),
      vaultId: input.vaultId,
      userId: input.ownerId,
      role: "EDITOR",
    });
    const row = rows[0];
    return row ?? (yield* Effect.die(new Error("vault insert returned no row")));
  });

const userMemberships = (vaultFiles: VaultFiles["Service"], userId: Uuid, guard?: SQL) =>
  Effect.flatMap(vaultFiles.all, (files) =>
    Effect.map(
      Effect.forEach(files, (db) =>
        db.query((d) =>
          d
            .select({
              id: vaults.id,
              name: vaults.name,
              ownerId: vaults.ownerId,
              createdAt: vaults.createdAt,
              role: vaultMemberships.role,
            })
            .from(vaultMemberships)
            .innerJoin(vaults, eq(vaults.id, vaultMemberships.vaultId))
            .where(and(eq(vaultMemberships.userId, userId), isNull(vaults.deletedAt), guard)),
        ),
      ),
      (perFile) => perFile.flat(),
    ),
  );

const createVaultFile = (
  vaultFiles: VaultFiles["Service"],
  input: { readonly vaultId: Uuid; readonly name: string; readonly ownerId: Uuid },
) =>
  Effect.gen(function* () {
    const db = yield* vaultFiles.create(input.vaultId);
    return yield* db
      .transaction((tx) => insertVault(tx, input))
      .pipe(Effect.onError(() => vaultFiles.remove(input.vaultId)));
  });

export const ensureDefaultVault = (
  vaultFiles: VaultFiles["Service"],
  userId: Uuid,
  email: Email | null,
) =>
  Effect.gen(function* () {
    if ((yield* userMemberships(vaultFiles, userId)).length > 0) return;
    yield* createVaultFile(vaultFiles, {
      vaultId: newUuid(),
      name: email === null ? "My vault" : `${email}'s vault`,
      ownerId: userId,
    });
  });

const vaultResponse = (row: {
  readonly id: Uuid;
  readonly name: string;
  readonly ownerId: Uuid;
  readonly createdAt: Date;
}) => ({
  id: row.id,
  name: row.name,
  owner_id: row.ownerId,
  created_at: row.createdAt,
});

export const VaultsServiceLive = Layer.effect(
  VaultsService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const access = yield* VaultAccessService;
    const storage = yield* ContentStorage;
    const logger = yield* StructuredLogger;

    const applyConfigUpdate = (vaultId: Uuid, input: VaultConfigUpdate) =>
      Effect.gen(function* () {
        const owner = vaultOwner(vaultId);
        const existing = yield* Effect.result(storage.readText(owner, VAULT_CONFIG_PATH));
        const doc = parseDocument(
          existing._tag === "Success" ? existing.success : defaultVaultConfigText,
        );
        if (input.thematic_hint !== undefined) {
          doc.set("thematic_hint", input.thematic_hint);
        }
        if (input.kinds !== undefined) {
          doc.set("kinds", [...input.kinds]);
        }
        yield* storage.writeText(owner, VAULT_CONFIG_PATH, String(doc));
      });

    const readConfig = (vaultId: Uuid) =>
      readVaultConfig(storage, vaultId).pipe(
        Effect.map((config): VaultConfig => ({
          thematic_hint: config.thematicHint,
          kinds: config.kinds,
        })),
        Effect.mapError(invalidConfig),
      );

    const createVault = (
      userId: Uuid,
      input: {
        readonly name: string;
        readonly thematic_hint?: string;
        readonly kinds?: readonly string[];
      },
    ) =>
      Effect.gen(function* () {
        const vaultId = newUuid();
        if (input.thematic_hint !== undefined || input.kinds !== undefined) {
          const update: VaultConfigUpdate =
            input.kinds === undefined
              ? { thematic_hint: input.thematic_hint }
              : {
                  thematic_hint: input.thematic_hint,
                  kinds: [...input.kinds],
                };
          yield* applyConfigUpdate(vaultId, update);
        }
        const created = yield* createVaultFile(vaultFiles, {
          vaultId,
          name: input.name,
          ownerId: userId,
        }).pipe(
          Effect.catchCause((cause) =>
            logger
              .error("vault_create_db_failed_after_storage_seed", {
                vault_id: vaultId,
                error: "Cause",
                error_message: Cause.pretty(cause),
              })
              .pipe(Effect.andThen(Effect.failCause(cause))),
          ),
        );
        return vaultResponse(created);
      });

    return {
      createVault: (userId, input) =>
        Effect.gen(function* () {
          const limited = yield* credentialVaults;
          if (Option.isSome(limited) && limited.value.ids !== null)
            return yield* new Forbidden({
              detail: `${limited.value.name} is limited to some vaults, so it can't create vaults.`,
            });
          return yield* createVault(userId, input);
        }),
      listVaults: (userId, params) =>
        Effect.gen(function* () {
          const limited = yield* credentialVaults;
          const ids = Option.isSome(limited) ? limited.value.ids : null;
          const visible = yield* userMemberships(
            vaultFiles,
            userId,
            ids === null ? undefined : inArray(vaults.id, [...ids]),
          );
          const rows = visible
            .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
            .slice(params.offset, params.offset + params.limit);
          return {
            ...pageEnvelope(
              rows.map((row) => vaultResponse(row)),
              params,
              visible.length,
            ),
            roles: Object.fromEntries(
              rows.map((row) => [row.id, memberRole(row.ownerId, userId, row.role)]),
            ),
          };
        }),
      getVaultDetail: (userId, vaultId) =>
        Effect.gen(function* () {
          const scope = yield* access.requireMember(userId, vaultId, "Not a member of this vault");
          const db = yield* vaultFiles.get(vaultId);
          const vault = yield* vaultRow(db);
          if (vault === undefined) {
            return yield* new Forbidden({ detail: "Not a member of this vault" });
          }
          const memberCounts = yield* db.query((d) =>
            d
              .select({ total: sql<number>`count(*)` })
              .from(vaultMemberships)
              .where(eq(vaultMemberships.vaultId, vaultId)),
          );
          const articleCounts = yield* db.query((d) =>
            d
              .select({ total: sql<number>`count(*)` })
              .from(wikiArticles)
              .where(and(...liveArticleConditions(vaultId))),
          );
          return {
            ...vaultResponse(vault),
            role: scope.role,
            member_count: yield* oneTotal(memberCounts),
            article_count: yield* oneTotal(articleCounts),
          };
        }),
      renameVault: (userId, vaultId, input) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          db.transaction((tx) =>
            Effect.gen(function* () {
              yield* lockOwnedVault(tx, userId, vaultId);
              yield* tx.update(vaults).set({ name: input.name }).where(eq(vaults.id, vaultId));
            }),
          ),
        ),
      getVaultConfig: (userId, vaultId) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          return yield* readConfig(vaultId);
        }),
      updateVaultConfig: (userId, vaultId, input) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          yield* readConfig(vaultId);
          yield* applyConfigUpdate(vaultId, input);
          return yield* readConfig(vaultId);
        }),
    } satisfies VaultsServiceShape;
  }),
);
