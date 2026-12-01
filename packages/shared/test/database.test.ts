import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";

import { createDatabase } from "../src/database.js";
import { PrismaClient } from "../src/generated/prisma/client.js";

vi.mock("@prisma/adapter-pg", () => ({ PrismaPg: vi.fn(function () {}) }));
vi.mock("../src/generated/prisma/client.js", () => ({ PrismaClient: vi.fn(function () {}) }));

it("configures PostgreSQL timeouts and passes the adapter to the Prisma client", () => {
  const connectionString = "postgresql://user:password@localhost:5432/impactlens";
  const client = createDatabase(connectionString);

  expect(PrismaPg).toHaveBeenCalledExactlyOnceWith({
    connectionString,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
    statement_timeout: 4_500,
  });
  expect(PrismaClient).toHaveBeenCalledExactlyOnceWith({
    adapter: vi.mocked(PrismaPg).mock.instances[0],
  });
  expect(client).toBe(vi.mocked(PrismaClient).mock.instances[0]);
});
