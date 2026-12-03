const pool = process.env.VITEST_POOL_ID;
const directory = process.env.GREAT_MINDS_TEST_VAULT_DIR;

if (directory !== undefined && pool !== undefined) {
  const url = `sqlite:${directory}/worker-${pool}/account.sqlite`;
  process.env.DATABASE_URL = url;
  process.env.REPLY_HISTORY_TEST_DATABASE_URL = url;
}
