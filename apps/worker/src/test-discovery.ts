import { defaultTestDiscovery } from "@impactlens/shared/analysis";

import type { RevisionSources } from "./diff-types.js";

const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)(?![\s\S])/u;
export const testDiscoveryConfigPath = "impactlens.tests.json";
export const previousTestDiscovery = { suffixes: [".test", ".spec"], directories: [] };
const helperDirectory =
  /^(?:__)?(?:fixtures?|helpers?|mocks?|snapshots?|utils?|support|data|setup|resources?)(?:__)?$/iu;
const helperName =
  /^(?:index|test[-_.]?(?:utils?|helpers?|setup))$|(?:^|[-_.])(?:fixtures?|helpers?|mocks?|utils?|support|data|setup|teardown|config|resources?|globalsetup|globalteardown)(?:$|[-_.])/iu;

type Discovery = { suffixes: readonly string[]; directories: readonly string[] };

export function readTestDiscovery({ files, omissions }: RevisionSources) {
  const file = files.find(({ path }) => path === testDiscoveryConfigPath);
  if (!file) {
    return {
      patterns: defaultTestDiscovery,
      issue: omissions.some(({ path }) => path === testDiscoveryConfigPath)
        ? "TEST_DISCOVERY_CONFIG_OMITTED"
        : undefined,
    };
  }
  try {
    const config: unknown = JSON.parse(file.text);
    if (
      !config ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      Object.keys(config).some((key) => key !== "suffixes" && key !== "directories")
    ) {
      throw new Error();
    }
    const token = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,31}$/u;
    const suffixes =
      "suffixes" in config ? readList(config.suffixes, /^[.-][a-z][a-z0-9.-]{0,30}$/u) : [];
    const directories = "directories" in config ? readList(config.directories, token) : [];
    return {
      patterns: {
        suffixes: [...new Set([...suffixes, ...defaultTestDiscovery.suffixes])].sort(
          (a, b) => b.length - a.length || (a < b ? -1 : 1),
        ),
        directories: [...new Set([...directories, ...defaultTestDiscovery.directories])].sort(),
      },
    };
  } catch {
    return { patterns: defaultTestDiscovery, issue: "TEST_DISCOVERY_CONFIG_UNSUPPORTED" };
  }
}

function readList(value: unknown, pattern: RegExp): string[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error();
  const entries: unknown[] = value;
  if (!entries.every((entry): entry is string => typeof entry === "string" && pattern.test(entry)))
    throw new Error();
  return entries;
}

/** Patterns are literal suffixes and directory segments. No globs or config evaluation. */
export function testSourceStem(path: string, patterns: Discovery = defaultTestDiscovery) {
  const parts = path.split("/");
  if (parts.some((part) => part === "node_modules" || part === ".git")) return;
  const stem = sourceStem(path);
  if (!stem) return;
  const name = stem.slice(stem.lastIndexOf("/") + 1);
  const marker = patterns.suffixes.find(
    (suffix) => name.length > suffix.length && name.endsWith(suffix),
  );
  if (marker) return stem.slice(0, -marker.length);

  const directory = parts.findIndex(
    (part, index) => index < parts.length - 1 && patterns.directories.includes(part),
  );
  if (
    directory >= 0 &&
    !helperName.test(name) &&
    !parts.slice(directory + 1, -1).some((part) => helperDirectory.test(part))
  ) {
    const parent = parts.slice(0, directory).join("/");
    return [parent, ...parts.slice(directory + 1, -1), name].filter(Boolean).join("/");
  }
}

export function sourceStem(path: string) {
  const extension = sourceExtension.exec(path);
  return extension && !path.slice(0, extension.index).endsWith(".d")
    ? path.slice(0, extension.index)
    : undefined;
}
