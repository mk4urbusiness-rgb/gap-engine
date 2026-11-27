#!/usr/bin/env bun
/**
 * Creates a firm administrator. Run this once after upgrading, or to recover access.
 *
 *   bun run create-admin -- --email you@firm.com --name "Your Name"
 *
 * A temporary password is generated and printed once; it must be changed at first sign-in.
 * Pass --reset to issue a new temporary password for an existing account instead.
 */
import { countUsers, createUser, getUserByEmail, setPassword, temporaryPassword } from "../src/store/auth.ts";
import { db } from "../src/db.ts";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const email = arg("email");
const name = arg("name");
const reset = args.includes("--reset");

if (!email) {
  console.error('Usage: bun run create-admin -- --email you@firm.com --name "Your Name" [--reset]');
  process.exit(1);
}

const password = temporaryPassword();
const existing = getUserByEmail(email);

if (existing) {
  if (!reset) {
    console.error(`An account for ${email} already exists. Use --reset to issue a new temporary password.`);
    process.exit(1);
  }
  await setPassword(existing.id, password, true);
  db.query("UPDATE users SET is_firm = 1, is_admin = 1, disabled_at = NULL WHERE id = ?").run(existing.id);
  console.log(`\nReset ${email} as a firm administrator.`);
} else {
  if (!name) {
    console.error("--name is required when creating an account.");
    process.exit(1);
  }
  await createUser({ email, name, password, is_firm: true, is_admin: true, must_change_password: true }, "create-admin script");
  console.log(`\nCreated firm administrator ${email}${countUsers() === 1 ? " (the first account)" : ""}.`);
}

console.log(`
  Temporary password:  ${password}

Sign in with it, and you will be asked to choose a new one. It is not stored anywhere in readable form.
`);
