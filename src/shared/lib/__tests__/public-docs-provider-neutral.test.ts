import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { KEIYOUSHI_CANDIDATES } from "@/shared/sources/keiyoushi-candidates";

const PUBLIC_DOCS = [
  ...fs.readdirSync(process.cwd()).filter((file) => /\.mdx?$/i.test(file)),
  ...fs.readdirSync(".github/ISSUE_TEMPLATE")
    .filter((file) => /\.ya?ml$/i.test(file))
    .map((file) => path.join(".github/ISSUE_TEMPLATE", file)),
  ...["docs", "deploy", ".github", "src/features/admin/components"].flatMap((directory) =>
    fs.readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.mdx?$/i.test(file))
      .map((file) => path.join(directory, file))
  ),
];

const providers = [...sourceRegistry, ...KEIYOUSHI_CANDIDATES];
const identifiers = new Set([
  ...providers.flatMap(({ name, id, baseUrl }) =>
    baseUrl ? [name, id, new URL(baseUrl).hostname] : [name, id]
  ),
  ...sourceRegistry.flatMap(({ healthCheckUrl }) =>
    healthCheckUrl ? [new URL(healthCheckUrl).hostname] : []
  ),
  "mangabaka", "myanimelist", "desu.xxx",
].map((value) => value.toLowerCase()));

describe("public documentation provider-neutrality", () => {
  it.each(["README.md", "docs/README.md"])("%s explains the role of third-party sources", (file) => {
    expect(fs.readFileSync(file, "utf8")).toContain("agregator komik dari sumber pihak ketiga");
  });

  it("keeps source and detail URLs out of public rights requests", () => {
    const form = fs.readFileSync(".github/ISSUE_TEMPLATE/content-rights.yml", "utf8");
    expect(form).not.toMatch(/\bid:\s*(?:source|yomirra)-url\b/i);
    expect(form).not.toMatch(/\blabel:\s*(?:url|tautan|alamat)\b/i);
    expect(form).toContain("jalur privat");
  });

  it.each(PUBLIC_DOCS)("%s omits provider names and domains", (file) => {
    const content = fs
      .readFileSync(path.resolve(process.cwd(), file), "utf-8")
      .toLowerCase();

    // Do not echo a matched provider name or domain in public CI logs.
    expect([...identifiers].some((value) => content.includes(value))).toBe(false);
    expect(/sources\/(?:source-registry\.ts|adapters\/)/.test(content)).toBe(false);
  });
});
