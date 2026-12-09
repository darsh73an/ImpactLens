import { setTimeout as delay } from "node:timers/promises";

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

function retrySeconds(headers: Headers) {
  const retry = headers.get("retry-after");
  const remaining = headers.get("x-ratelimit-remaining");
  const reset = headers.get("x-ratelimit-reset");
  const seconds = [
    retry && /^\d{1,8}$/.test(retry)
      ? Number(retry)
      : retry && (Date.parse(retry) - Date.now()) / 1000,
    remaining === "0" && reset && /^\d{1,12}$/.test(reset) ? Number(reset) - Date.now() / 1000 : 0,
  ].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
  return Math.min(86_400, Math.ceil(Math.max(...(seconds.length ? seconds : [60]))));
}

async function fetchGitHub(url: string, signal: AbortSignal, token?: string) {
  try {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ImpactLens",
        "X-GitHub-Api-Version": "2026-03-10",
        ...(token && { Authorization: `Bearer ${token}` }),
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
      return { status: "rate_limited", retryAfter: retrySeconds(response.headers) } as const;
    }
    if (response.status === 403) {
      const message = errorMessage(await readJson(response.body).catch(() => undefined));
      signal.throwIfAborted();
      return /secondary rate limit|api rate limit exceeded/i.test(message)
        ? ({ status: "rate_limited", retryAfter: retrySeconds(response.headers) } as const)
        : ({ status: "unavailable" } as const);
    }
    await response.body?.cancel();
    signal.throwIfAborted();
    if (response.status >= 300 && response.status < 400) return { status: "redirect" } as const;
    if (response.status === 404) return { status: "missing" } as const;
    if ([502, 503, 504].includes(response.status)) return { status: "retryable" } as const;
    if ([401, 451].includes(response.status)) return { status: "unavailable" } as const;
    return { status: "bad_gateway" } as const;
  } catch {
    return { status: signal.aborted ? "timeout" : "bad_gateway" } as const;
  }
}

type GitHubResult = Exclude<Awaited<ReturnType<typeof fetchGitHub>>, { status: "retryable" }>;
type Flight = { controller: AbortController; promise: Promise<GitHubResult>; subscribers: number };
type CacheMode = "fresh" | "discovery" | "immutable";
const timeout = { status: "timeout" } as const;
const badGateway = { status: "bad_gateway" } as const;

function cacheable(result: GitHubResult, metadata: boolean, mode: CacheMode) {
  if (result.status === "missing") return "empty" in result && mode === "discovery";
  if (result.status !== "ok" || !result.data) return false;
  if (!metadata) return true;
  const data = result.data;
  return (
    typeof data === "object" &&
    "private" in data &&
    data.private === false &&
    "visibility" in data &&
    data.visibility === "public" &&
    !("disabled" in data && data.disabled)
  );
}

export function createGitHubClient(token?: string) {
  const entries = new Map<string, { value: GitHubResult; expires: number }>();
  const active = new Map<string, Flight>();
  const cooldown = new Map<boolean, number>();
  const maxCacheEntries = 128;
  const maxActiveRequests = 64;

  async function fetchBounded(
    url: string,
    signal: AbortSignal,
    auth?: string,
  ): Promise<GitHubResult> {
    let result = await fetchGitHub(url, signal, auth);
    if (result.status === "retryable") {
      try {
        await delay(100, undefined, { signal });
      } catch {
        return timeout;
      }
      result = await fetchGitHub(url, signal, auth);
    }
    return result.status === "retryable" ? badGateway : result;
  }

  return async function readGitHub(
    repository: GitHubRepository,
    signal: AbortSignal,
    path: readonly string[] = [],
    query?: URLSearchParams,
    mode: CacheMode = "fresh",
  ): Promise<GitHubResult> {
    if (signal.aborted) return timeout;
    const parts = [...repository.fullName.split("/"), ...path];
    if (parts.some((part) => part === "." || part === ".." || part === "")) return badGateway;
    const url = new URL(`https://api.github.com/repos/${parts.map(encodeURIComponent).join("/")}`);
    if (query) url.search = query.toString();
    const key = url.href;
    const now = performance.now();
    const metadata = !path.length;
    const auth = metadata ? token : undefined;
    const cached = entries.get(key);
    if (cached && cached.expires <= now) entries.delete(key);
    else if (cached && mode !== "fresh") return cached.value;
    const remaining = (cooldown.get(Boolean(auth)) ?? 0) - now;
    if (remaining > 0) return { status: "rate_limited", retryAfter: Math.ceil(remaining / 1000) };

    let flight = active.get(key);
    if (!flight) {
      if (active.size >= maxActiveRequests) return badGateway;
      const controller = new AbortController();
      // Waiters have independent deadlines and disconnects. The last one cancels the fetch.
      const deadline = setTimeout(() => {
        controller.abort();
      }, 5_000).unref();
      const promise = fetchBounded(key, controller.signal, auth).then((result) => {
        clearTimeout(deadline);
        if (active.get(key)?.controller !== controller) return result;
        active.delete(key);
        if (result.status === "rate_limited") {
          const until = performance.now() + result.retryAfter * 1000;
          cooldown.set(Boolean(auth), Math.max(cooldown.get(Boolean(auth)) ?? 0, until));
        }
        if (mode !== "fresh" && cacheable(result, metadata, mode)) {
          if (entries.size >= maxCacheEntries) {
            const oldest = entries.keys().next().value;
            if (oldest !== undefined) entries.delete(oldest);
          }
          entries.set(key, {
            value: result,
            expires: performance.now() + (mode === "immutable" ? 300_000 : 30_000),
          });
        }
        return result;
      });
      flight = { controller, promise, subscribers: 0 };
      active.set(key, flight);
    }
    const shared = flight;
    shared.subscribers++;
    return new Promise<GitHubResult>((resolve) => {
      const finish = (result: GitHubResult) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () => {
        if (--shared.subscribers === 0 && active.get(key) === shared) {
          active.delete(key);
          shared.controller.abort();
        }
        finish(timeout);
      };
      signal.addEventListener("abort", abort, { once: true });
      void shared.promise.then(finish);
      if (signal.aborted) abort();
    });
  };
}

export type GitHubRead = ReturnType<typeof createGitHubClient>;
