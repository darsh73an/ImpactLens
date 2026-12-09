import { z } from "zod";

import type { RevisionNamespace, RevisionPage } from "@impactlens/shared";

import { repositoryUrlSchema, revisionSchema } from "./comparison-input.js";
import { readGitHub } from "./github-api.js";
import type { GitHubRepository } from "./github-api.js";
import { checkPublicRepository } from "./public-repository.js";

const pageSize = 25;
const maxPages = 4;
const cacheTtl = 30_000;
const maxCacheEntries = 128;

export const repositoryInput = z.strictObject({ repositoryUrl: repositoryUrlSchema });
export const revisionPageInput = repositoryInput.extend({
  namespace: z.enum(["branches", "tags"]),
  page: z.number().int().min(1).max(maxPages),
});

const namesSchema = z.array(z.object({ name: z.string().min(1) })).max(pageSize);

function discoveryCache<T>() {
  const entries = new Map<string, { value: T; expires: number }>();
  return {
    get(key: string) {
      const entry = entries.get(key);
      if (entry && entry.expires > performance.now()) return entry.value;
      entries.delete(key);
    },
    set(key: string, value: T) {
      if (entries.size === maxCacheEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(key, { value, expires: performance.now() + cacheTtl });
    },
  };
}

type Repository = Extract<Awaited<ReturnType<typeof checkPublicRepository>>, { status: "public" }>;

export function createRepositoryDiscovery() {
  const repositories = discoveryCache<Repository>();
  const pages = discoveryCache<RevisionPage>();

  async function metadata(repository: GitHubRepository, signal: AbortSignal) {
    const cached = repositories.get(repository.url);
    if (cached) return cached;

    const result = await checkPublicRepository(repository, signal);
    if (result.status === "public") repositories.set(repository.url, result);
    return result;
  }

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

    const key = `${repositoryUrl.url}:${namespace}:${String(page)}`;
    const cached = pages.get(key);
    if (cached) return { status: "listed", data: cached } as const;

    const result = await readGitHub(
      repositoryUrl,
      signal,
      [namespace],
      new URLSearchParams({
        per_page: String(pageSize),
        page: String(page),
      }),
    );
    if (result.status === "missing") {
      if (!("empty" in result)) return { status: "unavailable" } as const;
      const data: RevisionPage = { names: [], nextPage: null, limited: false, empty: true };
      pages.set(key, data);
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
    pages.set(key, data);
    return { status: "listed", data } as const;
  }

  return { metadata, revisions };
}
