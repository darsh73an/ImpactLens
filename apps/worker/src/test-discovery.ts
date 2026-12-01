const defaultTestMarkers = ["test", "spec"];
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)(?![\s\S])/u;

/** Match literal filename markers in supported JS/TS paths. Configuration comes from the caller. */
export function testSourceStem(path: string, markers: readonly string[] = defaultTestMarkers) {
  if (path.split("/").some((part) => part === "node_modules" || part === ".git")) return;
  const stem = sourceStem(path);
  if (!stem) return;
  const dot = stem.lastIndexOf(".");
  if (dot > stem.lastIndexOf("/") + 1 && markers.includes(stem.slice(dot + 1))) {
    return stem.slice(0, dot);
  }
}

export function sourceStem(path: string) {
  const extension = sourceExtension.exec(path);
  return extension && !path.slice(0, extension.index).endsWith(".d")
    ? path.slice(0, extension.index)
    : undefined;
}
