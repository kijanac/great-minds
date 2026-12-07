# Policy numbers

Every limit, deadline, retry count and threshold in the server, with what kind of number it is and the commit that first set it. Operator-tunable settings are environment keys in `packages/server/src/platform/config.ts` and are not repeated here.

"First set" is the commit that introduced the value. Unless a row says otherwise, no derivation was recorded with it: the number is a choice, and changing it is a judgement call. "Tuned threshold" values came out of the November 2026 grouping work and affect which sources end up in the same article; change them only with a comparison on real vault data.

## Shared between modules

`packages/server/src/platform/policy.ts` holds the numbers that more than one module must agree on.

| Name | Value | Kind | First set |
|---|---|---|---|
| `SMALL_FAN_OUT` | `4` | resource cap | 2026-07-12 `2dc80a05` |
| `RECONCILER_PAGE` | `100` | resource cap | 2026-07-12 `2dc80a05` |
| `LAST_USED_RESOLUTION_MS` | `60 * 1000` | write throttle | 2026-11-06 `252d364b` |
| `STAGED_UPLOAD_LIFETIME_MS` | `24 * 60 * 60 * 1000` | product limit | 2026-08-26 `ccf1b7d3` |
| `EMBEDDING_BATCH` | `50` | resource cap | 2026-11-03 `09a1fda6` |

`RECONCILE_EVERY` gives the three loop cadences: `dispatch` 5 seconds (hand accepted work to the workflow engine), `cleanup` 1 minute (deletions and proposal reviews), `retention` 1 hour (expired sign-in codes, sessions, OAuth records and staged uploads).

`STAGED_UPLOAD_LIFETIME_MS` is both when an upload batch expires and the age at which local staged files are pruned; they were two constants with the same value.

## Owned by one module

| Name | Value | File | Kind | First set |
|---|---|---|---|---|
| `SIGN_IN_LINK_MINUTES` | `2` | `accounts/auth.ts` | product limit | 2026-12-01 `25daed93` |
| `COMPUTER_NAME_LIMIT` | `100` | `accounts/oauth.ts` | transport bound | 2026-12-02 `c4b0c1d1` |
| `RETENTION_HOURS` | `1` | `accounts/oauth.ts` | retention | 2026-12-01 `9d1193c5` |
| `UNUSED_LIMIT` | `90 * DAY` | `accounts/oauth.ts` | product limit | 2026-12-02 `c4b0c1d1` |
| `CONFIRM_MAX_AGE_SECONDS` | `600` | `accounts/oidc.ts` | product limit | 2026-12-04 `a69b755a` |
| `PENDING_MS` | `10 * 60 * 1000` | `accounts/oidc.ts` | product limit | 2026-12-04 `a69b755a` |
| `CHALLENGE_EXPIRY_MINUTES` | `2` | `accounts/passkeys.ts` | product limit | 2026-07-23 `b7fa5fc2` |
| `FILE_STEM_LIMIT` | `60` | `conversations/publication/service.ts` | display limit | 2026-07-10 `1ed6c76f` |
| `SETTLED_BACKSTOP` | `30 seconds` | `conversations/replies.ts` | loop interval | 2026-11-25 `27ba375c` |
| `SETTLED_READ_COOLDOWN` | `100 millis` | `conversations/replies.ts` | loop interval | 2026-11-25 `27ba375c` |
| `STOP_POLL` | `100 millis` | `conversations/replies.ts` | loop interval | 2026-09-23 `89f524e6` |
| `MAX_CHUNK_SPAN` | `100` | `library/documents.ts` | transport bound | 2026-07-09 `676bcb7e` |
| `RELATED_ARTICLES` | `5` | `library/documents.ts` | display limit | 2026-08-21 `0a6d26ba` |
| `HIT_BODY_LIMIT` | `500` | `library/search.ts` | display limit | 2026-07-10 `4f1a1eae` |
| `COST_LOOKUP_BACKOFF` | `100 millis` | `platform/llm-costs.ts` | retry policy | 2026-09-01 `ba20898f` |
| `COST_LOOKUP_RETRIES` | `4` | `platform/llm-costs.ts` | retry policy | 2026-09-01 `ba20898f` |
| `ERROR_BODY_LIMIT` | `500` | `platform/llm.ts` | display limit | 2026-07-10 `4f1a1eae` |
| `PROVIDER_BACKOFF` | `500 millis` | `platform/llm.ts` | retry policy (OpenAI/Anthropic SDK default) | 2026-12-07 |
| `PROVIDER_BACKOFF_LIMIT` | `8 seconds` | `platform/llm.ts` | retry policy (SDK default) | 2026-12-07 |
| `PROVIDER_RETRIES` | `2` | `platform/llm.ts` | retry policy (SDK default) | 2026-12-07 |
| `PROVIDER_WAIT_LIMIT` | `60 seconds` | `platform/llm.ts` | longest Retry-After the client waits; longer waits move to the Update's durable wait (SDK default) | 2026-12-07 |
| `streamChunkTimeoutMs` | `30_000` | `platform/llm.ts` | deadline | 2026-07-10 `4f1a1eae` |
| `SEND_TIMEOUT` | `10 seconds` | `platform/mailer.ts` | deadline | 2026-07-09 `644b49f9` |
| `OPENING_LIMIT` | `240` | `platform/markdown.ts` | display limit | 2026-11-04 `129f6303` |
| `WEB_SEARCH_TIMEOUT_MS` | `20_000` | `platform/parallel.ts` | deadline | 2026-07-10 `4f1a1eae` |
| `READ_CONCURRENCY` | `16` | `platform/storage.ts` | resource cap | 2026-10-23 `a438f2f3` |
| `ADMIN_TIMEOUT` | `120 seconds` | `platform/storage/s3-object-store.ts` | deadline | 2026-07-10 `9c773e0a` |
| `READ_TIMEOUT` | `30 seconds` | `platform/storage/s3-object-store.ts` | deadline | 2026-07-09 `676bcb7e` |
| `UPLOAD_EXPIRES_SECONDS` | `3600` | `platform/storage/s3-object-store.ts` | product limit | 2026-07-10 `6b7e201c` |
| `WRITE_TIMEOUT` | `120 seconds` | `platform/storage/s3-object-store.ts` | deadline | 2026-07-10 `9c773e0a` |
| `MAX_URL_RESPONSE_BYTES` | `25 * 1024 * 1024` | `sources/url-fetch.ts` | transport bound | 2026-08-19 `18ec9225` |
| `URL_FETCH_TIMEOUT_MS` | `30_000` | `sources/url-fetch.ts` | deadline | 2026-07-10 `6b7e201c` |
| `ARTICLE_MIN_DOCUMENTS` | `5` | `update/compile-articles.ts` | product rule | 2026-11-03 `09a1fda6` |
| `MERGE_MAX_DISTANCE` | `0.35` | `update/compile-articles.ts` | tuned threshold | 2026-11-03 `09a1fda6` |
| `MERGE_NEAREST` | `3` | `update/compile-articles.ts` | prompt size | 2026-11-06 `134c994b` |
| `PLACE_CANDIDATES` | `3` | `update/compile-articles.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `PLACE_MAX_DISTANCE` | `0.4` | `update/compile-articles.ts` | tuned threshold | 2026-11-03 `09a1fda6` |
| `PLACE_NEAREST_THEMES` | `20` | `update/compile-articles.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `SAMPLE_IDEAS` | `2` | `update/compile-articles.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `SAMPLE_MEMBERS` | `5` | `update/compile-articles.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `PHASE_FAILURE_MESSAGE_LIMIT` | `500` | `update/compile-contract.ts` | display limit | 2026-10-22 `7fe1353b` |
| `EXTRACT_ATTEMPTS` | `2` | `update/compile-extract.ts` | retry policy | 2026-11-28 `ab3edbfa` |
| `NEAR_MATCH` | `0.8` | `update/compile-extract.ts` | tuned threshold | 2026-11-19 `5cb695e2` |
| `SATISFIED_PAGE` | `200` | `update/compile-intents.ts` | resource cap | 2026-07-12 `2dc80a05` |
| `CANDIDATES` | `5` | `update/compile-links.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `RRF_K` | `60` | `update/compile-links.ts` | algorithm constant | 2026-11-03 `09a1fda6` |
| `SEARCH_WRITE_BATCH` | `200` | `update/compile-phases.ts` | resource cap | 2026-11-03 `26336a4d` |
| `CANDIDATES` | `3` | `update/compile-successors.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `PIVOTS_IN_FLIGHT` | `120` | `update/compile-themes-pipeline.ts` | resource cap | 2026-11-03 `09a1fda6` |
| `BLOCK_CLAIMS` | `2` | `update/compile-themes.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `BLOCK_IDEAS` | `6` | `update/compile-themes.ts` | prompt size | 2026-11-03 `09a1fda6` |
| `PAIRING_BATCH` | `500` | `update/compile-themes.ts` | resource cap | 2026-11-03 `09a1fda6` |
| `SAME_TOPIC_SIMILARITY` | `0.75` | `update/compile-themes.ts` | tuned threshold | 2026-11-03 `09a1fda6` |
| `SET_ASIDE_AFTER` | `3` | `update/failure-ledger.ts` | retry policy | 2026-11-08 `2d0b0850` |
| `ACTIVE_RUN_PAGE` | `500` | `update/run-settlement.ts` | resource cap | 2026-11-08 `c5652e29` |
| `SETTLEMENT_INTERVAL` | `30 seconds` | `update/run-settlement.ts` | loop interval | 2026-11-08 `c5652e29` |

## Decided by the owner

- Web sessions (`sessionPolicy` in `accounts/web-sessions.ts`): 30 days absolute, 14 days idle (2026-12-02).
- OAuth sign-ins lapse after 90 days unused (`UNUSED_LIMIT` in `accounts/oauth.ts`, 2026-12-02). The other token lifetimes are in the `ttl` block of the same file.
- Sign-in codes (`signInCodePolicy` in `accounts/auth.ts`): 5 wrong guesses per code, one send per minute, 10 sends per email per day, 30 per client address per hour.
