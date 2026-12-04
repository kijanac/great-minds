import { Context, Effect, Schema } from "effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as Sse from "effect/encoding/Sse";

export const Email = Schema.String.pipe(
  Schema.check(Schema.isMaxLength(320)),
  Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  Schema.brand("Email"),
);
export type Email = typeof Email.Type;

export const Uuid = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  ),
  Schema.brand("Uuid"),
);
export type Uuid = typeof Uuid.Type;
export const isUuid = Schema.is(Uuid);

export const SessionId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)),
  Schema.brand("SessionId"),
);
export type SessionId = typeof SessionId.Type;

export const RawSourcePath = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^raw\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+[A-Za-z0-9_-][A-Za-z0-9._-]*\.md$/),
  ),
  Schema.brand("RawSourcePath"),
);
export type RawSourcePath = typeof RawSourcePath.Type;

export const FileFingerprint = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  Schema.brand("FileFingerprint"),
);
export type FileFingerprint = typeof FileFingerprint.Type;

const UPLOAD_KINDS: Readonly<Record<string, "text" | "html" | "office">> = {
  ".md": "text",
  ".markdown": "text",
  ".txt": "text",
  ".text": "text",
  ".csv": "text",
  ".json": "text",
  ".xml": "text",
  ".html": "html",
  ".htm": "html",
  ".pdf": "office",
  ".docx": "office",
  ".pptx": "office",
  ".xlsx": "office",
  ".odt": "office",
  ".odp": "office",
  ".ods": "office",
};

export const uploadKind = (filename: string, mimetype: string) => {
  const suffixAt = filename.lastIndexOf(".");
  const kind = suffixAt < 0 ? "text" : UPLOAD_KINDS[filename.slice(suffixAt).toLowerCase()];
  if (kind !== undefined) return kind;
  return mimetype.toLowerCase().includes("text/html") ? "html" : null;
};

export const IsoDateTime = Schema.DateFromString;
export type IsoDateTime = typeof IsoDateTime.Type;

export const RequestCodeInput = Schema.Struct({
  email: Email,
});
export type RequestCodeInput = typeof RequestCodeInput.Type;

export const VerifyCodeInput = Schema.Struct({
  email: Email,
  code: Schema.String,
});
export type VerifyCodeInput = typeof VerifyCodeInput.Type;

export const ConfirmCodeInput = Schema.Struct({
  code: Schema.String,
});
export type ConfirmCodeInput = typeof ConfirmCodeInput.Type;

export const Base64Url = Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)));
export type Base64Url = typeof Base64Url.Type;

export const AuthenticatorTransport = Schema.Literals([
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
] as const);
export type AuthenticatorTransport = typeof AuthenticatorTransport.Type;

const PublicKeyCredentialDescriptor = Schema.Struct({
  id: Base64Url,
  type: Schema.Literal("public-key"),
  transports: Schema.optionalKey(Schema.mutable(Schema.Array(AuthenticatorTransport))),
});

const ClientExtensionResults = Schema.Struct({
  appid: Schema.optionalKey(Schema.Boolean),
  credProps: Schema.optionalKey(Schema.Struct({ rk: Schema.optionalKey(Schema.Boolean) })),
  hmacCreateSecret: Schema.optionalKey(Schema.Boolean),
});

const ClientExtensionInputs = Schema.Struct({
  appid: Schema.optionalKey(Schema.String),
  credProps: Schema.optionalKey(Schema.Boolean),
  hmacCreateSecret: Schema.optionalKey(Schema.Boolean),
  minPinLength: Schema.optionalKey(Schema.Boolean),
});

const AuthenticatorAttachment = Schema.Literals(["cross-platform", "platform"] as const);

const RegistrationResponse = Schema.Struct({
  id: Base64Url,
  rawId: Base64Url,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    attestationObject: Base64Url,
    authenticatorData: Schema.optionalKey(Base64Url),
    transports: Schema.optionalKey(Schema.Array(AuthenticatorTransport)),
    publicKeyAlgorithm: Schema.optionalKey(Schema.Number),
    publicKey: Schema.optionalKey(Base64Url),
  }),
  authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
  clientExtensionResults: ClientExtensionResults,
  type: Schema.Literal("public-key"),
});

export const PasskeyRegistration = Schema.Struct({
  ...RegistrationResponse.fields,
  name: Schema.NonEmptyString.pipe(Schema.check(Schema.isPattern(/\S/))),
});
export type PasskeyRegistration = typeof PasskeyRegistration.Type;

export const PasskeyAuthentication = Schema.Struct({
  id: Base64Url,
  rawId: Base64Url,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    authenticatorData: Base64Url,
    signature: Base64Url,
    userHandle: Schema.optionalKey(Base64Url),
  }),
  authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
  clientExtensionResults: ClientExtensionResults,
  type: Schema.Literal("public-key"),
});
export type PasskeyAuthentication = typeof PasskeyAuthentication.Type;

export const PasskeyRegistrationOptions = Schema.Struct({
  rp: Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    name: Schema.String,
  }),
  user: Schema.Struct({
    id: Base64Url,
    name: Schema.String,
    displayName: Schema.String,
  }),
  challenge: Base64Url,
  pubKeyCredParams: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        alg: Schema.Number,
        type: Schema.Literal("public-key"),
      }),
    ),
  ),
  timeout: Schema.optionalKey(Schema.Number),
  excludeCredentials: Schema.optionalKey(
    Schema.mutable(Schema.Array(PublicKeyCredentialDescriptor)),
  ),
  authenticatorSelection: Schema.optionalKey(
    Schema.Struct({
      authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
      residentKey: Schema.optionalKey(
        Schema.Literals(["discouraged", "preferred", "required"] as const),
      ),
      requireResidentKey: Schema.optionalKey(Schema.Boolean),
      userVerification: Schema.optionalKey(
        Schema.Literals(["discouraged", "preferred", "required"] as const),
      ),
    }),
  ),
  hints: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(Schema.Literals(["hybrid", "security-key", "client-device"] as const)),
    ),
  ),
  attestation: Schema.optionalKey(Schema.Literals(["direct", "enterprise", "none"] as const)),
  attestationFormats: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(
        Schema.Literals([
          "fido-u2f",
          "packed",
          "android-safetynet",
          "android-key",
          "tpm",
          "apple",
          "none",
        ] as const),
      ),
    ),
  ),
  extensions: Schema.optionalKey(ClientExtensionInputs),
});
export type PasskeyRegistrationOptions = typeof PasskeyRegistrationOptions.Type;

export const PasskeyAuthenticationOptions = Schema.Struct({
  challenge: Base64Url,
  timeout: Schema.optionalKey(Schema.Number),
  rpId: Schema.optionalKey(Schema.String),
  allowCredentials: Schema.optionalKey(Schema.mutable(Schema.Array(PublicKeyCredentialDescriptor))),
  userVerification: Schema.optionalKey(
    Schema.Literals(["discouraged", "preferred", "required"] as const),
  ),
  hints: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(Schema.Literals(["hybrid", "security-key", "client-device"] as const)),
    ),
  ),
  extensions: Schema.optionalKey(ClientExtensionInputs),
});
export type PasskeyAuthenticationOptions = typeof PasskeyAuthenticationOptions.Type;

export const Passkey = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  created_at: IsoDateTime,
  last_used_at: Schema.NullOr(IsoDateTime),
  transports: Schema.Array(AuthenticatorTransport),
});
export type Passkey = typeof Passkey.Type;

export const KeyScope = Schema.Struct({
  vault_ids: Schema.NullOr(Schema.Array(Uuid)),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
});
export type KeyScope = typeof KeyScope.Type;

export const ApiKeyCreate = Schema.Struct({
  label: Schema.String,
  vault_ids: Schema.optionalKey(Schema.NullOr(Schema.Array(Uuid))),
  can_ask: Schema.optionalKey(Schema.Boolean),
  can_change: Schema.optionalKey(Schema.Boolean),
  expires_at: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type ApiKeyCreate = typeof ApiKeyCreate.Type;

export const ApiKey = Schema.Struct({
  id: Uuid,
  label: Schema.String,
  created_at: IsoDateTime,
  revoked: Schema.Boolean,
  ...KeyScope.fields,
  expires_at: Schema.NullOr(IsoDateTime),
  last_used_at: Schema.NullOr(IsoDateTime),
});
export type ApiKey = typeof ApiKey.Type;

export const ApiKeyWithSecret = Schema.Struct({
  ...ApiKey.fields,
  raw_key: Schema.String,
});
export type ApiKeyWithSecret = typeof ApiKeyWithSecret.Type;

export const SignInMethods = Schema.Struct({
  codes: Schema.Boolean,
  email: Schema.Boolean,
  passkey: Schema.Boolean,
  oidc: Schema.NullOr(Schema.Struct({ name: Schema.String })),
});
export type SignInMethods = typeof SignInMethods.Type;

export const AccessState = Schema.Literals(["pending", "granted", "denied"] as const);
export type AccessState = typeof AccessState.Type;

export const AccessEntry = Schema.Struct({
  id: Uuid,
  user_id: Schema.NullOr(Uuid),
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  access: AccessState,
  requested_at: IsoDateTime,
  decided_at: Schema.NullOr(IsoDateTime),
});
export type AccessEntry = typeof AccessEntry.Type;

export const AccessDecision = Schema.Struct({
  access: Schema.Literals(["granted", "denied"] as const),
});
export type AccessDecision = typeof AccessDecision.Type;

export const SignInLink = Schema.Struct({ url: Schema.String, expires_at: IsoDateTime });
export type SignInLink = typeof SignInLink.Type;

export const SignInLinkCode = Schema.Struct({
  code: Schema.String.pipe(Schema.check(Schema.isMaxLength(100))),
});
export type SignInLinkCode = typeof SignInLinkCode.Type;

export const OAuthRequest = Schema.Struct({
  client_name: Schema.NullOr(Schema.String),
  redirect_host: Schema.NullOr(Schema.String),
  user_code: Schema.NullOr(Schema.String),
  computer: Schema.NullOr(Schema.String),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
});
export type OAuthRequest = typeof OAuthRequest.Type;

export const OAuthConnection = Schema.Struct({
  grant_id: Schema.String,
  client_name: Schema.NullOr(Schema.String),
  computer: Schema.NullOr(Schema.String),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
  created_at: IsoDateTime,
  last_used_at: Schema.NullOr(IsoDateTime),
});
export type OAuthConnection = typeof OAuthConnection.Type;

export const WebSession = Schema.Struct({
  id: Uuid,
  browser: Schema.String,
  created_at: IsoDateTime,
  last_used_at: IsoDateTime,
  current: Schema.Boolean,
});
export type WebSession = typeof WebSession.Type;

export const WebSessions = Schema.Struct({
  sessions: Schema.Array(WebSession),
  confirmed_until: Schema.NullOr(IsoDateTime),
});
export type WebSessions = typeof WebSessions.Type;

export const OAuthDecision = Schema.Struct({ approve: Schema.Boolean });
export type OAuthDecision = typeof OAuthDecision.Type;

export const OAuthDecided = Schema.Struct({ redirect_to: Schema.String });
export type OAuthDecided = typeof OAuthDecided.Type;

export const AccountDeleteRequest = Schema.Struct({
  confirm: Schema.Literal("DELETE"),
});
export type AccountDeleteRequest = typeof AccountDeleteRequest.Type;

export const CredentialKind = Schema.Literals(["session", "api_key", "local", "oauth"] as const);
export type CredentialKind = typeof CredentialKind.Type;

export const AuthContext = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  credential_kind: CredentialKind,
  sponsored: Schema.Boolean,
  key_id: Schema.NullOr(Uuid),
  session_id: Schema.NullOr(Uuid),
  scope: Schema.NullOr(KeyScope),
});
export type AuthContext = typeof AuthContext.Type;

export const credentialName = (current: AuthContext) =>
  current.credential_kind === "oauth" ? "This app's sign-in" : "This API key";

export const Me = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  admin: Schema.Boolean,
  can_use_models: Schema.Boolean,
  key: Schema.NullOr(Schema.Struct({ key_id: Uuid, ...KeyScope.fields })),
});
export type Me = typeof Me.Type;

const PageLimit = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(200)),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(50)),
);

const PageOffset = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(0)),
);

export const PageParamsQuery = Schema.Struct({
  limit: PageLimit,
  offset: PageOffset,
});
export type PageParams = typeof PageParamsQuery.Type;

export const SearchablePageQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  search: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
});
export type SearchablePageParams = typeof SearchablePageQuery.Type;

export const PageInfo = Schema.Struct({
  limit: Schema.Number,
  offset: Schema.Number,
  total: Schema.Number,
});
export type PageInfo = typeof PageInfo.Type;

const pageOf = <A extends Schema.Top>(item: A) =>
  Schema.Struct({
    items: Schema.Array(item),
    pagination: PageInfo,
  });

export const MemberRole = Schema.Literals(["owner", "editor", "viewer"] as const);
export type MemberRole = typeof MemberRole.Type;

export const AssignableMemberRole = Schema.Literals(["editor", "viewer"] as const);
export type AssignableMemberRole = typeof AssignableMemberRole.Type;

export const VaultCreate = Schema.Struct({
  name: Schema.String,
  thematic_hint: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type VaultCreate = typeof VaultCreate.Type;

export const VaultRename = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1)),
});
export type VaultRename = typeof VaultRename.Type;

export const Vault = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  owner_id: Uuid,
  created_at: IsoDateTime,
});
export type Vault = typeof Vault.Type;

export const VaultPage = Schema.Struct({
  items: Schema.Array(Vault),
  pagination: PageInfo,
  roles: Schema.Record(Schema.String, MemberRole),
});
export type VaultPage = typeof VaultPage.Type;

export const VaultDetail = Schema.Struct({
  ...Vault.fields,
  role: MemberRole,
  member_count: Schema.Number,
  article_count: Schema.Number,
});
export type VaultDetail = typeof VaultDetail.Type;

export const VaultConfig = Schema.Struct({
  thematic_hint: Schema.String,
  kinds: Schema.Array(Schema.String),
});
export type VaultConfig = typeof VaultConfig.Type;

export const VaultConfigUpdate = Schema.Struct({
  thematic_hint: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type VaultConfigUpdate = typeof VaultConfigUpdate.Type;

export const MemberWithEmail = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  role: MemberRole,
});
export type MemberWithEmail = typeof MemberWithEmail.Type;

export const MemberPage = pageOf(MemberWithEmail);
export type MemberPage = typeof MemberPage.Type;

export const MembershipInvite = Schema.Struct({
  email: Email,
  role: Schema.optionalKey(AssignableMemberRole),
});
export type MembershipInvite = typeof MembershipInvite.Type;

export const MembershipUpdate = Schema.Struct({
  role: AssignableMemberRole,
});
export type MembershipUpdate = typeof MembershipUpdate.Type;

export const OwnershipTransfer = Schema.Struct({
  new_owner_user_id: Uuid,
});
export type OwnershipTransfer = typeof OwnershipTransfer.Type;

export const ProposalStatus = Schema.Literals(["pending", "approved", "rejected"] as const);
export type ProposalStatus = typeof ProposalStatus.Type;

export const ProposalApplication = Schema.Literals(["applying", "applied", "not_applied"] as const);
export type ProposalApplication = typeof ProposalApplication.Type;

export const ProposalOverview = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  status: ProposalStatus,
  application: Schema.NullOr(ProposalApplication),
  source_deleted: Schema.Boolean,
  title: Schema.NullOr(Schema.String),
  content_type: Schema.String,
  created_at: IsoDateTime,
});
export type ProposalOverview = typeof ProposalOverview.Type;

export const Proposal = Schema.Struct({
  ...ProposalOverview.fields,
  user_id: Uuid,
  author: Schema.NullOr(Schema.String),
  dest_path: Schema.String,
  source_id: Uuid,
});
export type Proposal = typeof Proposal.Type;

export const ProposalPage = pageOf(ProposalOverview);
export type ProposalPage = typeof ProposalPage.Type;

export const ProposalListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  status: Schema.optionalKey(ProposalStatus),
});
export type ProposalListQuery = typeof ProposalListQuery.Type;

export const ProposalCreate = Schema.Struct({
  content: Schema.String,
  content_type: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
});
export type ProposalCreate = typeof ProposalCreate.Type;

export const ProposalUpdate = Schema.Struct({
  status: Schema.Literals(["approved", "rejected"] as const),
});
export type ProposalUpdate = typeof ProposalUpdate.Type;

export const IngestedDocument = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
});
export type IngestedDocument = typeof IngestedDocument.Type;

export const RawSource = Schema.Struct({
  content: Schema.String,
  dest: RawSourcePath,
  origin: Schema.optionalKey(Schema.String),
});
export type RawSource = typeof RawSource.Type;

export const UserSuggestion = Schema.Struct({
  body: Schema.String,
  anchored_to: Schema.String.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(""))),
  anchored_section: Schema.String.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(""))),
});
export type UserSuggestion = typeof UserSuggestion.Type;

export const UserSuggestionResult = Schema.Struct({
  ...IngestedDocument.fields,
  mode: Schema.Literals(["ingested", "proposed"] as const),
});
export type UserSuggestionResult = typeof UserSuggestionResult.Type;

export const FileIngestFileInput = Schema.Struct({
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  size: Schema.Number.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  hash: FileFingerprint,
  mimetype: Schema.optionalKey(Schema.String),
});
export type FileIngestFileInput = typeof FileIngestFileInput.Type;

export const CheckDupesRequest = Schema.Struct({
  client_hashes: Schema.Array(FileFingerprint),
});
export type CheckDupesRequest = typeof CheckDupesRequest.Type;

export const CheckDupesResponse = Schema.Struct({
  existing: Schema.Array(FileFingerprint),
});
export type CheckDupesResponse = typeof CheckDupesResponse.Type;

export const FileIngestBatchCreate = Schema.Struct({
  batch_id: Uuid,
  files: Schema.Array(FileIngestFileInput),
});
export type FileIngestBatchCreate = typeof FileIngestBatchCreate.Type;

export const FileIngestUploadTarget = Schema.Union([
  Schema.Struct({
    hash: FileFingerprint,
    transport: Schema.Literal("api"),
  }),
  Schema.Struct({
    hash: FileFingerprint,
    transport: Schema.Literal("presigned"),
    url: Schema.String,
  }),
]);
export type FileIngestUploadTarget = typeof FileIngestUploadTarget.Type;

export const FileIngestBatchStatus = Schema.Literals([
  "uploading",
  "processing",
  "completed",
  "failed",
  "cancelled",
] as const);
export type FileIngestBatchStatus = typeof FileIngestBatchStatus.Type;

export const FileIngestFileStatus = Schema.Literals([
  "pending",
  "uploaded",
  "processing",
  "completed",
  "failed",
  "cancelled",
] as const);
export type FileIngestFileStatus = typeof FileIngestFileStatus.Type;

export const FileIngestFile = Schema.Struct({
  name: Schema.String,
  size: Schema.Number,
  hash: FileFingerprint,
  mimetype: Schema.String,
  status: FileIngestFileStatus,
  error: Schema.NullOr(Schema.String),
  source_id: Schema.NullOr(Uuid),
});
export type FileIngestFile = typeof FileIngestFile.Type;

export const FileIngestBatch = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  created_by: Uuid,
  status: FileIngestBatchStatus,
  error: Schema.NullOr(Schema.String),
  expires_at: IsoDateTime,
  files: Schema.Array(FileIngestFile),
  targets: Schema.Array(FileIngestUploadTarget),
});
export type FileIngestBatch = typeof FileIngestBatch.Type;

export const URLSource = Schema.Struct({
  job_id: Uuid,
  url: Schema.String,
  origin: Schema.optionalKey(Schema.String),
});
export type URLSource = typeof URLSource.Type;

export const PipelineProgressStep = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  status: Schema.Literals(["pending", "running", "completed", "failed"] as const),
  done: Schema.NullOr(Schema.Number),
  total: Schema.NullOr(Schema.Number),
  detail: Schema.String,
});
export type PipelineProgressStep = typeof PipelineProgressStep.Type;

export const PipelineStage = Schema.Struct({
  phase: Schema.String,
  steps: Schema.Array(PipelineProgressStep),
});
export type PipelineStage = typeof PipelineStage.Type;

export const PipelineWarning = Schema.Struct({
  phase: Schema.String,
  message: Schema.String,
  count: Schema.Number,
  items: Schema.Array(Schema.String),
});
export type PipelineWarning = typeof PipelineWarning.Type;

export const OutcomeArticle = Schema.Struct({
  title: Schema.String,
  file_path: Schema.String,
});
export type OutcomeArticle = typeof OutcomeArticle.Type;

export const RemovedArticle = Schema.Struct({
  ...OutcomeArticle.fields,
  merged_into: Schema.optionalKey(OutcomeArticle),
});
export type RemovedArticle = typeof RemovedArticle.Type;

export const RunOutcome = Schema.Struct({
  sources: Schema.Number,
  added: Schema.Array(OutcomeArticle),
  changed: Schema.Array(OutcomeArticle),
  removed: Schema.Array(RemovedArticle),
  unchanged: Schema.Number,
});
export type RunOutcome = typeof RunOutcome.Type;

export const RunStage = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["pending", "running", "completed", "failed", "skipped"] as const),
  steps: Schema.Array(PipelineProgressStep),
  warnings: Schema.Array(PipelineWarning),
});
export type RunStage = typeof RunStage.Type;

export const JobResponse = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  trigger: Schema.Literals(["staged_files", "url", "manual"] as const),
  source_id: Schema.NullOr(Uuid),
  status: Schema.Literals(["pending", "running", "completed", "failed", "cancelled"] as const),
  current_phase: Schema.String,
  phase_status: Schema.String,
  stages: Schema.Array(PipelineStage),
  warnings: Schema.Array(PipelineWarning),
  error: Schema.NullOr(Schema.String),
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
  completed_at: Schema.NullOr(IsoDateTime),
});
export type JobResponse = typeof JobResponse.Type;

export const CompileRequest = Schema.Struct({
  job_id: Uuid,
});
export type CompileRequest = typeof CompileRequest.Type;

export const PipelineRunFilter = Schema.Literals([
  "active",
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const);
export type PipelineRunFilter = typeof PipelineRunFilter.Type;

export const JobListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  status: Schema.optionalKey(PipelineRunFilter),
});
export type JobListQuery = typeof JobListQuery.Type;

export const JobPage = pageOf(JobResponse);
export type JobPage = typeof JobPage.Type;

export const JobProgressSnapshot = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  trigger: Schema.Literals(["staged_files", "url", "manual"] as const),
  job_status: Schema.Literals(["pending", "running", "completed", "failed", "cancelled"] as const),
  phase: Schema.String,
  phase_status: Schema.String,
  stages: Schema.Array(PipelineStage),
  warnings: Schema.Array(PipelineWarning),
  track: Schema.Array(RunStage),
  outcome: Schema.NullOr(RunOutcome),
  error: Schema.optionalKey(Schema.String),
  created_at: IsoDateTime,
  updated_at: Schema.NullOr(IsoDateTime),
  completed_at: Schema.NullOr(IsoDateTime),
});
export type JobProgressSnapshot = typeof JobProgressSnapshot.Type;

export const JobSseEvent = Sse.EventEncoded;
export type JobSseEvent = typeof JobSseEvent.Type;

export const CostBreakdown = Schema.Struct({
  key: Schema.String,
  total_usd: Schema.String,
  event_count: Schema.Number,
});
export type CostBreakdown = typeof CostBreakdown.Type;

export const CostAggregate = Schema.Struct({
  total_usd: Schema.String,
  event_count: Schema.Number,
  by_vault: Schema.Array(CostBreakdown),
  by_event_type: Schema.Array(CostBreakdown),
});
export type CostAggregate = typeof CostAggregate.Type;

export const CostQuery = Schema.Struct({
  since: Schema.optionalKey(Schema.DateFromString),
  until: Schema.optionalKey(Schema.DateFromString),
});
export type CostQuery = typeof CostQuery.Type;

export const WikiArticleOverview = Schema.Struct({
  file_path: Schema.String,
  title: Schema.String,
  precis: Schema.String,
  updated_at: Schema.NullOr(IsoDateTime),
  slug: Schema.String,
});
export type WikiArticleOverview = typeof WikiArticleOverview.Type;

export const UnplacedLink = Schema.Struct({
  source_slug: Schema.String,
  source_title: Schema.String,
  target_slug: Schema.String,
  target_title: Schema.String,
});
export type UnplacedLink = typeof UnplacedLink.Type;

export const AttentionReport = Schema.Struct({
  unwritten_articles: Schema.Array(Schema.String),
  new_sources: Schema.Number,
  unread_sources: Schema.Array(Schema.Struct({ id: Uuid, title: Schema.String })),
  left_out_files: Schema.Array(Schema.String),
  unsearchable_sources: Schema.Array(Schema.String),
  unplaced_links: Schema.Array(UnplacedLink),
});
export type AttentionReport = typeof AttentionReport.Type;

export const WikiArticlePage = pageOf(WikiArticleOverview);
export type WikiArticlePage = typeof WikiArticlePage.Type;

export const WikiListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  run: Schema.optionalKey(Uuid),
  contains: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(Schema.Literals(["title", "linked"] as const)),
});
export type WikiListQuery = typeof WikiListQuery.Type;

export const FacetCount = Schema.Struct({
  value: Schema.String,
  count: Schema.Number,
});
export type FacetCount = typeof FacetCount.Type;

export const SourceDocumentSummary = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
  source_type: Schema.String,
  title: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published_date: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  genre: Schema.NullOr(Schema.String),
  precis: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  derived_extras: Schema.Record(Schema.String, Schema.Unknown),
  updated_at: Schema.NullOr(IsoDateTime),
});
export type SourceDocumentSummary = typeof SourceDocumentSummary.Type;

export const SourceDocumentFacets = Schema.Struct({
  source_types: Schema.Array(FacetCount),
});
export type SourceDocumentFacets = typeof SourceDocumentFacets.Type;

export const SourceDocumentPage = Schema.Struct({
  items: Schema.Array(SourceDocumentSummary),
  pagination: PageInfo,
  facets: SourceDocumentFacets,
});
export type SourceDocumentPage = typeof SourceDocumentPage.Type;

export const SourceQueryPage = pageOf(SourceDocumentSummary);
export type SourceQueryPage = typeof SourceQueryPage.Type;

export const SourceListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  source_type: Schema.optionalKey(Schema.String),
  search: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
});
export type SourceListQuery = typeof SourceListQuery.Type;

export const PartialDate = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/)),
);

export const SourceSort = Schema.Literals(["date", "date_desc", "title"] as const);
export type SourceSort = typeof SourceSort.Type;

export const SourceQuery = Schema.Struct({
  tags: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({ description: "Sources must have all of these tags" }),
  ),
  author: Schema.optionalKey(Schema.String.annotate({ description: "Part of the author's name" })),
  genre: Schema.optionalKey(Schema.String.annotate({ description: "The exact genre" })),
  date_from: Schema.optionalKey(
    PartialDate.annotate({
      description: "Published on or after this date: YYYY, YYYY-MM or YYYY-MM-DD",
    }),
  ),
  date_to: Schema.optionalKey(
    PartialDate.annotate({
      description: "Published on or before this date: YYYY, YYYY-MM or YYYY-MM-DD",
    }),
  ),
  fields: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "The vault's own metadata fields, name to value. A text field must equal the value; a list field must contain it.",
    }),
  ),
  sort: Schema.optionalKey(
    SourceSort.annotate({ description: "date (oldest first, the default), date_desc or title" }),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type SourceQuery = typeof SourceQuery.Type;

export const OriginScope = Schema.Literals(["vault", "personal"] as const);
export type OriginScope = typeof OriginScope.Type;

export const Passage = Schema.Struct({
  quote: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  context: Schema.String.annotate({
    description: "The paragraph the quote was selected in; empty when it was not recorded",
  }),
  section: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "The document section (its ^pN index) holding the quote; null when it has none",
  }),
  occurrence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description: "Which match of the quote is meant, counted within the section or the whole text",
  }),
});
export type Passage = typeof Passage.Type;

export function withoutHtmlBlocks(this: {
  data(): { micromarkExtensions?: unknown[] | undefined };
}) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ disable: { null: ["htmlFlow"] } });
}

const PASSAGE_ID = /^\^p(\d+)$/;
const PASSAGE_MARKER = /[ \t]*\^p(\d+)$/gm;

export const passageId = (index: number) => `^p${index}`;

export const passageOf = (id: unknown): number | null => {
  const match = typeof id === "string" ? PASSAGE_ID.exec(id) : null;
  return match === null ? null : Number(match[1]);
};

export const citedPassage = (href: string): number | null => {
  try {
    return passageOf(decodeURIComponent(href.split("#", 2)[1] ?? ""));
  } catch {
    return null;
  }
};

export const stripPassageMarkers = (text: string) => text.replace(PASSAGE_MARKER, "");

export const passageMarkers = (text: string) =>
  [...text.matchAll(PASSAGE_MARKER)].map((match) => ({
    at: match.index,
    length: match[0].length,
    passage: Number(match[1]),
  }));

export const DocumentSessionOrigin = Schema.Struct({
  kind: Schema.Literal("document"),
  doc_path: Schema.String,
  origin_scope: OriginScope.pipe(
    Schema.withDecodingDefaultTypeKey(Effect.succeed("vault" as const)),
  ),
  passage: Schema.NullOr(Passage),
});
export const AnswerSessionOrigin = Schema.Struct({
  kind: Schema.Literal("answer"),
  session_id: SessionId,
  exchange_id: Uuid,
  passage: Passage,
});
export const SessionOrigin = Schema.Union([DocumentSessionOrigin, AnswerSessionOrigin]);
export type SessionOrigin = typeof SessionOrigin.Type;

export const composeAnchoredQuestion = (passage: Passage, question: string): string =>
  [
    ...(passage.context.length > 0 ? [`Passage:\n> ${passage.context}`] : []),
    ...(passage.quote === passage.context ? [] : [`Highlighted: "${passage.quote}"`]),
    question,
  ].join("\n\n");

const ChunkIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const ChunkRange = Schema.Struct({ start: ChunkIndex, end: ChunkIndex }).pipe(
  Schema.check(Schema.makeFilter((range) => range.end >= range.start)),
);
export type ChunkRange = typeof ChunkRange.Type;

export const SearchScope = Schema.Literals(["kb", "web"] as const);
export type SearchScope = typeof SearchScope.Type;

export const SourceHit = Schema.Struct({
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  chunks: Schema.Array(Schema.Int),
});
export type SourceHit = typeof SourceHit.Type;

export const ThinkingSource = Schema.Struct({
  label: Schema.String,
  type: Schema.Literals(["article", "raw", "search", "query", "links"] as const),
  document_id: Schema.NullOr(Uuid),
  title: Schema.NullOr(Schema.String),
  scope: Schema.NullOr(SearchScope),
  path: Schema.NullOr(Schema.String),
  thinking: Schema.NullOr(Schema.String),
  ranges: Schema.optionalKey(Schema.Array(ChunkRange)),
  full: Schema.optionalKey(Schema.Boolean),
  outline: Schema.optionalKey(Schema.Boolean),
  chunks: Schema.optionalKey(Schema.Int),
  results: Schema.optionalKey(Schema.Int),
  hits: Schema.optionalKey(Schema.Array(SourceHit)),
  round: Schema.optionalKey(Schema.Int),
});
export type ThinkingSource = typeof ThinkingSource.Type;

export const Citation = Schema.Struct({
  n: Schema.Int,
  label: Schema.String,
  href: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["article", "source"] as const),
});
export type Citation = typeof Citation.Type;

const LINK = /\[([^\]]+)\]\(((?:raw|wiki)\/[^)\s]+)\)/g;

export const citationPath = (href: string) => {
  const hash = href.indexOf("#");
  const path = hash === -1 ? href : href.slice(0, hash);
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

export const citationsOf = (markdown: string): Citation[] => {
  const seen = new Map<string, Citation>();
  for (const match of markdown.matchAll(LINK)) {
    const href = match[2] ?? "";
    const path = citationPath(href);
    if (seen.has(path)) continue;
    seen.set(path, {
      n: seen.size + 1,
      label: (match[1] ?? "").trim(),
      href,
      path,
      kind: path.startsWith("wiki/") ? "article" : "source",
    });
  }
  return [...seen.values()];
};

export const ReplyStatus = Schema.Literals([
  "admitting",
  "running",
  "settling",
  "completed",
  "failed",
  "stopped",
]);
export type ReplyStatus = typeof ReplyStatus.Type;

export const isReplyPending = (
  status: ReplyStatus,
): status is "admitting" | "running" | "settling" =>
  status === "admitting" || status === "running" || status === "settling";

export const SessionActivity = Schema.Struct({
  reply_id: Uuid,
  status: Schema.Literals(["admitting", "running", "settling"]),
});
export type SessionActivity = typeof SessionActivity.Type;

export const SessionExchange = Schema.Struct({
  exchange_id: Uuid,
  reply_id: Uuid,
  version: Schema.NullOr(Schema.Number),
  status: Schema.Literals(["running", "completed", "stopped", "failed"]),
  error: Schema.NullOr(Schema.String),
  query: Schema.String,
  sources: Schema.Array(ThinkingSource),
  answer: Schema.String,
  citations: Schema.Array(Citation),
  ts: Schema.NullOr(IsoDateTime),
});
export type SessionExchange = typeof SessionExchange.Type;

export const SessionOverview = Schema.Struct({
  id: SessionId,
  query: Schema.String,
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
  user_id: Uuid,
  origin: Schema.NullOr(SessionOrigin),
  // Resolved at read time from the origin document's current title; never
  // stored on the session row (titles change). Null when unresolvable.
  origin_title: Schema.NullOr(Schema.String),
});
export type SessionOverview = typeof SessionOverview.Type;

export const SessionPage = pageOf(SessionOverview);
export type SessionPage = typeof SessionPage.Type;

export const AccountConversationPage = pageOf(
  Schema.Struct({
    ...SessionOverview.fields,
    vault_id: Uuid,
    vault_name: Schema.NullOr(Schema.String),
    answer_excerpt: Schema.NullOr(Schema.String),
  }),
);
export type AccountConversationPage = typeof AccountConversationPage.Type;

export const SessionContent = Schema.Struct({
  exchanges: Schema.Array(SessionExchange),
  activity: Schema.NullOr(SessionActivity),
});
export type SessionContent = typeof SessionContent.Type;

const AvailableSession = Schema.Struct({
  availability: Schema.Literal("available"),
  session: SessionOverview,
  ...SessionContent.fields,
});

export const SessionDetail = Schema.Union([
  AvailableSession,
  Schema.Struct({
    availability: Schema.Literal("unavailable"),
    session: SessionOverview,
    detail: Schema.String,
  }),
]);
export type SessionDetail = typeof SessionDetail.Type;

export const SessionResponse = Schema.Struct({
  ...AvailableSession.fields,
  threads: Schema.Array(SessionDetail),
});
export type SessionResponse = typeof SessionResponse.Type;

export const OriginSessionsQuery = Schema.Struct({
  doc_path: Schema.String,
});
export type OriginSessionsQuery = typeof OriginSessionsQuery.Type;

export const SessionMarkdown = Schema.String.pipe(
  HttpApiSchema.asText({ contentType: "text/markdown" }),
);
export type SessionMarkdown = typeof SessionMarkdown.Type;

export const PublicationPaper = Schema.Literals(["a4", "us-letter"]);
export type PublicationPaper = typeof PublicationPaper.Type;

export const SessionExportMessage = Schema.Struct({
  session_id: SessionId,
  exchange_id: Uuid,
  role: Schema.Literals(["user", "assistant"]),
});
export type SessionExportMessage = typeof SessionExportMessage.Type;

export const SessionExportSelection = Schema.Struct({
  messages: Schema.optional(Schema.NonEmptyArray(SessionExportMessage)),
});
export type SessionExportSelection = typeof SessionExportSelection.Type;

export const SessionExportFormat = Schema.Literals(["pdf", "markdown"]);
export type SessionExportFormat = typeof SessionExportFormat.Type;

export const SessionExportRequest = Schema.Struct({
  ...SessionExportSelection.fields,
  format: SessionExportFormat,
  paper: Schema.optionalKey(PublicationPaper),
});
export type SessionExportRequest = typeof SessionExportRequest.Type;

export const SessionPdf = Schema.Uint8Array.pipe(
  HttpApiSchema.asUint8Array({ contentType: "application/pdf" }),
);

export const PromoteExchangeResponse = Schema.Struct({
  mode: Schema.Literals(["ingested", "proposed"] as const),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  document_id: Schema.NullOr(Uuid),
  proposal_id: Schema.NullOr(Uuid),
});
export type PromoteExchangeResponse = typeof PromoteExchangeResponse.Type;

export const SourceDocument = Schema.Struct({
  kind: Schema.Literal("source"),
  id: Uuid,
  vault_id: Uuid,
  file_path: Schema.String,
  body_hash: Schema.String,
  source_type: Schema.String,
  etag: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  canonical_url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  provenance_session_id: Schema.NullOr(SessionId),
  provenance_exchange_id: Schema.NullOr(Schema.String),
  provenance_session_query: Schema.NullOr(Schema.String),
  provenance_source_doc_path: Schema.NullOr(Schema.String),
  provenance_source_anchor: Schema.NullOr(Schema.String),
  provenance_anchored_to: Schema.NullOr(Schema.String),
  provenance_anchored_section: Schema.NullOr(Schema.String),
  provenance_intent: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  precis: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published_date: Schema.NullOr(Schema.String),
  genre: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  derived_extras: Schema.Record(Schema.String, Schema.Unknown),
  created_at: Schema.NullOr(IsoDateTime),
  updated_at: Schema.NullOr(IsoDateTime),
});
export type SourceDocument = typeof SourceDocument.Type;

export const ReferenceCreate = Schema.Struct({
  url: Schema.String,
});
export type ReferenceCreate = typeof ReferenceCreate.Type;

export const ReferencePromote = Schema.Struct({
  path: Schema.String,
});
export type ReferencePromote = typeof ReferencePromote.Type;

export const ReferenceUpdate = Schema.Struct({
  // null clears the title back to none.
  title: Schema.NullOr(Schema.String),
});
export type ReferenceUpdate = typeof ReferenceUpdate.Type;

export const ReferenceOverview = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
  title: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.String),
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
});
export type ReferenceOverview = typeof ReferenceOverview.Type;

export const ReferenceDetail = ReferenceOverview;
export type ReferenceDetail = typeof ReferenceDetail.Type;

export const ReferencePage = pageOf(ReferenceOverview);
export type ReferencePage = typeof ReferencePage.Type;

export const ReferenceDocumentResponse = Schema.Struct({
  reference: ReferenceOverview,
  body: Schema.String,
});
export type ReferenceDocumentResponse = typeof ReferenceDocumentResponse.Type;

export const ReferenceIdParams = Schema.Struct({
  reference_id: Uuid,
});
export type ReferenceIdParams = typeof ReferenceIdParams.Type;

export const ShareSubjectKind = Schema.Literals(["session", "reference"] as const);
export type ShareSubjectKind = typeof ShareSubjectKind.Type;

export const ShareCreate = Schema.Struct({
  subject_kind: ShareSubjectKind,
  subject_id: Uuid,
  include_annotations: Schema.optionalKey(Schema.Boolean),
});
export type ShareCreate = typeof ShareCreate.Type;

export const SharesQuery = Schema.Struct({
  subject_kind: Schema.optionalKey(ShareSubjectKind),
  subject_id: Schema.optionalKey(Uuid),
});
export type SharesQuery = typeof SharesQuery.Type;

export const ShareOverview = Schema.Struct({
  id: Uuid,
  token: Schema.String,
  subject_kind: ShareSubjectKind,
  subject_id: Uuid,
  created_by: Uuid,
  include_annotations: Schema.Boolean,
  created_at: IsoDateTime,
  revoked_at: Schema.NullOr(IsoDateTime),
});
export type ShareOverview = typeof ShareOverview.Type;

export const SharedSessionDetail = Schema.Struct({
  subject_kind: Schema.Literal("session"),
  title: Schema.String,
  markdown: Schema.String,
  created_at: IsoDateTime,
});
export type SharedSessionDetail = typeof SharedSessionDetail.Type;

export const SharedAnnotationExchange = Schema.Struct({
  query: Schema.String,
  answer: Schema.String,
});
export type SharedAnnotationExchange = typeof SharedAnnotationExchange.Type;

export const SharedAnnotation = Schema.Struct({
  passage: Passage,
  exchanges: Schema.Array(SharedAnnotationExchange),
  created_at: IsoDateTime,
});
export type SharedAnnotation = typeof SharedAnnotation.Type;

export const SharedReferenceDetail = Schema.Struct({
  subject_kind: Schema.Literal("reference"),
  title: Schema.NullOr(Schema.String),
  markdown: Schema.String,
  origin: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.String),
  annotations: Schema.Array(SharedAnnotation),
  created_at: IsoDateTime,
});
export type SharedReferenceDetail = typeof SharedReferenceDetail.Type;

export const SharedShareDetail = Schema.Union([SharedSessionDetail, SharedReferenceDetail]);
export type SharedShareDetail = typeof SharedShareDetail.Type;

export const WikiArticle = Schema.Struct({
  kind: Schema.Literal("wiki"),
  id: Uuid,
  vault_id: Uuid,
  topic_id: Uuid,
  file_path: Schema.String,
  body_hash: Schema.String,
  title: Schema.String,
  precis: Schema.String,
  tags: Schema.Array(Schema.String),
  created_at: Schema.NullOr(IsoDateTime),
  updated_at: Schema.NullOr(IsoDateTime),
  slug: Schema.String,
});
export type WikiArticle = typeof WikiArticle.Type;

export const DocResponse = Schema.Struct({
  article: Schema.Union([SourceDocument, WikiArticle]),
  body: Schema.String,
  archived: Schema.Boolean,
  superseded_by: Schema.NullOr(Schema.String),
});
export type DocResponse = typeof DocResponse.Type;

export const DocumentPathQuery = Schema.Struct({
  path: Schema.String,
});
export type DocumentPathQuery = typeof DocumentPathQuery.Type;

export const VaultIdParams = Schema.Struct({ vault_id: Uuid });

export const SourceIdParams = Schema.Struct({
  vault_id: Uuid,
  source_id: Uuid,
});
export type SourceIdParams = typeof SourceIdParams.Type;

const ChunkBoundary = Schema.NumberFromString.pipe(Schema.check(Schema.isInt()));

export const ChunkRangeQuery = Schema.Struct({
  path: Schema.String,
  start: ChunkBoundary,
  end: ChunkBoundary,
});
export type ChunkRangeQuery = typeof ChunkRangeQuery.Type;

export const SearchQuery = Schema.Struct({
  q: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(2000))),
  path: Schema.optionalKey(Schema.String),
});
export type SearchQuery = typeof SearchQuery.Type;

export const SearchHit = Schema.Struct({
  path: Schema.String,
  chunk_index: Schema.Number,
  heading: Schema.String,
  text: Schema.String,
  score: Schema.Number,
});
export type SearchHit = typeof SearchHit.Type;

export const Chunk = Schema.Struct({
  path: Schema.String,
  chunk_index: Schema.Number,
  heading: Schema.String,
  body: Schema.String,
  content_hash: Schema.String,
});
export type Chunk = typeof Chunk.Type;

export const LinkQuery = Schema.Struct({
  path: Schema.String,
});
export type LinkQuery = typeof LinkQuery.Type;

export const LinkedArticles = Schema.Struct({
  outgoing: Schema.Array(WikiArticleOverview),
  incoming: Schema.Array(WikiArticleOverview),
  related: Schema.Array(WikiArticleOverview),
});
export type LinkedArticles = typeof LinkedArticles.Type;

export const QueryMode = Schema.Literals(["query", "btw"] as const);
export type QueryMode = typeof QueryMode.Type;

export const QuerySourceArticle = Schema.Struct({
  type: Schema.Literals(["article", "raw"] as const),
  document_id: Schema.NullOr(Uuid),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  start: Schema.optionalKey(Schema.Number),
  end: Schema.optionalKey(Schema.Number),
  full: Schema.optionalKey(Schema.Boolean),
  outline: Schema.optionalKey(Schema.Boolean),
  chunks: Schema.optionalKey(Schema.Int),
});
export type QuerySourceArticle = typeof QuerySourceArticle.Type;

export const QuerySourceSearch = Schema.Struct({
  type: Schema.Literal("search"),
  query: Schema.String,
  scope: SearchScope,
  // Set when the search was scoped to a single document.
  path: Schema.optionalKey(Schema.String),
  title: Schema.NullOr(Schema.String),
  results: Schema.optionalKey(Schema.Int),
  hits: Schema.optionalKey(Schema.Array(SourceHit)),
});
export type QuerySourceSearch = typeof QuerySourceSearch.Type;

export const QuerySourceQuery = Schema.Struct({
  type: Schema.Literal("query"),
  filters: Schema.Record(Schema.String, Schema.Unknown),
  results: Schema.optionalKey(Schema.Int),
});
export type QuerySourceQuery = typeof QuerySourceQuery.Type;

export const QuerySourceLinks = Schema.Struct({
  type: Schema.Literal("links"),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  results: Schema.optionalKey(Schema.Int),
});
export type QuerySourceLinks = typeof QuerySourceLinks.Type;

export const QuerySourceData = Schema.Union([
  QuerySourceArticle,
  QuerySourceSearch,
  QuerySourceQuery,
  QuerySourceLinks,
]);
export type QuerySourceData = typeof QuerySourceData.Type;

export const ReplySource = Schema.Struct({
  ...ThinkingSource.fields,
  pending: Schema.optionalKey(Schema.Boolean),
});
export type ReplySource = typeof ReplySource.Type;

const CreateReplySession = Schema.Struct({
  kind: Schema.Literal("new"),
  idempotency_key: Schema.String,
  origin: Schema.optionalKey(SessionOrigin),
});

export const CreateReplyRequest = Schema.Struct({
  question: Schema.String,
  origin_path: Schema.optionalKey(Schema.String),
  origin_scope: OriginScope.pipe(
    Schema.withDecodingDefaultTypeKey(Effect.succeed("vault" as const)),
  ),
  reply_id: Uuid,
  exchange_id: Uuid,
  inline: Schema.optionalKey(Schema.Boolean),
  session: Schema.Union([
    CreateReplySession,
    Schema.Struct({
      kind: Schema.Literal("existing"),
      id: SessionId,
    }),
  ]),
});
export type CreateReplyRequest = typeof CreateReplyRequest.Type;

export const CreateReplyResponse = Schema.Struct({
  reply_id: Uuid,
  session_id: SessionId,
});
export type CreateReplyResponse = typeof CreateReplyResponse.Type;

export const RetryReplyRequest = Schema.Struct({
  reply_id: Uuid,
});
export type RetryReplyRequest = typeof RetryReplyRequest.Type;

export const ReplySnapshot = Schema.Struct({
  reply_id: Uuid,
  session_id: SessionId,
  status: ReplyStatus,
  answer: Schema.String,
  citations: Schema.Array(Citation),
  sources: Schema.Array(ReplySource),
  error: Schema.NullOr(Schema.String),
  version: Schema.Number,
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
});
export type ReplySnapshot = typeof ReplySnapshot.Type;

export const ReplySseEvent = Sse.EventEncoded;
export type ReplySseEvent = typeof ReplySseEvent.Type;

export const DraftHintRequest = Schema.Struct({
  description: Schema.String,
});
export type DraftHintRequest = typeof DraftHintRequest.Type;

export const DraftHintResponse = Schema.Struct({
  thematic_hint: Schema.String,
});
export type DraftHintResponse = typeof DraftHintResponse.Type;

export class CurrentAuth extends Context.Service<CurrentAuth, AuthContext>()(
  "@great-minds/domain/CurrentAuth",
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  detail: Schema.String,
}) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  detail: Schema.String,
}) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  detail: Schema.String,
}) {}

export class Validation extends Schema.TaggedError<Validation>()("Validation", {
  detail: Schema.String,
}) {}

export class BadRequest extends Schema.TaggedError<BadRequest>()("BadRequest", {
  detail: Schema.String,
}) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  detail: Schema.String,
}) {}

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  {
    detail: Schema.String,
  },
) {}

export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()("TooManyRequests", {
  detail: Schema.String,
  retry_after_seconds: Schema.Int,
}) {}

export type DomainError =
  | Unauthorized
  | Forbidden
  | NotFound
  | Validation
  | BadRequest
  | Conflict
  | ServiceUnavailable
  | TooManyRequests;

export const DomainErrorSchema = Schema.Union([
  Unauthorized,
  Forbidden,
  NotFound,
  Validation,
  BadRequest,
  Conflict,
  ServiceUnavailable,
  TooManyRequests,
]);

const BadRequestResponse = BadRequest.pipe(HttpApiSchema.status(400));
const UnauthorizedResponse = Unauthorized.pipe(HttpApiSchema.status(401));
const ConflictResponse = Conflict.pipe(HttpApiSchema.status(409));
const ForbiddenResponse = Forbidden.pipe(HttpApiSchema.status(403));
const NotFoundResponse = NotFound.pipe(HttpApiSchema.status(404));
const ValidationResponse = Validation.pipe(HttpApiSchema.status(422));
const ServiceUnavailableResponse = ServiceUnavailable.pipe(HttpApiSchema.status(503));
const TooManyRequestsResponse = TooManyRequests.pipe(
  HttpApiSchema.encodeToWithHeaders(
    {
      body: TooManyRequests.pipe(HttpApiSchema.status(429)),
      headers: { "retry-after": Schema.optional(Schema.FiniteFromString) },
    },
    {
      decode: ({ body }) => body,
      encode: (error) => ({
        body: error,
        headers: { "retry-after": error.retry_after_seconds },
      }),
    },
  ),
);

const ValidationErrors = [ValidationResponse] as const;
const UnauthorizedForbiddenValidationErrors = [
  UnauthorizedResponse,
  ForbiddenResponse,
  ValidationResponse,
] as const;
const NotFoundValidationErrors = [NotFoundResponse, ValidationResponse] as const;
const ForbiddenValidationErrors = [ForbiddenResponse, ValidationResponse] as const;
const ForbiddenNotFoundValidationErrors = [
  ForbiddenResponse,
  NotFoundResponse,
  ValidationResponse,
] as const;
const MembershipChangeErrors = [
  BadRequestResponse,
  ForbiddenResponse,
  NotFoundResponse,
  ValidationResponse,
] as const;
const ForbiddenNotFoundConflictValidationErrors = [
  ForbiddenResponse,
  NotFoundResponse,
  ConflictResponse,
  ValidationResponse,
] as const;
const DocumentErrors = [
  BadRequestResponse,
  ForbiddenResponse,
  NotFoundResponse,
  ValidationResponse,
] as const;
const ReferenceDocumentErrors = [BadRequestResponse, NotFoundResponse, ValidationResponse] as const;
const CreateReplyErrors = [
  BadRequestResponse,
  ConflictResponse,
  ForbiddenResponse,
  NotFoundResponse,
  ServiceUnavailableResponse,
  ValidationResponse,
] as const;
const RetryReplyErrors = [
  BadRequestResponse,
  ConflictResponse,
  ForbiddenResponse,
  NotFoundResponse,
  ServiceUnavailableResponse,
  ValidationResponse,
] as const;

export class AuthMiddleware extends HttpApiMiddleware.Service<
  AuthMiddleware,
  {
    provides: CurrentAuth;
  }
>()("@great-minds/domain/AuthMiddleware", {
  error: [UnauthorizedResponse, ForbiddenResponse],
  security: {
    bearer: HttpApiSecurity.bearer,
  },
  requiredForClient: true,
}) {}

const CreatedApiKeyWithSecret = ApiKeyWithSecret.pipe(HttpApiSchema.status("Created"));
const ApiKeys = Schema.Array(ApiKey);
const CreatedPasskey = Passkey.pipe(HttpApiSchema.status("Created"));
const Passkeys = Schema.Array(Passkey);
const CreatedVault = Vault.pipe(HttpApiSchema.status("Created"));
const CreatedMember = MemberWithEmail.pipe(HttpApiSchema.status("Created"));
const CreatedProposal = Proposal.pipe(HttpApiSchema.status("Created"));
const CreatedIngestedDocument = IngestedDocument.pipe(HttpApiSchema.status("Created"));
const CreatedUserSuggestionResult = UserSuggestionResult.pipe(HttpApiSchema.status("Created"));
const CreatedFileIngestBatch = FileIngestBatch.pipe(HttpApiSchema.status("Created"));
const CreatedJobResponse = JobResponse.pipe(HttpApiSchema.status("Created"));
const CreatedReferenceDetail = ReferenceDetail.pipe(HttpApiSchema.status("Created"));
const CreatedShare = ShareOverview.pipe(HttpApiSchema.status("Created"));
const Shares = Schema.Array(ShareOverview);
const CreatedPromoteExchangeResponse = PromoteExchangeResponse.pipe(
  HttpApiSchema.status("Created"),
);
const AcceptedJobResponse = JobResponse.pipe(HttpApiSchema.status(202));
const JobStream = HttpApiSchema.StreamSse({ events: JobSseEvent });
const AcceptedReplyResponse = CreateReplyResponse.pipe(HttpApiSchema.status(202));
const ReplyStream = HttpApiSchema.StreamSse({ events: ReplySseEvent });

const AuthApiGroup = HttpApiGroup.make("auth").add(
  HttpApiEndpoint.post("requestCode", "/auth/request-code", {
    payload: RequestCodeInput,
    success: HttpApiSchema.NoContent,
    error: [ServiceUnavailableResponse, TooManyRequestsResponse, ValidationResponse] as const,
  }),
  HttpApiEndpoint.post("verifyCode", "/auth/verify-code", {
    payload: VerifyCodeInput,
    success: HttpApiSchema.NoContent,
    error: UnauthorizedForbiddenValidationErrors,
  }),
  HttpApiEndpoint.post("logout", "/auth/logout", {
    success: HttpApiSchema.NoContent,
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listWebSessions", "/auth/sessions", {
    success: WebSessions,
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("revokeWebSession", "/auth/sessions/:id", {
    params: { id: Uuid },
    success: HttpApiSchema.NoContent,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("revokeOtherWebSessions", "/auth/sessions/sign-out-others", {
    success: HttpApiSchema.NoContent,
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("confirmPasskey", "/auth/confirm/passkey", {
    payload: PasskeyAuthentication,
    success: HttpApiSchema.NoContent,
    error: [UnauthorizedResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("confirmCode", "/auth/confirm/code", {
    payload: ConfirmCodeInput,
    success: HttpApiSchema.NoContent,
    error: [UnauthorizedResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("passkeyRegisterOptions", "/auth/passkeys/register-options", {
    success: PasskeyRegistrationOptions,
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("registerPasskey", "/auth/passkeys/register", {
    payload: PasskeyRegistration,
    success: CreatedPasskey,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("passkeyAuthenticationOptions", "/auth/passkeys/options", {
    success: PasskeyAuthenticationOptions,
  }),
  HttpApiEndpoint.post("verifyPasskey", "/auth/passkeys/verify", {
    payload: PasskeyAuthentication,
    success: HttpApiSchema.NoContent,
    error: UnauthorizedForbiddenValidationErrors,
  }),
  HttpApiEndpoint.get("listPasskeys", "/auth/passkeys", {
    success: Passkeys,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deletePasskey", "/auth/passkeys/:id", {
    params: {
      id: Uuid,
    },
    success: HttpApiSchema.NoContent,
    error: NotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("createApiKey", "/auth/api-keys", {
    payload: ApiKeyCreate,
    success: CreatedApiKeyWithSecret,
    error: ValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listApiKeys", "/auth/api-keys", {
    success: ApiKeys,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteApiKey", "/auth/api-keys/:key_id", {
    params: {
      key_id: Uuid,
    },
    success: HttpApiSchema.NoContent,
    error: NotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listConnections", "/auth/connections", {
    success: Schema.Array(OAuthConnection),
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("revokeConnection", "/auth/connections/:grant_id", {
    params: { grant_id: Schema.String },
    success: HttpApiSchema.NoContent,
    error: [ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("signInMethods", "/auth/methods", {
    success: SignInMethods,
  }),
  HttpApiEndpoint.get("listAccess", "/auth/access", {
    success: Schema.Array(AccessEntry),
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("decideAccess", "/auth/access/:id", {
    params: { id: Uuid },
    payload: AccessDecision,
    success: HttpApiSchema.NoContent,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("createSignInLink", "/auth/links", {
    success: SignInLink.pipe(HttpApiSchema.status("Created")),
    error: ForbiddenResponse,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getOAuthRequest", "/auth/oauth/:uid/request", {
    params: { uid: Schema.String },
    success: OAuthRequest,
    error: [ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("decideOAuthRequest", "/auth/oauth/:uid/decision", {
    params: { uid: Schema.String },
    payload: OAuthDecision,
    success: OAuthDecided,
    error: [ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("redeemSignInLink", "/auth/links/redeem", {
    payload: SignInLinkCode,
    success: HttpApiSchema.NoContent,
    error: UnauthorizedForbiddenValidationErrors,
  }),
  HttpApiEndpoint.get("getMe", "/auth/me", {
    success: Me,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteMe", "/auth/me", {
    payload: AccountDeleteRequest,
    success: HttpApiSchema.NoContent,
    error: NotFoundValidationErrors,
  }).middleware(AuthMiddleware),
);

const MetaApiGroup = HttpApiGroup.make("meta").add(
  HttpApiEndpoint.get("health", "/health", {
    success: Schema.Struct({ status: Schema.Literal("ok") }),
  }),
);

const RefsApiGroup = HttpApiGroup.make("refs")
  .add(
    HttpApiEndpoint.post("createReference", "/me/refs", {
      payload: ReferenceCreate,
      success: [CreatedReferenceDetail, ReferenceDetail] as const,
      error: [BadRequestResponse, ValidationResponse] as const,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.get("listReferences", "/me/refs", {
      query: SearchablePageQuery,
      success: ReferencePage,
      error: ValidationErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.get("resolveReference", "/me/refs/doc", {
      query: DocumentPathQuery,
      success: ReferenceDocumentResponse,
      error: ReferenceDocumentErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.delete("deleteReference", "/me/refs/:reference_id", {
      params: ReferenceIdParams,
      success: HttpApiSchema.NoContent,
      error: ReferenceDocumentErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.patch("updateReference", "/me/refs/:reference_id", {
      params: ReferenceIdParams,
      payload: ReferenceUpdate,
      success: ReferenceDetail,
      error: ReferenceDocumentErrors,
    }).middleware(AuthMiddleware),
  );

const VaultsApiGroup = HttpApiGroup.make("vaults").add(
  HttpApiEndpoint.get("listVaults", "/vaults", {
    query: PageParamsQuery,
    success: VaultPage,
    error: ValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("createVault", "/vaults", {
    payload: VaultCreate,
    success: CreatedVault,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("draftVaultHint", "/vaults/draft-hint", {
    payload: DraftHintRequest,
    success: DraftHintResponse,
    error: [BadRequestResponse, ServiceUnavailableResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getVault", "/vaults/:vault_id", {
    params: VaultIdParams,
    success: VaultDetail,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.patch("renameVault", "/vaults/:vault_id", {
    params: VaultIdParams,
    payload: VaultRename,
    success: HttpApiSchema.NoContent,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getVaultConfig", "/vaults/:vault_id/config", {
    params: VaultIdParams,
    success: VaultConfig,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.patch("updateVaultConfig", "/vaults/:vault_id/config", {
    params: VaultIdParams,
    payload: VaultConfigUpdate,
    success: VaultConfig,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listVaultMembers", "/vaults/:vault_id/members", {
    params: VaultIdParams,
    query: PageParamsQuery,
    success: MemberPage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("inviteVaultMember", "/vaults/:vault_id/members", {
    params: VaultIdParams,
    payload: MembershipInvite,
    success: CreatedMember,
    error: [BadRequestResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.put("updateVaultMember", "/vaults/:vault_id/members/:member_user_id", {
    params: {
      vault_id: Uuid,
      member_user_id: Uuid,
    },
    payload: MembershipUpdate,
    success: MemberWithEmail,
    error: MembershipChangeErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("removeVaultMember", "/vaults/:vault_id/members/:member_user_id", {
    params: {
      vault_id: Uuid,
      member_user_id: Uuid,
    },
    success: HttpApiSchema.NoContent,
    error: MembershipChangeErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("transferVaultOwnership", "/vaults/:vault_id/transfer-ownership", {
    params: VaultIdParams,
    payload: OwnershipTransfer,
    success: HttpApiSchema.NoContent,
    error: [BadRequestResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteVault", "/vaults/:vault_id", {
    params: VaultIdParams,
    success: HttpApiSchema.NoContent,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
);

const WikiApiGroup = HttpApiGroup.make("wiki").add(
  HttpApiEndpoint.get("listWikiArticles", "/vaults/:vault_id/wiki", {
    params: VaultIdParams,
    query: WikiListQuery,
    success: WikiArticlePage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listRecentWikiArticles", "/vaults/:vault_id/wiki/recent", {
    params: VaultIdParams,
    query: PageParamsQuery,
    success: WikiArticlePage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
);

const SourcesApiGroup = HttpApiGroup.make("sources").add(
  HttpApiEndpoint.get("listSources", "/vaults/:vault_id/raw/sources", {
    params: VaultIdParams,
    query: SourceListQuery,
    success: SourceDocumentPage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("querySources", "/vaults/:vault_id/raw/sources/query", {
    params: VaultIdParams,
    payload: SourceQuery,
    success: SourceQueryPage,
    error: [BadRequestResponse, ForbiddenResponse, ValidationResponse],
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("readSource", "/vaults/:vault_id/raw/sources/:source_id", {
    params: SourceIdParams,
    success: DocResponse,
    error: DocumentErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteSource", "/vaults/:vault_id/raw/sources/:source_id", {
    params: SourceIdParams,
    success: HttpApiSchema.NoContent,
    error: DocumentErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post(
    "requestSourceDeletion",
    "/vaults/:vault_id/raw/sources/:source_id/deletion-request",
    {
      params: SourceIdParams,
      success: CreatedProposal,
      error: [
        BadRequestResponse,
        ForbiddenResponse,
        NotFoundResponse,
        ConflictResponse,
        ValidationResponse,
      ] as const,
    },
  ).middleware(AuthMiddleware),
);

const ProposalsApiGroup = HttpApiGroup.make("proposals").add(
  HttpApiEndpoint.get("listProposals", "/vaults/:vault_id/proposals", {
    params: VaultIdParams,
    query: ProposalListQuery,
    success: ProposalPage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("createProposal", "/vaults/:vault_id/proposals", {
    params: VaultIdParams,
    payload: ProposalCreate,
    success: CreatedProposal,
    error: [BadRequestResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getProposal", "/vaults/:vault_id/proposals/:proposal_id", {
    params: {
      vault_id: Uuid,
      proposal_id: Uuid,
    },
    success: Proposal,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.patch("reviewProposal", "/vaults/:vault_id/proposals/:proposal_id", {
    params: {
      vault_id: Uuid,
      proposal_id: Uuid,
    },
    payload: ProposalUpdate,
    success: Proposal,
    error: ForbiddenNotFoundConflictValidationErrors,
  }).middleware(AuthMiddleware),
);

const IngestApiGroup = HttpApiGroup.make("ingest").add(
  HttpApiEndpoint.post("ingestRaw", "/vaults/:vault_id/ingest", {
    params: VaultIdParams,
    payload: RawSource,
    success: CreatedIngestedDocument,
    error: [ForbiddenResponse, ConflictResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("promoteReference", "/vaults/:vault_id/ingest/reference", {
    params: VaultIdParams,
    payload: ReferencePromote,
    success: [CreatedIngestedDocument, IngestedDocument] as const,
    error: [
      BadRequestResponse,
      ForbiddenResponse,
      NotFoundResponse,
      ConflictResponse,
      ValidationResponse,
    ] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("ingestUserSuggestion", "/vaults/:vault_id/ingest/user-suggestion", {
    params: VaultIdParams,
    payload: UserSuggestion,
    success: CreatedUserSuggestionResult,
    error: [BadRequestResponse, ForbiddenResponse, ConflictResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("checkFileIngestDupes", "/vaults/:vault_id/file-ingests/check-dupes", {
    params: VaultIdParams,
    payload: CheckDupesRequest,
    success: CheckDupesResponse,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("createFileIngest", "/vaults/:vault_id/file-ingests", {
    params: VaultIdParams,
    payload: FileIngestBatchCreate,
    success: CreatedFileIngestBatch,
    error: [BadRequestResponse, ForbiddenResponse, ConflictResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getFileIngest", "/vaults/:vault_id/file-ingests/:batch_id", {
    params: {
      vault_id: Uuid,
      batch_id: Uuid,
    },
    success: FileIngestBatch,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("resumeFileIngest", "/vaults/:vault_id/file-ingests/:batch_id/resume", {
    params: {
      vault_id: Uuid,
      batch_id: Uuid,
    },
    success: FileIngestBatch,
    error: [BadRequestResponse, ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post(
    "uploadFileIngestFile",
    "/vaults/:vault_id/file-ingests/:batch_id/files/:hash",
    {
      params: {
        vault_id: Uuid,
        batch_id: Uuid,
        hash: FileFingerprint,
      },
      payload: Schema.Struct({}).pipe(HttpApiSchema.asMultipartStream()),
      success: HttpApiSchema.NoContent,
      error: [BadRequestResponse, ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
    },
  ).middleware(AuthMiddleware),
  HttpApiEndpoint.post(
    "acknowledgeFileIngestUpload",
    "/vaults/:vault_id/file-ingests/:batch_id/files/:hash/complete",
    {
      params: {
        vault_id: Uuid,
        batch_id: Uuid,
        hash: FileFingerprint,
      },
      success: HttpApiSchema.NoContent,
      error: [BadRequestResponse, ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
    },
  ).middleware(AuthMiddleware),
  HttpApiEndpoint.post("commitFileIngest", "/vaults/:vault_id/file-ingests/:batch_id/commit", {
    params: {
      vault_id: Uuid,
      batch_id: Uuid,
    },
    success: JobResponse,
    error: [BadRequestResponse, ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
);

const JobsApiGroup = HttpApiGroup.make("jobs").add(
  HttpApiEndpoint.post("startUrlJob", "/vaults/:vault_id/jobs/url", {
    params: VaultIdParams,
    payload: URLSource,
    success: CreatedJobResponse,
    error: [BadRequestResponse, ForbiddenResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("retryUrlJob", "/vaults/:vault_id/jobs/:job_id/retry", {
    params: { vault_id: Uuid, job_id: Uuid },
    payload: CompileRequest,
    success: CreatedJobResponse,
    error: [BadRequestResponse, ForbiddenResponse, NotFoundResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listJobs", "/vaults/:vault_id/jobs", {
    params: VaultIdParams,
    query: JobListQuery,
    success: JobPage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("getJob", "/vaults/:vault_id/jobs/:job_id", {
    params: { vault_id: Uuid, job_id: Uuid },
    success: JobResponse,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("streamJob", "/vaults/:vault_id/jobs/:job_id/stream", {
    params: { vault_id: Uuid, job_id: Uuid },
    success: JobStream,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
);

const CompileApiGroup = HttpApiGroup.make("compile")
  .add(
    HttpApiEndpoint.post("requestCompile", "/vaults/:vault_id/compile", {
      params: VaultIdParams,
      payload: CompileRequest,
      success: AcceptedJobResponse,
      error: [ForbiddenResponse, ServiceUnavailableResponse, ValidationResponse] as const,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.post("cancelCompile", "/vaults/:vault_id/compile/:run_id/cancel", {
      params: { vault_id: Uuid, run_id: Uuid },
      success: HttpApiSchema.NoContent,
      error: ForbiddenValidationErrors,
    }).middleware(AuthMiddleware),
  );

const AttentionApiGroup = HttpApiGroup.make("attention").add(
  HttpApiEndpoint.get("getAttention", "/vaults/:vault_id/attention", {
    params: VaultIdParams,
    success: AttentionReport,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
);

const CostsApiGroup = HttpApiGroup.make("costs")
  .add(
    HttpApiEndpoint.get("getUserCosts", "/costs", {
      query: CostQuery,
      success: CostAggregate,
      error: ValidationErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.get("getVaultCosts", "/vaults/:vault_id/costs", {
      params: VaultIdParams,
      query: CostQuery,
      success: CostAggregate,
      error: ForbiddenValidationErrors,
    }).middleware(AuthMiddleware),
  );

const DocumentsApiGroup = HttpApiGroup.make("documents").add(
  HttpApiEndpoint.get("resolveDocument", "/vaults/:vault_id/doc", {
    params: VaultIdParams,
    query: DocumentPathQuery,
    success: DocResponse,
    error: DocumentErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("searchVault", "/vaults/:vault_id/search", {
    params: VaultIdParams,
    query: SearchQuery,
    success: Schema.Array(SearchHit),
    error: [ForbiddenResponse, ServiceUnavailableResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("readChunks", "/vaults/:vault_id/chunks", {
    params: VaultIdParams,
    query: ChunkRangeQuery,
    success: Schema.Array(Chunk),
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("readLinks", "/vaults/:vault_id/links", {
    params: VaultIdParams,
    query: LinkQuery,
    success: LinkedArticles,
    error: ForbiddenNotFoundValidationErrors,
  }).middleware(AuthMiddleware),
);

const SessionsApiGroup = HttpApiGroup.make("sessions").add(
  HttpApiEndpoint.post(
    "promoteSessionExchange",
    "/vaults/:vault_id/sessions/:session_id/exchanges/:exchange_id/promote",
    {
      params: {
        vault_id: Uuid,
        session_id: SessionId,
        exchange_id: Uuid,
      },
      success: CreatedPromoteExchangeResponse,
      error: [
        BadRequestResponse,
        ForbiddenResponse,
        NotFoundResponse,
        ConflictResponse,
        ServiceUnavailableResponse,
        ValidationResponse,
      ] as const,
    },
  ).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listAccountConversations", "/me/conversations", {
    query: SearchablePageQuery,
    success: AccountConversationPage,
    error: ValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteConversation", "/me/conversations/:session_id", {
    params: { session_id: SessionId },
    success: HttpApiSchema.NoContent,
    error: [ForbiddenResponse, NotFoundResponse, ConflictResponse, ValidationResponse] as const,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listSessions", "/vaults/:vault_id/sessions", {
    params: VaultIdParams,
    query: PageParamsQuery,
    success: SessionPage,
    error: ForbiddenValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listSessionsByOrigin", "/vaults/:vault_id/sessions/by-origin", {
    params: VaultIdParams,
    query: OriginSessionsQuery,
    success: Schema.Array(SessionDetail),
    error: [...ForbiddenNotFoundValidationErrors, ServiceUnavailableResponse],
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("readSession", "/vaults/:vault_id/sessions/:session_id", {
    params: {
      vault_id: Uuid,
      session_id: SessionId,
    },
    success: SessionResponse,
    error: [...ForbiddenNotFoundValidationErrors, ServiceUnavailableResponse],
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.post("exportSession", "/vaults/:vault_id/sessions/:session_id/export", {
    params: { vault_id: Uuid, session_id: SessionId },
    payload: SessionExportRequest,
    success: [SessionMarkdown, SessionPdf],
    error: [...ForbiddenNotFoundValidationErrors, ConflictResponse, ServiceUnavailableResponse],
  }).middleware(AuthMiddleware),
);

const RepliesApiGroup = HttpApiGroup.make("replies")
  .add(
    HttpApiEndpoint.post("createReply", "/vaults/:vault_id/replies", {
      params: VaultIdParams,
      payload: CreateReplyRequest,
      success: AcceptedReplyResponse,
      error: CreateReplyErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.post("retryReply", "/vaults/:vault_id/replies/:reply_id/retry", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      payload: RetryReplyRequest,
      success: AcceptedReplyResponse,
      error: RetryReplyErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.post("stopReply", "/vaults/:vault_id/replies/:reply_id/stop", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: ForbiddenNotFoundValidationErrors,
    }).middleware(AuthMiddleware),
  )
  .add(
    HttpApiEndpoint.get("streamReply", "/vaults/:vault_id/replies/:reply_id/stream", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      success: ReplyStream,
      error: ForbiddenNotFoundValidationErrors,
    }).middleware(AuthMiddleware),
  );

const SharesApiGroup = HttpApiGroup.make("shares").add(
  HttpApiEndpoint.post("createShare", "/shares", {
    payload: ShareCreate,
    success: CreatedShare,
    error: [...ForbiddenNotFoundValidationErrors, ServiceUnavailableResponse],
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.get("listShares", "/shares", {
    query: SharesQuery,
    success: Shares,
    error: ValidationErrors,
  }).middleware(AuthMiddleware),
  HttpApiEndpoint.delete("deleteShare", "/shares/:share_id", {
    params: {
      share_id: Uuid,
    },
    success: HttpApiSchema.NoContent,
    error: NotFoundValidationErrors,
  }).middleware(AuthMiddleware),
);

const PublicApiGroup = HttpApiGroup.make("public").add(
  HttpApiEndpoint.get("resolveShare", "/public/shares/:token", {
    params: {
      token: Schema.String,
    },
    success: SharedShareDetail,
    error: [...NotFoundValidationErrors, ServiceUnavailableResponse],
  }),
);

export const GreatMindsApi = HttpApi.make("great-minds").add(
  MetaApiGroup,
  AuthApiGroup,
  RefsApiGroup,
  VaultsApiGroup,
  WikiApiGroup,
  SourcesApiGroup,
  ProposalsApiGroup,
  IngestApiGroup,
  JobsApiGroup,
  CompileApiGroup,
  AttentionApiGroup,
  CostsApiGroup,
  DocumentsApiGroup,
  SessionsApiGroup,
  RepliesApiGroup,
  SharesApiGroup,
  PublicApiGroup,
);

type ApiGroups =
  typeof GreatMindsApi extends HttpApi.HttpApi<string, infer Groups> ? Groups : never;
export type EndpointName = HttpApiEndpoint.Identifier<HttpApiGroup.Endpoints<ApiGroups>>;

export type Permission = "public" | "read" | "ask" | "change" | "account";

export const modelEndpoints: ReadonlySet<EndpointName> = new Set<EndpointName>([
  "createReply",
  "retryReply",
  "draftVaultHint",
  "searchVault",
  "requestCompile",
  "ingestRaw",
  "promoteReference",
  "ingestUserSuggestion",
  "createFileIngest",
  "commitFileIngest",
  "startUrlJob",
  "retryUrlJob",
  "reviewProposal",
  "promoteSessionExchange",
]);

export const endpointPermissions: { readonly [Name in EndpointName]: Permission } = {
  health: "public",
  requestCode: "public",
  verifyCode: "public",
  passkeyAuthenticationOptions: "public",
  verifyPasskey: "public",
  signInMethods: "public",
  redeemSignInLink: "public",
  resolveShare: "public",
  logout: "account",
  listWebSessions: "account",
  revokeWebSession: "account",
  revokeOtherWebSessions: "account",
  confirmPasskey: "account",
  confirmCode: "account",
  passkeyRegisterOptions: "account",
  registerPasskey: "account",
  listPasskeys: "account",
  deletePasskey: "account",
  createApiKey: "account",
  createSignInLink: "account",
  listAccess: "account",
  decideAccess: "account",
  getOAuthRequest: "account",
  listConnections: "account",
  revokeConnection: "account",
  decideOAuthRequest: "account",
  listApiKeys: "account",
  deleteApiKey: "read",
  getMe: "read",
  deleteMe: "account",
  inviteVaultMember: "account",
  updateVaultMember: "account",
  removeVaultMember: "account",
  transferVaultOwnership: "account",
  deleteVault: "account",
  createShare: "account",
  listShares: "account",
  deleteShare: "account",
  getUserCosts: "account",
  listReferences: "read",
  resolveReference: "read",
  createReference: "change",
  deleteReference: "change",
  updateReference: "change",
  listVaults: "read",
  getVault: "read",
  getVaultConfig: "read",
  listVaultMembers: "read",
  createVault: "change",
  renameVault: "change",
  updateVaultConfig: "change",
  draftVaultHint: "ask",
  listWikiArticles: "read",
  listRecentWikiArticles: "read",
  listSources: "read",
  querySources: "read",
  readSource: "read",
  deleteSource: "change",
  requestSourceDeletion: "change",
  listProposals: "read",
  getProposal: "read",
  createProposal: "change",
  reviewProposal: "change",
  ingestRaw: "change",
  promoteReference: "change",
  ingestUserSuggestion: "change",
  checkFileIngestDupes: "change",
  createFileIngest: "change",
  getFileIngest: "read",
  resumeFileIngest: "change",
  uploadFileIngestFile: "change",
  acknowledgeFileIngestUpload: "change",
  commitFileIngest: "change",
  startUrlJob: "change",
  retryUrlJob: "change",
  listJobs: "read",
  getJob: "read",
  streamJob: "read",
  requestCompile: "change",
  cancelCompile: "change",
  getAttention: "read",
  getVaultCosts: "read",
  resolveDocument: "read",
  readChunks: "read",
  searchVault: "read",
  readLinks: "read",
  listAccountConversations: "read",
  deleteConversation: "change",
  listSessions: "read",
  listSessionsByOrigin: "read",
  readSession: "read",
  exportSession: "read",
  promoteSessionExchange: "change",
  createReply: "ask",
  retryReply: "ask",
  stopReply: "ask",
  streamReply: "read",
};
