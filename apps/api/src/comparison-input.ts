import { z } from "zod";

const repositoryUrlPattern =
  /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,104})\/?$/i;

export const repositoryUrlSchema = z.string().transform((input, context) => {
  // Check the original spelling before a URL parser can remove dot segments or controls.
  const match = repositoryUrlPattern.exec(input);
  const owner = match?.[1];
  const name = match?.[2].toLowerCase().replace(/\.git$/, "");
  if (
    input !== input.trim() ||
    !owner ||
    !name ||
    name.length > 100 ||
    name === "." ||
    name === ".." ||
    name.endsWith(".git")
  ) {
    context.addIssue({ code: "custom" });
    return z.NEVER;
  }

  const fullName = `${owner.toLowerCase()}/${name}`;
  return { fullName, url: `https://github.com/${fullName}` };
});

const branchPrefix = "refs/heads/";
const tagPrefix = "refs/tags/";

export const revisionSchema = z
  .string()
  .min(1)
  .max(255)
  .transform((input, context) => {
    if (input.length === 40 && /^[a-f0-9]{40}$/i.test(input)) {
      return { kind: "commit" as const, value: input.toLowerCase() };
    }

    const kind = input.startsWith(branchPrefix)
      ? "branch"
      : input.startsWith(tagPrefix)
        ? "tag"
        : "name";
    const prefix = kind === "branch" ? branchPrefix : kind === "tag" ? tagPrefix : "";
    const name = input.slice(prefix.length);

    if (
      name !== name.trim() ||
      !/^[a-z0-9_./-]+$/i.test(name) ||
      name.startsWith("-") ||
      name.includes("..") ||
      name.endsWith(".") ||
      name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock")) ||
      (kind === "name" &&
        (name === "HEAD" || name.startsWith("refs/") || /^[a-f0-9]{7,}$/i.test(name)))
    ) {
      context.addIssue({ code: "custom" });
      return z.NEVER;
    }

    return { kind, value: name };
  });

export const comparisonInputSchema = z.strictObject({
  repositoryUrl: repositoryUrlSchema,
  base: revisionSchema,
  head: revisionSchema,
});

export type ComparisonInput = z.output<typeof comparisonInputSchema>;
