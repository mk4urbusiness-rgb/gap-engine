import { z } from "zod";
import { SESSION_COOKIE, readCookie, userOf } from "../auth/guard.ts";
import { auditOrg } from "../db.ts";
import * as auth from "../store/auth.ts";
import { getOrganisation } from "../store/ropa.ts";
import { HttpError, body, handle, type Req } from "./shared.ts";

const MIN_PASSWORD = 10;

// Per IP + email, so one person's typos cannot lock out a whole office behind one address.
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 10;
const attempts = new Map<string, { count: number; resetAt: number }>();

function limitLogin(req: Request, email: string) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const key = `${ip}|${email.toLowerCase()}`;
  const nowMs = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < nowMs) {
    attempts.set(key, { count: 1, resetAt: nowMs + WINDOW_MS });
    return;
  }
  entry.count++;
  if (entry.count > MAX_ATTEMPTS) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
}

function cookie(req: Request, value: string, maxAgeSeconds: number) {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

function withSession(req: Request, payload: unknown, token: string) {
  return Response.json(payload, { headers: { "set-cookie": cookie(req, token, 7 * 86_400) } });
}

function me(user: auth.User) {
  return {
    user: { id: user.id, email: user.email, name: user.name, is_firm: user.is_firm, is_admin: user.is_admin, must_change_password: user.must_change_password },
    memberships: auth.membershipsFor(user.id),
  };
}

const RoleSchema = z.enum(["privacy_manager", "privacy_analyst", "auditor"]);

export const authRoutes = {
  "/api/auth/login": {
    POST: handle(async (req) => {
      const b = await body(req, z.object({ email: z.string().trim().email(), password: z.string().min(1) }));
      limitLogin(req, b.email);
      const user = await auth.verifyPassword(b.email, b.password);
      if (!user) throw new HttpError(401, "Email or password is incorrect.");
      const { token } = auth.createSession(user.id);
      return withSession(req, me(user), token);
    }),
  },

  "/api/auth/logout": {
    POST: handle((req) => {
      auth.destroySession(readCookie(req, SESSION_COOKIE));
      return Response.json({ ok: true }, { headers: { "set-cookie": cookie(req, "", 0) } });
    }),
  },

  "/api/auth/me": {
    GET: handle((req) => me(userOf(req)!)),
  },

  "/api/auth/password": {
    POST: handle(async (req) => {
      const user = userOf(req)!;
      const b = await body(req, z.object({ current_password: z.string(), new_password: z.string() }));
      if (b.new_password.length < MIN_PASSWORD) throw new HttpError(400, `Use at least ${MIN_PASSWORD} characters.`);
      if (b.new_password === b.current_password) throw new HttpError(400, "Choose a password different from the current one.");
      if (!(await auth.verifyPassword(user.email, b.current_password))) throw new HttpError(401, "Current password is incorrect.");
      await auth.setPassword(user.id, b.new_password, false);
      // setPassword ends every session, including this one, so issue a fresh one.
      const { token } = auth.createSession(user.id);
      return withSession(req, me(auth.getUser(user.id)!), token);
    }),
  },

  // ---------- firm administration ----------

  "/api/admin/users": {
    GET: handle(() => auth.listUsers().map((u) => ({ ...u, memberships: auth.membershipsFor(u.id) }))),
    POST: handle(async (req) => {
      const actor = userOf(req)!;
      const b = await body(req, z.object({
        email: z.string().trim().email(),
        name: z.string().trim().min(1),
        is_admin: z.boolean().default(false),
      }));
      if (auth.getUserByEmail(b.email)) throw new HttpError(409, "An account with that email already exists.");
      const password = auth.temporaryPassword();
      const user = await auth.createUser({ ...b, password, is_firm: true }, actor.email);
      return { user, temporary_password: password };
    }),
  },

  "/api/admin/users/:userId": {
    PATCH: handle(async (req) => {
      const actor = userOf(req)!;
      const id = Number(req.params.userId);
      if (!auth.getUser(id)) throw new HttpError(404, "User not found");
      const b = await body(req, z.object({ disabled: z.boolean().optional(), reset_password: z.boolean().optional() }));
      if (b.disabled !== undefined) {
        if (id === actor.id) throw new HttpError(400, "You cannot disable your own account.");
        auth.setUserDisabled(id, b.disabled);
      }
      if (b.reset_password) {
        const password = auth.temporaryPassword();
        await auth.setPassword(id, password, true);
        return { temporary_password: password };
      }
      return { ok: true };
    }),
  },

  "/api/admin/users/:userId/grants": {
    POST: handle(async (req) => {
      const actor = userOf(req)!;
      const id = Number(req.params.userId);
      const user = auth.getUser(id);
      if (!user) throw new HttpError(404, "User not found");
      if (!user.is_firm) throw new HttpError(400, "Client accounts are managed from their organisation's Members page.");
      const b = await body(req, z.object({ organisation_id: z.number(), role: RoleSchema.nullable() }));
      if (!getOrganisation(b.organisation_id)) throw new HttpError(404, "Organisation not found");
      if (b.role === null) auth.removeMembership(id, b.organisation_id);
      else auth.setMembership(id, b.organisation_id, b.role, actor.email);
      auditOrg(b.organisation_id, actor.email, "member.firm_grant", { user_id: id, role: b.role });
      return { ok: true };
    }),
  },

  // ---------- an organisation's own members ----------

  "/api/organisations/:orgId/members": {
    GET: handle((req) => auth.membersOf(Number(req.params.orgId))),
    POST: handle(async (req) => {
      const actor = userOf(req)!;
      const orgId = Number(req.params.orgId);
      const b = await body(req, z.object({ email: z.string().trim().email(), name: z.string().trim().min(1), role: RoleSchema }));
      const existing = auth.getUserByEmail(b.email);
      if (existing) {
        // Client staff belong to exactly one organisation; only firm users span several.
        const elsewhere = auth.membershipsFor(existing.id).filter((m) => m.organisation_id !== orgId);
        if (!existing.is_firm && elsewhere.length) {
          throw new HttpError(409, "That address already belongs to another organisation's account.");
        }
        auth.setMembership(existing.id, orgId, b.role, actor.email);
        auditOrg(orgId, actor.email, "member.add", { user_id: existing.id, role: b.role });
        return { user: existing, temporary_password: null };
      }
      const password = auth.temporaryPassword();
      const user = await auth.createUser({ email: b.email, name: b.name, password, is_firm: false }, actor.email);
      auth.setMembership(user.id, orgId, b.role, actor.email);
      auditOrg(orgId, actor.email, "member.create", { user_id: user.id, role: b.role });
      return { user, temporary_password: password };
    }),
  },

  "/api/organisations/:orgId/members/:userId": {
    PATCH: handle(async (req) => {
      const actor = userOf(req)!;
      const orgId = Number(req.params.orgId);
      const id = Number(req.params.userId);
      if (!auth.membersOf(orgId).some((m) => m.id === id)) throw new HttpError(404, "Not a member of this organisation");
      const b = await body(req, z.object({ role: RoleSchema }));
      if (id === actor.id && b.role !== "privacy_manager" && !actor.is_admin) {
        throw new HttpError(400, "You cannot remove your own manager role.");
      }
      auth.setMembership(id, orgId, b.role, actor.email);
      auditOrg(orgId, actor.email, "member.role", { user_id: id, role: b.role });
      return { ok: true };
    }),
    DELETE: handle((req: Req) => {
      const actor = userOf(req)!;
      const orgId = Number(req.params.orgId);
      const id = Number(req.params.userId);
      if (id === actor.id) throw new HttpError(400, "You cannot remove yourself.");
      if (!auth.membersOf(orgId).some((m) => m.id === id)) throw new HttpError(404, "Not a member of this organisation");
      auth.removeMembership(id, orgId);
      auditOrg(orgId, actor.email, "member.remove", { user_id: id });
      return { ok: true };
    }),
  },
};
