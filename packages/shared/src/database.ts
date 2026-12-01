import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "./generated/prisma/client.js";

import type { Prisma } from "./generated/prisma/client.js";

export type DatabaseTransaction = Prisma.TransactionClient;

export function createDatabase(connectionString: string) {
  const adapter = new PrismaPg({
    connectionString,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
    statement_timeout: 4_500,
  });

  return new PrismaClient({ adapter });
}
