import { z } from "zod";
import hodPage from "../../public/hod.html";
import { auditOrg } from "../db.ts";
import * as org from "../store/org-structure.ts";
import * as ropa from "../store/ropa.ts";
import { rateLimit } from "./token.ts";
import { applyTransition } from "./ropa.ts";
import * as svc from "../ropa-service.ts";
import { HttpError, actorOf, body, handle, type Req } from "./shared.ts";

const departmentOf = (req: Req) => {
  const d = org.getDepartment(Number(req.params.deptId));
  if (!d || d.organisation_id !== Number(req.params.orgId)) throw new HttpError(404, "Department not found");
  return d;
};

const subDepartmentOf = (req: Req) => {
  const d = departmentOf(req);
  if (d.parent_id === null) throw new HttpError(400, "HODs and activities belong to sub-departments, not top-level departments.");
  return d;
};

/** Converts store errors (depth, non-empty delete) into a 400 the UI can show. */
const tryStore = <T>(fn: () => T): T => {
  try { return fn(); } catch (e) { throw new HttpError(400, (e as Error).message); }
};

export const orgStructureRoutes = {
  "/api/organisations/:orgId/departments": {
    GET: handle((req) => org.departmentTree(Number(req.params.orgId))),
    POST: handle(async (req) => {
      const orgId = Number(req.params.orgId);
      const b = await body(req, z.object({ name: z.string().trim().min(1), parent_id: z.number().nullable().default(null) }));
      const exists = org.departmentTree(orgId).flatMap((d) => [d, ...d.children])
        .some((d) => d.parent_id === b.parent_id && d.name.toLowerCase() === b.name.toLowerCase());
      if (exists) throw new HttpError(409, "A department with that name already exists there.");
      return { id: tryStore(() => org.createDepartment(orgId, b.name, b.parent_id, actorOf(req))) };
    }),
  },

  "/api/organisations/:orgId/departments/:deptId": {
    PATCH: handle(async (req) => {
      const d = departmentOf(req);
      const actor = actorOf(req);
      const b = await body(req, z.object({
        name: z.string().trim().min(1).optional(),
        hod: z.object({ name: z.string().trim().min(1), email: z.string().trim().email() }).nullable().optional(),
      }));
      let hodId: number | null | undefined;
      if (b.hod === null) hodId = null;
      if (b.hod) {
        if (d.parent_id === null) throw new HttpError(400, "Set the HOD on a sub-department.");
        hodId = ropa.upsertPerson(d.organisation_id, { ...b.hod, department: d.name }, actor);
      }
      org.updateDepartment(d.id, { name: b.name, hod_person_id: hodId }, actor);
      return org.getDepartment(d.id);
    }),
    DELETE: handle((req) => {
      const d = departmentOf(req);
      tryStore(() => org.deleteDepartment(d.id, actorOf(req)));
      return { ok: true };
    }),
  },

  "/api/organisations/:orgId/departments/:deptId/hod-links": {
    GET: handle((req) => org.listHodLinks(subDepartmentOf(req).id)),
    POST: handle(async (req) => {
      const d = subDepartmentOf(req);
      if (!d.hod_person_id) throw new HttpError(400, "Name the sub-department's HOD first.");
      const b = await body(req, z.object({ expires_in_days: z.number().int().min(1).max(365).default(30) }));
      const { token, expires_at } = org.createHodLink(d.id, d.hod_person_id, b.expires_in_days, actorOf(req));
      // Shown once; only the hash is stored.
      return { link: `/h/${token}`, expires_at };
    }),
  },

  "/api/organisations/:orgId/departments/:deptId/hod-links/:linkId": {
    DELETE: handle((req) => {
      const d = subDepartmentOf(req);
      org.revokeHodLink(Number(req.params.linkId), d.id, actorOf(req));
      return { ok: true };
    }),
  },
};

// ---------- the HOD's own view, reached by link ----------

function requireHod(req: Req) {
  rateLimit(req);
  const r = org.resolveHodLink(req.params.token);
  if (!r.ok) throw new HttpError(403, r.error);
  const department = org.getDepartment(r.link.department_id)!;
  return { link: r.link, department };
}

export const hodRoutes = {
  "/h/:token": hodPage,

  "/api/hod/:token": {
    GET: handle((req) => {
      const { link, department } = requireHod(req);
      const parent = department.parent_id ? org.getDepartment(department.parent_id) : null;
      return {
        organisation_name: ropa.getOrganisation(department.organisation_id)?.name ?? "",
        department: { id: department.id, name: department.name, parent: parent?.name ?? null },
        hod: { name: link.person_name, email: link.person_email },
        activities: org.activitiesInDepartment(department.id).map(({ signing_authority_person_id, ...a }) => {
          const signer = signing_authority_person_id === link.person_id;
          if (!signer || a.status !== "approved") return { ...a, is_signing_authority: signer, can_sign: false };
          // What the HOD is putting their name to.
          const st = svc.activityState(a.id)!;
          return {
            ...a, is_signing_authority: true, can_sign: true,
            summary: {
              approved_by: st.activity.approved_by, approved_at: st.activity.approved_at, approval_comment: st.activity.approval_comment,
              dpia_decision: st.activity.dpia_decision, dpia_note: st.activity.dpia_decision_note,
              purpose: st.fields.purpose ?? null, data_categories: st.fields.data_categories ?? [],
              flows: st.flows.map((f) => ({ name: f.name, route: f.route, outcome: f.outcome })),
              risks: st.risks.filter((r) => r.status === "accepted").map((r) => ({ title: r.title, band: r.band, treatment_plan: r.treatment_plan })),
            },
          };
        }),
      };
    }),
  },

  /** The HOD signs an approved activity, but only where they are its signing authority. */
  "/api/hod/:token/sign": {
    POST: handle(async (req) => {
      const { link, department } = requireHod(req);
      const b = await body(req, z.object({
        activity_id: z.number(),
        statement: z.string().trim().min(20, "Record what you are confirming"),
      }));
      const activity = org.activitiesInDepartment(department.id).find((a) => a.id === b.activity_id);
      if (!activity) throw new HttpError(404, "Activity not found");
      if (activity.signing_authority_person_id !== link.person_id) {
        throw new HttpError(403, "You are not the signing authority for this activity.");
      }
      const result = applyTransition(activity.id, "sign", link.person_email, { role: "signing_authority" });
      ropa.addSignoff(activity.id, {
        assignment_id: null, person_name: link.person_name, person_email: link.person_email,
        statement: b.statement, version_hash: ropa.currentHash(activity.id), via: "hod_link",
      });
      return result;
    }),
  },

  /** The HOD hands an activity to a process owner, which mints that person's own link. */
  "/api/hod/:token/allocate": {
    POST: handle(async (req) => {
      const { link, department } = requireHod(req);
      const b = await body(req, z.object({
        activity_id: z.number(),
        name: z.string().trim().min(1),
        email: z.string().trim().email(),
        due_date: z.string().nullish(),
      }));
      // An activity outside this sub-department is indistinguishable from one that does not exist.
      if (!org.activitiesInDepartment(department.id).some((a) => a.id === b.activity_id)) {
        throw new HttpError(404, "Activity not found");
      }
      const actor = `hod:${link.person_email}`;
      const personId = ropa.upsertPerson(department.organisation_id, { name: b.name, email: b.email, department: department.name }, actor);
      const created = ropa.createAssignment(b.activity_id, personId, "process_owner", { due_date: b.due_date ?? null }, actor);
      const activity = ropa.getActivity(b.activity_id)!;
      if (activity.status === "draft" || activity.status === "needs_update") {
        ropa.setActivityFields(b.activity_id, { status: "assigned" }, actor);
      }
      auditOrg(department.organisation_id, actor, "department.hod_allocate", { activity_id: b.activity_id, person_id: personId });
      return { link: `/r/${created.token}`, expires_at: created.expires_at };
    }),
  },
};
