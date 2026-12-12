import {
  AccountConversationPage,
  Chunk,
  ChunkRangeQuery,
  Citation,
  CompileRequest,
  CreateReplyResponse,
  CurrentAuth,
  DocResponse,
  DocumentsApi,
  type Forbidden,
  IngestApi,
  IngestedDocument,
  JobListQuery,
  JobPage,
  JobResponse,
  JobsApi,
  LinkedArticles,
  LinkQuery,
  newUuid,
  PageParamsQuery,
  PromoteExchangeResponse,
  Proposal,
  ProposalCreate,
  ProposalListQuery,
  ProposalPage,
  ProposalsApi,
  ProposalUpdate,
  PublicationPaper,
  RawSource,
  ReferenceCreate,
  ReferenceDocumentResponse,
  ReferenceIdParams,
  ReferenceOverview,
  ReferencePage,
  ReferencePromote,
  ReferenceUpdate,
  RefsApi,
  RepliesApi,
  Requires,
  RetryReplyRequest,
  SearchablePageQuery,
  SearchHit,
  SearchQuery,
  SessionExportSelection,
  SessionId,
  SessionPage,
  SessionResponse,
  SessionsApi,
  SourceIdParams,
  SourceQuery,
  SourceQueryPage,
  SourcesApi,
  URLSource,
  UserSuggestion,
  UserSuggestionResult,
  UsesModels,
  Uuid,
  VaultConfig,
  VaultPage,
  VaultsApi,
  WikiApi,
  WikiArticlePage,
  WikiListQuery,
} from "@great-minds/domain";
import { Context, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { AuthService, keyRefusal, LocalConnection } from "./accounts/auth.ts";
import { accessRefusal, bearerCredential } from "./http/authenticate.ts";
import { OAuth } from "./accounts/oauth.ts";
import { AppConfig } from "./platform/config.ts";
import { DocumentsService } from "./library/documents.ts";
import { JobsService } from "./update/jobs.ts";
import { IngestService } from "./sources/ingest.ts";
import { UserDocumentsService } from "./sources/user-documents.ts";
import { parseCanonicalSourceUrl } from "./sources/source-identity.ts";
import { UrlIngestService } from "./sources/url-ingest.ts";
import { SessionExportsService } from "./conversations/publication/service.ts";
import { SearchService } from "./library/search.ts";
import { ProposalsService } from "./sources/proposals.ts";
import { RepliesService } from "./conversations/replies.ts";
import { SessionsService } from "./conversations/sessions.ts";
import { SourcesService } from "./sources/sources.ts";
import { VaultsService } from "./vaults/vaults.ts";
import { WikiService } from "./library/wiki.ts";
import { VaultAccessService } from "./vaults/vault-access.ts";

class ToolFailed extends Schema.TaggedError<ToolFailed>()("ToolFailed", {
  message: Schema.String,
}) {}

class KeyRefused extends Schema.Error<KeyRefused>("KeyRefused")({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("KeyRefused"),
  code: Schema.tag(-32003),
}) {}

const failed = (error: { readonly detail: string }) => new ToolFailed({ message: error.detail });
const asUser = <A, E extends { readonly detail: string }, R>(
  run: (user: Uuid) => Effect.Effect<A, E, R>,
) => Effect.flatMap(CurrentAuth, (current) => run(current.user_id)).pipe(Effect.mapError(failed));

const grantTools = (access: VaultAccessService["Service"]) => {
  const withGrant =
    <G>(require: (userId: Uuid, vaultId: Uuid) => Effect.Effect<G, Forbidden>) =>
    <A, E extends { readonly detail: string }, R>(
      vaultId: Uuid,
      run: (grant: G) => Effect.Effect<A, E, R>,
    ) =>
      asUser((user) => Effect.flatMap(require(user, vaultId), run));
  return {
    asMember: withGrant((userId, vaultId) => access.requireMember(userId, vaultId)),
    asEditor: withGrant(access.requireEditor),
    asOwner: withGrant(access.requireOwner),
  };
};

const tool = <
  const Name extends string,
  Params extends Schema.Constraint,
  Result extends Schema.Constraint,
>(
  name: Name,
  endpoint: { readonly annotations: Context.Context<never> },
  {
    readOnly = false,
    openWorld = false,
    ...options
  }: {
    readonly description: string;
    readonly parameters: Params;
    readonly success: Result;
    readonly readOnly?: boolean;
    readonly openWorld?: boolean;
  },
) =>
  Tool.make(name, { ...options, failure: ToolFailed, dependencies: [CurrentAuth] })
    .annotate(Requires, Context.get(endpoint.annotations, Requires))
    .annotate(UsesModels, Context.get(endpoint.annotations, UsesModels))
    .annotate(Tool.Readonly, readOnly)
    .annotate(Tool.OpenWorld, openWorld);

const vaultId = Uuid.annotate({ description: "Vault id, from list_vaults" });
const pageFields = {
  limit: Schema.optionalKey(Schema.toType(PageParamsQuery.fields.limit)),
  offset: Schema.optionalKey(Schema.toType(PageParamsQuery.fields.offset)),
};
const page = (query: { readonly limit?: number; readonly offset?: number }) => ({
  limit: query.limit ?? 50,
  offset: query.offset ?? 0,
});

const GreatMindsTools = Toolkit.make(
  tool("list_vaults", VaultsApi.endpoints.listVaults, {
    description: "List the vaults this key can reach. Vault tools take one of their ids.",
    parameters: Schema.Struct(pageFields),
    success: VaultPage,
    readOnly: true,
  }),
  tool("read_vault_config", VaultsApi.endpoints.getVaultConfig, {
    description:
      "Read a vault's configuration, including its owner's guidance: what the collection is and how to work with it. Read it before answering from a vault.",
    parameters: Schema.Struct({ vault_id: vaultId }),
    success: VaultConfig,
    readOnly: true,
  }),
  tool("search_vault", DocumentsApi.endpoints.searchVault, {
    description:
      "Search a vault's sources and wiki articles for passages about a subject. Returns the best-matching passages with their document path; read a whole document with read_document.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      query: SearchQuery.fields.q,
      path: SearchQuery.fields.path.annotate({ description: "Only search inside this document" }),
    }),
    success: Schema.Struct({ hits: Schema.Array(SearchHit) }),
    readOnly: true,
  }),
  tool("read_document", DocumentsApi.endpoints.resolveDocument, {
    description:
      "Read a whole article (wiki/<slug>.md) or source (raw/...md) by its path. Articles cite their sources as markdown links and footnotes.",
    parameters: Schema.Struct({ vault_id: vaultId, path: Schema.String }),
    success: DocResponse,
    readOnly: true,
  }),
  tool("read_chunks", DocumentsApi.endpoints.readChunks, {
    description:
      "Read an inclusive range of indexed document chunks, up to 100. Use the chunk_index returned by search_vault. Negative starts clamp to zero.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      path: ChunkRangeQuery.fields.path,
      start: Schema.toType(ChunkRangeQuery.fields.start),
      end: Schema.toType(ChunkRangeQuery.fields.end),
    }),
    success: Schema.Struct({ chunks: Schema.Array(Chunk) }),
    readOnly: true,
  }),
  tool("read_links", DocumentsApi.endpoints.readLinks, {
    description: "Read a wiki article's outgoing, incoming and related articles.",
    parameters: Schema.Struct({ vault_id: vaultId, ...LinkQuery.fields }),
    success: LinkedArticles,
    readOnly: true,
  }),
  tool("list_articles", WikiApi.endpoints.listWikiArticles, {
    description:
      "List wiki articles by title/summary text, tag or Update id. Sort by title (default), linked or recent. Recent order cannot be combined with filters. Results include file_path and pagination; use offset for later pages.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      ...WikiListQuery.fields,
      ...pageFields,
      sort: Schema.optionalKey(Schema.Literals(["title", "linked", "recent"])),
    }).check(
      Schema.makeFilter(
        (query) =>
          query.sort !== "recent" ||
          (query.contains === undefined && query.tag === undefined && query.run === undefined) ||
          "Recent article order cannot be combined with filters.",
      ),
    ),
    success: WikiArticlePage,
    readOnly: true,
  }),
  tool("query_sources", SourcesApi.endpoints.querySources, {
    description:
      "Filter a vault's sources by metadata: tags, author, genre, published date range, and the vault's own metadata fields. Returns a page of sources with their metadata and the total that match; page with offset. For questions about content, use search_vault instead.",
    parameters: Schema.Struct({ vault_id: vaultId, ...SourceQuery.fields }),
    success: SourceQueryPage,
    readOnly: true,
  }),
  tool("list_sessions", SessionsApi.endpoints.listSessions, {
    description: "List a vault's question-and-answer sessions, newest first.",
    parameters: Schema.Struct({ vault_id: vaultId, ...pageFields }),
    success: SessionPage,
    readOnly: true,
  }),
  tool("read_session", SessionsApi.endpoints.readSession, {
    description:
      "Read a saved conversation; the result is wrapped in data. Default json returns the conversation, its exchanges and its attached notes: each exchange has exchange_id, query (user) and answer (assistant). Markdown returns prose without PDF rendering. PDF returns base64 pdf bytes plus matching Markdown; decode the bytes to save a file. For Markdown/PDF, optionally select messages using session_id, exchange_id, and role; omit messages for everything. Does not publish, store an artifact, or call a model.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      session_id: SessionId,
      format: Schema.optionalKey(Schema.Literals(["json", "markdown", "pdf"])),
      ...SessionExportSelection.fields,
      paper: Schema.optionalKey(PublicationPaper).annotate({
        description: "PDF paper size; defaults to a4. Ignored for other formats.",
      }),
    }).check(
      Schema.makeFilter(
        (input) =>
          input.messages === undefined ||
          input.format === "markdown" ||
          input.format === "pdf" ||
          "Message selection requires format markdown or pdf.",
      ),
    ),
    success: Schema.Struct({
      data: Schema.Union([
        SessionResponse,
        Schema.Struct({ filename: Schema.String, pdf: Schema.Uint8ArrayFromBase64 }),
        Schema.Struct({ filename: Schema.String, markdown: Schema.String }),
      ]),
    }),
    readOnly: true,
  }),
  tool("list_conversations", SessionsApi.endpoints.listAccountConversations, {
    description:
      "List your conversations across every vault, newest first; each has the vault_id to read it with. search matches the opening question and the anchored quote.",
    parameters: Schema.Struct({ ...pageFields, search: SearchablePageQuery.fields.search }),
    success: AccountConversationPage,
    readOnly: true,
  }),
  tool("delete_conversation", SessionsApi.endpoints.deleteConversation, {
    description:
      "Delete one of your conversations, with the notes anchored on its answers and any share links to it. There is no undo. Refused while a reply is in progress.",
    parameters: Schema.Struct({ session_id: SessionId }),
    success: Schema.Struct({ session_id: SessionId }),
  }),
  tool("stop_reply", RepliesApi.endpoints.stopReply, {
    description:
      "Request a stop for one of your replies. Already settled replies are unchanged. Returns the requested reply_id, not a guarantee that generation stopped; read_session shows its state.",
    parameters: Schema.Struct({ vault_id: vaultId, reply_id: Uuid }),
    success: Schema.Struct({ reply_id: Uuid }),
  }),
  tool("retry_reply", RepliesApi.endpoints.retryReply, {
    description:
      "Retry one of your failed replies using paid models. Supply a new next_reply_id UUID; reuse the same failed reply_id and next_reply_id after a lost response. Retains the question and exchange. Returns accepted identities immediately; read_session shows progress.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      reply_id: Uuid,
      next_reply_id: RetryReplyRequest.fields.reply_id,
    }),
    success: CreateReplyResponse,
  }),
  tool("promote_answer", SessionsApi.endpoints.promoteSessionExchange, {
    description:
      "Add your completed or stopped nonempty answer to the vault, preserving its citations and origin. Owners ingest directly; editors propose it. Requires sponsorship. Read the mode before claiming it was added. Use the exchange exId from read_session; repeats reuse an existing source or pending proposal.",
    parameters: Schema.Struct({ vault_id: vaultId, session_id: SessionId, exchange_id: Uuid }),
    success: PromoteExchangeResponse,
  }),
  tool("list_jobs", JobsApi.endpoints.listJobs, {
    description:
      "List Updates and uploads, newest first. Filter by status, including active; page with limit and offset.",
    parameters: Schema.Struct({ vault_id: vaultId, ...JobListQuery.fields, ...pageFields }),
    success: JobPage,
    readOnly: true,
  }),
  tool("read_job", JobsApi.endpoints.getJob, {
    description:
      "Read an Update or upload's status, stages, warnings and error. Does not wait for completion.",
    parameters: Schema.Struct({ vault_id: vaultId, job_id: Uuid }),
    success: JobResponse,
    readOnly: true,
  }),
  tool("start_update", JobsApi.endpoints.requestCompile, {
    description:
      "Start a paid Update of the vault. Owner only. Returns the accepted job immediately; use read_job to monitor it. This starts new work, not a retry of an old job.",
    parameters: Schema.Struct({ vault_id: vaultId }),
    success: JobResponse,
  }),
  tool("cancel_job", JobsApi.endpoints.cancelCompile, {
    description:
      "Request cancellation of an Update or upload. Owner only. Completed or missing jobs are unchanged; read_job confirms the current state.",
    parameters: Schema.Struct({ vault_id: vaultId, job_id: Uuid }),
    success: Schema.Struct({ job_id: Uuid }),
  }),
  tool("retry_url_job", JobsApi.endpoints.retryUrlJob, {
    description:
      "Retry a failed or cancelled URL import. Owner only; uses paid models. next_job_id must be a fresh UUID; reuse it when repeating this same retry request. Returns the accepted job immediately. Not for file uploads or manual Updates.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      job_id: Uuid,
      next_job_id: CompileRequest.fields.job_id,
    }),
    success: JobResponse,
    openWorld: true,
  }),
  tool("ingest_url", JobsApi.endpoints.startUrlJob, {
    description:
      "Import a public URL into a vault and queue an Update. Owner only; uses paid models. Supply a new job_id UUID and reuse it for the same request after a lost response. Returns the accepted job immediately.",
    parameters: Schema.Struct({ vault_id: vaultId, ...URLSource.fields }),
    success: JobResponse,
    openWorld: true,
  }),
  tool("ingest_text", IngestApi.endpoints.ingestRaw, {
    description:
      "Import Markdown directly into a vault and queue an Update. Owner only; requires sponsorship. dest is a raw/ path ending .md; the server appends a UUID. Each call creates a new source: do not blindly retry an uncertain response.",
    parameters: Schema.Struct({ vault_id: vaultId, ...RawSource.fields }),
    success: IngestedDocument,
  }),
  tool("list_references", RefsApi.endpoints.listReferences, {
    description:
      "List your personal readings, not vault sources. Page with limit and offset; search matches title, author, origin and URL.",
    parameters: Schema.Struct({ ...pageFields, search: SearchablePageQuery.fields.search }),
    success: ReferencePage,
    readOnly: true,
  }),
  tool("read_reference", RefsApi.endpoints.resolveReference, {
    description: "Read one of your personal references by its refs/ path.",
    parameters: ReferencePromote,
    success: ReferenceDocumentResponse,
    readOnly: true,
  }),
  tool("save_reference", RefsApi.endpoints.createReference, {
    description:
      "Save a public URL in your personal Reading Room. Reuses an already saved URL. Does not add it to a vault or run an Update.",
    parameters: ReferenceCreate,
    success: ReferenceOverview,
    openWorld: true,
  }),
  tool("rename_reference", RefsApi.endpoints.updateReference, {
    description:
      "Change a personal reference's title; null clears the title. Does not change its text.",
    parameters: Schema.Struct({ ...ReferenceIdParams.fields, ...ReferenceUpdate.fields }),
    success: ReferenceOverview,
  }),
  tool("delete_reference", RefsApi.endpoints.deleteReference, {
    description:
      "Delete one of your personal references. There is no undo. Previously promoted vault sources are separate copies and remain.",
    parameters: ReferenceIdParams,
    success: ReferenceIdParams,
  }),
  tool("promote_reference", IngestApi.endpoints.promoteReference, {
    description:
      "Add a personal reference to a vault and queue an Update. Owner only; requires sponsorship. Reuses an existing promoted copy rather than adding it twice.",
    parameters: Schema.Struct({ vault_id: vaultId, ...ReferencePromote.fields }),
    success: IngestedDocument,
  }),
  tool("read_source", DocumentsApi.endpoints.readSource, {
    description: "Read a vault source by its stable id, including its body and metadata.",
    parameters: SourceIdParams,
    success: DocResponse,
    readOnly: true,
  }),
  tool("delete_source", SourcesApi.endpoints.deleteSource, {
    description:
      "Permanently delete a source from a vault (owner only). Does not run an Update or remove generated articles. There is no undo.",
    parameters: SourceIdParams,
    success: Schema.Struct({ source_id: Uuid }),
  }),
  tool("request_source_deletion", SourcesApi.endpoints.requestSourceDeletion, {
    description:
      "Ask the owner to delete a vault source. Editors only; owners use delete_source. Returns the pending proposal.",
    parameters: SourceIdParams,
    success: Proposal,
  }),
  tool("list_proposals", ProposalsApi.endpoints.listProposals, {
    description: "List vault source proposals with optional status and pagination.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      ...pageFields,
      status: ProposalListQuery.fields.status,
    }),
    success: ProposalPage,
    readOnly: true,
  }),
  tool("read_proposal", ProposalsApi.endpoints.getProposal, {
    description: "Read a proposal's metadata, decision and application status.",
    parameters: Schema.Struct({ vault_id: vaultId, proposal_id: Uuid }),
    success: Proposal,
    readOnly: true,
  }),
  tool("create_proposal", ProposalsApi.endpoints.createProposal, {
    description:
      "Propose Markdown source content for an owner to review. Does not immediately publish the source. Each call creates a new proposal; do not retry blindly.",
    parameters: Schema.Struct({ vault_id: vaultId, ...ProposalCreate.fields }),
    success: Proposal,
  }),
  tool("review_proposal", ProposalsApi.endpoints.reviewProposal, {
    description:
      "Approve or reject a source proposal (owner only). Repeating the same decision is safe; changing it conflicts. Approval can still be applying; inspect application before claiming completion.",
    parameters: Schema.Struct({ vault_id: vaultId, proposal_id: Uuid, ...ProposalUpdate.fields }),
    success: Proposal,
  }),
  tool("submit_suggestion", IngestApi.endpoints.ingestUserSuggestion, {
    description:
      "Submit a correction or note, optionally anchored to a document and passage. Owners add it directly; editors submit a proposal. Each call creates new content; do not retry blindly.",
    parameters: Schema.Struct({ vault_id: vaultId, ...UserSuggestion.fields }),
    success: UserSuggestionResult,
  }),
  tool("ask", RepliesApi.endpoints.createReply, {
    description:
      "Ask Great Minds' research agent a question about a vault. It searches and reads the vault, then answers in prose with numbered citations. Pass session_id to ask a follow-up in the same session. Answers use paid models and take a minute or more.",
    parameters: Schema.Struct({
      vault_id: vaultId,
      question: Schema.String,
      session_id: Schema.optionalKey(SessionId),
    }),
    success: Schema.Struct({
      answer: Schema.String,
      citations: Schema.Array(Citation),
      session_id: SessionId,
    }),
  }),
);

const ToolHandlers = GreatMindsTools.toLayer(
  Effect.gen(function* () {
    const vaults = yield* VaultsService;
    const search = yield* SearchService;
    const documents = yield* DocumentsService;
    const wiki = yield* WikiService;
    const sessions = yield* SessionsService;
    const sources = yield* SourcesService;
    const exports = yield* SessionExportsService;
    const replies = yield* RepliesService;
    const jobs = yield* JobsService;
    const urlIngest = yield* UrlIngestService;
    const ingest = yield* IngestService;
    const references = yield* UserDocumentsService;
    const proposals = yield* ProposalsService;
    const { asMember, asEditor, asOwner } = grantTools(yield* VaultAccessService);

    return GreatMindsTools.of({
      list_vaults: (query) => asUser((user) => vaults.listVaults(user, page(query))),
      read_vault_config: ({ vault_id }) => asMember(vault_id, vaults.getVaultConfig),
      search_vault: ({ vault_id, query, path }) =>
        asMember(vault_id, (grant) =>
          Effect.map(search.search(grant, query, path), (hits) => ({ hits })),
        ),
      read_document: ({ vault_id, path }) =>
        asMember(vault_id, (grant) => documents.readDocument(grant, path)),
      read_chunks: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) =>
          documents.readChunks(grant, query).pipe(Effect.map((chunks) => ({ chunks }))),
        ),
      read_links: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) => documents.readLinks(grant, query)),
      list_articles: ({ vault_id, sort, ...query }) =>
        asMember(vault_id, (grant) =>
          sort === "recent"
            ? wiki.listRecent(grant, page(query))
            : wiki.listArticles(grant, {
                ...query,
                ...page(query),
                sort: sort ?? "title",
              }),
        ),
      query_sources: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) => sources.querySources(grant, query)),
      list_sessions: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) => sessions.listSessions(grant, page(query))),
      read_session: ({ vault_id, session_id, format = "json", paper = "a4", ...selection }) =>
        asUser((user) =>
          Effect.gen(function* () {
            if (format === "json") return yield* sessions.readSession(user, vault_id, session_id);
            const { format: _, ...file } = yield* exports.export(user, vault_id, session_id, {
              ...selection,
              format,
              paper,
            });
            return file;
          }),
        ).pipe(Effect.map((data) => ({ data }))),
      list_conversations: ({ search, ...query }) =>
        asUser((user) =>
          sessions.listAccountSessions(user, {
            ...page(query),
            ...(search === undefined ? {} : { search }),
          }),
        ),
      delete_conversation: ({ session_id }) =>
        asUser((user) =>
          sessions.deleteConversation(user, session_id).pipe(Effect.as({ session_id })),
        ),
      stop_reply: ({ vault_id, reply_id }) =>
        asMember(vault_id, (grant) => replies.stop(grant, reply_id).pipe(Effect.as({ reply_id }))),
      retry_reply: ({ vault_id, reply_id, next_reply_id }) =>
        asMember(vault_id, (grant) => replies.retry(grant, reply_id, next_reply_id)),
      promote_answer: ({ vault_id, session_id, exchange_id }) =>
        asEditor(vault_id, (grant) => sessions.promoteExchange(grant, session_id, exchange_id)),
      list_jobs: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) => jobs.list(grant, { ...query, ...page(query) })),
      read_job: ({ vault_id, job_id }) => asMember(vault_id, (grant) => jobs.get(grant, job_id)),
      start_update: ({ vault_id }) =>
        asOwner(vault_id, (grant) => jobs.requestCompile(grant, newUuid())),
      cancel_job: ({ vault_id, job_id }) =>
        asOwner(vault_id, (grant) => jobs.cancelCompile(grant, job_id).pipe(Effect.as({ job_id }))),
      retry_url_job: ({ vault_id, job_id, next_job_id }) =>
        asOwner(vault_id, (grant) => urlIngest.retry(grant, job_id, next_job_id)),
      ingest_url: ({ vault_id, job_id, url, ...input }) =>
        Effect.flatMap(Effect.mapError(parseCanonicalSourceUrl(url), failed), (canonicalUrl) =>
          asOwner(vault_id, (grant) =>
            urlIngest.start(grant, { ...input, jobId: job_id, url: canonicalUrl }),
          ),
        ),
      ingest_text: ({ vault_id, ...input }) =>
        asOwner(vault_id, (grant) => ingest.ingestRaw(grant, input)),
      list_references: ({ search, ...query }) =>
        asUser((user) =>
          references.list(user, { ...page(query), ...(search === undefined ? {} : { search }) }),
        ),
      read_reference: ({ path }) => asUser((user) => references.read(user, path)),
      save_reference: ({ url }) =>
        asUser((user) =>
          Effect.gen(function* () {
            return (yield* references.create(user, yield* parseCanonicalSourceUrl(url))).reference;
          }),
        ),
      rename_reference: ({ reference_id, ...input }) =>
        asUser((user) => references.update(user, reference_id, input)),
      delete_reference: ({ reference_id }) =>
        asUser((user) => references.delete(user, reference_id).pipe(Effect.as({ reference_id }))),
      promote_reference: ({ vault_id, ...input }) =>
        asOwner(vault_id, (grant) =>
          ingest.promoteReference(grant, input).pipe(Effect.map((result) => result.document)),
        ),
      read_source: ({ vault_id, source_id }) =>
        asMember(vault_id, (grant) => documents.readSource(grant, source_id)),
      delete_source: ({ vault_id, source_id }) =>
        asOwner(vault_id, (grant) =>
          sources.deleteSource(grant, source_id).pipe(Effect.as({ source_id })),
        ),
      request_source_deletion: ({ vault_id, source_id }) =>
        asMember(vault_id, (grant) => sources.requestSourceDeletion(grant, source_id)),
      list_proposals: ({ vault_id, ...query }) =>
        asMember(vault_id, (grant) => proposals.list(grant, { ...query, ...page(query) })),
      read_proposal: ({ vault_id, proposal_id }) =>
        asMember(vault_id, (grant) => proposals.get(grant, proposal_id)),
      create_proposal: ({ vault_id, ...input }) =>
        asEditor(vault_id, (grant) => proposals.create(grant, input)),
      review_proposal: ({ vault_id, proposal_id, ...input }) =>
        asOwner(vault_id, (grant) => proposals.review(grant, proposal_id, input)),
      submit_suggestion: ({ vault_id, ...input }) =>
        asEditor(vault_id, (grant) => ingest.ingestUserSuggestion(grant, input)),
      ask: ({ vault_id, question, session_id }) =>
        asMember(vault_id, (grant) =>
          Effect.gen(function* () {
            const created = yield* replies.create(grant, {
              question,
              reply_id: newUuid(),
              exchange_id: newUuid(),
              origin_scope: "vault",
              session:
                session_id === undefined
                  ? { kind: "new", idempotency_key: newUuid() }
                  : { kind: "existing", id: session_id },
            });
            return yield* replies.settled(grant, created.reply_id);
          }),
        ).pipe(
          Effect.filterOrFail(
            (reply) => reply.status === "completed",
            (reply) =>
              new ToolFailed({
                message: `The answer ${reply.status}${reply.error === null ? "" : `: ${reply.error}`}`,
              }),
          ),
          Effect.map((reply) => ({
            answer: reply.answer.trim(),
            citations: reply.citations,
            session_id: reply.session_id,
          })),
        ),
    });
  }),
);

const registeredTools: Readonly<Record<string, Tool.Any>> = GreatMindsTools.tools;
const KeyPermissions = McpServer.middleware((effect, { target }) =>
  Effect.gen(function* () {
    const current = yield* CurrentAuth;
    const annotations = Object.hasOwn(registeredTools, target)
      ? registeredTools[target]?.annotations
      : undefined;
    const refusal =
      annotations === undefined
        ? keyRefusal(current, "account")
        : accessRefusal(current, annotations);
    if (refusal !== undefined) return yield* new KeyRefused({ message: refusal });
    return yield* effect;
  }),
);

const BearerAuth = HttpRouter.middleware<{ provides: CurrentAuth }>()(
  Effect.gen(function* () {
    const auth = yield* AuthService;
    const oauth = yield* OAuth;
    const unauthorized = HttpServerResponse.jsonUnsafe(
      {
        detail:
          "Sign in to Great Minds through your MCP client, or send an API key as a bearer token",
      },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer realm="great-minds", resource_metadata="${oauth.resourceMetadataUrl}", scope="read ask change"`,
        },
      },
    );
    const authenticate = (token: string) =>
      bearerCredential(token, "mcp").pipe(
        Effect.provideService(AuthService, auth),
        Effect.provideService(OAuth, oauth),
      );
    return (effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const header = request.headers["authorization"] ?? "";
        const token = /^Bearer\s+(.+)$/i.exec(header)?.[1];
        const local = header === "" && (yield* LocalConnection);
        if (token === undefined && !local) return unauthorized;
        const current = yield* Effect.result(
          token === undefined ? auth.localOwner : authenticate(token.trim()),
        );
        if (current._tag === "Failure") return unauthorized;
        return yield* Effect.provideService(effect, CurrentAuth, current.success);
      });
  }),
);

export const McpRoutesLive = Layer.unwrap(
  Effect.map(AppConfig, (config) =>
    McpServer.layerHttp({
      name: "great-minds",
      version: "1",
      description: "Search, read and ask a Great Minds vault",
      instructions:
        "A vault's owner can leave guidance on what the collection is and how to work with it. Call read_vault_config before answering from a vault and follow its guidance.",
      path: "/v1/mcp",
      protocols: [
        McpProtocol.v2026_07_28,
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
      ],
      allowedOrigins: config.corsOrigins,
      allowSessionTermination: true,
      registrations: McpServer.toolkit(GreatMindsTools).pipe(
        Layer.provide(KeyPermissions.layer),
        Layer.provide(ToolHandlers),
      ),
    }),
  ),
).pipe(Layer.provide(BearerAuth.layer));
