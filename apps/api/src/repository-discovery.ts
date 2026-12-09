import { z } from "zod";

import type { RevisionNamespace, RevisionPage } from "@impactlens/shared";

import { repositoryUrlSchema, revisionSchema } from "./comparison-input.js";
import type { GitHubRead, GitHubRepository } from "./github-api.js";
import { checkPublicRepository } from "./public-repository.js";

const pageSize = 25;
const maxPages = 4;

export const repositoryInput = z.strictObject({ repositoryUrl: repositoryUrlSchema });
export const revisionPageInput = repositoryInput.extend({
  namespace: z.enum(["branches", "tags"]),
  page: z.number().int().min(1).max(maxPages),
});

const namesSchema = z.array(z.object({ name: z.string().min(1) })).max(pageSize);

export function createRepositoryDiscovery(readGitHub: GitHubRead) {
  const metadata = (repository: GitHubRepository, signal: AbortSignal) =>
    checkPublicRepository(readGitHub, repository, signal);

  async function revisions(
    {
      repositoryUrl,
      namespace,
      page,
    }: { repositoryUrl: GitHubRepository; namespace: RevisionNamespace; page: number },
    signal: AbortSignal,
  ) {
    const repository = await metadata(repositoryUrl, signal);
    if (repository.status !== "public") return repository;

    const result = await readGitHub(
      repositoryUrl,
      signal,
      [namespace],
      new URLSearchParams({
        per_page: String(pageSize),
        page: String(page),
      }),
      "discovery",
    );
    if (result.status === "missing") {
      if (!("empty" in result)) return { status: "unavailable" } as const;
      const data: RevisionPage = { names: [], nextPage: null, limited: false, empty: true };
      return { status: "listed", data } as const;
    }
    if (result.status !== "ok") return result;
    const names = namesSchema.safeParse(result.data);
    if (!names.success) return { status: "bad_gateway" } as const;
    const prefix = namespace === "branches" ? "refs/heads/" : "refs/tags/";
    const data: RevisionPage = {
      names: names.data
        .map(({ name }) => name)
        .filter((name) => revisionSchema.safeParse(prefix + name).success),
      nextPage: result.hasNext && page < maxPages ? page + 1 : null,
      limited: result.hasNext && page === maxPages,
      empty: names.data.length === 0,
    };
    return { status: "listed", data } as const;
  }

  return { metadata, revisions };
}
