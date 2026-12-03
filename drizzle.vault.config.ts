import { fileURLToPath } from "node:url";

import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: fileURLToPath(new URL("./packages/database/src/vault-schema.ts", import.meta.url)),
  out: fileURLToPath(new URL("./packages/database/drizzle/vault", import.meta.url)),
  dialect: "sqlite",
  verbose: true,
});
