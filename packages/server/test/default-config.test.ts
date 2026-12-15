import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

import { ConfigProvider, Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { themeAttachFormat } from "../src/update/compile-articles.ts";
import {
  articleMentionsFormat,
  linkCheckFormat,
  linkPickFormat,
} from "../src/update/compile-links.ts";
import { successorPickFormat } from "../src/update/compile-successors.ts";
import { documentTopicsFormat, topicRelationFormat } from "../src/update/compile-themes.ts";
import { articleFormat } from "../src/update/compile-write.ts";
import { AppConfig, AppConfigLive, resolveModel } from "../src/platform/config.ts";
import { draftHintSystem, retrievalCore, webSearchGuidance } from "../src/conversations/query.ts";
import { webFactExtractionPrompt } from "../src/conversations/research/tools/web-search.ts";
import { defaultVaultConfigText } from "../src/vaults/vaults.ts";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const loadConfig = (env: Record<string, string>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* AppConfig;
    }).pipe(
      Effect.provide(AppConfigLive),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              DATABASE_URL: "postgresql://great-minds.test/great_minds",
              JWT_SECRET: "default-config-test-secret",
              ...env,
            },
          }),
        ),
      ),
    ),
  );

describe("server config defaults", () => {
  it("uses local WebAuthn defaults", async () => {
    const config = await loadConfig({});

    expect(config.webauthnRpId).toBe("localhost");
    expect(config.webauthnOrigins).toEqual(["http://localhost:5173"]);
    expect(config.webauthnRpName).toBe("Great Minds");
  });

  it("sends compile temperatures only to stages whose default models accept them", async () => {
    const defaults = await loadConfig({});
    expect(defaults.extractTemperature).toEqual(Option.some(0.2));
    expect(defaults.renderTemperature).toEqual(Option.some(0.3));

    const overridden = await loadConfig({ EXTRACT_TEMPERATURE: "none", RENDER_TEMPERATURE: "0.4" });
    expect(overridden.extractTemperature).toEqual(Option.none());
    expect(overridden.renderTemperature).toEqual(Option.some(0.4));
  });

  it("embeds one search batch at a time unless configured otherwise", async () => {
    expect((await loadConfig({})).compileEmbedConcurrency).toBe(1);
    expect((await loadConfig({ COMPILE_EMBED_CONCURRENCY: "2" })).compileEmbedConcurrency).toBe(2);
  });

  it("sends no reasoning effort unless a role sets one", async () => {
    const defaults = await loadConfig({});
    expect([
      defaults.queryReasoningEffort,
      defaults.extractReasoningEffort,
      defaults.mapReasoningEffort,
      defaults.reduceReasoningEffort,
    ]).toEqual([Option.none(), Option.none(), Option.none(), Option.none()]);
    const set = await loadConfig({ QUERY_REASONING_EFFORT: "low", MAP_REASONING_EFFORT: "high" });
    expect([set.queryReasoningEffort, set.mapReasoningEffort]).toEqual([
      Option.some("low"),
      Option.some("high"),
    ]);
  });

  it("gives every model role a temperature that can be turned off", async () => {
    const defaults = await loadConfig({});
    expect([
      defaults.queryTemperature,
      defaults.extractTemperature,
      defaults.mapTemperature,
      defaults.reduceTemperature,
      defaults.renderTemperature,
    ]).toEqual([
      Option.some(0.3),
      Option.some(0.2),
      Option.some(0),
      Option.none(),
      Option.some(0.3),
    ]);
    const off = await loadConfig({
      QUERY_TEMPERATURE: "none",
      EXTRACT_TEMPERATURE: "none",
      MAP_TEMPERATURE: "none",
      RENDER_TEMPERATURE: "none",
    });
    expect([
      off.queryTemperature,
      off.extractTemperature,
      off.mapTemperature,
      off.renderTemperature,
    ]).toEqual([Option.none(), Option.none(), Option.none(), Option.none()]);
  });

  it("refuses a model whose provider is not listed or whose price is missing", async () => {
    const moonshot = {
      PROVIDERS: "moonshot",
      PROVIDER_MOONSHOT_URL: "https://api.moonshot.test/v1",
      RENDER_MODEL: "moonshot:kimi-k3",
    };
    await expect(loadConfig({ RENDER_MODEL: "moonshot:kimi-k3" })).rejects.toThrow(
      "which PROVIDERS does not list",
    );
    await expect(loadConfig(moonshot)).rejects.toThrow("MODEL_PRICES needs an entry");
    const config = await loadConfig({ ...moonshot, MODEL_PRICES: "moonshot:kimi-k3=0.6/2.5" });
    expect(config.providers.get("moonshot")).toMatchObject({ kind: "openai" });
    expect(config.modelPrices.get("moonshot:kimi-k3")).toEqual({
      inputPerMillion: 0.6,
      outputPerMillion: 2.5,
    });
  });

  it("pins a model to one OpenRouter provider and refuses a malformed entry", async () => {
    expect((await loadConfig({})).openRouterProviders.size).toBe(0);
    const config = await loadConfig({
      OPENROUTER_PROVIDERS: "z-ai/glm-5.3=baseten@fp8,deepseek/deepseek-v3.2=deepinfra",
    });
    expect([...config.openRouterProviders]).toEqual([
      ["z-ai/glm-5.3", { provider: "baseten", quantization: "fp8" }],
      ["deepseek/deepseek-v3.2", { provider: "deepinfra" }],
    ]);
    expect(resolveModel(config, "z-ai/glm-5.3", "compile").only).toEqual({
      provider: "baseten",
      quantization: "fp8",
    });
    for (const bad of ["z-ai/glm-5.3", "z-ai/glm-5.3=baseten@", "z-ai/glm-5.3=BaseTen"])
      await expect(loadConfig({ OPENROUTER_PROVIDERS: bad })).rejects.toThrow(
        "must look like model=provider-slug",
      );
  });

  it("asks the writer for high reasoning effort unless configured otherwise", async () => {
    expect((await loadConfig({})).renderReasoningEffort).toEqual(Option.some("high"));
    expect((await loadConfig({ RENDER_REASONING_EFFORT: "none" })).renderReasoningEffort).toEqual(
      Option.some("none"),
    );
    expect((await loadConfig({ RENDER_REASONING_EFFORT: "low" })).renderReasoningEffort).toEqual(
      Option.some("low"),
    );
  });
});

describe("default vault config", () => {
  it("stays byte-exact", () => {
    expect(sha256(defaultVaultConfigText)).toBe(
      "a694330780748017aa56ee0ffb80fa184f5c8a9eb1c91d964965c49f89d77e19",
    );
  });
});

describe("hardcoded query prompts", () => {
  it("stay byte-exact", () => {
    expect(sha256(retrievalCore)).toBe(
      "4575ef5e477cbc1b5b8842c4e6815edbd1d1e4aaac2ced68691412dbb1fe7150",
    );
    expect(sha256(webSearchGuidance)).toBe(
      "bf27e028c94049d58ec0add50236bb09db24d52114001156eb07c2295885d0a9",
    );
    expect(sha256(webFactExtractionPrompt)).toBe(
      "7a4a78454df8c1ceafa937c3a5e3976b4683dae3ba66727e2128efdc01e4f9e9",
    );
    expect(sha256(draftHintSystem)).toBe(
      "d849c1c4ec5eff3b7e7fe42539effc3e6e104232c80bc3e4a52ee775cc3b15d4",
    );
  });
});

describe("default prompts", () => {
  it("keeps every prompt byte-exact", async () => {
    const directory = new URL("../src/default_prompts/", import.meta.url);
    const expected = {
      "check_link.md": "8e082d78c0b3651e83a2fb62ad0a4b9835c05c51566962f3579f7180b1f5b801",
      "extract.md": "0d589c31e7c6413e4aaaea6f70b36d9c36a8a81aa2bfc024477779e4f3c62dda",
      "find_mentions.md": "4da0570d7ca379f3917bbdff2f5c600d5e159bc8f8355ae49b4a4381eb470b07",
      "judge_same_entry.md": "dae66ffc8fecb4e71f3eeed42ad8a3bf4ba1028f7b5c51425bb6bbe72f00ee3e",
      "judge_same_topic.md": "7549d1683b3d55d02778bc391231cb1dd75f0f677ab753a30ccf84e0cc0ed4a4",
      "pick_link_target.md": "58ac245e4a62e13cc46db5ba7a8bdf1c437c4759f721afa3e8d96472bdd3b679",
      "pick_successor.md": "369765e89dead645646031824cbf2796eecdbb5d2d47f9358f47f1551612d7dd",
      "place_in_article.md": "c7467eb781f0e545298ca85da6cfc8cd33fdea301d8597b79e342efa064d67fc",
      "propose_topics.md": "d906ea9a0c763f7747f56fc9dcb2e8524e85780e9279e4a5669344881d6c1e49",
      "query.md": "dfcd4f54e46791ab6d218f430fe3663a3724d80a8e600795a04bce4be41a2474",
      "query_btw.md": "340a1376c87b7353e1da78f408ea9bc7566acd9d8a8916c45ffb937659fe7a11",
      "write_article.md": "a3f677e3a9660e19de102b43abfdd3a63d49cf80a3ca0d9d3d49d3649fead9a1",
    } as const;
    const names = (await readdir(directory)).filter((name) => name.endsWith(".md")).sort();
    expect(names).toEqual(Object.keys(expected));
    for (const name of names) {
      const prompt = await readFile(new URL(name, directory), "utf8");
      expect(sha256(prompt), name).toBe(expected[name as keyof typeof expected]);
    }
  });
});

describe("model reply formats", () => {
  it("keeps every reply format byte-exact", () => {
    const formats = {
      article: articleFormat,
      article_mentions: articleMentionsFormat,
      document_topics: documentTopicsFormat,
      link_check: linkCheckFormat,
      link_pick: linkPickFormat,
      successor_pick: successorPickFormat,
      theme_attach: themeAttachFormat,
      topic_relation: topicRelationFormat,
    };
    const hashes = Object.fromEntries(
      Object.entries(formats).map(([name, format]) => [name, sha256(JSON.stringify(format))]),
    );
    expect(hashes).toEqual({
      article: "48e173bb26359162dd580341f667336809b7bcc95d32309a0589e261667522bd",
      article_mentions: "e5deb18e783d51aefc42de4427dba50a295884bb5a1784ab3e837a0286c15695",
      document_topics: "a370bb923c9c4756eacf6b901a2a9029aff4632b9972d6b72e4f025bf177604d",
      link_check: "5e029fe9e5cb4cdcc2cd12ba25d57ee2a81877659662268abbcb48660a74ea7a",
      link_pick: "19d1d2d25b94eb0ace0d4d9c45dc62cd1e2732155e006b47ee88f0074c4f8ed3",
      successor_pick: "313ca52ace466a6f04b986c75d237a94e8a6011f0cd714c5df64529751bd7461",
      theme_attach: "c63bcbb8110a2905777dda3e752e172ffb0a4d33cf003a375e09ebd419dfe6be",
      topic_relation: "a336dea96570573a839e3e4cd989b429786cb245949a9f261684a106c41143d1",
    });
  });
});
