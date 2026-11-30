import { z } from "zod";

import type { ComparisonInput } from "./comparison-input.js";

const metadataSchema = z.object({
  full_name: z.string(),
  private: z.boolean(),
  visibility: z.string(),
  disabled: z.boolean().optional(),
});

const metadataLimit = 256 * 1024;
const timeoutMs = 5_000;

async function readMetadata(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return undefined;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let json = "";

  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > metadataLimit) return undefined;
      json += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function checkPublicRepository(repository: ComparisonInput["repositoryUrl"]) {
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    const response = await fetch(`https://api.github.com/repos/${repository.fullName}`, {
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

    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status >= 300 && response.status < 400) return "redirect";
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" ||
            response.headers.has("retry-after")))
      ) {
        return "rate_limited";
      }
      if ([403, 404, 451].includes(response.status)) return "unavailable";
      return "bad_gateway";
    }

    const metadata = metadataSchema.safeParse(await readMetadata(response.body));
    if (!metadata.success || metadata.data.full_name.toLowerCase() !== repository.fullName) {
      return "bad_gateway";
    }
    if (metadata.data.private || metadata.data.visibility !== "public" || metadata.data.disabled) {
      return "unavailable";
    }
    return "public";
  } catch {
    return signal.aborted ? "timeout" : "bad_gateway";
  }
}
