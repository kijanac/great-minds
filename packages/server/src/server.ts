import { createServer, type Server } from "node:http";
import { connect } from "node:net";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { errorDetails } from "@great-minds/domain";
import { Context, Data, Effect, FileSystem, Layer, ManagedRuntime, Option, Path } from "effect";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServer,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";
import { NetAddress } from "effect/net";

import { AppLayerLive, type AppLayerServices } from "./app-layer.ts";
import { LocalConnection } from "./accounts/auth.ts";
import { AppConfig, type AppConfigShape, healthBody } from "./platform/config.ts";
import { ApiLive } from "./http/api.ts";
import { handleHttpCause } from "./http/errors.ts";
import { jsonResponse } from "./http/handler.ts";
import { McpRoutesLive } from "./mcp.ts";
import { OAuth } from "./accounts/oauth.ts";
import { Oidc } from "./accounts/oidc.ts";
import { logInfo, logWarn } from "./platform/logging.ts";

type RuntimeServices = AppLayerServices | HttpServer.HttpServer;

type StartServerOptions = {
  readonly layer?: Layer.Layer<AppLayerServices, unknown, never>;
  readonly host?: string;
  readonly port?: number;
  readonly localSocket?: string;
};

class LocalSocketInUse extends Data.TaggedError("LocalSocketInUse")<{ readonly path: string }> {
  override readonly message = `${this.path} is in use by another server, or is not a socket`;
}

type StartedServer = {
  readonly server: Server;
  readonly runtime: ManagedRuntime.ManagedRuntime<RuntimeServices, unknown>;
  readonly url: string;
  readonly close: () => Promise<void>;
};

const webAppRoutes = (root: string) =>
  Layer.mergeAll(
    HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" }),
    HttpStaticServer.layer({
      root: `${root}/_app/immutable`,
      prefix: "/_app/immutable",
      cacheControl: "public, max-age=31536000, immutable",
    }),
  );

const appRoutes = (config: Pick<AppConfigShape, "webDir" | "release">) => {
  const healthResponse = jsonResponse(200, healthBody(config));
  return Layer.mergeAll(
    HttpRouter.add("GET", "/health", healthResponse),
    Option.match(config.webDir, {
      onNone: () => HttpRouter.add("GET", "/", healthResponse),
      onSome: webAppRoutes,
    }),
    ApiLive,
    McpRoutesLive,
    Layer.unwrap(Effect.map(OAuth, (oauth) => oauth.routes)),
    Layer.unwrap(Effect.map(Oidc, (oidc) => oidc.routes)),
  );
};

const ServerLive = (nodeServer: Server, options: StartServerOptions) => {
  const appLayer = options.layer ?? AppLayerLive;
  const nodeLayer = Layer.unwrap(
    Effect.map(AppConfig, (config) =>
      NodeHttpServer.layer(() => nodeServer, {
        host: options.host ?? config.serverHost,
        port: options.port ?? config.serverPort,
      }),
    ),
  );
  const serveLayer = Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const httpEffect = yield* HttpRouter.toHttpEffect(appRoutes(config));
      const cors = HttpMiddleware.cors({
        allowedOrigins: config.corsOrigins,
        allowedMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
        exposedHeaders: ["Content-Disposition"],
        credentials: true,
        maxAge: 86_400,
      });
      const app = cors(
        Effect.matchCauseEffect(httpEffect, {
          onFailure: handleHttpCause,
          onSuccess: Effect.succeed,
        }),
      );
      if (options.localSocket !== undefined) {
        const path = options.localSocket;
        yield* serveLocal(path, app).pipe(
          Effect.tap(() => logInfo("server.local_socket_listening", { path })),
          Effect.catch((error) =>
            logWarn("server.local_socket_unavailable", {
              path,
              error: errorDetails(error).message,
            }),
          ),
        );
      }
      return HttpServer.serve()(app);
    }),
  );

  return serveLayer.pipe(Layer.provideMerge(nodeLayer), Layer.provideMerge(appLayer));
};

const listening = (path: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => resume(Effect.succeed(false)));
  });

const serveLocal = <E, R>(
  path: string,
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    yield* fs.makeDirectory(paths.dirname(path), { recursive: true, mode: 0o700 });
    const existing = yield* Effect.option(fs.stat(path));
    if (Option.isSome(existing)) {
      if (existing.value.type !== "Socket" || (yield* listening(path)))
        return yield* new LocalSocketInUse({ path });
      yield* fs.remove(path);
    }
    const local = yield* NodeHttpServer.make(createServer, { path });
    yield* fs.chmod(path, 0o600);
    yield* local.serve(Effect.provideService(app, LocalConnection, true));
  });

const formatUrl = (address: NetAddress.SocketAddress) =>
  NetAddress.formatUrlUnsafe(
    address._tag !== "UnixPathAddress" && NetAddress.isUnspecified(address.address)
      ? NetAddress.inetAddressUnsafe(
          address._tag === "InetAddressV4" ? NetAddress.ipv4Loopback : NetAddress.ipv6Loopback,
          address.port,
        )
      : address,
  );

export const openServer = (options: StartServerOptions = {}) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(ServerLive(createServer(), options));
    return formatUrl(Context.get(services, HttpServer.HttpServer).address);
  });

export const startServer = async (options: StartServerOptions = {}): Promise<StartedServer> => {
  const nodeServer = createServer();
  const runtime = ManagedRuntime.make(ServerLive(nodeServer, options));
  const context = await Effect.runPromise(
    Effect.onError(runtime.contextEffect, () => runtime.disposeEffect),
  );
  return {
    server: nodeServer,
    runtime,
    url: formatUrl(Context.get(context, HttpServer.HttpServer).address),
    close: () => runtime.dispose(),
  };
};
