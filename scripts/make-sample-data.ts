#!/usr/bin/env bun
/**
 * Generates a sample data set to try the scanner against: a file share, some loose files, and a
 * SQLite database.
 *
 * Everything here is synthetic. The identifiers are generated to satisfy the same checksums the real
 * ones use (so the detectors treat them as genuine) but they are not issued to anybody. Do not put
 * real personal data in here.
 */
import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { luhn, verhoeff } from "../scanner/detect.ts";

const root = process.argv[2] ?? "sample-data";

const rand = (n: number) => Math.floor(Math.random() * n);
const pick = <T>(xs: T[]) => xs[rand(xs.length)];

/** 12 digits whose Verhoeff check digit is correct — the shape of an Aadhaar number, issued to nobody. */
function fakeAadhaar(): string {
  const body = String(2 + rand(8)) + Array.from({ length: 10 }, () => rand(10)).join("");
  for (let d = 0; d < 10; d++) if (verhoeff(body + d)) return body + d;
  return fakeAadhaar();
}

function fakePan(): string {
  const L = () => String.fromCharCode(65 + rand(26));
  return `${L()}${L()}${L()}${pick(["P", "C", "H", "F", "A", "T"])}${L()}${String(1000 + rand(9000))}${L()}`;
}

function fakeCard(): string {
  const body = "4" + Array.from({ length: 14 }, () => rand(10)).join("");
  for (let d = 0; d < 10; d++) if (luhn(body + d)) return body + d;
  return fakeCard();
}

const fakeMobile = () => String(6 + rand(4)) + Array.from({ length: 9 }, () => rand(10)).join("");
const FIRST = ["Priya", "Rahul", "Anita", "Vikram", "Meera", "Arun", "Divya", "Suresh", "Kavya", "Nithin"];
const LAST = ["Menon", "Nair", "Varghese", "Pillai", "Kurup", "Iyer", "Thomas", "Rajan"];
const fakeName = () => `${pick(FIRST)} ${pick(LAST)}`;
const fakeEmail = (name: string) => `${name.toLowerCase().replace(" ", ".")}@example.com`;
const fakeDob = () => `${1960 + rand(45)}-${String(1 + rand(12)).padStart(2, "0")}-${String(1 + rand(28)).padStart(2, "0")}`;

const rows = (n: number, fn: (i: number) => string) => Array.from({ length: n }, (_, i) => fn(i)).join("\n");

console.log(`Writing synthetic sample data to ${root}/\n`);

// --- a "branch KYC" share, the classic PII sprawl ---
await mkdir(join(root, "branch-kyc", "kerala"), { recursive: true });
await mkdir(join(root, "branch-kyc", "archive"), { recursive: true });
await mkdir(join(root, "hr", "payroll"), { recursive: true });
await mkdir(join(root, "hr", "recruitment"), { recursive: true });
await mkdir(join(root, "misc"), { recursive: true });

await Bun.write(
  join(root, "branch-kyc", "kerala", "customer_kyc_register.csv"),
  "customer_name,aadhaar_no,pan_no,mobile,date_of_birth,address\n" +
    rows(400, () => {
      const name = fakeName();
      return `${name},${fakeAadhaar()},${fakePan()},${fakeMobile()},${fakeDob()},"${rand(200)} MG Road, Kochi"`;
    }),
);

await Bun.write(
  join(root, "branch-kyc", "archive", "closed_loans_2014.csv"),
  "customer_name,aadhaar_no,loan_account_no,closed_on\n" +
    rows(250, () => `${fakeName()},${fakeAadhaar()},${String(100000000 + rand(899999999))},2014-0${1 + rand(9)}-12`),
);

await Bun.write(
  join(root, "branch-kyc", "kerala", "gold_valuation_notes.txt"),
  rows(30, (i) => `Appraisal ${i + 1}: customer ${fakeName()}, mobile ${fakeMobile()}, 22ct, ${10 + rand(90)}g`),
);

// A binary the scanner cannot parse — it should still be flagged by its name.
await Bun.write(join(root, "branch-kyc", "kerala", "APP-99213_aadhaar_scan.pdf"), "%PDF-1.4\nnot a real pdf\n");

// --- HR ---
await Bun.write(
  join(root, "hr", "payroll", "payroll_2026_08.csv"),
  "employee_name,pan_no,account_no,ifsc,salary,email\n" +
    rows(120, () => {
      const name = fakeName();
      return `${name},${fakePan()},${String(100000000 + rand(899999999))},HDFC0001234,${40000 + rand(200000)},${fakeEmail(name)}`;
    }),
);

await Bun.write(
  join(root, "hr", "recruitment", "applicants_2026.csv"),
  "full_name,email,mobile,notes\n" +
    rows(80, () => {
      const name = fakeName();
      return `${name},${fakeEmail(name)},${fakeMobile()},Applied for branch role`;
    }),
);

// --- decoys: things that look like identifiers but are not ---
await Bun.write(
  join(root, "misc", "invoices.csv"),
  "invoice_no,amount,vendor\n" + rows(50, (i) => `${String(4000000000000000 + i)},${1000 + rand(50000)},Acme Supplies`),
);
await Bun.write(join(root, "misc", "readme.txt"), "Build notes. Nothing personal in this file.");

// --- a database, so the database adapter gets exercised too ---
const dbPath = join(root, "lending.sqlite");
await Bun.write(dbPath, "");
const db = new Database(dbPath, { create: true });
db.exec(`
  CREATE TABLE customers (id INTEGER PRIMARY KEY, customer_name TEXT, aadhaar_number TEXT, pan_number TEXT, mobile TEXT, date_of_birth TEXT);
  CREATE TABLE loan_accounts (id INTEGER PRIMARY KEY, customer_id INTEGER, account_no TEXT, principal REAL, opened_on TEXT);
  CREATE TABLE repayments (id INTEGER PRIMARY KEY, account_no TEXT, card_number TEXT, amount REAL);
  CREATE TABLE audit_log (id INTEGER PRIMARY KEY, actor_email TEXT, client_ip TEXT, action TEXT, at TEXT);
`);
const insertCustomer = db.query("INSERT INTO customers (customer_name, aadhaar_number, pan_number, mobile, date_of_birth) VALUES (?, ?, ?, ?, ?)");
const insertLoan = db.query("INSERT INTO loan_accounts (customer_id, account_no, principal, opened_on) VALUES (?, ?, ?, ?)");
const insertRepayment = db.query("INSERT INTO repayments (account_no, card_number, amount) VALUES (?, ?, ?)");
const insertAudit = db.query("INSERT INTO audit_log (actor_email, client_ip, action, at) VALUES (?, ?, ?, ?)");
db.transaction(() => {
  for (let i = 0; i < 300; i++) {
    insertCustomer.run(fakeName(), fakeAadhaar(), fakePan(), fakeMobile(), fakeDob());
    insertLoan.run(i + 1, String(100000000 + rand(899999999)), 50000 + rand(500000), "2026-01-15");
    insertRepayment.run(String(100000000 + rand(899999999)), fakeCard(), 5000 + rand(20000));
    insertAudit.run(fakeEmail(fakeName()), `10.0.${rand(255)}.${rand(255)}`, "loan.view", "2026-08-01T10:00:00Z");
  }
})();
db.close();

console.log(`Done. Try:

  bun run scan -- --path ${root} --out report.json
  bun run scan -- --db sqlite:${dbPath} --out db-report.json

Then import either report under Discovery. Everything in ${root}/ is synthetic.`);
