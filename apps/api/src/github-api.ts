import type { ComparisonInput } from "./comparison-input.js";

export type GitHubRepository = ComparisonInput["repositoryUrl"];

const responseLimit = 256 * 1024;

export function githubDeadline() {
  return AbortSignal.timeout(5_000);
}

async function readJson(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return undefined;

  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";

  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > responseLimit) return undefined;
      json += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function errorMessage(data: unknown) {
  if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
    return data.message;
  }
  return "";
}

export async function readGitHub(
  repository: GitHubRepository,
  signal: AbortSignal,
  path: readonly string[] = [],
  query?: URLSearchParams,
) {
  try {
    signal.throwIfAborted();
    const parts = [...repository.fullName.split("/"), ...path];
    if (parts.some((part) => part === "." || part === ".." || part === "")) {
      return { status: "bad_gateway" } as const;
    }
    const url = new URL(`https://api.github.com/repos/${parts.map(encodeURIComponent).join("/")}`);
    if (query) url.search = query.toString();
    const response = await fetch(url.href, {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ImpactLens",
        "X-GitHub-Api-Version": "2026-03-10",
      },
      signal,
    });

    if (response.status === 200 || response.status === 409) {
      const data = await readJson(response.body);
      signal.throwIfAborted();
      if (response.status === 200) {
        const hasNext = /;\s*rel="next"/.test(response.headers.get("link") ?? "");
        return { status: "ok", data, hasNext } as const;
      }
      if (errorMessage(data) === "Git Repository is empty.") {
        return { status: "missing", empty: true } as const;
      }
      return { status: "bad_gateway" } as const;
    }

    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" ||
          response.headers.has("retry-after")))
    ) {
      await response.body?.cancel();
      return { status: "rate_limited" } as const;
    }
    if (response.status === 403) {
      const message = errorMessage(await readJson(response.body).catch(() => undefined));
      signal.throwIfAborted();
      return /secondary rate limit|api rate limit exceeded/i.test(message)
        ? ({ status: "rate_limited" } as const)
        : ({ status: "unavailable" } as const);
    }
    await response.body?.cancel();
    signal.throwIfAborted();
    if (response.status >= 300 && response.status < 400) return { status: "redirect" } as const;
    if (response.status === 404) return { status: "missing" } as const;
    if ([401, 451].includes(response.status)) return { status: "unavailable" } as const;
    return { status: "bad_gateway" } as const;
  } catch {
    return { status: signal.aborted ? "timeout" : "bad_gateway" } as const;
  }
}
