import type { CompilerResolutionHost } from "./compiler-bindings.js";
import type ts from "typescript";

import { collectExpressRoutes } from "./express-routes.js";
import { collectNextRoutes } from "./next-routes.js";
import { createRouteContext } from "./route-context.js";
import type { RouteDeclarations } from "./route-context.js";

import type { RepositoryFile } from "./types.js";

const routeAnalyzerVersion = "typescript-routes-v4";

export function prepareTypeScriptRoutes(
  program: ts.Program,
  host: CompilerResolutionHost,
  sources: ReadonlyMap<ts.SourceFile, string>,
  files: readonly RepositoryFile[],
  testPaths: ReadonlySet<string>,
) {
  const context = createRouteContext(program, host, sources, testPaths);
  const express = collectExpressRoutes(context);
  return {
    callbacks: express.callbacks,
    collect(declarations: RouteDeclarations) {
      express.collect(declarations);
      collectNextRoutes(context, declarations, files);
      return {
        routeAnalyzerVersion,
        routes: context.routes,
        routeObservations: context.routeObservations,
        middlewarePrefixes: context.middlewarePrefixes,
      };
    },
  };
}
