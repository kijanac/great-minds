# syntax=docker/dockerfile:1

FROM ghcr.io/typst/typst:0.15.1@sha256:032e292249bcd378480cc7c142cfa324b63ef8aadeb88d7e7230320c4c9c422f AS typst

FROM node:26-slim AS usearch

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends g++ curl unzip ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY packages/database/scripts/build-usearch-sqlite.sh /build-usearch-sqlite.sh
RUN sh /build-usearch-sqlite.sh /usr/local/lib/usearch_sqlite.so

FROM node:26-slim AS workspace

ENV CI=true
WORKDIR /workspace

RUN npm install --global pnpm@11.7.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/cli/package.json packages/cli/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/server/package.json packages/server/package.json
COPY web/package.json web/package.json

# The workspace's allowBuilds/minimumReleaseAge policy is loaded from
# pnpm-workspace.yaml. Runtime dependencies do not need install scripts.
RUN pnpm install --filter @great-minds/server... --prod --frozen-lockfile --ignore-scripts

COPY packages/database/ packages/database/
COPY packages/domain/ packages/domain/
COPY packages/server/ packages/server/
RUN node --experimental-strip-types packages/server/scripts/install-publication-fonts.ts

FROM node:26-slim AS web

ENV CI=true
WORKDIR /workspace

RUN npm install --global pnpm@11.7.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/cli/package.json packages/cli/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/server/package.json packages/server/package.json
COPY web/package.json web/package.json

RUN pnpm install --filter web... --frozen-lockfile

COPY packages/client/ packages/client/
COPY packages/domain/ packages/domain/
COPY web/ web/
RUN pnpm --filter web run build

FROM workspace AS deploy

RUN rm -rf packages/cli packages/client packages/server/test packages/server/scripts web
RUN rm -rf packages/server/node_modules/@types
RUN rm -f package.json pnpm-lock.yaml pnpm-workspace.yaml packages/*/tsconfig.json

FROM node:26-slim AS runtime

# Install Debian security fixes the base image may not have picked up yet.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade --yes \
    && rm -rf /var/lib/apt/lists/*

# The server runs with node alone; drop the package managers bundled in the base image so
# their dependencies (and vulnerabilities) don't ship.
RUN rm -rf /usr/local/lib/node_modules/npm \
    /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm /usr/local/bin/pnpx

RUN groupadd --gid 10001 app
RUN useradd --gid 10001 --uid 10001 --create-home app
RUN mkdir -p /data
RUN chown app:app /data

# The commit this image was built from, reported by the health checks. CI passes it when it
# builds a release; a local build leaves it empty and the health checks omit it.
ARG GM_RELEASE=""

ENV NODE_ENV=production \
    GM_RELEASE=$GM_RELEASE \
    HOST=0.0.0.0 \
    PORT=8787 \
    USEARCH_SQLITE_EXT=/usr/local/lib/usearch_sqlite.so \
    WEB_DIR=/app/web

WORKDIR /app
COPY --from=typst /bin/typst /usr/local/bin/typst
COPY --from=usearch /usr/local/lib/usearch_sqlite.so /usr/local/lib/usearch_sqlite.so
COPY --from=deploy --chown=app:app /workspace/ ./
COPY --from=web /workspace/web/dist /app/web

USER app

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'8787')+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "--experimental-strip-types", "packages/server/src/main.ts", "serve"]
