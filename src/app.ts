import { guardRoutes } from "./auth/guard.ts";
import { assessmentRoutes } from "./routes/assessment.ts";
import { authRoutes } from "./routes/auth.ts";
import { discoveryRoutes } from "./routes/discovery.ts";
import { hodRoutes, orgStructureRoutes } from "./routes/org-structure.ts";
import { residencyPreviewRoute, ropaRoutes } from "./routes/ropa.ts";
import { tokenRoutes } from "./routes/token.ts";

/** Every route table, before access control. Exported so tests can check the guard covers all of it. */
export function rawRoutes(): Record<string, unknown> {
  return {
    ...authRoutes,
    ...ropaRoutes,
    ...residencyPreviewRoute,
    ...discoveryRoutes,
    ...orgStructureRoutes,
    ...hodRoutes,
    ...tokenRoutes,
    ...assessmentRoutes,
  };
}

/** The server's routes: every handler wrapped by the access guard, plus the console page shell. */
// The HTML import is opaque to TypeScript; Bun.serve accepts it as a static route value.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildRoutes(index: any): any {
  return { "/": index, ...guardRoutes(rawRoutes()) };
}
