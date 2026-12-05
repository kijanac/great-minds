type AstNode = { readonly type: string } & Record<string, unknown>;

type RuleContext = {
  readonly filename: string;
  report(descriptor: { node: AstNode; message: string }): void;
};

type Rule = {
  meta: {
    type: "suggestion";
    docs: { description: string };
  };
  create(context: RuleContext): Record<string, (node: AstNode) => void>;
};

type Plugin = {
  meta: { name: string };
  rules: Record<string, Rule>;
};

const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && typeof (value as AstNode).type === "string";

const asNode = (value: unknown): AstNode | undefined => (isNode(value) ? value : undefined);

const nodeList = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const isStringLiteral = (value: unknown): boolean => {
  const node = asNode(value);
  return node?.type === "Literal" && typeof node.value === "string";
};

const containsComputedAccessWith = (value: unknown, keyName: string): boolean => {
  if (Array.isArray(value)) {
    return value.some((item) => containsComputedAccessWith(item, keyName));
  }
  if (!isNode(value)) {
    return false;
  }
  if (value.type === "MemberExpression" && value.computed === true) {
    const property = asNode(value.property);
    if (property?.type === "Identifier" && property.name === keyName) {
      return true;
    }
  }
  return Object.entries(value).some(
    ([key, child]) =>
      key !== "type" &&
      key !== "parent" &&
      key !== "loc" &&
      key !== "range" &&
      containsComputedAccessWith(child, keyName),
  );
};

const noAlternateKeyProbing: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Iterating alternate property spellings to probe a value is shotgun parsing; decode the one real contract with a Schema at the boundary.",
    },
  },
  create(context) {
    return {
      ForOfStatement(node) {
        const right = asNode(node.right);
        const left = asNode(node.left);
        if (right?.type !== "ArrayExpression" || left?.type !== "VariableDeclaration") {
          return;
        }
        const elements = nodeList(right.elements);
        if (elements.length < 2 || !elements.every(isStringLiteral)) {
          return;
        }
        const declaration = asNode(nodeList(left.declarations)[0]);
        const id = asNode(declaration?.id);
        if (id?.type !== "Identifier" || typeof id.name !== "string") {
          return;
        }
        if (containsComputedAccessWith(node.body, id.name)) {
          context.report({
            node,
            message: `Probes ${elements.length} alternate key spellings on a value — decode the actual contract with a Schema instead`,
          });
        }
      },
    };
  },
};

const noUnknownRecordCast: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Casting to Record<string, unknown> starts hand-rolled shape probing; decode external data with a Schema at the boundary.",
    },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        const annotation = asNode(node.typeAnnotation);
        if (annotation?.type !== "TSTypeReference") {
          return;
        }
        const typeName = asNode(annotation.typeName);
        const params = nodeList(asNode(annotation.typeArguments)?.params);
        if (
          typeName?.type === "Identifier" &&
          typeName.name === "Record" &&
          params.length === 2 &&
          asNode(params[0])?.type === "TSStringKeyword" &&
          asNode(params[1])?.type === "TSUnknownKeyword"
        ) {
          context.report({
            node,
            message:
              "Cast to Record<string, unknown> — decode with a Schema at the boundary instead of probing shapes by hand",
          });
        }
      },
    };
  },
};

const SERVER_SOURCE = "packages/server/src/";

const SERVER_MODULE_IMPORTS: Record<string, readonly string[]> = {
  platform: [],
  accounts: ["platform"],
  vaults: ["platform", "accounts"],
  runs: ["platform"],
  sources: ["platform", "vaults", "runs"],
  library: ["platform", "vaults", "sources"],
  update: ["platform", "vaults", "runs", "sources", "library"],
  conversations: ["platform", "vaults", "sources", "library"],
};

const serverModule = (path: string) => {
  const start = path.lastIndexOf(SERVER_SOURCE);
  if (start === -1) return undefined;
  const [first, ...rest] = path.slice(start + SERVER_SOURCE.length).split("/");
  return rest.length > 0 && first !== undefined && first in SERVER_MODULE_IMPORTS
    ? first
    : "composition";
};

const resolveImport = (from: string, specifier: string) => {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
};

const serverModuleLayers: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "A server feature module imports only the modules below it; composition files (app-layer, deletion, http, mcp, server, main) are the only place modules meet.",
    },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    const from = serverModule(filename);
    return {
      ImportDeclaration(node) {
        if (from === undefined || from === "composition") return;
        const allowed = SERVER_MODULE_IMPORTS[from] ?? [];
        const specifier = asNode(node.source)?.value;
        if (typeof specifier !== "string" || !specifier.startsWith(".")) return;
        const to = serverModule(resolveImport(filename, specifier));
        if (to === undefined || to === from || allowed.includes(to)) return;
        context.report({
          node,
          message:
            to === "composition"
              ? `The ${from} module imports a composition file; modules are composed, they do not reach up`
              : `The ${from} module may not import ${to} (allowed: ${allowed.join(", ") || "nothing"})`,
        });
      },
    };
  },
};

const AMBIENT_SOURCES = new Set([
  "platform/clock.ts",
  "platform/random.ts",
  "platform/crypto.ts",
  "platform/storage/local-conditional-object-store.ts",
]);

const AMBIENT_CALLS = new Set(["randomUUID", "randomBytes", "randomInt", "newUuid"]);

const ambientCall = (node: AstNode): string | undefined => {
  const callee = asNode(node.callee);
  if (callee?.type === "Identifier" && typeof callee.name === "string")
    return AMBIENT_CALLS.has(callee.name) ? `${callee.name}()` : undefined;
  if (callee?.type !== "MemberExpression") return undefined;
  const object = asNode(callee.object);
  const property = asNode(callee.property);
  if (object?.type !== "Identifier" || property?.type !== "Identifier") return undefined;
  const name = `${String(object.name)}.${String(property.name)}`;
  if (name === "Date.now" || name === "Math.random") return `${name}()`;
  if (
    object.name === "crypto" &&
    typeof property.name === "string" &&
    AMBIENT_CALLS.has(property.name)
  )
    return `${name}()`;
  return undefined;
};

const noAmbientTimeOrRandomness: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Server code reads business time from ClockService, runtime time from Effect's Clock and random values from RandomBytesService, so tests control them and nothing bypasses them.",
    },
  },
  create(context): Record<string, (node: AstNode) => void> {
    const filename = context.filename.replaceAll("\\", "/");
    const start = filename.lastIndexOf(SERVER_SOURCE);
    if (start === -1 || AMBIENT_SOURCES.has(filename.slice(start + SERVER_SOURCE.length)))
      return {};
    return {
      CallExpression(node) {
        const name = ambientCall(node);
        if (name !== undefined)
          context.report({
            node,
            message: `${name} reads ambient time or randomness; use ClockService, Effect's Clock or RandomBytesService`,
          });
      },
      NewExpression(node) {
        const callee = asNode(node.callee);
        if (
          callee?.type === "Identifier" &&
          callee.name === "Date" &&
          nodeList(node.arguments).length === 0
        )
          context.report({
            node,
            message: "new Date() reads ambient time; use ClockService or Effect's Clock",
          });
      },
    };
  },
};

const plugin: Plugin = {
  meta: { name: "boundary" },
  rules: {
    "no-alternate-key-probing": noAlternateKeyProbing,
    "no-unknown-record-cast": noUnknownRecordCast,
    "server-module-layers": serverModuleLayers,
    "no-ambient-time-or-randomness": noAmbientTimeOrRandomness,
  },
};

export default plugin;
