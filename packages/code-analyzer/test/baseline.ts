import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { availableParallelism, cpus, release, totalmem } from "node:os";

import type { RepositoryFile } from "../src/index.js";
import {
  describeFixture,
  expectedEdges,
  expectedSymbols,
  expectedUncertainties,
  fixtureFiles,
  fixtureRevision,
  measureAccuracy,
} from "./day14-fixture.js";

const samples = 5;
const coldParse = `
import { readFileSync } from "node:fs";
const files = JSON.parse(readFileSync(0, "utf8"));
const start = performance.now();
const { typeScriptAnalyzer } = await import("@impactlens/code-analyzer");
const result = await typeScriptAnalyzer.parse(files);
const elapsedMs = performance.now() - start;
console.log(JSON.stringify({
  elapsedMs,
  peakRssKiB: process.resourceUsage().maxRSS,
  sources: result.files.length,
}));
`;

function moduleRing(size: number): RepositoryFile[] {
  return Array.from({ length: size }, (_, index) => ({
    path: `modules/module-${String(index)}.ts`,
    text: [
      `import { value as next } from "./module-${String((index + 1) % size)}";`,
      `export interface Result { value: number }`,
      `export function value(depth: number): Result {`,
      `  return depth > 0 ? next(depth - 1) : { value: ${String(index)} };`,
      `}`,
      "",
    ].join("\n"),
  }));
}

console.log({
  node: process.version,
  os: `${process.platform} ${release()} ${process.arch}`,
  cpu: cpus()[0]?.model,
  availableCpus: availableParallelism(),
  ramMiB: Math.round(totalmem() / 1024 ** 2),
  samples,
});

const datasets: [string, readonly RepositoryFile[]][] = [
  ["mixed", fixtureFiles],
  ["module-ring-100", moduleRing(100)],
  ["module-ring-500", moduleRing(500)],
];
for (const [name, files] of datasets) {
  const input = JSON.stringify(files);
  const readings = Array.from({ length: samples }, () => {
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", coldParse], {
      input,
      encoding: "utf8",
      timeout: 15_000,
    });
    if (run.error || run.status !== 0) {
      throw new Error(`Cold parse failed for ${name}: ${run.stderr}`, { cause: run.error });
    }
    return JSON.parse(run.stdout) as { elapsedMs: number; peakRssKiB: number; sources: number };
  });
  const sourceCount = name === "mixed" ? files.length - 1 : files.length;
  assert(readings.every(({ sources }) => sources === sourceCount));
  console.log(
    JSON.stringify({
      name,
      sourceCount,
      inputTextBytes: files.reduce((bytes, { text }) => bytes + Buffer.byteLength(text), 0),
      inputSha256: createHash("sha256").update(input).digest("hex"),
      elapsedMs: readings.map(({ elapsedMs }) => Math.round(elapsedMs * 10) / 10),
      peakRssKiB: readings.map(({ peakRssKiB }) => peakRssKiB),
    }),
  );
}

// Exercise the compiled workspace export against the same labels as the tests.
const { typeScriptAnalyzer } = await import("@impactlens/code-analyzer");
const result = await typeScriptAnalyzer.resolveDependencies(fixtureFiles, fixtureRevision);
const reversed = await typeScriptAnalyzer.resolveDependencies(
  [...fixtureFiles].reverse(),
  fixtureRevision,
);
assert.deepEqual(reversed, result);
assert.deepEqual(result.symbolFilesSkipped, ["broken.ts"]);
const { symbols, edges, uncertainties } = describeFixture(result);
assert.deepEqual(uncertainties.sort(), [...expectedUncertainties].sort());
const symbolAccuracy = measureAccuracy(expectedSymbols, symbols);
const crossFileEdgeAccuracy = measureAccuracy(expectedEdges, edges);
console.log(
  JSON.stringify({
    revision: result.revision,
    symbolAnalyzerVersion: result.analyzerVersion,
    dependencyAnalyzerVersion: result.dependencyAnalyzerVersion,
    sources: result.files.length,
    relationships: result.dependencies.length,
    symbolAccuracy,
    crossFileEdgeAccuracy,
    outputSha256: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
  }),
);
for (const accuracy of [symbolAccuracy, crossFileEdgeAccuracy]) {
  assert.deepEqual(accuracy.falsePositives, []);
  assert.deepEqual(accuracy.falseNegatives, []);
}
