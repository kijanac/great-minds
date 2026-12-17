import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as SchemaIssue from "effect/SchemaIssue";

export type S3Config = {
  readonly kind: "s3";
  readonly endpoint: string;
  readonly region: string;
  readonly accessKeyId: Redacted.Redacted<string>;
  readonly secretAccessKey: Redacted.Redacted<string>;
  readonly bucket: string;
};

export type StorageConfig = { readonly kind: "local" } | S3Config;

export type ProviderKind = "openrouter" | "openai";

export type Provider = {
  readonly name: string;
  readonly kind: ProviderKind;
  readonly url: string;
  readonly apiKey: Option.Option<Redacted.Redacted<string>>;
};

export type ModelPrice = { readonly inputPerMillion: number; readonly outputPerMillion: number };

export type RequestProfile = "default" | "compile";
export type OpenRouterPin = { readonly provider: string; readonly quantization?: string };

export type SignInMethod = "passkey" | "email" | "oidc";

export type OidcProvider = {
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly recheck: Option.Option<{ readonly url: URL; readonly seconds: number }>;
};

export type AppConfigShape = {
  readonly databaseUrl: Redacted.Redacted<string>;
  readonly jwtSecret: Redacted.Redacted<string>;
  readonly authCodeExpiryMinutes: number;
  readonly signInMethods: ReadonlySet<SignInMethod>;
  readonly oidc: Option.Option<OidcProvider>;
  readonly webauthnRpId: string;
  readonly webauthnOrigins: readonly string[];
  readonly webauthnRpName: string;
  readonly resendApiKey: Option.Option<Redacted.Redacted<string>>;
  readonly resendFromEmail: Option.Option<string>;
  readonly dataDir: string;
  readonly storage: StorageConfig;
  readonly openRouterApiKey: Option.Option<Redacted.Redacted<string>>;
  readonly openRouterApiUrl: string;
  readonly providers: ReadonlyMap<string, Provider>;
  readonly modelPrices: ReadonlyMap<string, ModelPrice>;
  readonly openRouterProviders: ReadonlyMap<string, OpenRouterPin>;
  readonly openRouterCompileProviders: ReadonlyMap<string, OpenRouterPin>;
  readonly parallelApiKey: Option.Option<Redacted.Redacted<string>>;
  readonly parallelSearchUrl: string;
  readonly queryModel: string;
  readonly queryFallbackModels: readonly string[];
  readonly queryContextTokens?: number;
  readonly extractModel: string;
  readonly mapModel: string;
  readonly reduceModel: string;
  readonly renderModel: string;
  readonly queryTemperature: Option.Option<number>;
  readonly extractTemperature: Option.Option<number>;
  readonly mapTemperature: Option.Option<number>;
  readonly reduceTemperature: Option.Option<number>;
  readonly renderTemperature: Option.Option<number>;
  readonly renderReasoningEffort: Option.Option<ReasoningEffort>;
  readonly queryReasoningEffort: Option.Option<ReasoningEffort>;
  readonly extractReasoningEffort: Option.Option<ReasoningEffort>;
  readonly mapReasoningEffort: Option.Option<ReasoningEffort>;
  readonly reduceReasoningEffort: Option.Option<ReasoningEffort>;
  readonly compileEnrichConcurrency: number;
  readonly compileWriteConcurrency: number;
  readonly compileEmbedConcurrency: number;
  readonly compileDeriveRelatedLimit: number;
  readonly pipelineConcurrency: number;
  readonly embeddingModel: string;
  readonly embeddingProviders: readonly string[];
  readonly embeddingRequestChars: number;
  readonly embeddingTimeoutSeconds: number;
  readonly corsOrigins: readonly string[];
  readonly publicWebUrl: URL;
  readonly webDir: Option.Option<string>;
  readonly release: Option.Option<string>;
  readonly typstBinary: string;
  readonly clientIpHeader: Option.Option<string>;
  readonly allowPrivateUrlFetch: boolean;
  readonly serverHost: string;
  readonly serverPort: number;
};

export const DEFAULT_RENDER_MODEL = "z-ai/glm-5.3";

/** What the health checks answer: alive, and which release when the build names one. */
export const healthBody = (config: Pick<AppConfigShape, "release">) =>
  Option.match(config.release, {
    onNone: () => ({ status: "ok" as const }),
    onSome: (release) => ({ status: "ok" as const, release }),
  });

export type ReasoningEffort = "none" | "low" | "high" | "max";

export const optionalRedactedValue = (value: Option.Option<Redacted.Redacted<string>>) =>
  Option.match(value, {
    onNone: () => undefined,
    onSome: Redacted.value,
  });

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "@great-minds/server/AppConfig",
) {}

const nonEmptyString = (name: string) => Config.schema(Schema.NonEmptyString, name);
const positiveInt = (name: string) =>
  Config.schema(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))), name);
const commaList = (name: string, fallback: string) =>
  nonEmptyString(name).pipe(
    Config.withDefault(fallback),
    Config.map((raw) =>
      raw
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
const samplingTemperature = (name: string, fallback: Option.Option<number>) =>
  Config.option(
    Config.schema(
      Schema.Union([
        Schema.Literal("none"),
        Schema.Number.pipe(
          Schema.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(2)),
        ),
      ]),
      name,
    ),
  ).pipe(
    Config.map(
      Option.match({
        onNone: () => fallback,
        onSome: (value) => (value === "none" ? Option.none() : Option.some(value)),
      }),
    ),
  );

const reasoningEffort = (name: string) =>
  Config.option(Config.Literals(["none", "low", "high", "max"] as const, name));

const validateRedacted = (value: Redacted.Redacted<string>) =>
  Schema.decodeUnknownEffect(Schema.NonEmptyString)(Redacted.value(value)).pipe(
    Effect.as(value),
    Effect.mapError((error) => new Config.ConfigError(error)),
  );

const redactedNonEmpty = (name: string) =>
  Config.Redacted(name).pipe(Config.mapEffect(validateRedacted));

const providerName = Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z][a-z0-9_]*$/)));

const namedProvider = (name: string) =>
  Config.all({
    url: nonEmptyString(`PROVIDER_${name.toUpperCase()}_URL`),
    apiKey: Config.option(redactedNonEmpty(`PROVIDER_${name.toUpperCase()}_KEY`)),
    kind: Config.Literals(
      ["openai", "openrouter"] as const,
      `PROVIDER_${name.toUpperCase()}_KIND`,
    ).pipe(Config.withDefault<ProviderKind>("openai")),
  }).pipe(Config.map((settings): Provider => ({ name, ...settings })));

const configError = (message: string) =>
  new Config.ConfigError(new Schema.SchemaError(new SchemaIssue.InvalidValue({ message })));

const providerNames = commaList("PROVIDERS", "").pipe(
  Config.mapEffect((names) =>
    Effect.forEach(names, (name) =>
      Schema.decodeUnknownEffect(providerName)(name).pipe(
        Effect.mapError((error) => new Config.ConfigError(error)),
      ),
    ),
  ),
);

const SIGN_IN_METHODS = ["passkey", "email", "oidc"] as const;

const signInMethods = commaList("SIGN_IN_METHODS", "passkey,email").pipe(
  Config.mapEffect((names) =>
    Effect.forEach(names, (name) =>
      Schema.decodeUnknownEffect(Schema.Literals(SIGN_IN_METHODS))(name).pipe(
        Effect.mapError((error) => new Config.ConfigError(error)),
      ),
    ),
  ),
  Config.mapEffect((methods) =>
    methods.length === 0
      ? Effect.fail(configError("SIGN_IN_METHODS must name at least one method"))
      : Effect.succeed(new Set<SignInMethod>(methods)),
  ),
);

const PRICE_ENTRY = /^(.+)=(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/;

const modelPrices = commaList("MODEL_PRICES", "").pipe(
  Config.mapEffect((entries) =>
    Effect.forEach(entries, (entry) => {
      const [, name, input, output] = PRICE_ENTRY.exec(entry) ?? [];
      return name === undefined
        ? Effect.fail(
            configError(
              `MODEL_PRICES entry "${entry}" must look like provider:model=input/output (USD per million tokens)`,
            ),
          )
        : Effect.succeed([
            name.trim(),
            { inputPerMillion: Number(input), outputPerMillion: Number(output) },
          ] as const);
    }),
  ),
  Config.map((entries) => new Map(entries)),
);

const ROUTE_ENTRY = /^([^=]+)=([a-z0-9][a-z0-9-]*)(?:@([a-z0-9]+))?$/;

const openRouterProviders = (name: string) =>
  commaList(name, "").pipe(
    Config.mapEffect((entries) =>
      Effect.forEach(entries, (entry) => {
        const [, model, provider, quantization] = ROUTE_ENTRY.exec(entry) ?? [];
        return model === undefined || provider === undefined
          ? Effect.fail(
              configError(
                `${name} entry "${entry}" must look like model=provider-slug or model=provider-slug@quantization (e.g. z-ai/glm-5.3=baseten@fp8)`,
              ),
            )
          : Effect.succeed([
              model.trim(),
              quantization === undefined ? { provider } : { provider, quantization },
            ] as const);
      }),
    ),
    Config.map((entries) => new Map<string, OpenRouterPin>(entries)),
  );

const storageConfig = Config.all({
  backend: Config.Literals(["local", "s3"] as const, "STORAGE_BACKEND").pipe(
    Config.withDefault("local" as const),
  ),
  s3: Config.option(
    Config.all({
      endpoint: nonEmptyString("S3_ENDPOINT"),
      region: nonEmptyString("S3_REGION"),
      accessKeyId: redactedNonEmpty("S3_ACCESS_KEY_ID"),
      secretAccessKey: redactedNonEmpty("S3_SECRET_ACCESS_KEY"),
      bucket: nonEmptyString("S3_BUCKET"),
    }),
  ),
}).pipe(
  Config.mapEffect(({ backend, s3 }): Effect.Effect<StorageConfig, Config.ConfigError> => {
    if (backend === "local") return Effect.succeed({ kind: "local" });
    return Option.match(s3, {
      onNone: () =>
        Effect.fail(
          configError(
            "STORAGE_BACKEND=s3 requires S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_BUCKET",
          ),
        ),
      onSome: (settings) => Effect.succeed({ kind: "s3", ...settings }),
    });
  }),
);

const appConfig = Config.all({
  databaseUrl: redactedNonEmpty("DATABASE_URL"),
  jwtSecret: redactedNonEmpty("JWT_SECRET"),
  authCodeExpiryMinutes: positiveInt("AUTH_CODE_EXPIRY_MINUTES").pipe(Config.withDefault(10)),
  signInMethods: signInMethods,
  oidc: Config.option(
    Config.all({
      issuer: Config.URL("OIDC_ISSUER"),
      clientId: nonEmptyString("OIDC_CLIENT_ID"),
      clientSecret: redactedNonEmpty("OIDC_CLIENT_SECRET"),
      name: nonEmptyString("OIDC_NAME"),
      scopes: commaList("OIDC_SCOPES", ""),
      recheck: Config.option(
        Config.all({
          url: Config.URL("OIDC_RECHECK_URL"),
          seconds: positiveInt("OIDC_RECHECK_SECONDS").pipe(Config.withDefault(900)),
        }),
      ),
    }),
  ),
  webauthnRpId: nonEmptyString("WEBAUTHN_RP_ID").pipe(Config.withDefault("localhost")),
  webauthnOrigins: commaList("WEBAUTHN_ORIGINS", "http://localhost:5173"),
  webauthnRpName: nonEmptyString("WEBAUTHN_RP_NAME").pipe(Config.withDefault("Great Minds")),
  resendApiKey: Config.option(redactedNonEmpty("RESEND_API_KEY")),
  resendFromEmail: Config.option(nonEmptyString("RESEND_FROM_EMAIL")),
  dataDir: nonEmptyString("DATA_DIR").pipe(Config.withDefault("/data")),
  storage: storageConfig,
  openRouterApiKey: Config.option(redactedNonEmpty("OPENROUTER_API_KEY")),
  openRouterApiUrl: nonEmptyString("OPENROUTER_API_URL").pipe(
    Config.withDefault("https://openrouter.ai/api/v1"),
  ),
  modelPrices,
  openRouterProviders: openRouterProviders("OPENROUTER_PROVIDERS"),
  openRouterCompileProviders: openRouterProviders("OPENROUTER_COMPILE_PROVIDERS"),
  parallelApiKey: Config.option(redactedNonEmpty("PARALLEL_API_KEY")),
  parallelSearchUrl: nonEmptyString("PARALLEL_SEARCH_URL").pipe(
    Config.withDefault("https://api.parallel.ai/v1/search"),
  ),
  queryModel: nonEmptyString("QUERY_MODEL").pipe(Config.withDefault("z-ai/glm-5.2")),
  queryFallbackModels: commaList("QUERY_FALLBACK_MODELS", "deepseek/deepseek-v3.2"),
  queryContextTokens: Config.option(positiveInt("QUERY_CONTEXT_TOKENS")).pipe(
    Config.map(Option.getOrUndefined),
  ),
  extractModel: nonEmptyString("EXTRACT_MODEL").pipe(Config.withDefault("deepseek/deepseek-v3.2")),
  mapModel: nonEmptyString("MAP_MODEL").pipe(Config.withDefault("deepseek/deepseek-v3.2")),
  reduceModel: nonEmptyString("REDUCE_MODEL").pipe(
    Config.withDefault("anthropic/claude-sonnet-5.5"),
  ),
  renderModel: nonEmptyString("RENDER_MODEL").pipe(Config.withDefault(DEFAULT_RENDER_MODEL)),
  queryTemperature: samplingTemperature("QUERY_TEMPERATURE", Option.some(0.3)),
  extractTemperature: samplingTemperature("EXTRACT_TEMPERATURE", Option.some(0.2)),
  mapTemperature: samplingTemperature("MAP_TEMPERATURE", Option.some(0)),
  reduceTemperature: samplingTemperature("REDUCE_TEMPERATURE", Option.none()),
  renderTemperature: samplingTemperature("RENDER_TEMPERATURE", Option.some(0.3)),
  queryReasoningEffort: reasoningEffort("QUERY_REASONING_EFFORT"),
  extractReasoningEffort: reasoningEffort("EXTRACT_REASONING_EFFORT"),
  mapReasoningEffort: reasoningEffort("MAP_REASONING_EFFORT"),
  reduceReasoningEffort: reasoningEffort("REDUCE_REASONING_EFFORT"),
  renderReasoningEffort: Config.Literals(
    ["none", "low", "high", "max"] as const,
    "RENDER_REASONING_EFFORT",
  ).pipe(Config.withDefault<ReasoningEffort>("high"), Config.map(Option.some)),
  compileEnrichConcurrency: positiveInt("COMPILE_ENRICH_CONCURRENCY").pipe(Config.withDefault(20)),
  compileWriteConcurrency: positiveInt("COMPILE_WRITE_CONCURRENCY").pipe(Config.withDefault(3)),
  compileEmbedConcurrency: positiveInt("COMPILE_EMBED_CONCURRENCY").pipe(Config.withDefault(1)),
  compileDeriveRelatedLimit: positiveInt("COMPILE_DERIVE_RELATED_LIMIT").pipe(
    Config.withDefault(20),
  ),
  pipelineConcurrency: positiveInt("PIPELINE_CONCURRENCY").pipe(Config.withDefault(1)),
  embeddingModel: nonEmptyString("EMBEDDING_MODEL").pipe(
    Config.withDefault("qwen/qwen3-embedding-8b"),
  ),
  embeddingProviders: commaList("EMBEDDING_PROVIDERS", "deepinfra,nebius"),
  embeddingRequestChars: positiveInt("EMBEDDING_REQUEST_CHARS").pipe(Config.withDefault(40_000)),
  embeddingTimeoutSeconds: positiveInt("EMBEDDING_TIMEOUT_SECONDS").pipe(Config.withDefault(300)),
  corsOrigins: commaList("CORS_ORIGINS", "http://localhost:5173"),
  publicWebUrl: Config.URL("PUBLIC_WEB_URL").pipe(
    Config.withDefault(new URL("http://localhost:5173")),
  ),
  webDir: Config.option(nonEmptyString("WEB_DIR")),
  // The commit this build was made from, set by the release image; absent when run from source.
  release: Config.schema(Schema.String, "GM_RELEASE").pipe(
    Config.withDefault(""),
    Config.map((id) => (id.trim() === "" ? Option.none<string>() : Option.some(id.trim()))),
  ),
  typstBinary: nonEmptyString("TYPST_BINARY").pipe(Config.withDefault("typst")),
  clientIpHeader: Config.option(
    nonEmptyString("CLIENT_IP_HEADER").pipe(Config.map((name) => name.trim().toLowerCase())),
  ),
  allowPrivateUrlFetch: Config.Boolean("ALLOW_PRIVATE_URL_FETCH").pipe(Config.withDefault(false)),
  serverHost: nonEmptyString("HOST").pipe(Config.withDefault("0.0.0.0")),
  serverPort: Config.Port("PORT").pipe(Config.withDefault(8787)),
}).pipe(
  Config.mapEffect((config) => {
    if (config.webauthnOrigins.length === 0) {
      return Effect.fail(configError("WEBAUTHN_ORIGINS must contain at least one origin"));
    }
    if (config.publicWebUrl.protocol !== "http:" && config.publicWebUrl.protocol !== "https:") {
      return Effect.fail(configError("PUBLIC_WEB_URL must use HTTP or HTTPS"));
    }
    if (config.signInMethods.has("oidc") && Option.isNone(config.oidc)) {
      return Effect.fail(
        configError(
          "SIGN_IN_METHODS=oidc requires OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_NAME",
        ),
      );
    }
    return Effect.succeed(config);
  }),
);

const MODEL_PROVIDER = /^([a-z][a-z0-9_]*):(.+)$/;

export type ResolvedModel = {
  readonly provider: Provider;
  readonly model: string;
  readonly price: ModelPrice | undefined;
  // The one OpenRouter provider allowed to serve this model; undefined lets OpenRouter route.
  readonly only: OpenRouterPin | undefined;
};

const namedProviderOf = (spec: string) => {
  const [, provider, model] = MODEL_PROVIDER.exec(spec) ?? [];
  return provider === undefined || model === undefined ? undefined : { provider, model };
};

export const resolveModel = (
  config: AppConfigShape,
  spec: string,
  profile: RequestProfile = "default",
): ResolvedModel => {
  const named = namedProviderOf(spec);
  const provider = named === undefined ? undefined : config.providers.get(named.provider);
  if (named !== undefined && provider !== undefined)
    return { provider, model: named.model, price: config.modelPrices.get(spec), only: undefined };
  const override = profile === "compile" ? config.openRouterCompileProviders.get(spec) : undefined;
  return {
    provider: {
      name: "openrouter",
      kind: "openrouter",
      url: config.openRouterApiUrl,
      apiKey: config.openRouterApiKey,
    },
    model: spec,
    price: config.modelPrices.get(spec),
    only: override ?? config.openRouterProviders.get(spec),
  };
};

export const missingModelKey = (config: AppConfigShape, spec: string) => {
  const { provider } = resolveModel(config, spec);
  if (provider.kind !== "openrouter" || Option.isSome(provider.apiKey)) return undefined;
  return provider.name === "openrouter"
    ? "OPENROUTER_API_KEY"
    : `PROVIDER_${provider.name.toUpperCase()}_KEY`;
};

export const notConfiguredDetail = (key: string) => `LLM service not configured (${key} missing)`;

const configuredModels = (config: AppConfigShape) => [
  config.queryModel,
  ...config.queryFallbackModels,
  config.extractModel,
  config.mapModel,
  config.reduceModel,
  config.renderModel,
  config.embeddingModel,
];

const checkModels = (config: AppConfigShape) =>
  Effect.forEach(configuredModels(config), (spec) => {
    const named = namedProviderOf(spec);
    if (named === undefined) return Effect.void;
    if (!config.providers.has(named.provider))
      return Effect.fail(
        configError(
          `model "${spec}" names provider "${named.provider}", which PROVIDERS does not list`,
        ),
      );
    if (!config.modelPrices.has(spec))
      return Effect.fail(
        configError(
          `MODEL_PRICES needs an entry for ${spec} (USD per million input/output tokens, e.g. ${spec}=0.6/2.5; 0/0 for a free local model)`,
        ),
      );
    return Effect.void;
  });

export const AppConfigLive = Layer.effect(
  AppConfig,
  Effect.gen(function* () {
    const base = yield* appConfig;
    const named = yield* Config.all((yield* providerNames).map(namedProvider));
    const config: AppConfigShape = {
      ...base,
      providers: new Map(named.map((provider) => [provider.name, provider])),
    };
    yield* checkModels(config);
    return config;
  }),
);
