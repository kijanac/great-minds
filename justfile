# Harness-standard justfile.
#
# Naming conventions:
#   Frontend: pnpm --prefix web (tsc, oxlint, oxfmt)
#   TypeScript packages: pnpm (tsc, oxlint)

set dotenv-load := false

# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------

# List available recipes
default:
    @just --list

# ---------------------------------------------------------------------------
# Quality — individual checks (all read-only)
# ---------------------------------------------------------------------------

# Lint frontend with oxlint
lint-web:
    pnpm --prefix web exec oxlint -c ../.oxlintrc.json src

# Lint TypeScript packages with oxlint
lint-packages:
    pnpm exec oxlint packages/domain/src packages/database/src packages/client/src packages/client/test packages/cli/src packages/cli/test packages/server/src packages/server/scripts packages/server/test

# Check TypeScript package formatting (read-only)
format-packages:
    pnpm exec oxfmt --check packages/domain/src packages/database/src packages/client/src packages/client/test packages/cli/src packages/cli/test packages/server/src packages/server/scripts packages/server/test packages/server/vitest.config.ts

# Test the custom oxlint boundary rules
test-lint-plugin:
    node --experimental-strip-types --test lint/boundary-plugin.test.ts

# Check frontend formatting (read-only)
format-web:
    pnpm --prefix web exec oxfmt --check src

# Type-check frontend with svelte-check (after svelte-kit sync)
types-web:
    pnpm --prefix web run check

# Type-check TypeScript packages with tsc
types-packages:
    pnpm run typecheck

# Run focused browser-library tests without external services
test-web:
    pnpm --prefix web exec vitest run --config vite.config.ts

# Build the frontend
build-web:
    pnpm --prefix web run build

# Run client and CLI package tests (no external services)
test-clients:
    cd packages/client && pnpm exec vitest run
    cd packages/cli && pnpm exec vitest run

# Build usearch's SQLite extension into .local/ if it is not there yet
usearch-extension:
    test -f .local/usearch_sqlite.so || packages/database/scripts/build-usearch-sqlite.sh .local/usearch_sqlite.so

# Run TypeScript package integration tests against scratch SQLite vault files
test-packages: usearch-extension
    USEARCH_SQLITE_EXT="$PWD/.local/usearch_sqlite.so" pnpm test:history-settlement --all

# ---------------------------------------------------------------------------
# Compound checks
# ---------------------------------------------------------------------------

# Run fast CI checks
ci: lint-web format-web types-web test-web build-web lint-packages format-packages test-lint-plugin types-packages test-clients

# Run full CI checks, including hermetic TypeScript package integration
ci-full: ci test-packages

alias fast := ci
alias check := ci-full

# Pre-push review: full CI gate
review: ci-full
    @echo ""
    @echo "Review: PASSED"

# ---------------------------------------------------------------------------
# Fix — mutates files
# ---------------------------------------------------------------------------

# Auto-format frontend
format-web-fix:
    pnpm --prefix web exec oxfmt --write src

# Auto-format TypeScript packages
format-packages-fix:
    pnpm exec oxfmt --write packages/domain/src packages/database/src packages/client/src packages/client/test packages/cli/src packages/cli/test packages/server/src packages/server/scripts packages/server/test packages/server/vitest.config.ts

# Fix everything auto-fixable
fix: format-web-fix format-packages-fix

# Fix, verify types, show what changed
fix-check: fix types-web types-packages
    git diff --stat

# ---------------------------------------------------------------------------
# Run (adapt to your project's entrypoints)
# ---------------------------------------------------------------------------

# Run API server locally
run *args='':
    PORT="${PORT:-8000}" node --experimental-strip-types packages/server/src/main.ts serve {{ args }}

# Run frontend dev server
dev:
    pnpm --prefix web run dev
