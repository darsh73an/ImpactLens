import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ApiRoute } from "../src/index.js";

const root = fileURLToPath(new URL("./fixtures/day18/", import.meta.url));
export const routeFixture = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".fixture"))
  .map((entry) => {
    const file = join(entry.parentPath, entry.name);
    return { path: file.slice(root.length, -".fixture".length), text: readFileSync(file, "utf8") };
  })
  .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));

export const routeIdentity = ({ framework, method, path }: ApiRoute) =>
  `${framework} ${method ?? "unspecified"} ${path}`;

// Hand-labelled endpoint, registration line and ordered callback bindings.
export const routeLabels = [
  "express GET /alt/items/:id routers/leaf.ts:4 handler:shared",
  "express GET /gone server.js:10 handler:steady",
  "express GET /health server.js:7 handler:steady",
  "express GET /shared server.js:8 handler:shared",
  "express GET /v1/items/:id routers/leaf.ts:4 middleware:gate handler:shared",
  "express PATCH /alt/items/:id routers/leaf.ts:5 handler:steady",
  "express PATCH /v1/items/:id routers/leaf.ts:5 middleware:gate handler:steady",
  "express POST /inline server.js:11 handler:<route callback>",
  "express POST /shared server.js:9 handler:shared",
  "express POST /unresolved server.js:13",
  "next-app DELETE /api/legacy src/app/api/legacy/route.ts:1 handler:DELETE",
  "next-app GET /api/items/[id] src/app/(internal)/api/items/[id]/route.ts:1 handler:shared",
  "next-app POST /api/items/[id] src/app/(internal)/api/items/[id]/route.ts:3 handler:POST",
  "next-pages unspecified /api src/pages/api/index.ts:1 handler:steady",
  "next-pages unspecified /api/files/[[...parts]] src/pages/api/files/[[...parts]].js:2 handler:default",
];
