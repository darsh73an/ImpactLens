import { z } from "zod";

import type { ComparisonInput } from "./comparison-input.js";
import type { GitHubRead, GitHubRepository } from "./github-api.js";

const shaSchema = z
  .string()
  .regex(/^[a-f0-9]{40}$/i)
  .toLowerCase();
const gitObjectSchema = z.object({
  type: z.enum(["commit", "tag", "tree", "blob"]),
  sha: shaSchema,
});
const refSchema = z.object({ ref: z.string(), object: gitObjectSchema });
const commitSchema = z.object({ sha: shaSchema });
const tagSchema = commitSchema.extend({ object: gitObjectSchema });
const tipListSchema = z.array(z.object({ name: z.string(), commit: commitSchema })).max(100);
const ancestrySchema = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  base_commit: commitSchema,
  merge_base_commit: commitSchema,
});
const maxTagObjects = 8;
const maxAncestryChecks = 12;
const tipsPerPage = 100;

type Revision = ComparisonInput["base"];

export function createRevisionResolver(
  readGitHub: GitHubRead,
  repository: GitHubRepository,
  signal: AbortSignal,
  defaultBranch: string | undefined,
) {
  const requests = new Map<string, ReturnType<GitHubRead>>();
  function request(path: string[], query?: URLSearchParams, mode: "fresh" | "immutable" = "fresh") {
    const key = JSON.stringify([path, query?.toString()]);
    const existing = requests.get(key);
    if (existing) return existing;
    const result = readGitHub(repository, signal, path, query, mode);
    requests.set(key, result);
    return result;
  }

  async function readTips(namespace: "branches" | "tags") {
    const result = await request(
      [namespace],
      new URLSearchParams({ per_page: String(tipsPerPage) }),
    );
    if (result.status !== "ok") return result;
    const tips = tipListSchema.safeParse(result.data);
    return tips.success
      ? ({ status: "listed", tips: tips.data } as const)
      : ({ status: "bad_gateway" } as const);
  }

  async function verifyReachability(sha: string) {
    const checked = new Set<string>();
    let limited = false;
    let inconclusive = false;
    for (const namespace of ["branches", "tags"] as const) {
      const result = await readTips(namespace);
      if (result.status !== "listed") {
        return result.status === "missing" ? ({ status: "bad_gateway" } as const) : result;
      }
      if (result.tips.some((tip) => tip.commit.sha === sha)) {
        return { status: "resolved", sha } as const;
      }
      limited ||= result.tips.length === tipsPerPage;

      const preferred = result.tips.find(
        (tip) => namespace === "branches" && tip.name === defaultBranch,
      );
      const tips = new Set([
        ...(preferred ? [preferred.commit.sha] : []),
        ...result.tips.map((tip) => tip.commit.sha),
      ]);
      for (const tip of tips) {
        if (checked.has(tip)) continue;
        if (checked.size === maxAncestryChecks) {
          limited = true;
          break;
        }
        checked.add(tip);

        // GitHub shares Git objects across forks. Compare commit ancestry using a
        // later page, since GitHub includes changed files only on the first page.
        const comparison = await request(
          ["compare", `${sha}...${tip}`],
          new URLSearchParams({ per_page: "1", page: "2" }),
          "immutable",
        );
        if (comparison.status === "missing") {
          // A ref may have an unrelated history. Try the other tips before failing.
          inconclusive = true;
          continue;
        }
        if (comparison.status !== "ok") return comparison;
        const ancestry = ancestrySchema.safeParse(comparison.data);
        if (!ancestry.success || ancestry.data.base_commit.sha !== sha) {
          return { status: "bad_gateway" } as const;
        }
        const isAncestor = ancestry.data.status === "ahead";
        if (
          ancestry.data.status === "identical" ||
          isAncestor !== (ancestry.data.merge_base_commit.sha === sha)
        ) {
          return { status: "bad_gateway" } as const;
        }
        if (isAncestor) return { status: "resolved", sha } as const;
      }
    }

    if (limited) return { status: "verification_limit" } as const;
    if (inconclusive) return { status: "bad_gateway" } as const;
    return { status: "missing" } as const;
  }

  async function readRef(namespace: "heads" | "tags", name: string) {
    const result = await request(["git", "ref", namespace, ...name.split("/")]);
    if (result.status !== "ok") return result;

    const parsed = refSchema.safeParse(result.data);
    if (
      !parsed.success ||
      parsed.data.ref !== `refs/${namespace}/${name}` ||
      (namespace === "heads" && parsed.data.object.type !== "commit")
    ) {
      return { status: "bad_gateway" } as const;
    }
    const kind = namespace === "heads" ? "branch" : "tag";
    return { status: "found", object: parsed.data.object, kind } as const;
  }

  async function findObject(revision: Revision) {
    const { kind, value } = revision;
    if (kind === "branch") return readRef("heads", value);
    if (kind === "tag") return readRef("tags", value);

    const [branch, tag] = await Promise.all([readRef("heads", value), readRef("tags", value)]);
    if (branch.status !== "missing" && branch.status !== "found") return branch;
    if (tag.status !== "missing" && tag.status !== "found") return tag;
    if (branch.status === "found" && tag.status === "found") {
      return { status: "ambiguous" } as const;
    }
    return branch.status === "found" ? branch : tag;
  }

  return async function resolve(revision: Revision) {
    if (revision.kind === "commit") {
      const result = await request(["git", "commits", revision.value], undefined, "immutable");
      if (result.status !== "ok") return result;
      const parsed = commitSchema.safeParse(result.data);
      if (!parsed.success || parsed.data.sha !== revision.value) {
        return { status: "bad_gateway" } as const;
      }
      const reachable = await verifyReachability(parsed.data.sha);
      return reachable.status === "resolved"
        ? { ...reachable, kind: "commit" as const }
        : reachable;
    }

    const result = await findObject(revision);
    if (result.status !== "found") return result;

    let object = result.object;
    const visited = new Set<string>();
    while (object.type === "tag") {
      if (visited.has(object.sha) || visited.size === maxTagObjects) {
        return { status: "bad_gateway" } as const;
      }
      visited.add(object.sha);
      const tag = await request(["git", "tags", object.sha], undefined, "immutable");
      if (tag.status === "missing") return { status: "bad_gateway" } as const;
      if (tag.status !== "ok") return tag;

      const parsed = tagSchema.safeParse(tag.data);
      if (!parsed.success || parsed.data.sha !== object.sha) {
        return { status: "bad_gateway" } as const;
      }
      object = parsed.data.object;
    }

    return object.type === "commit"
      ? ({ status: "resolved", sha: object.sha, kind: result.kind } as const)
      : ({ status: "not_commit" } as const);
  };
}
