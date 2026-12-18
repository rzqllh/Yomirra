import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { docsOnly } from "../vercel-ignore-build.mjs";

test("only skips an entirely documentation-only deployment with a known Git base", t => {
  const cwd = mkdtempSync(join(tmpdir(), "yomirra-deploy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  writeFileSync(join(cwd, "app.js"), "code");
  const base = commit();
  for (const sha of ["", "HEAD^", "f".repeat(40), base]) assert.equal(docsOnly(sha, cwd), false);
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs", "old screen.png"), "image");
  writeFileSync(join(cwd, "README.md"), "guide");
  const docs = commit();
  rmSync(join(cwd, "docs", "old screen.png"));
  commit();
  assert.equal(docsOnly(base, cwd), true);
  assert.equal(docsOnly(docs, cwd), true);
  renameSync(join(cwd, "app.js"), join(cwd, "docs", "example.js"));
  const moved = commit();
  assert.equal(docsOnly(docs, cwd), false);
  writeFileSync(join(cwd, "README.md"), "another guide");
  commit();
  assert.equal(docsOnly(docs, cwd), false);
  assert.equal(docsOnly(moved, cwd), true);
});
