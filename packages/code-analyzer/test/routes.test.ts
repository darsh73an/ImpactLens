import { expect, it } from "vitest";

import type { RouteAnalyzer } from "../src/index.js";
import { typeScriptAnalyzer } from "./compiled-analyzer.js";
import { routeFixture, routeIdentity, routeLabels } from "./day18-fixture.js";

const analyzer: RouteAnalyzer = typeScriptAnalyzer;
const revision = { repositoryId: "day18-fixture", commitSha: "a".repeat(40) };

function files(input: Record<string, string>) {
  return Object.entries(input).map(([path, text]) => ({ path, text }));
}

it("matches every manually labelled route, method, registration and handler", async () => {
  const result = await analyzer.identifyRoutes(routeFixture, revision);
  const names = new Map(result.symbols.map(({ id, name }) => [id, name]));
  const labels = result.routes.map((route) =>
    [
      routeIdentity(route),
      [route.registration.path, route.registration.range.start.line].join(":"),
      ...route.handlers.map(({ role, symbolId }) => [role, names.get(symbolId)].join(":")),
    ].join(" "),
  );
  expect(labels.sort()).toEqual(routeLabels);
  const nested = result.routes.find(
    ({ path, method }) => path === "/v1/items/:id" && method === "GET",
  );
  expect(nested?.mounts.map(({ path, range }) => [path, range.start.line])).toEqual([
    ["server.js", 5],
    ["routers/api.ts", 4],
  ]);
  expect(nested?.pathKind).toBe("parameterized");
  expect(
    nested?.handlers.map(({ binding }) =>
      routeFixture
        .find(({ path }) => path === binding.path)
        ?.text.slice(binding.range.start.offset, binding.range.end.offset),
    ),
  ).toEqual(["gate", "handlers.shared"]);
  expect(
    result.routeObservations
      .map(({ source, status, reason }) =>
        [source.path, source.range.start.line, status, reason].join(":"),
      )
      .sort(),
  ).toEqual([
    "routers/detached.ts:4:unresolved:unmounted-router",
    "server.js:12:dynamic:route-path",
    "server.js:13:dynamic:handler",
    "server.js:14:ambiguous:registration-context",
    "server.js:18:ambiguous:duplicate-registration",
    "server.js:19:ambiguous:duplicate-registration",
    "src/app/api/@slot/route.ts:1:ambiguous:routing-convention",
    "src/app/api/export-star/route.ts:1:unresolved:routing-convention",
    "src/pages/api/missing.ts:1:unresolved:handler",
  ]);
  const replay = await analyzer.identifyRoutes([...routeFixture].reverse(), revision);
  expect(JSON.stringify(replay)).toBe(JSON.stringify(result));
});

it("recognizes CommonJS Express, root mounts and function identity while rejecting reassignment", async () => {
  const result = await analyzer.identifyRoutes(
    files({
      "server.cjs": `const { existsSync } = require("node:fs");
      if (existsSync("/")) throw new Error("this fixture must never run");
      const express = require("express");
      const app = express();
      const router = express.Router();
      const callback = () => 1;
      app.use(router);
      router.get("/", callback);
      router["delete"]("/explicit", callback);
      router[method]("/dynamic", callback);
      function modified() {}
      modified = () => 0;
      app.get("/changed", modified);
      app.get("/array", [callback]);
      function shadowed(require) {
        const express = require("express");
        const fake = express();
        fake.get("/not-express", callback);
      }`,
    }),
    revision,
  );
  expect(result.routes.map(routeIdentity).sort()).toEqual([
    "express DELETE /explicit",
    "express GET /",
    "express GET /array",
    "express GET /changed",
  ]);
  expect(
    result.routeObservations.map(({ status, reason, path }) => [status, reason, path]),
  ).toEqual([
    ["dynamic", "route-method", undefined],
    ["ambiguous", "handler", "/changed"],
    ["unresolved", "handler", "/array"],
  ]);
  expect(result.routes.filter(({ handlers }) => handlers.length)).toHaveLength(2);
});

it("marks dynamic mounts and cycles and respects middleware order and prefix boundaries", async () => {
  const result = await analyzer.identifyRoutes(
    files({
      "server.ts": `import express from "express";
      const app = express(), one = express.Router(), two = express.Router(), hidden = express.Router();
      const mid = () => {}, handle = () => {};
      app.use("/a", mid);
      app.use("/a", one);
      app.use("/a", () => {});
      app.use(config.prefix, hidden);
      one.use("/b", two);
      two.use("/repeat", one);
      two.get("/", handle);
      hidden.get("/x", handle);
      app.get("/ab", handle);
      app.get("/:id", handle);`,
    }),
    revision,
  );
  expect(
    result.routes.map(({ path, handlers }) => [path, handlers.map(({ role }) => role)]),
  ).toEqual([
    ["/ab", ["handler"]],
    ["/:id", ["handler"]],
    ["/a/b", ["middleware", "handler"]],
  ]);
  expect(result.routeObservations.map(({ reason }) => reason)).toEqual([
    "route-path",
    "middleware-path",
    "middleware-path",
    "mount-cycle",
    "unmounted-router",
  ]);
});

it("supports Next root precedence, top-level handlers and optional catchalls with ambiguity evidence", async () => {
  const result = await analyzer.identifyRoutes(
    files({
      "package.json": '{"dependencies":{"next":"16.0.0"}}',
      "app/route.js": "export async function HEAD() {}",
      "app/[...parts]/route.ts": "export const OPTIONS = () => 1;",
      "app/(x)/conflict/route.ts": "export const GET = () => 1;",
      "app/(y)/conflict/route.ts": "export const POST = () => 1;",
      "app/invalid/route.ts": "export const PUT = 3;",
      "app/private/page.tsx": "export const GET = () => 1;",
      "pages/api/[[...rest]].tsx": "export default function handler() {}",
      "pages/api/known/index.js": "export default function handler() {}",
      "pages/api/known.js": "export default function handler() {}",
      "pages/api/typo.ts": "export default function {",
      "src/app/ignored/route.ts": "export const GET = () => 1;",
      "src/pages/api/ignored.ts": "export default function handler() {}",
    }),
    revision,
  );
  expect(result.routes.map(routeIdentity).sort()).toEqual([
    "next-app HEAD /",
    "next-app OPTIONS /[...parts]",
    "next-app PUT /invalid",
    "next-pages unspecified /api/[[...rest]]",
  ]);
  expect(result.routes.find(({ method }) => method === "PUT")?.handlers).toEqual([]);
  expect(
    result.routeObservations.filter(({ reason }) => reason === "duplicate-registration"),
  ).toHaveLength(4);
  expect(result.symbolFilesSkipped).toEqual(["pages/api/typo.ts"]);
});

it("caps expansion of repeated mounts and releases the compiler slot after failure", async () => {
  const hops = Array.from(
    { length: 13 },
    (_, i) =>
      `const r${String(i + 1)} = express.Router();\nr${String(i)}.use("/left", r${String(i + 1)});\nr${String(i)}.use("/right", r${String(i + 1)});\n`,
  ).join("");
  await expect(
    analyzer.identifyRoutes(
      files({
        "server.ts": `import express from "express";\nconst r0 = express();\n${hops}r13.get("/", () => {});`,
      }),
      revision,
    ),
  ).rejects.toMatchObject({ code: "PARSER_LIMIT" });
  await expect(analyzer.identifyRoutes([], revision)).resolves.toMatchObject({ routes: [] });
});

it("keeps Next applications separate and records missing or conflicting project evidence", async () => {
  const get = "export function GET() {}";
  const result = await analyzer.identifyRoutes(
    files({
      "package.json": '{"workspaces":["apps/*","packages/*"]}',
      "apps/site/package.json": '{"dependencies":{"next":"16"}}',
      "apps/site/src/app/shop/[sku]/route.ts": get,
      "apps/admin/package.json": '{"private":true}',
      "apps/admin/next.config.mjs": 'throw new Error("must never execute");',
      "apps/admin/src/app/shop/[id]/route.ts": get,
      "packages/library/package.json": '{"peerDependencies":{"next":"*"}}',
      "packages/library/app/status/route.ts": get,
      "apps/broken/package.json": "{invalid",
      "apps/broken/next.config.ts": 'throw new Error("must never execute")',
      "apps/broken/pages/api/status.ts": "export default function status() {}",
    }),
    revision,
  );
  expect(result.routes.map((r) => [r.path, r.nextProject?.evidence]).sort()).toEqual([
    ["/shop/[id]", "apps/admin/next.config.mjs"],
    ["/shop/[sku]", "apps/site/package.json"],
  ]);
  expect(result.routeObservations.map((o) => [o.projectRoot, o.reason]).sort()).toEqual([
    ["apps/broken", "framework-evidence"],
    ["packages/library", "framework-evidence"],
  ]);
});
