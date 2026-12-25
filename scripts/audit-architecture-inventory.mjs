// Local engineering inventory. Prints field names/paths, never environment values.
import fs from "node:fs";
import path from "node:path";
const files = fs.readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !file.includes("__tests__") && !/\.(?:test|spec)\./.test(file));
const env = new Map();
const dynamic = [];
for (const file of files) {
  const source = fs.readFileSync(path.join("src", file), "utf8");
  const references = [...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)\b|process\.env\[["']([A-Z][A-Z0-9_]+)["']\]/g)];
  for (const ref of references) {
    const key = ref[1] || ref[2];
    if (!env.has(key)) env.set(key, new Set());
    env.get(key).add(file);
  }
  if (/process\.env\[(?!["'])/.test(source)) dynamic.push(file);
}
const routes = files.filter(file => file.startsWith("app/api/") && file.endsWith("/route.ts"))
  .sort().map(file => ({ file, methods: [...fs.readFileSync(path.join("src", file), "utf8")
    .matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map(m => m[1]) }));
console.log(JSON.stringify({ routes, directEnvReferences: Object.fromEntries([...env].sort().map(([key, refs]) => [key, [...refs].sort()])), dynamicEnvReferences: dynamic.sort() }, null, 2));
