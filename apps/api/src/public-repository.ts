import { z } from "zod";

import { readGitHub } from "./github-api.js";
import type { GitHubRepository } from "./github-api.js";

const metadataSchema = z.object({
  full_name: z.string(),
  private: z.boolean(),
  visibility: z.string(),
  default_branch: z.string().optional(),
  disabled: z.boolean().optional(),
});

export async function checkPublicRepository(repository: GitHubRepository, signal: AbortSignal) {
  const result = await readGitHub(repository, signal);
  if (result.status === "missing") return { status: "unavailable" } as const;
  if (result.status !== "ok") return result;

  const metadata = metadataSchema.safeParse(result.data);
  if (!metadata.success || metadata.data.full_name.toLowerCase() !== repository.fullName) {
    return { status: "bad_gateway" } as const;
  }
  if (metadata.data.private || metadata.data.visibility !== "public" || metadata.data.disabled) {
    return { status: "unavailable" } as const;
  }
  const [owner, name] = metadata.data.full_name.split("/");
  return { status: "public", owner, name, defaultBranch: metadata.data.default_branch } as const;
}
