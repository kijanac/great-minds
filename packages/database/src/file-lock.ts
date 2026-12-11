/// <reference path="./fs-native-extensions.d.ts" />
import * as fs from "node:fs";

import { Effect, type Scope } from "effect";

export const holdFileLock = (path: string): Effect.Effect<boolean, unknown, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const { tryLock } = await import("fs-native-extensions");
        const handle = await fs.promises.open(
          path,
          fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
          0o600,
        );
        const regular = await handle.stat().then(
          (details) => details.isFile(),
          () => false,
        );
        if (regular && tryLock(handle.fd)) return handle;
        await handle.close();
        if (!regular) throw new Error(`Invalid lock file ${path}`);
        return undefined;
      },
      catch: (error) => error,
    }),
    (handle) => (handle === undefined ? Effect.void : Effect.promise(() => handle.close())),
  ).pipe(Effect.map((handle) => handle !== undefined));
