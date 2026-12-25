import test from "node:test";
import assert from "node:assert/strict";
import { checkSource } from "./check-architecture.mjs";

test("allows implementation imports within a feature and public cross-feature imports", () => {
  assert.deepEqual(checkSource("src/features/library/components/catalog.tsx", `
    import { local } from "../hooks/private";
    import { choice } from "@/features/collections";
    import type { Model } from "../../auth/index";
    import { Button } from "@/components/ui/button";
  `), []);
});

test("rejects static, relative, type, dynamic and re-export cross-feature internal imports", () => {
  const findings = checkSource("src/features/library/components/catalog.tsx", `
    import { x } from "@/features/auth/components/private";
    export { y } from "../../collections/hooks/private";
    const x = import("@/features/auth/components/private");
    type Hidden = import("@/features/auth/components/private").Props;
    const z = require("@/features/auth/components/private");
  `);
  assert.equal(findings.length, 5);
});

test("prevents inverted frontend imports and non-kebab module names", () => {
  assert.equal(checkSource("src/components/ui/button.tsx", 'import { gate } from "@/features/auth";').length, 1);
  assert.equal(checkSource("src/features/auth/AuthModal.tsx", 'import { secret } from "@/server/config/env";').length, 2);
});

test("enforces route, controller, service and repository dependency direction", () => {
  const examples = [
    ["src/app/api/metadata/rating-batch/route.ts", 'import { service } from "@/server/modules/metadata/rating-batch/rating-batch.service";'],
    ["src/server/modules/metadata/rating-batch/rating-batch.controller.ts", 'import { db } from "./rating-batch.repository";'],
    ["src/server/modules/metadata/rating-batch/rating-batch.service.ts", 'import { NextRequest } from "next/server";'],
    ["src/server/modules/metadata/rating-batch/rating-batch.service.ts", 'import { redis } from "@/server/lib/cache/redis";'],
    ["src/server/modules/metadata/rating-batch/rating-batch.repository.ts", 'import { get } from "./rating-batch.service";']
  ];
  for (const [file, source] of examples) assert.equal(checkSource(file, source).length, 1, file);
  assert.deepEqual(checkSource("src/server/modules/metadata/rating-batch/rating-batch.controller.ts",
    'import { parse } from "./rating-batch.schema"; import { get } from "./rating-batch.service";'), []);
  assert.deepEqual(checkSource("src/server/modules/metadata/rating-batch/rating-batch.service.ts",
    'import { lookup } from "./rating-batch.repository";'), []);
});

test("pure boundary schemas may not import a provider or application route", () => {
  assert.equal(checkSource("src/server/common/validation/admin-input.schema.ts",
    'import { redis } from "@/server/lib/cache/redis";').length, 1);
  assert.deepEqual(checkSource("src/server/common/validation/admin-input.schema.ts",
    'import { z } from "zod";'), []);
});

test("requires schema admission of direct runtime and public env references", () => {
  assert.equal(checkSource("src/server/lib/example.ts", "const secret = process.env.ADMIN_KEY;").length, 1);
  assert.equal(checkSource("src/server/lib/example.ts", 'const key = readRuntimeEnv("ADMIN_SECRET", process.env.ADMIN_KEY);').length, 1);
  assert.equal(checkSource("src/server/lib/example.ts", "const key = process.env[dynamicKey];").length, 1);
  assert.deepEqual(checkSource("src/server/lib/example.ts", 'const key = readRuntimeEnv("ADMIN_KEY", process.env.ADMIN_KEY); const mode = process.env.NODE_ENV;'), []);
  assert.deepEqual(checkSource("src/shared/lib/firebase.ts", 'const key = readPublicEnv("NEXT_PUBLIC_FIREBASE_API_KEY", process.env.NEXT_PUBLIC_FIREBASE_API_KEY);'), []);
  assert.deepEqual(checkSource("src/server/lib/sources/domain-resolver.ts", 'const domain = readSourceDomain(process.env[dynamicKey]);'), []);
});
