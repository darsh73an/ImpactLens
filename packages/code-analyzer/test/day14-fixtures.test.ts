import { assert, describe, expect, it } from "vitest";

import { typeScriptAnalyzer } from "./compiled-analyzer.js";
import {
  describeFixture,
  expectedEdges,
  expectedSymbols,
  expectedUncertainties,
  fixtureFiles,
  fixtureRevision,
  measureAccuracy,
} from "./day14-fixture.js";

describe("Day 14 mixed analyzer fixture", () => {
  it("counts each occurrence when equivalent labels describe multiple sites", () => {
    expect(measureAccuracy(["repeated", "repeated"], ["repeated", "repeated"])).toEqual({
      truePositives: 2,
      falsePositives: [],
      falseNegatives: [],
      precision: 1,
      recall: 1,
      f1: 1,
    });
    expect(measureAccuracy(["repeated", "repeated"], ["repeated", "unexpected"])).toEqual({
      truePositives: 1,
      falsePositives: ["unexpected"],
      falseNegatives: ["repeated"],
      precision: 0.5,
      recall: 0.5,
      f1: 0.5,
    });
  });

  it("matches manually labelled symbols and cross-file dependencies with no extras", async () => {
    const result = await typeScriptAnalyzer.resolveDependencies(fixtureFiles, fixtureRevision);
    const { symbols, edges, uncertainties } = describeFixture(result);
    for (const [actual, expected] of [
      [symbols, expectedSymbols],
      [edges, expectedEdges],
    ]) {
      const accuracy = measureAccuracy(expected, actual);
      expect(accuracy.falsePositives).toEqual([]);
      expect(accuracy.falseNegatives).toEqual([]);
      expect(accuracy.truePositives).toBe(expected.length);
    }
    expect(uncertainties.sort()).toEqual([...expectedUncertainties].sort());
    expect(result.config).toEqual({ path: "tsconfig.json", status: "loaded" });
    expect(result.files.map(({ path }) => path)).toEqual(
      fixtureFiles
        .map(({ path }) => path)
        .filter((path) => path !== "tsconfig.json")
        .sort(),
    );
    expect(result.symbolFilesSkipped).toEqual(["broken.ts"]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ path: "broken.ts", phase: "syntax", severity: "error" }),
    ]);
    const localRequire = result.symbols.find(
      ({ path, name }) => path === "legacy.cjs" && name === "require",
    );
    assert(localRequire);
    expect(
      result.dependencies.find(
        ({ source, evidence }) => source.path === "legacy.cjs" && evidence.range.start.line === 13,
      ),
    ).toMatchObject({
      kind: "CALLS",
      status: "resolved",
      target: { path: "legacy.cjs", symbolId: localRequire.id },
    });
  }, 10_000);

  it("returns byte-identical results across fresh workers and different file ordering", async () => {
    const first = await typeScriptAnalyzer.resolveDependencies(fixtureFiles, fixtureRevision);
    const repeated = await typeScriptAnalyzer.resolveDependencies(fixtureFiles, fixtureRevision);
    const reversed = await typeScriptAnalyzer.resolveDependencies(
      [...fixtureFiles].reverse(),
      fixtureRevision,
    );
    expect(JSON.stringify(repeated)).toBe(JSON.stringify(first));
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(first));
  }, 16_000);
});
