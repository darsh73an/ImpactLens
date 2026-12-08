import type ts from "typescript";

import { collectExpressRoutes } from "./express-routes.js";
import { collectNextRoutes } from "./next-routes.js";
import { createRouteContext } from "./route-context.js";
import type { RouteDeclarations } from "./route-context.js";

const routeAnalyzerVersion = "typescript-routes-v2";

export function prepareTypeScriptRoutes(
  program: ts.Program,
  host: ts.ModuleResolutionHost,
  sources: ReadonlyMap<ts.SourceFile, string>,
  sourcePaths: readonly string[],
) {
  const context = createRouteContext(program, host, sources);
  const express = collectExpressRoutes(context);
  return {
    callbacks: express.callbacks,
    collect(declarations: RouteDeclarations) {
      express.collect(declarations);
      collectNextRoutes(context, declarations, sourcePaths);
      return {
        routeAnalyzerVersion,
        routes: context.routes,
        routeObservations: context.routeObservations,
      };
    },
  };
}
