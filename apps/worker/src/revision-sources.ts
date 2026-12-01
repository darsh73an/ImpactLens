import { parserLimits } from "@impactlens/code-analyzer";
import type { LanguageAnalyzer, RepositoryFile } from "@impactlens/code-analyzer";

import type { RunGit } from "./diff-git.js";
import { isGeneratedFile } from "./diff-lines.js";
import { assertComplete, decodeUtf8 } from "./diff-tree.js";
import type { FileVersion } from "./diff-types.js";

type SourceOmissionReason =
  | "non-regular-file"
  | "unsafe-path"
  | "path-limit"
  | "generated"
  | "file-size-limit"
  | "file-count-limit"
  | "tree-size-limit"
  | "binary"
  | "non-utf8"
  | "incompatible-line-endings";

export type RevisionSources = {
  files: readonly RepositoryFile[];
  omissions: readonly { path: string; reason: SourceOmissionReason }[];
  otherFiles: number;
};

function gitBlobHeader(file: FileVersion) {
  return `${file.objectId} blob ${String(file.bytes)}\n`;
}

/** Select bounded input from the pinned tree. Git receives only validated object IDs. */
export async function readRevisionSources(
  run: RunGit,
  tree: ReadonlyMap<string, FileVersion>,
  { supports }: Pick<LanguageAnalyzer, "supports">,
): Promise<RevisionSources> {
  const omissions: { path: string; reason: SourceOmissionReason }[] = [];
  const selected: (FileVersion & { bytes: number })[] = [];
  const files: RepositoryFile[] = [];
  let otherFiles = 0;
  let bytes = 0;
  const ordered = [...tree.values()].sort((a, b) => {
    // Keep conventional compiler and module configuration ahead of source and auxiliary JSON.
    const priority = (path: string) =>
      /(?:^|\/)(?:tsconfig|jsconfig|package)\.json$/u.test(path) ? 0 : supports(path) ? 1 : 2;
    return priority(a.path) - priority(b.path) || (a.path < b.path ? -1 : 1);
  });

  for (const file of ordered) {
    const { path } = file;
    const segments = path.split("/");
    const source = supports(path);
    if (
      segments.includes("node_modules") ||
      (!source && (!path.endsWith(".json") || isGeneratedFile(path)))
    ) {
      otherFiles++;
      continue;
    }

    let reason: SourceOmissionReason | undefined;
    if (file.mode !== "100644" && file.mode !== "100755") reason = "non-regular-file";
    // eslint-disable-next-line no-control-regex
    else if (!path.trim() || /[\\:\x00-\x1f\x7f-\x9f]/u.test(path)) reason = "unsafe-path";
    else if (
      segments.length > parserLimits.maxPathSegments ||
      Buffer.byteLength(path) > parserLimits.maxPathBytes
    )
      reason = "path-limit";
    else if (isGeneratedFile(path)) reason = "generated";
    else if ((file.bytes ?? 0) > (source ? parserLimits.maxFileBytes : parserLimits.maxJsonBytes))
      reason = "file-size-limit";
    else if (selected.length >= parserLimits.maxFiles) reason = "file-count-limit";
    else if (bytes + (file.bytes ?? 0) > parserLimits.maxTreeBytes) reason = "tree-size-limit";

    if (reason) {
      omissions.push({ path, reason });
    } else {
      assertComplete(file.bytes !== null);
      selected.push({ ...file, bytes: file.bytes });
      bytes += file.bytes;
    }
  }

  if (selected.length) {
    const output = await run(
      ["cat-file", "--batch"],
      bytes + selected.reduce((total, file) => total + gitBlobHeader(file).length + 1, 0),
      "INCOMPLETE_DIFF",
      selected.map(({ objectId }) => `${objectId}\n`).join(""),
    );
    let offset = 0;
    for (const file of selected) {
      const header = gitBlobHeader(file);
      assertComplete(output.toString("latin1", offset, offset + header.length) === header);
      offset += header.length;
      const blob = output.subarray(offset, offset + file.bytes);
      offset += file.bytes;
      assertComplete(output[offset++] === 10);
      if (blob.includes(0)) {
        omissions.push({ path: file.path, reason: "binary" });
        continue;
      }
      let text: string;
      try {
        text = decodeUtf8(blob);
      } catch {
        omissions.push({ path: file.path, reason: "non-utf8" });
        continue;
      }
      if (supports(file.path) && isGeneratedFile(file.path, text)) {
        omissions.push({ path: file.path, reason: "generated" });
      } else if (supports(file.path) && /\r(?!\n)|[\u2028\u2029]/u.test(text)) {
        // The compiler recognizes line terminators that Git counts as part of a line.
        omissions.push({ path: file.path, reason: "incompatible-line-endings" });
      } else {
        files.push({ path: file.path, text });
      }
    }
    assertComplete(offset === output.length);
  }
  omissions.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, omissions, otherFiles };
}
