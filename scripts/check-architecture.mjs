import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*\.[cm]?[jt]sx?$/;
const sourceFile = /\.[cm]?[jt]sx?$/;
const excludedTest = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const genericUI = /^(?:src\/shared\/|src\/components\/(?:ui|layout|states|shared|skeletons|chrome|motion|overlays|providers)\/)/;
const feature = file => /^src\/features\/([^/]+)(?:\/(.*))?$/.exec(file);
const layer = file => /^src\/server\/modules\/.+\.(controller|service|repository|schema|types)$/.exec(file)?.[1];
const clean = file => file.replace(sourceFile, "");
const localTarget = (file, spec) => spec.startsWith("@/")
  ? clean("src/" + spec.slice(2))
  : spec.startsWith(".") ? clean(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))) : spec;

function imports(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const deps = [];
  function walk(node) {
    let spec;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) spec = node.moduleSpecifier;
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression)) spec = node.moduleReference.expression;
    if (ts.isCallExpression(node) && node.arguments.length && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) && ts.isStringLiteralLike(node.arguments[0])) spec = node.arguments[0];
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) spec = node.argument.literal;
    if (spec) deps.push({ spec: spec.text, line: ast.getLineAndCharacterOfPosition(spec.getStart(ast)).line + 1 });
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return deps;
}

export function checkImport(file, spec) {
  const from = clean(file);
  const to = localTarget(file, spec);
  const own = feature(from);
  const dest = feature(to);
  if (dest && own?.[1] !== dest[1] && dest[2] && dest[2] !== "index") {
    return "external feature imports must use its public index";
  }
  if (dest && genericUI.test(from)) return "generic UI/shared code must not depend on features";
  if (genericUI.test(from) && to.startsWith("src/server/")) return "generic UI/shared code must not import server internals or secrets";
  if (own && /^src\/(?:app|server)\//.test(to)) return "frontend features must not depend on app routes or server internals";
  if (from.startsWith("src/server/common/validation/") && /^src\/(?:app|features|server\/(?:db|modules|lib|integrations))\//.test(to)) {
    return "boundary schemas must stay pure and independent of routes, business services and persistence";
  }
  const fromLayer = layer(from);
  const toLayer = layer(to);
  if (from.startsWith("src/app/api/") && to.startsWith("src/server/modules/") && toLayer !== "controller") {
    return "API routes must call a module controller, not its internals";
  }
  if (fromLayer === "controller") {
    if (toLayer && !["service", "schema", "types"].includes(toLayer)) return "controllers must call services and validate schemas, not repositories or controllers";
    if (/^src\/server\/(?:db|integrations|lib\/(?:cache|metadata|sources))\//.test(to)) return "controllers may not access data or external repositories";
  }
  if (fromLayer === "service") {
    if (["next/server", "express", "hono", "node:http"].includes(spec) || to.startsWith("src/app/")) return "services may not depend on HTTP requests, responses or route handlers";
    if (toLayer && !["repository", "schema", "types", "service"].includes(toLayer)) return "services may not call controllers";
    if (/^src\/server\/(?:db|integrations|lib\/(?:cache|metadata|sources))\//.test(to)) return "services must access data through repositories";
  }
  if (fromLayer === "repository") {
    if (toLayer && !["repository", "schema", "types"].includes(toLayer)) return "repositories may not call controllers or services";
    if (to.startsWith("src/app/") || ["next/server", "express", "hono", "node:http"].includes(spec)) return "repositories may not depend on HTTP route handlers";
  }
  return null;
}

function checkEnvAccess(file, source) {
  if (file === "src/server/config/env.ts") return [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const findings = [];
  const isProcessEnv = node => ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) && node.expression.text === "process" && node.name.text === "env";
  function walk(node) {
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isProcessEnv(node.expression)) {
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if (key !== "NODE_ENV") {
        const call = node.parent;
        const name = ts.isCallExpression(call) && ts.isIdentifier(call.expression) ? call.expression.text : "";
        const keyedReader = ["readRuntimeEnv", "readPublicEnv"].includes(name) &&
          ts.isStringLiteralLike(call.arguments[0]) && call.arguments[0].text === key && call.arguments[1] === node;
        const specializedReader = ts.isCallExpression(call) && call.arguments[0] === node && (
          (name === "readSourceDomain" && key === null && file.endsWith("/domain-resolver.ts")) ||
          (name === "readSemanticBinding" && key === null && file.endsWith("/semantic-model.ts")) ||
          (name === "readRedisConfigured" && key === "REDIS_URL") ||
          (["parseCatalogRolloutMode", "normalizeUnifiedCatalogMode"].includes(name) && key === "YOMIRRA_UNIFIED_CATALOG_MODE")
        );
        if (!keyedReader && !specializedReader) {
          const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
          findings.push(`${file}:${line}: direct environment value must enter a validated schema reader (${key ?? "computed key"})`);
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return findings;
}

export function checkSource(file, source) {
  if (!sourceFile.test(file) || excludedTest.test(file)) return [];
  const findings = [];
  if ((file.startsWith("src/features/") || file.startsWith("src/server/modules/") || file.startsWith("src/server/config/") || file.startsWith("src/server/common/validation/")) && !kebab.test(path.posix.basename(file))) {
    findings.push(`${file}: file name must use kebab-case`);
  }
  for (const dep of imports(file, source)) {
    const reason = checkImport(file, dep.spec);
    if (reason) findings.push(`${file}:${dep.line}: ${reason} (${dep.spec})`);
  }
  findings.push(...checkEnvAccess(file, source));
  return findings;
}
function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const next = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(next) : [next];
  });
}
export function checkRepository(root) {
  let checked = 0;
  const findings = [];
  for (const file of walkFiles(path.join(root, "src"))) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (!sourceFile.test(relative) || excludedTest.test(relative)) continue;
    checked++;
    findings.push(...checkSource(relative, fs.readFileSync(file, "utf8")));
  }
  return { checked, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkRepository(process.cwd());
  console.log(`Architecture guard: checked ${result.checked} production source files`);
  for (const finding of result.findings) console.error(finding);
  if (result.findings.length) process.exitCode = 1;
}
