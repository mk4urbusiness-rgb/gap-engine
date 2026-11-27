import { db, now } from "../db.ts";

export type OrgRole = "privacy_manager" | "privacy_analyst" | "auditor";
export const ORG_ROLES: OrgRole[] = ["privacy_manager", "privacy_analyst", "auditor"];

export interface User {
  id: number;
  email: string;
  name: string;
  is_firm: boolean;
  is_admin: boolean;
  must_change_password: boolean;
  disabled_at: string | null;
  last_login_at: string | null;
  created_at: string;
}

export interface Membership {
  organisation_id: number;
  organisation_name: string;
  role: OrgRole;
}

const SESSION_DAYS = 7;

const hydrate = (r: Record<string, unknown>): User => ({
  id: r.id as number,
  email: r.email as string,
  name: r.name as string,
  is_firm: !!r.is_firm,
  is_admin: !!r.is_admin,
  must_change_password: !!r.must_change_password,
  disabled_at: (r.disabled_at as string | null) ?? null,
  last_login_at: (r.last_login_at as string | null) ?? null,
  created_at: r.created_at as string,
});

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

/** A readable temporary password, shown once to whoever creates the account. */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

// ---------- users ----------

export async function createUser(
  u: { email: string; name: string; password: string; is_firm?: boolean; is_admin?: boolean; must_change_password?: boolean },
  createdBy: string,
): Promise<User> {
  const hash = await Bun.password.hash(u.password);
  const row = db.query(`INSERT INTO users (email, name, password_hash, is_firm, is_admin, must_change_password, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
    .get(u.email.toLowerCase().trim(), u.name.trim(), hash, u.is_firm ? 1 : 0, u.is_admin ? 1 : 0,
      u.must_change_password === false ? 0 : 1, createdBy, now()) as Record<string, unknown>;
  return hydrate(row);
}

export const getUser = (id: number) => {
  const r = db.query("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | null;
  return r ? hydrate(r) : null;
};

export const getUserByEmail = (email: string) => {
  const r = db.query("SELECT * FROM users WHERE email = ?").get(email.toLowerCase().trim()) as Record<string, unknown> | null;
  return r ? hydrate(r) : null;
};

export const listUsers = () =>
  (db.query("SELECT * FROM users ORDER BY is_firm DESC, name").all() as Record<string, unknown>[]).map(hydrate);

export const countUsers = () => (db.query("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;

// A real hash, so verifying against an unknown email costs the same as a known one and response
// time does not reveal which addresses have accounts.
let dummyHash: Promise<string> | null = null;
const timingDummy = () => (dummyHash ??= Bun.password.hash(crypto.randomUUID()));

export async function verifyPassword(email: string, password: string): Promise<User | null> {
  const r = db.query("SELECT * FROM users WHERE email = ?").get(email.toLowerCase().trim()) as Record<string, unknown> | null;
  const hash = (r?.password_hash as string | undefined) ?? (await timingDummy());
  const ok = await Bun.password.verify(password, hash).catch(() => false);
  if (!r || !ok || r.disabled_at) return null;
  db.query("UPDATE users SET last_login_at = ? WHERE id = ?").run(now(), r.id as number);
  return hydrate(r);
}

export async function setPassword(userId: number, password: string, mustChange: boolean) {
  const hash = await Bun.password.hash(password);
  db.query("UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?").run(hash, mustChange ? 1 : 0, userId);
  // A password change ends every other session for that user.
  db.query("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export function setUserDisabled(userId: number, disabled: boolean) {
  db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(disabled ? now() : null, userId);
  if (disabled) db.query("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

// ---------- sessions ----------

/** The raw token goes into the cookie only; the database keeps its hash. */
export function createSession(userId: number): { token: string; expires_at: string } {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  db.query("INSERT INTO sessions (user_id, token_hash, expires_at, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(userId, sha256(token), expires, now(), now());
  return { token, expires_at: expires };
}

export function resolveSession(token: string | null | undefined): User | null {
  if (!token) return null;
  const r = db.query(`SELECT u.*, s.id AS session_id, s.expires_at AS session_expires FROM sessions s
    JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha256(token)) as Record<string, unknown> | null;
  if (!r) return null;
  if ((r.session_expires as string) < now() || r.disabled_at) {
    db.query("DELETE FROM sessions WHERE id = ?").run(r.session_id as number);
    return null;
  }
  db.query("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now(), r.session_id as number);
  return hydrate(r);
}

export function destroySession(token: string | null | undefined) {
  if (token) db.query("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

// ---------- memberships ----------

export function setMembership(userId: number, organisationId: number, role: OrgRole, grantedBy: string) {
  db.query(`INSERT INTO memberships (user_id, organisation_id, role, granted_by, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, organisation_id) DO UPDATE SET role = excluded.role, granted_by = excluded.granted_by`)
    .run(userId, organisationId, role, grantedBy, now());
}

export const removeMembership = (userId: number, organisationId: number) =>
  db.query("DELETE FROM memberships WHERE user_id = ? AND organisation_id = ?").run(userId, organisationId);

export const membershipsFor = (userId: number): Membership[] =>
  db.query(`SELECT m.organisation_id, o.name AS organisation_name, m.role FROM memberships m
    JOIN organisations o ON o.id = m.organisation_id WHERE m.user_id = ? ORDER BY o.name`).all(userId) as Membership[];

export const membersOf = (organisationId: number) =>
  db.query(`SELECT u.id, u.email, u.name, u.is_firm, u.disabled_at, u.last_login_at, m.role, m.granted_by, m.created_at
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.organisation_id = ? ORDER BY u.name`).all(organisationId) as
    { id: number; email: string; name: string; is_firm: number; disabled_at: string | null; last_login_at: string | null; role: OrgRole; granted_by: string | null; created_at: string }[];

/**
 * The single access decision for organisation data. Firm admins see every organisation; everyone
 * else sees only organisations they hold a membership in, with that membership's role.
 */
export function roleIn(user: User, organisationId: number): OrgRole | "admin" | null {
  if (user.is_admin) return "admin";
  const r = db.query("SELECT role FROM memberships WHERE user_id = ? AND organisation_id = ?")
    .get(user.id, organisationId) as { role: OrgRole } | null;
  return r?.role ?? null;
}

export function accessibleOrganisationIds(user: User): number[] | "all" {
  if (user.is_admin) return "all";
  return membershipsFor(user.id).map((m) => m.organisation_id);
}
