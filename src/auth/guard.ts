import { db } from "../db.ts";
import { resolveSession, roleIn, type OrgRole, type User } from "../store/auth.ts";

/**
 * One access policy for the whole server. buildRoutes() passes every route through guardRoutes(), so
 * a newly added route is protected by default rather than by remembering to add a check.
 */

export const SESSION_COOKIE = "gap_session";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** Reachable without a console session. Token routes authenticate with their own link token. */
const PUBLIC_API = [/^\/api\/respond\//, /^\/api\/hod\//, /^\/api\/auth\/login$/, /^\/api\/auth\/logout$/];

/** Writes here change who can do what, so they need a manager, not just any member. */
const MANAGER_WRITES = [/\/members(\/|$)/, /\/departments(\/|$)/];

const WRITERS: (OrgRole | "admin")[] = ["admin", "privacy_manager", "privacy_analyst"];

/** The auditor's only writes: raising and closing findings. The handler narrows who else may. */
const AUDITOR_WRITES = [/\/audit-findings(\/|$)/];

type Handler = (req: Request & { params: Record<string, string> }, server?: unknown) => unknown;

export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function userOf(req: Request): User | null {
  return ((req as unknown as { user?: User }).user) ?? null;
}

export function roleOf(req: Request): OrgRole | "admin" | null {
  return ((req as unknown as { orgRole?: OrgRole | "admin" }).orgRole) ?? null;
}

const deny = (status: number, error: string) => Response.json({ error }, { status });

function organisationForAssessment(id: number): number | null {
  const r = db.query("SELECT organisation_id FROM assessments WHERE id = ?").get(id) as { organisation_id: number | null } | null;
  return r?.organisation_id ?? null;
}

/** Returns a denial Response, or null when the request may proceed. Attaches the user and role. */
export function authorize(path: string, method: string, req: Request & { params: Record<string, string> }): Response | null {
  if (!path.startsWith("/api/")) return null;
  if (PUBLIC_API.some((p) => p.test(path))) return null;

  // State-changing requests must be JSON. A cross-site form or image cannot send that content type
  // without a CORS preflight, which this server never answers — a cheap, reliable CSRF barrier.
  if (method !== "GET" && method !== "HEAD") {
    const type = req.headers.get("content-type") ?? "";
    if (!type.includes("application/json")) return deny(415, "Requests must be sent as JSON.");
  }

  const user = resolveSession(readCookie(req, SESSION_COOKIE));
  if (!user) return deny(401, "Sign in to continue.");
  (req as unknown as { user: User }).user = user;

  // A temporary password must be replaced before anything else is reachable.
  if (user.must_change_password && path !== "/api/auth/me" && path !== "/api/auth/password") {
    return deny(403, "Change your temporary password first.");
  }

  if (path.startsWith("/api/admin/") || path === "/api/usage") {
    return user.is_admin ? null : deny(403, "Administrators only.");
  }

  let orgId: number | null = null;
  if (path.includes(":orgId")) {
    orgId = Number(req.params.orgId);
  } else if (path.startsWith("/api/assessments/:id")) {
    orgId = organisationForAssessment(Number(req.params.id));
    if (orgId === null && !user.is_admin) return deny(404, "Not found.");
  }

  if (orgId !== null) {
    const role = roleIn(user, orgId);
    // Another tenant's data is reported as absent rather than forbidden, so ids cannot be probed.
    if (!role) return deny(404, "Not found.");
    (req as unknown as { orgRole: OrgRole | "admin" }).orgRole = role;

    if (method !== "GET" && method !== "HEAD") {
      const auditorWrite = role === "auditor" && AUDITOR_WRITES.some((p) => p.test(path));
      if (!WRITERS.includes(role) && !auditorWrite) return deny(403, "Your role is read-only here.");
      if (MANAGER_WRITES.some((p) => p.test(path)) && role !== "admin" && role !== "privacy_manager") {
        return deny(403, "Only a privacy manager can change members or departments.");
      }
    }
  }
  return null;
}

/** Wraps every handler in a route table with authorize(). Static page shells are left untouched. */
export function guardRoutes(routes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(routes)) {
    if (typeof value === "function") {
      out[path] = wrap(path, null, value as Handler);
    } else if (value && typeof value === "object" && Object.keys(value).length && Object.keys(value).every((k) => METHODS.has(k))) {
      out[path] = Object.fromEntries(
        Object.entries(value as Record<string, Handler>).map(([m, h]) => [m, wrap(path, m, h)]),
      );
    } else {
      out[path] = value;
    }
  }
  return out;
}

function wrap(path: string, method: string | null, handler: Handler): Handler {
  return (req, server) => {
    const denial = authorize(path, method ?? req.method, req);
    return denial ?? handler(req, server);
  };
}

/** True when the request's user may act on an organisation, for routes that take the id in a body. */
export function canAccessOrg(req: Request, organisationId: number, write = false): boolean {
  const user = userOf(req);
  if (!user) return false;
  const role = roleIn(user, organisationId);
  if (!role) return false;
  return !write || WRITERS.includes(role);
}
