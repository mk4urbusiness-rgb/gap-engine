import { z } from "zod";
import respondPage from "../../public/respond.html";
import * as svc from "../ropa-service.ts";
import * as ropa from "../store/ropa.ts";
import * as evaluation from "../store/evaluation.ts";
import { applyTransition } from "./ropa.ts";
import { HttpError, body, handle, validateValue, type Req } from "./shared.ts";

/**
 * The only routes reachable without the consultant console. A token grants access to exactly one
 * activity in one role: it never exposes the rest of the organisation, and it is matched by hash.
 */

const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 20;
const attempts = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const nowMs = Date.now();
  const entry = attempts.get(ip);
  if (!entry || entry.resetAt < nowMs) {
    attempts.set(ip, { count: 1, resetAt: nowMs + WINDOW_MS });
    return;
  }
  entry.count++;
  if (entry.count > MAX_ATTEMPTS) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
}

/** Resolves the token and rejects anything expired, revoked or unknown — without saying which. */
function requireAssignment(req: Req) {
  rateLimit(req);
  const view = svc.assignmentView(req.params.token);
  if (!view.ok) throw new HttpError(403, view.error);
  return view;
}

export const tokenRoutes = {
  // The page itself; the token stays in the URL fragment handled client-side.
  "/r/:token": respondPage,

  "/api/respond/:token": {
    GET: handle((req) => {
      const view = requireAssignment(req);
      ropa.touchAssignment(view.assignment.id);
      if (view.activity.status === "assigned") {
        applyTransition(view.activity.id, "open", view.assignment.person_email, { role: view.assignment.role });
        return svc.assignmentView(req.params.token);
      }
      return view;
    }),
  },

  "/api/respond/:token/answers/:qid": {
    PUT: handle(async (req) => {
      const view = requireAssignment(req);
      if (view.assignment.role !== "process_owner") {
        throw new HttpError(403, "This link is for review and sign-off, not for editing answers.");
      }
      if (!["assigned", "in_progress", "needs_update"].includes(view.activity.status)) {
        throw new HttpError(409, "This record has been submitted and can no longer be edited from this link.");
      }
      const q = view.questions.find((x) => x.id === req.params.qid);
      if (!q) throw new HttpError(404, "Unknown question");
      const b = await body(req, z.object({
        value: z.union([z.string(), z.array(z.string()), z.null()]),
        unknown: z.boolean().default(false),
      }));
      const value = b.unknown ? null : validateValue(q, b.value);
      ropa.saveActivityAnswer(view.activity.id, q.id, value, b.unknown, "manual", view.assignment.person_email);
      const fresh = svc.assignmentView(req.params.token);
      return fresh.ok ? { completeness: fresh.completeness } : { ok: true };
    }),
  },

  "/api/respond/:token/submit": {
    POST: handle((req) => {
      const view = requireAssignment(req);
      const result = applyTransition(view.activity.id, "submit", view.assignment.person_email, { role: view.assignment.role });
      ropa.setAssignmentStatus(view.assignment.id, "done");
      return result;
    }),
  },

  "/api/respond/:token/sign": {
    POST: handle(async (req) => {
      const view = requireAssignment(req);
      if (!view.is_signing_authority) {
        throw new HttpError(403, `Only the designated signing authority${view.signing_authority ? ` (${view.signing_authority.name})` : ""} can sign this record.`);
      }
      const b = await body(req, z.object({ statement: z.string().trim().min(20, "Record what you are confirming") }));
      const result = applyTransition(view.activity.id, "sign", view.assignment.person_email, { role: "signing_authority" });
      ropa.addSignoff(view.activity.id, {
        assignment_id: view.assignment.id,
        person_name: view.assignment.person_name,
        person_email: view.assignment.person_email,
        statement: b.statement,
        version_hash: ropa.currentHash(view.activity.id),
        via: "token",
      });
      ropa.setAssignmentStatus(view.assignment.id, "done");
      return result;
    }),
  },

  /** The process owner answers an auditor's finding; the auditor then closes it from the console. */
  "/api/respond/:token/findings/:findingId": {
    POST: handle(async (req) => {
      const view = requireAssignment(req);
      if (view.assignment.role !== "process_owner") throw new HttpError(403, "Findings are answered by the process owner.");
      const finding = evaluation.getFinding(Number(req.params.findingId));
      if (!finding || finding.activity_id !== view.activity.id) throw new HttpError(404, "Finding not found");
      if (finding.status === "closed") throw new HttpError(409, "This finding is already closed.");
      const b = await body(req, z.object({ response: z.string().trim().min(10, "Explain what was done or why") }));
      evaluation.respondToFinding(finding.id, b.response, view.assignment.person_email);
      return { ok: true };
    }),
  },

  "/api/respond/:token/request-changes": {
    POST: handle(async (req) => {
      const view = requireAssignment(req);
      if (!["reviewer", "signing_authority"].includes(view.assignment.role)) {
        throw new HttpError(403, "This link cannot request changes.");
      }
      const b = await body(req, z.object({ note: z.string().trim().min(10, "Say what needs to change") }));
      return applyTransition(view.activity.id, "request_changes", view.assignment.person_email, { role: view.assignment.role, note: b.note });
    }),
  },
};
