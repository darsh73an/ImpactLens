import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const fixtureSizes = { small: 4, medium: 40, large: 120 };

function groupPaths(index) {
  return {
    source: `group-${index}/source.ts`,
    direct: `group-${index}/direct.js`,
    indirect: `group-${index}/indirect.ts`,
    route: `app/api/group-${index}/route.ts`,
  };
}

export function createFixture(name, workspace, additionalHeads = 0) {
  const directory = join(workspace, name);
  mkdirSync(directory);
  const git = (...args) =>
    execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "ImpactLens Benchmark",
        GIT_AUTHOR_EMAIL: "benchmark@example.test",
        GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
        GIT_COMMITTER_NAME: "ImpactLens Benchmark",
        GIT_COMMITTER_EMAIL: "benchmark@example.test",
        GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
      },
    }).trim();
  const commit = (message) => {
    git("add", "--all");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const sourceText = (value) => `export function value() { return ${value}; }\n`;
  let sourceBytes = 0;
  const groups = fixtureSizes[name];
  git("init", "--quiet", "--template=", "--object-format=sha1", "--initial-branch=main");
  writeFileSync(join(directory, "package.json"), '{"dependencies":{"next":"16.0.0"}}\n');
  for (let index = 0; index < groups; index++) {
    const paths = groupPaths(index);
    for (const [path, text] of [
      [paths.source, sourceText(1)],
      [
        paths.direct,
        'import { value } from "./source";\nexport function direct() { return value(); }\n',
      ],
      [
        paths.indirect,
        'import { direct } from "./direct.js";\nexport function indirect() { return direct(); }\n',
      ],
      [
        paths.route,
        `import { indirect } from "../../../group-${index}/indirect";\nexport function GET() { return indirect(); }\n`,
      ],
    ]) {
      const destination = join(directory, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, text);
      sourceBytes += Buffer.byteLength(text);
    }
  }
  const baseSha = commit("base");
  for (let index = 0; index < groups; index += 10) {
    writeFileSync(join(directory, groupPaths(index).source), sourceText(2));
  }
  const headSha = commit("head");
  const heads = [{ headSha, editedGroups: editedFixtureGroups(groups) }];
  for (let index = 1; index <= additionalHeads; index++) {
    git("switch", "--quiet", "-c", `head-${index}`, baseSha);
    const editedGroups = editedFixtureGroups(groups, index % 10);
    for (const group of editedGroups) {
      writeFileSync(join(directory, groupPaths(group).source), sourceText(2 + index));
    }
    heads.push({ headSha: commit(`head-${index}`), editedGroups });
  }
  const bundle = join(workspace, `${name}.bundle`);
  git("bundle", "create", bundle, "--all");
  return {
    name,
    bundle,
    groups,
    sourceFiles: groups * 4,
    sourceBytes,
    pins: { repositoryUrl: `https://github.com/impactlens-benchmark/${name}`, baseSha, headSha },
    ...(additionalHeads && { heads }),
  };
}

function editedFixtureGroups(groups, offset = 0) {
  return Array.from({ length: Math.ceil((groups - offset) / 10) }, (_, i) => offset + i * 10);
}

export function evaluateFixture(report, groups, editedGroups = editedFixtureGroups(groups)) {
  // Independent labels follow the fixture's three explicit calls from each edited source.
  // Unedited groups and the base side contribute no dependents.
  const labels = { symbols: [], files: [], endpoints: [] };
  for (const index of editedGroups) {
    const { direct, indirect, route } = groupPaths(index);
    labels.symbols.push(
      ["head", direct, "direct", 1, "runtime"],
      ["head", indirect, "indirect", 2, "runtime"],
      ["head", route, "GET", 3, "runtime"],
    );
    labels.files.push(
      ["head", direct, 1, "runtime"],
      ["head", indirect, 2, "runtime"],
      ["head", route, 3, "runtime"],
    );
    labels.endpoints.push(["head", "GET", `/api/group-${index}`, "observed", 3]);
  }

  const predictions = { symbols: [], files: [], endpoints: [] };
  for (const [side, revision] of Object.entries(report.revisions)) {
    const nodes = new Map(revision.evidence.nodes.map((node) => [node.id, node]));
    for (const { path, shortestPath, usage } of revision.affectedSymbols) {
      predictions.symbols.push([
        side,
        path,
        nodes.get(shortestPath.nodeId).symbol.name,
        shortestPath.distance,
        usage,
      ]);
    }
    for (const { path, shortestPath, usage } of revision.affectedFiles) {
      predictions.files.push([side, path, shortestPath.distance, usage]);
    }
    for (const { route, status, handlerImpact } of revision.affectedEndpoints) {
      predictions.endpoints.push([side, route.method, route.path, status, handlerImpact?.distance]);
    }
  }

  return Object.fromEntries(
    Object.entries(labels).map(([kind, rows]) => {
      const missing = new Set(rows.map((row) => JSON.stringify(row)));
      const extra = predictions[kind].filter((row) => !missing.delete(JSON.stringify(row)));
      const tp = rows.length - missing.size;
      const fp = extra.length;
      const fn = missing.size;
      return [
        kind,
        {
          tp,
          fp,
          fn,
          precision: tp / (tp + fp),
          recall: tp / (tp + fn),
          f1: (2 * tp) / (2 * tp + fp + fn),
          extra,
          missing: [...missing].map((row) => JSON.parse(row)),
        },
      ];
    }),
  );
}
