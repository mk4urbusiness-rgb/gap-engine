import { beforeAll, describe, expect, test } from "bun:test";
import { rawRoutes } from "../src/app.ts";
import { SESSION_COOKIE, authorize, guardRoutes } from "../src/auth/guard.ts";
import { createAssessment } from "../src/db.ts";
import { createSession, createUser, setMembership, type User } from "../src/store/auth.ts";
import { createActivity, createOrganisation } from "../src/store/ropa.ts";

type Handler = (req: Request & { params: Record<string, string> }) => unknown;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PUBLIC = [/^\/api\/respond\//, /^\/api\/hod\//, /^\/api\/auth\/login$/, /^\/api\/auth\/logout$/];

let orgA: number;
let orgB: number;
let assessmentB: number;
const cookies: Record<string, string> = {};
const users: Record<string, User> = {};

/** Every (path, method, handler) the server exposes under /api, from the real route table. */
function apiRoutes() {
  const out: { path: string; method: string; handler: Handler }[] = [];
  for (const [path, value] of Object.entries(guardRoutes(rawRoutes()))) {
    if (!path.startsWith("/api/") || !value || typeof value !== "object") continue;
    for (const [method, handler] of Object.entries(value as Record<string, Handler>)) {
      if (METHODS.includes(method)) out.push({ path, method, handler });
    }
  }
  return out;
}

function call(route: { path: string; method: string; handler: Handler }, opts: { cookie?: string; orgId?: number; json?: boolean }) {
  const params: Record<string, string> = {};
  const concrete = route.path.replace(/:(\w+)/g, (_, name: string) => {
    const value = name === "orgId" ? String(opts.orgId ?? orgB) : name === "id" ? String(assessmentB) : "1";
    params[name] = value;
    return value;
  });
  const headers: Record<string, string> = {};
  if (opts.json !== false) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${opts.cookie}`;
  const req = new Request(`http://localhost${concrete}`, {
    method: route.method,
    headers,
    body: route.method === "GET" ? undefined : "{}",
  }) as Request & { params: Record<string, string> };
  Object.assign(req, { params });
  return Promise.resolve(route.handler(req)) as Promise<Response>;
}

const isPublic = (path: string) => PUBLIC.some((p) => p.test(path));
const orgScoped = (path: string) => path.includes(":orgId") || path.startsWith("/api/assessments/:id");

beforeAll(async () => {
  orgA = createOrganisation("Org A", "test").id;
  orgB = createOrganisation("Org B", "test").id;
  assessmentB = createAssessment("Assessment B", "test", orgB).id;

  const make = async (key: string, opts: { is_firm?: boolean; is_admin?: boolean; must_change?: boolean }) => {
    const user = await createUser({
      email: `${key}@example.com`, name: key, password: "correct horse battery",
      is_firm: opts.is_firm, is_admin: opts.is_admin, must_change_password: opts.must_change ?? false,
    }, "test");
    users[key] = user;
    cookies[key] = createSession(user.id).token;
  };
  await make("admin", { is_firm: true, is_admin: true });
  await make("managerA", {});
  await make("analystA", {});
  await make("auditorA", {});
  await make("temp", { must_change: true });
  setMembership(users.managerA.id, orgA, "privacy_manager", "test");
  setMembership(users.analystA.id, orgA, "privacy_analyst", "test");
  setMembership(users.auditorA.id, orgA, "auditor", "test");
  setMembership(users.temp.id, orgA, "privacy_manager", "test");
});

describe("route table coverage", () => {
  test("the guard sees a meaningful number of routes", () => {
    expect(apiRoutes().length).toBeGreaterThan(80);
  });
});

describe("no session", () => {
  test("every non-public API route refuses an anonymous request", async () => {
    const leaks: string[] = [];
    for (const route of apiRoutes()) {
      if (isPublic(route.path)) continue;
      const res = await call(route, {});
      if (res.status !== 401) leaks.push(`${route.method} ${route.path} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  test("a forged or expired cookie is treated as anonymous", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/organisations" && r.method === "GET")!;
    expect((await call(route, { cookie: "not-a-real-session" })).status).toBe(401);
  });
});

describe("tenant isolation", () => {
  test("a member of org A cannot reach a single org B route, read or write", async () => {
    const leaks: string[] = [];
    for (const route of apiRoutes()) {
      if (!orgScoped(route.path)) continue;
      const res = await call(route, { cookie: cookies.managerA, orgId: orgB });
      if (res.status !== 404) leaks.push(`${route.method} ${route.path} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  test("a firm administrator can reach any organisation", () => {
    const req = Object.assign(new Request(`http://localhost/api/organisations/${orgB}`, {
      headers: { cookie: `${SESSION_COOKIE}=${cookies.admin}` },
    }), { params: { orgId: String(orgB) } });
    expect(authorize("/api/organisations/:orgId", "GET", req)).toBeNull();
  });

  test("the organisation list only shows your own organisations", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/organisations" && r.method === "GET")!;
    const list = await (await call(route, { cookie: cookies.managerA })).json() as { id: number }[];
    expect(list.map((o) => o.id)).toEqual([orgA]);
  });

  test("the assessment list does not leak another organisation's assessments", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/assessments" && r.method === "GET")!;
    const list = await (await call(route, { cookie: cookies.managerA })).json() as { id: number }[];
    expect(list.some((a) => a.id === assessmentB)).toBe(false);
  });
});

describe("roles", () => {
  test("an auditor cannot change anything in their own organisation", async () => {
    const leaks: string[] = [];
    for (const route of apiRoutes()) {
      if (!route.path.includes(":orgId") || route.method === "GET") continue;
      // Raising and closing findings is the auditor's one write, tested separately below.
      if (route.path.includes("/audit-findings")) continue;
      const res = await call(route, { cookie: cookies.auditorA, orgId: orgA });
      if (res.status !== 403) leaks.push(`${route.method} ${route.path} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  test("an auditor can still read", () => {
    const req = Object.assign(new Request(`http://localhost/api/organisations/${orgA}/activities`, {
      headers: { cookie: `${SESSION_COOKIE}=${cookies.auditorA}` },
    }), { params: { orgId: String(orgA) } });
    expect(authorize("/api/organisations/:orgId/activities", "GET", req)).toBeNull();
  });

  test("an analyst cannot change members or departments, a manager can", () => {
    const at = (cookie: string, path: string) => authorize(path, "POST", Object.assign(
      new Request(`http://localhost/x`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${cookie}`, "content-type": "application/json" } }),
      { params: { orgId: String(orgA) } },
    ));
    expect(at(cookies.analystA, "/api/organisations/:orgId/members")?.status).toBe(403);
    expect(at(cookies.analystA, "/api/organisations/:orgId/departments")?.status).toBe(403);
    expect(at(cookies.managerA, "/api/organisations/:orgId/members")).toBeNull();
    expect(at(cookies.analystA, "/api/organisations/:orgId/activities")).toBeNull();
  });

  test("an auditor raises and closes findings; an analyst cannot raise them", async () => {
    const activityId = createActivity(orgA, { ref: "AUD-1", name: "Audited", record_type: "controller", questionnaire_version: "test" }, "test");
    const send = (method: string, path: string, cookie: string, payload: unknown, params: Record<string, string>) => {
      const route = apiRoutes().find((r) => r.path === path && r.method === method)!;
      const concrete = path.replace(/:(\w+)/g, (_, n: string) => params[n]!);
      const req = Object.assign(new Request(`http://localhost${concrete}`, {
        method, headers: { cookie: `${SESSION_COOKIE}=${cookie}`, "content-type": "application/json" }, body: JSON.stringify(payload),
      }), { params });
      return Promise.resolve(route.handler(req)) as Promise<Response>;
    };
    const base = "/api/organisations/:orgId/activities/:activityId/audit-findings";
    const params = { orgId: String(orgA), activityId: String(activityId) };
    const finding = { severity: "high", text: "Retention period is not justified anywhere." };

    expect((await send("POST", base, cookies.analystA, finding, params)).status).toBe(403);
    const raised = await send("POST", base, cookies.auditorA, finding, params);
    expect(raised.status).toBe(200);
    const { id } = await raised.json() as { id: number };

    const closed = await send("PATCH", `${base}/:findingId`, cookies.auditorA, { status: "closed" }, { ...params, findingId: String(id) });
    expect(((await closed.json()) as { status: string }).status).toBe("closed");
    // The exception covers findings only: the auditor still cannot touch the activity itself.
    expect((await send("PATCH", "/api/organisations/:orgId/activities/:activityId", cookies.auditorA, { name: "x" }, params)).status).toBe(403);
  });

  test("the overview is hidden from auditors", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/organisations/:orgId/overview" && r.method === "GET")!;
    expect((await call(route, { cookie: cookies.auditorA, orgId: orgA })).status).toBe(403);
    expect((await call(route, { cookie: cookies.analystA, orgId: orgA })).status).toBe(200);
  });

  test("only firm administrators reach admin routes", async () => {
    const adminRoutes = apiRoutes().filter((r) => r.path.startsWith("/api/admin/") || r.path === "/api/usage");
    expect(adminRoutes.length).toBeGreaterThan(0);
    for (const route of adminRoutes) {
      expect((await call(route, { cookie: cookies.managerA })).status).toBe(403);
    }
  });

  test("a temporary password must be changed before anything else", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/organisations/:orgId/activities" && r.method === "GET")!;
    expect((await call(route, { cookie: cookies.temp, orgId: orgA })).status).toBe(403);
    const me = apiRoutes().find((r) => r.path === "/api/auth/me")!;
    expect((await call(me, { cookie: cookies.temp })).status).toBe(200);
  });
});

describe("request forgery", () => {
  test("a state-changing request that is not JSON is refused even with a valid session", async () => {
    const route = apiRoutes().find((r) => r.path === "/api/organisations/:orgId/activities" && r.method === "POST")!;
    expect((await call(route, { cookie: cookies.managerA, orgId: orgA, json: false })).status).toBe(415);
  });
});
