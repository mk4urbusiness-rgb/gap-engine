import { z } from "zod";
import { COUNTRIES } from "../catalog/countries.ts";
import { DATA_CATEGORIES } from "../catalog/data-categories.ts";
import { ROPA_SECTIONS, ROPA_TEMPLATE_VERSION } from "../catalog/ropa-questions.ts";
import { auditOrg, db, latestOrgReview, saveOrgReview, usageSummary } from "../db.ts";
import { checkCompleteness } from "../engine/ropa.ts";
import { assessFlow } from "../engine/residency.ts";
import { canTransition, type WorkflowAction } from "../engine/workflow.ts";
import { allowedValuesFor, parseAssets, parsePeople, peopleFromTasks, suggestAssets, suggestionToAnswers } from "../engine/seeding.ts";
import { getAnswers, listTasks } from "../db.ts";
import { hashInput } from "../llm/client.ts";
import * as llm from "../llm/ropa-tasks.ts";
import * as discovery from "../store/discovery.ts";
import * as svc from "../ropa-service.ts";
import * as ropa from "../store/ropa.ts";
import { getDepartment } from "../store/org-structure.ts";
import * as evaluation from "../store/evaluation.ts";
import type { ActivityStatus, AssignmentRole, RecordType } from "../types.ts";
import { HttpError, actorOf, body, handle, validateValue, type Req } from "./shared.ts";
import { roleOf, userOf } from "../auth/guard.ts";
import { accessibleOrganisationIds, setMembership } from "../store/auth.ts";

const orgOf = (req: Req) => {
  const id = Number(req.params.orgId);
  if (!ropa.getOrganisation(id)) throw new HttpError(404, "Organisation not found");
  return id;
};

const activityOf = (req: Req, orgId: number) => {
  const a = ropa.getActivity(Number(req.params.activityId));
  if (!a || a.organisation_id !== orgId) throw new HttpError(404, "Activity not found");
  return a;
};

/** Nested ids must belong to the organisation in the URL, not merely exist. */
const ownedBy = (table: string, id: number, orgId: number) => {
  const r = db.query(`SELECT organisation_id AS org FROM ${table} WHERE id = ?`).get(id) as { org: number } | null;
  if (!r || r.org !== orgId) throw new HttpError(404, "Not found");
  return id;
};
const assetOf = (req: Req, orgId: number) => ownedBy("assets", Number(req.params.assetId), orgId);
const flowOf = (req: Req, orgId: number) => ownedBy("data_flows", Number(req.params.flowId), orgId);
const assignmentOf = (req: Req, orgId: number) => {
  const id = Number(req.params.assignmentId);
  const r = db.query(`SELECT act.organisation_id AS org FROM assignments a
    JOIN processing_activities act ON act.id = a.activity_id WHERE a.id = ?`).get(id) as { org: number } | null;
  if (!r || r.org !== orgId) throw new HttpError(404, "Not found");
  return id;
};

/** Activities hang off sub-departments of the same organisation. */
const subDepartmentIn = (departmentId: number, orgId: number) => {
  const d = getDepartment(departmentId);
  if (!d || d.organisation_id !== orgId) throw new HttpError(404, "Department not found");
  if (d.parent_id === null) throw new HttpError(400, "Choose a sub-department, not a top-level department.");
  return d;
};

const RiskBody = z.object({
  title: z.string().trim().min(3),
  description: z.string().nullish(),
  likelihood: z.number().int().min(1).max(5),
  impact: z.number().int().min(1).max(5),
  treatment: z.enum(["mitigate", "accept", "transfer", "avoid"]).default("mitigate"),
  treatment_plan: z.string().nullish(),
  owner: z.string().nullish(),
});

const RECORD_TYPES = ["controller", "processor", "joint_controller", "unknown"] as const;
/** Links are for process owners and the signing authority; review is done by signed-in staff. */
const ROLES = ["process_owner", "signing_authority"] as const;

/** Applies a workflow action, enforcing the state machine and the completeness gate. */
export function applyTransition(
  activityId: number, action: WorkflowAction, actor: string,
  opts: { role?: AssignmentRole; note?: string } = {},
) {
  const state = svc.activityState(activityId)!;
  // At the approval step, list everything still outstanding at once rather than the first thing found.
  if (action === "approve" && state.activity.status === "evaluation" && state.approval.blockers.length) {
    throw new HttpError(409, "This activity is not ready for approval.", { blockers: state.approval.blockers });
  }
  const check = canTransition(action, state.activity.status, {
    role: opts.role, complete: state.completeness.complete, recordType: state.activity.record_type,
  });
  if (!check.ok) throw new HttpError(409, check.error!, { missing: state.completeness.missing });
  if (action === "approve" && state.approval.blockers.length) {
    throw new HttpError(409, "This activity is not ready for approval.", { blockers: state.approval.blockers });
  }
  ropa.setActivityFields(activityId, { status: check.to as ActivityStatus }, actor);
  if (action === "approve") {
    ropa.setActivityFields(activityId, { approved_by: actor, approved_at: new Date().toISOString(), approval_comment: opts.note ?? null }, actor);
  }
  if (action === "submit" || action === "approve" || action === "sign") {
    ropa.snapshotActivity(activityId, opts.note ?? `${action} by ${actor}`, actor);
  }
  return { status: check.to };
}

export const ropaRoutes = {
  "/api/ropa/meta": {
    GET: handle(() => ({
      sections: ROPA_SECTIONS,
      template_version: ROPA_TEMPLATE_VERSION,
      countries: COUNTRIES,
      data_categories: DATA_CATEGORIES,
      record_types: RECORD_TYPES,
      roles: ROLES,
      asset_kinds: ["application", "database", "file_share", "endpoint", "saas", "cloud_storage", "physical"],
    })),
  },

  /** What the model has cost, by task and by client. */
  "/api/usage": {
    GET: handle((req) => {
      const url = new URL(req.url);
      const org = url.searchParams.get("organisation_id");
      return usageSummary(org ? Number(org) : undefined);
    }),
  },

  // ---------- organisations ----------
  "/api/organisations": {
    GET: handle((req) => {
      const allowed = accessibleOrganisationIds(userOf(req)!);
      const all = ropa.listOrganisations() as { id: number }[];
      return allowed === "all" ? all : all.filter((o) => allowed.includes(o.id));
    }),
    POST: handle(async (req) => {
      const user = userOf(req)!;
      // Only the consulting firm onboards new client organisations.
      if (!user.is_firm) throw new HttpError(403, "Only firm users can create organisations.");
      const b = await body(req, z.object({
        name: z.string().trim().min(1),
        legal_entity_name: z.string().optional(),
        country: z.string().optional(),
      }));
      const org = ropa.createOrganisation(b.name, actorOf(req), b);
      if (!user.is_admin) setMembership(user.id, org.id, "privacy_manager", user.email);
      return org;
    }),
  },

  "/api/organisations/:orgId": {
    GET: handle((req) => {
      const id = orgOf(req);
      return {
        organisation: ropa.getOrganisation(id),
        assessments: ropa.assessmentsForOrg(id),
        counts: {
          activities: ropa.listActivities(id).length,
          assets: ropa.listAssets(id).length,
          people: ropa.listPeople(id).length,
          flows: ropa.listFlows(id).length,
        },
      };
    }),
    PATCH: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({ name: z.string().optional(), legal_entity_name: z.string().optional(), country: z.string().optional() }));
      ropa.updateOrganisation(id, b);
      auditOrg(id, actorOf(req), "organisation.update", b);
      return { ok: true };
    }),
  },

  // ---------- people, assets, third parties ----------
  "/api/organisations/:orgId/people": {
    GET: handle((req) => ropa.listPeople(orgOf(req))),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        name: z.string().trim().min(1),
        email: z.string().trim().email(),
        department: z.string().optional(),
        job_title: z.string().optional(),
      }));
      return { id: ropa.upsertPerson(id, b, actorOf(req)) };
    }),
  },

  "/api/organisations/:orgId/assets": {
    GET: handle((req) => ropa.listAssets(orgOf(req))),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        name: z.string().trim().min(1),
        kind: z.string(),
        vendor: z.string().nullish(),
        hosting: z.string().nullish(),
        provider: z.string().nullish(),
        region: z.string().nullish(),
        country: z.string().nullish(),
        is_third_party: z.boolean().default(false),
        description: z.string().nullish(),
      }));
      return { id: ropa.createAsset(id, { ...b, is_third_party: b.is_third_party ? 1 : 0 } as never, actorOf(req)) };
    }),
  },

  "/api/organisations/:orgId/assets/:assetId": {
    PATCH: handle(async (req) => {
      const org = orgOf(req);
      const assetId = assetOf(req, org);
      const b = await body(req, z.record(z.string(), z.unknown()));
      ropa.updateAsset(assetId, b as never, actorOf(req));
      return { ok: true };
    }),
    DELETE: handle((req) => {
      const org = orgOf(req);
      ropa.deleteAsset(assetOf(req, org), actorOf(req));
      return { ok: true };
    }),
  },

  /** Bulk import and suggestions — the alternative to typing an inventory in by hand. */
  "/api/organisations/:orgId/people/import": {
    POST: handle(async (req) => {
      const id = orgOf(req);
      const actor = actorOf(req);
      const b = await body(req, z.object({ text: z.string().optional(), include_task_assignees: z.boolean().default(false) }));
      const parsed = b.text ? parsePeople(b.text) : { people: [], skipped: [] };
      const people = [...parsed.people];
      if (b.include_task_assignees) {
        const assessments = ropa.assessmentsForOrg(id);
        const fromTasks = assessments.flatMap((a) => peopleFromTasks(listTasks(a.id) as { assignee: string | null }[]));
        for (const p of fromTasks) if (!people.some((x) => x.email === p.email)) people.push(p);
      }
      for (const p of people) ropa.upsertPerson(id, p, actor);
      return { imported: people.length, skipped: parsed.skipped };
    }),
  },

  "/api/organisations/:orgId/assets/import": {
    POST: handle(async (req) => {
      const id = orgOf(req);
      const actor = actorOf(req);
      const b = await body(req, z.object({ text: z.string().min(1) }));
      const { assets, skipped } = parseAssets(b.text);
      const existing = new Set(ropa.listAssets(id).map((a) => a.name.toLowerCase()));
      let imported = 0;
      for (const a of assets) {
        if (existing.has(a.name.toLowerCase())) continue;
        ropa.createAsset(id, a as never, actor);
        imported++;
      }
      return { imported, duplicates: assets.length - imported, skipped };
    }),
  },

  "/api/organisations/:orgId/assets/suggest": {
    GET: handle((req) => {
      const id = orgOf(req);
      const assessments = ropa.assessmentsForOrg(id);
      if (!assessments.length) return { suggestions: [], reason: "No assessment is linked to this organisation yet." };
      const answers = getAnswers(assessments[0].id);
      const existing = new Set(ropa.listAssets(id).map((a) => a.name.toLowerCase()));
      return { suggestions: suggestAssets(answers).filter((s) => !existing.has(s.name.toLowerCase())) };
    }),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const actor = actorOf(req);
      const b = await body(req, z.object({ names: z.array(z.string()).min(1) }));
      const assessments = ropa.assessmentsForOrg(id);
      if (!assessments.length) throw new HttpError(400, "No assessment is linked to this organisation");
      const suggestions = suggestAssets(getAnswers(assessments[0].id));
      const existing = new Set(ropa.listAssets(id).map((a) => a.name.toLowerCase()));
      let created = 0;
      for (const name of b.names) {
        const s = suggestions.find((x) => x.name === name);
        if (!s || existing.has(s.name.toLowerCase())) continue;
        ropa.createAsset(id, { name: s.name, kind: s.kind, provider: s.provider ?? null, hosting: s.hosting ?? null, country: s.country ?? null, description: s.description } as never, actor);
        created++;
      }
      return { created };
    }),
  },

  "/api/organisations/:orgId/third-parties": {
    GET: handle((req) => ropa.listThirdParties(orgOf(req))),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        name: z.string().trim().min(1),
        role: z.enum(["processor", "sub_processor", "joint_controller", "recipient"]),
        country: z.string().nullish(),
        dpa_in_place: z.boolean().default(false),
        dpa_reference: z.string().nullish(),
        notes: z.string().nullish(),
      }));
      return { id: ropa.createThirdParty(id, { ...b, dpa_in_place: b.dpa_in_place ? 1 : 0 } as never, actorOf(req)) };
    }),
  },

  // ---------- questionnaire customisation ----------
  "/api/organisations/:orgId/questionnaire": {
    GET: handle((req) => {
      const id = orgOf(req);
      return {
        questions: svc.questionsFor(id),
        overrides: ropa.getOverrides(id),
        custom: ropa.getCustomQuestions(id),
        sections: ROPA_SECTIONS,
        template_version: ROPA_TEMPLATE_VERSION,
      };
    }),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        question_id: z.string(),
        hidden: z.boolean().optional(),
        text_override: z.string().nullish(),
        extra_options: z.array(z.object({ value: z.string(), label: z.string() })).nullish(),
      }));
      ropa.setOverride(id, b.question_id, b, actorOf(req));
      return { ok: true };
    }),
  },

  "/api/organisations/:orgId/questionnaire/custom": {
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        question_id: z.string().trim().regex(/^[a-z0-9_]+$/, "Use lowercase letters, numbers and underscores"),
        section: z.string(),
        text: z.string().trim().min(5),
        help: z.string().nullish(),
        type: z.enum(["text", "single", "multi", "boolean"]),
        options: z.array(z.object({ value: z.string(), label: z.string() })).nullish(),
        maps_to: z.string().nullish(),
      }));
      if (b.type !== "text" && !b.options?.length) throw new HttpError(400, "Choice questions need options");
      if (svc.questionsFor(id).some((q) => q.id === b.question_id)) throw new HttpError(409, "A question with that id already exists");
      ropa.addCustomQuestion(id, { ...b, sort_order: 0 } as never, actorOf(req));
      return { ok: true };
    }),
    DELETE: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({ question_id: z.string() }));
      ropa.deleteCustomQuestion(id, b.question_id);
      return { ok: true };
    }),
  },

  // ---------- activities ----------
  "/api/organisations/:orgId/activities": {
    GET: handle((req) => {
      const state = svc.registerState(orgOf(req));
      // The register-wide AI review is the privacy team's working view, not audit evidence.
      return roleOf(req) === "auditor" ? { ...state, review: null, review_meta: null } : state;
    }),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const b = await body(req, z.object({
        ref: z.string().trim().min(1),
        name: z.string().trim().min(3),
        record_type: z.enum(RECORD_TYPES).default("controller"),
        department_id: z.number({ error: "Choose the sub-department this activity belongs to." }),
        process_owner: z.object({
          name: z.string().trim().min(1),
          email: z.string().trim().email(),
          due_date: z.string().nullish(),
        }).nullish(),
      }));
      const actor = actorOf(req);
      if (ropa.listActivities(id).some((a) => a.ref === b.ref)) throw new HttpError(409, `Reference ${b.ref} is already used`);
      const sub = subDepartmentIn(b.department_id, id);
      const activityId = ropa.createActivity(id, {
        ref: b.ref, name: b.name, record_type: b.record_type, department: sub.name, questionnaire_version: ROPA_TEMPLATE_VERSION,
      }, actor);
      ropa.setActivityDepartment(activityId, sub.id, actor);
      // The rough pick at creation is also the questionnaire's starting answer, confirmed or changed later.
      ropa.saveActivityAnswer(activityId, "ropa_department", `dept:${sub.id}`, false, "manual", actor);
      ropa.saveActivityAnswer(activityId, "ropa_record_type", b.record_type, false, "manual", actor);
      ropa.saveActivityAnswer(activityId, "ropa_name", b.name, false, "manual", actor);
      if (sub.hod_person_id) ropa.setActivityFields(activityId, { signing_authority_person_id: sub.hod_person_id }, actor);

      let link: { link: string; expires_at: string } | null = null;
      if (b.process_owner) {
        const personId = ropa.upsertPerson(id, { name: b.process_owner.name, email: b.process_owner.email, department: sub.name }, actor);
        const created = ropa.createAssignment(activityId, personId, "process_owner", { due_date: b.process_owner.due_date ?? null }, actor);
        ropa.setActivityFields(activityId, { status: "assigned" }, actor);
        link = { link: `/r/${created.token}`, expires_at: created.expires_at };
      }
      return { id: activityId, process_owner_link: link };
    }),
  },

  /** Propose the register from what the assessment, the asset list and any scan already know. */
  "/api/organisations/:orgId/activities/suggest": {
    GET: handle((req) => {
      const id = orgOf(req);
      const saved = latestOrgReview(id, "ropa_activity_suggestions");
      const existing = new Set(ropa.listActivities(id).map((a) => a.ref));
      if (!saved) return { suggestions: [], notes: [], generated_at: null };
      const output = saved.output as { activities: { ref: string }[]; notes: string[] };
      return {
        suggestions: output.activities.filter((a) => !existing.has(a.ref)),
        notes: output.notes,
        generated_at: saved.created_at,
        model: saved.model,
      };
    }),
    POST: handle(async (req) => {
      const id = orgOf(req);
      const actor = actorOf(req);
      const questions = svc.questionsFor(id);
      const assets = ropa.listAssets(id).map((a) => ({ name: a.name, kind: a.kind, country: a.country }));
      const clusters = discovery.listScans(id).flatMap((scan) =>
        discovery.listClusters(scan.id).map((c) => ({ store: c.name, data_types: c.data_types, suggested: c.suggested_activity })));
      const { data, model } = await llm.suggestActivities({
        context: svc.orgContext(id),
        allowedValues: allowedValuesFor(questions),
        existing: ropa.listActivities(id).map((a) => ({ ref: a.ref, name: a.name })),
        assets,
        discovery: clusters,
      });
      saveOrgReview(id, "ropa_activity_suggestions", hashInput({ assets, clusters }), data, model);
      auditOrg(id, actor, "ropa.llm_suggest_activities", { model, count: data.activities.length });
      return { suggestions: data.activities, notes: data.notes, model };
    }),
  },

  "/api/organisations/:orgId/activities/suggest/accept": {
    POST: handle(async (req) => {
      const id = orgOf(req);
      const actor = actorOf(req);
      const b = await body(req, z.object({ refs: z.array(z.string()).min(1) }));
      const saved = latestOrgReview(id, "ropa_activity_suggestions");
      if (!saved) throw new HttpError(400, "Generate suggestions first");
      const output = saved.output as { activities: Record<string, unknown>[] };
      const questions = svc.questionsFor(id);
      const taken = new Set(ropa.listActivities(id).map((a) => a.ref));

      const created: { ref: string; id: number; prefilled: number }[] = [];
      const skipped: string[] = [];
      for (const ref of b.refs) {
        const suggestion = output.activities.find((a) => a.ref === ref);
        if (!suggestion) { skipped.push(`${ref}: no longer in the suggestion list`); continue; }
        if (taken.has(ref)) { skipped.push(`${ref}: already used`); continue; }
        const recordType = (["controller", "processor", "joint_controller"] as const)
          .includes(suggestion.record_type as never) ? (suggestion.record_type as RecordType) : "controller";
        const activityId = ropa.createActivity(id, {
          ref,
          name: String(suggestion.name ?? ref),
          record_type: recordType,
          department: (suggestion.department as string) ?? null,
          questionnaire_version: ROPA_TEMPLATE_VERSION,
        }, actor);
        // Answers arrive as "inferred" so the department owner sees what was assumed on their behalf.
        const answers = suggestionToAnswers(suggestion, questions);
        for (const a of answers) ropa.saveActivityAnswer(activityId, a.question_id, a.value, false, "inferred", actor);
        taken.add(ref);
        created.push({ ref, id: activityId, prefilled: answers.length });
      }
      auditOrg(id, actor, "ropa.accept_suggestions", { created: created.map((c) => c.ref), skipped });
      return { created, skipped };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId": {
    GET: handle((req) => svc.activityState(activityOf(req, orgOf(req)).id)),
    PATCH: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const b = await body(req, z.object({
        name: z.string().optional(),
        department: z.string().nullish(),
        record_type: z.enum(RECORD_TYPES).optional(),
        review_due: z.string().nullish(),
        department_id: z.number().nullish(),
      }));
      const { department_id, ...fields } = b;
      if (department_id !== undefined) {
        if (department_id === null) ropa.setActivityDepartment(activity.id, null, actorOf(req));
        else ropa.setActivityDepartment(activity.id, subDepartmentIn(department_id, org).id, actorOf(req));
      }
      ropa.setActivityFields(activity.id, fields as never, actorOf(req));
      return { ok: true };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/answers/:qid": {
    PUT: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const q = svc.questionsFor(org).find((x) => x.id === req.params.qid);
      if (!q) throw new HttpError(404, "Unknown question");
      const b = await body(req, z.object({
        value: z.union([z.string(), z.array(z.string()), z.null()]),
        unknown: z.boolean().default(false),
        provenance: z.enum(["manual", "inferred"]).default("manual"),
      }));
      const value = b.unknown ? null : validateValue(q, b.value);
      ropa.saveActivityAnswer(activity.id, q.id, value, b.unknown, b.provenance, actor);
      const state = svc.activityState(activity.id)!;
      return { completeness: state.completeness };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/transition": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const b = await body(req, z.object({
        action: z.enum(["assign", "submit", "start_mapping", "finish_mapping", "request_changes", "approve", "reopen"]),
        note: z.string().optional(),
      }));
      const role = roleOf(req);
      if (b.action === "approve" && role !== "admin" && role !== "privacy_manager") {
        throw new HttpError(403, "Only a privacy manager can approve.");
      }
      return applyTransition(activity.id, b.action, actorOf(req), { note: b.note });
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/links": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const b = await body(req, z.object({
        asset_id: z.number().optional(),
        third_party_id: z.number().optional(),
        remove: z.boolean().default(false),
      }));
      if (b.asset_id) b.remove ? ropa.unlinkAsset(activity.id, b.asset_id) : ropa.linkAsset(activity.id, b.asset_id);
      if (b.third_party_id) ropa.linkThirdParty(activity.id, b.third_party_id);
      return { ok: true };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/draft": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const { description } = await body(req, z.object({ description: z.string().trim().min(40, "Describe the processing in a few sentences") }));
      const questions = svc.questionsFor(org);
      const { answers, open_questions, model } = await llm.draftActivity(description, questions);
      for (const a of answers) ropa.saveActivityAnswer(activity.id, a.question_id, a.value, false, "inferred", actor);
      auditOrg(org, actor, "ropa.llm_draft", { activity_id: activity.id, model, answered: answers.map((a) => a.question_id) });
      return { answered: answers.length, open_questions, rationales: answers.map((a) => ({ question_id: a.question_id, rationale: a.rationale, confidence: a.confidence })) };
    }),
  },

  // ---------- assignments ----------
  "/api/organisations/:orgId/activities/:activityId/assignments": {
    GET: handle((req) => ropa.listAssignments(activityOf(req, orgOf(req)).id)),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const b = await body(req, z.object({
        person: z.object({
          name: z.string().trim().min(1),
          email: z.string().trim().email(),
          department: z.string().optional(),
          job_title: z.string().optional(),
        }),
        role: z.enum(ROLES),
        due_date: z.string().nullish(),
        expires_in_days: z.number().int().min(1).max(365).default(30),
      }));
      const personId = ropa.upsertPerson(org, b.person, actor);
      if (b.role === "signing_authority" && personId !== activity.signing_authority_person_id) {
        throw new HttpError(400, "A signing link can only go to this activity's signing authority. Change the signing authority first.");
      }
      const created = ropa.createAssignment(activity.id, personId, b.role, { due_date: b.due_date, expires_in_days: b.expires_in_days }, actor);
      if (activity.status === "draft" || activity.status === "needs_update") {
        ropa.setActivityFields(activity.id, { status: "assigned" }, actor);
      }
      // The raw token is returned once; only its hash is stored.
      return { id: created.id, link: `/r/${created.token}`, expires_at: created.expires_at };
    }),
  },

  "/api/organisations/:orgId/assignments": {
    GET: handle((req) => ropa.openAssignments(orgOf(req))),
  },

  "/api/organisations/:orgId/assignments/:assignmentId": {
    DELETE: handle((req) => {
      const org = orgOf(req);
      ropa.revokeAssignment(assignmentOf(req, org), actorOf(req));
      return { ok: true };
    }),
  },

  /** Signing is done by the designated signing authority through their own link, never typed in here. */
  "/api/organisations/:orgId/activities/:activityId/signing-link": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      if (!activity.signing_authority_person_id) throw new HttpError(400, "Set the signing authority first.");
      const b = await body(req, z.object({ expires_in_days: z.number().int().min(1).max(365).default(30) }));
      const created = ropa.createAssignment(activity.id, activity.signing_authority_person_id, "signing_authority",
        { expires_in_days: b.expires_in_days }, actorOf(req));
      return { link: `/r/${created.token}`, expires_at: created.expires_at, person: ropa.getPerson(activity.signing_authority_person_id) };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/signing-authority": {
    PUT: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const b = await body(req, z.object({
        person_id: z.number().nullish(),
        person: z.object({ name: z.string().trim().min(1), email: z.string().trim().email() }).nullish(),
      }));
      let personId: number | null = null;
      if (b.person) personId = ropa.upsertPerson(org, b.person, actor);
      else if (b.person_id) {
        const p = ropa.getPerson(b.person_id);
        if (!p || p.organisation_id !== org) throw new HttpError(404, "Person not found");
        personId = p.id;
      }
      if (activity.status === "signed") throw new HttpError(409, "This activity is already signed. Reopen it to change who signs.");
      ropa.setActivityFields(activity.id, { signing_authority_person_id: personId }, actor);
      return { signing_authority: personId ? ropa.getPerson(personId) : null };
    }),
  },

  /** One activity as CSV, at any stage; anything unsigned is marked as a draft. */
  "/api/organisations/:orgId/activities/:activityId/export": {
    GET: handle((req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const signed = activity.status === "signed";
      const name = `${activity.ref}${signed ? "" : "-DRAFT"}.csv`.replace(/[^\w.-]/g, "_");
      return new Response(svc.art30Csv(org, [activity.ref]), {
        headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` },
      });
    }),
  },

  /** For "I don't know": a suggestion with reasons, applied only when a person accepts it. */
  "/api/organisations/:orgId/activities/:activityId/suggest-role": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const state = svc.activityState(activity.id)!;
      const { data } = await llm.suggestRecordType({ name: activity.name, fields: state.fields });
      return data;
    }),
  },

  // ---------- data flow mapping: ROPA -> assets -> flows ----------

  "/api/organisations/:orgId/activities/:activityId/map-flows": {
    GET: handle((req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const saved = latestOrgReview(org, `ropa_flowmap:${activity.id}`);
      return saved ? { ...saved.output, model: saved.model, created_at: saved.created_at } : null;
    }),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const state = svc.activityState(activity.id)!;
      // Answers only an AI inferred are passed separately, so anything built on them is flagged.
      const confirmed: Record<string, unknown> = {};
      const unconfirmed: Record<string, unknown> = {};
      for (const q of state.questions) {
        const a = activity.answers[q.id];
        if (!a || a.unknown || a.value === null || !q.maps_to) continue;
        (a.provenance === "inferred" ? unconfirmed : confirmed)[q.maps_to] = a.value;
      }
      const { data, model } = await llm.mapActivityFlows({
        activity: { ref: activity.ref, name: activity.name, record_type: activity.record_type, organisation_country: ropa.getOrganisation(org)?.country ?? null, answers: confirmed, unconfirmed_answers: unconfirmed },
        assets: ropa.listAssets(org).map((a) => ({ id: a.id, name: a.name, kind: a.kind, country: a.country })),
        third_parties: ropa.listThirdParties(org).map((t) => ({ id: t.id, name: t.name, role: t.role, country: t.country })),
        discovery: discovery.listScans(org).flatMap((sc) => discovery.listClusters(sc.id).map((c) => ({ store: c.name, data_types: c.data_types }))),
        allowedCategories: (Array.isArray(state.fields.data_categories) ? state.fields.data_categories : []) as string[],
      });
      // Existing ids the model returns must really exist in this organisation.
      const assetIds = new Set(ropa.listAssets(org).map((a) => a.id));
      const partyIds = new Set(ropa.listThirdParties(org).map((t) => t.id));
      const cleaned = {
        ...data,
        assets: data.assets.map((a) => ({ ...a, existing_id: a.existing_id && assetIds.has(a.existing_id) ? a.existing_id : null })),
        third_parties: data.third_parties.map((t) => ({ ...t, existing_id: t.existing_id && partyIds.has(t.existing_id) ? t.existing_id : null })),
      };
      saveOrgReview(org, `ropa_flowmap:${activity.id}`, hashInput(activity.answers), cleaned, model);
      auditOrg(org, actor, "ropa.llm_map_flows", { activity_id: activity.id, model, assets: data.assets.length, flows: data.flows.length });
      return cleaned;
    }),
  },

  /** Accept the proposal, with edits. Nothing is created that the analyst did not tick. */
  "/api/organisations/:orgId/activities/:activityId/map-flows/accept": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const COUNTRY = z.string().trim().min(2).max(5);
      const b = await body(req, z.object({
        assets: z.array(z.object({ name: z.string().trim().min(1), kind: z.string(), country: COUNTRY.nullish(), existing_id: z.number().nullish() })).default([]),
        third_parties: z.array(z.object({ name: z.string().trim().min(1), role: z.enum(["processor", "sub_processor", "joint_controller", "recipient"]), country: COUNTRY.nullish(), existing_id: z.number().nullish() })).default([]),
        flows: z.array(z.object({
          name: z.string().trim().min(1), source: z.string(), destination: z.string(),
          data_categories: z.array(z.string()).default([]), transfer_mechanism: z.string().nullish(),
          origin_country: COUNTRY, destination_country: COUNTRY,
        })).default([]),
      }));

      const byName = new Map<string, { kind: "asset" | "party"; id: number }>();
      const existingAssets = ropa.listAssets(org);
      const existingParties = ropa.listThirdParties(org);
      const norm = (n: string) => n.trim().toLowerCase();

      for (const a of b.assets) {
        let id = a.existing_id && existingAssets.some((x) => x.id === a.existing_id) ? a.existing_id : null;
        id ??= existingAssets.find((x) => norm(x.name) === norm(a.name))?.id ?? null;
        if (!id) id = ropa.createAsset(org, { name: a.name, kind: a.kind, country: a.country ?? null, source: "manual", description: `From the data flow map of ${activity.ref}` } as never, actor);
        else if (a.country) ropa.updateAsset(id, { country: a.country } as never, actor);
        ropa.linkAsset(activity.id, id);
        byName.set(norm(a.name), { kind: "asset", id });
      }
      for (const t of b.third_parties) {
        let id = t.existing_id && existingParties.some((x) => x.id === t.existing_id) ? t.existing_id : null;
        id ??= existingParties.find((x) => norm(x.name) === norm(t.name))?.id ?? null;
        if (!id) id = ropa.createThirdParty(org, { name: t.name, role: t.role, country: t.country ?? null, dpa_in_place: 0, dpa_reference: null, notes: `From the data flow map of ${activity.ref}` }, actor);
        ropa.linkThirdParty(activity.id, id);
        byName.set(norm(t.name), { kind: "party", id });
      }
      // Fall back to existing inventory for endpoints that were not in this batch.
      for (const x of existingAssets) if (!byName.has(norm(x.name))) byName.set(norm(x.name), { kind: "asset", id: x.id });
      for (const x of existingParties) if (!byName.has(norm(x.name))) byName.set(norm(x.name), { kind: "party", id: x.id });

      const allowed = new Set(DATA_CATEGORIES.map((c) => c.id));
      const created: number[] = [];
      const skipped: string[] = [];
      for (const f of b.flows) {
        const src = byName.get(norm(f.source));
        const dst = byName.get(norm(f.destination));
        if (!dst) { skipped.push(`${f.name}: destination "${f.destination}" was not accepted`); continue; }
        created.push(ropa.createFlow(org, {
          activity_id: activity.id, name: f.name,
          source_asset_id: src?.kind === "asset" ? src.id : null,
          destination_asset_id: dst.kind === "asset" ? dst.id : null,
          destination_third_party_id: dst.kind === "party" ? dst.id : null,
          data_categories: f.data_categories.filter((c) => allowed.has(c)),
          transfer_mechanism: f.transfer_mechanism ?? null, frequency: null, volume_band: null,
          encryption_in_transit: 1, origin_country: f.origin_country.toUpperCase(), destination_country: f.destination_country.toUpperCase(), notes: null,
        } as never, actor));
      }
      return { created_flows: created.length, skipped, flows: svc.activityState(activity.id)!.flows };
    }),
  },

  // ---------- evaluation: DPIA decision, risks ----------

  "/api/organisations/:orgId/activities/:activityId/dpia": {
    PUT: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const b = await body(req, z.object({
        decision: z.enum(["required", "not_required"]),
        note: z.string().trim().min(10, "Record the reasoning in a sentence or two."),
      }));
      const screening = svc.activityState(activity.id)!.dpia.screening;
      // Going against the screening is allowed, but only with a reason on record.
      if (b.decision === "not_required" && screening.outcome === "required" && b.note.length < 40) {
        throw new HttpError(400, "The screening found a mandatory trigger. Explain in more detail why no DPIA is needed.");
      }
      ropa.setActivityFields(activity.id, {
        dpia_decision: b.decision, dpia_decision_note: b.note, dpia_triggers: JSON.stringify(screening.triggers),
        dpia_decided_by: actor, dpia_decided_at: new Date().toISOString(),
      }, actor);
      // The questionnaire's DPIA answer follows the decision, unless a DPIA is already further along.
      const current = activity.answers.ropa_dpia?.value;
      const next = b.decision === "not_required" ? "not_required"
        : current === "in_progress" || current === "completed" ? current : "required_not_done";
      if (next !== current) ropa.saveActivityAnswer(activity.id, "ropa_dpia", next, false, "manual", actor);
      return svc.activityState(activity.id)!.dpia;
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/risks": {
    GET: handle((req) => svc.activityState(activityOf(req, orgOf(req)).id)!.risks),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const b = await body(req, RiskBody);
      const id = evaluation.addRisk(org, activity.id, { ...b, status: "accepted", source: "manual" }, actorOf(req));
      return { id };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/risks/suggest": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const state = svc.activityState(activity.id)!;
      const { data } = await llm.suggestRisks({
        activity: { ref: activity.ref, name: activity.name, record_type: activity.record_type, fields: state.fields },
        flows: state.flows,
        dpia_triggers: state.dpia.screening.triggers,
      });
      // Suggestions arrive as "proposed": they count for nothing until an analyst accepts them.
      const ids = data.risks.map((r) => evaluation.addRisk(org, activity.id, {
        title: r.title, description: `${r.description}\n\nWhy: ${r.rationale}`, likelihood: r.likelihood, impact: r.impact,
        treatment: r.treatment, treatment_plan: r.treatment_plan, status: "proposed", source: "ai",
      }, actor));
      return { proposed: ids.length };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/risks/:riskId": {
    PATCH: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const risk = evaluation.getRisk(Number(req.params.riskId));
      if (!risk || risk.activity_id !== activity.id) throw new HttpError(404, "Risk not found");
      const b = await body(req, RiskBody.partial().extend({ status: z.enum(["proposed", "accepted", "rejected", "closed"]).optional() }));
      evaluation.updateRisk(risk.id, b as never, actorOf(req));
      return evaluation.getRisk(risk.id);
    }),
    DELETE: handle((req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const risk = evaluation.getRisk(Number(req.params.riskId));
      if (!risk || risk.activity_id !== activity.id) throw new HttpError(404, "Risk not found");
      evaluation.deleteRisk(risk.id, actorOf(req));
      return { ok: true };
    }),
  },

  // ---------- per-activity AI review, overview ----------

  "/api/organisations/:orgId/activities/:activityId/review": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const actor = actorOf(req);
      const state = svc.activityState(activity.id)!;
      const { data, model } = await llm.reviewActivity({
        activity: { ref: activity.ref, name: activity.name, record_type: activity.record_type, department: state.department, fields: state.fields },
        flows: state.flows,
        risks: state.risks.map((r) => ({ title: r.title, likelihood: r.likelihood, impact: r.impact, status: r.status, treatment: r.treatment })),
        dpia: state.dpia,
        findings: state.findings.map((f) => ({ severity: f.severity, text: f.text, status: f.status, response: f.response })),
      });
      saveOrgReview(org, `ropa_activity_review:${activity.id}`, svc.activityReviewHash(activity.id), data, model);
      auditOrg(org, actor, "ropa.llm_activity_review", { activity_id: activity.id, model });
      return data;
    }),
  },

  /** The privacy team's dashboard. Auditors see findings, not the team's working view. */
  "/api/organisations/:orgId/overview": {
    GET: handle((req) => {
      const org = orgOf(req);
      if (roleOf(req) === "auditor") throw new HttpError(403, "The overview is for the privacy team.");
      return svc.overview(org);
    }),
  },

  // ---------- auditor findings ----------

  "/api/organisations/:orgId/audit-findings": {
    GET: handle((req) => evaluation.listOrgFindings(orgOf(req))),
  },

  "/api/organisations/:orgId/activities/:activityId/audit-findings": {
    GET: handle((req) => evaluation.listFindings(activityOf(req, orgOf(req)).id)),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const role = roleOf(req);
      if (role !== "auditor" && role !== "admin" && role !== "privacy_manager") {
        throw new HttpError(403, "Findings are raised by the auditor.");
      }
      const b = await body(req, z.object({ severity: z.enum(["high", "medium", "low"]), text: z.string().trim().min(10) }));
      return { id: evaluation.raiseFinding(org, activity.id, b, actorOf(req)) };
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/audit-findings/:findingId": {
    PATCH: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const finding = evaluation.getFinding(Number(req.params.findingId));
      if (!finding || finding.activity_id !== activity.id) throw new HttpError(404, "Finding not found");
      const role = roleOf(req);
      if (role !== "auditor" && role !== "admin" && role !== "privacy_manager") {
        throw new HttpError(403, "Only the auditor closes findings.");
      }
      const b = await body(req, z.object({ status: z.enum(["open", "closed"]) }));
      evaluation.setFindingStatus(finding.id, b.status, actorOf(req));
      return evaluation.getFinding(finding.id);
    }),
  },

  // ---------- register review ----------
  "/api/organisations/:orgId/register/review": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const actor = actorOf(req);
      const state = svc.registerState(org);
      if (!state.activities.length) throw new HttpError(400, "Add at least one activity first");
      const payload = state.activities.map((a) => ({ ref: a.ref, name: a.name, record_type: a.record_type, department: a.department, fields: a.fields }));
      const { data, model } = await llm.reviewRegister(payload, svc.orgContext(org), state.contradictions);
      saveOrgReview(org, "ropa_register", hashInput(payload), data, model);
      auditOrg(org, actor, "ropa.llm_review", { model });
      return { ok: true };
    }),
  },

  // ---------- flows and residency ----------
  "/api/organisations/:orgId/flows": {
    GET: handle((req) => {
      const org = orgOf(req);
      return { flows: svc.flowsState(org), assets: ropa.listAssets(org), third_parties: ropa.listThirdParties(org), activities: ropa.listActivities(org).map((a) => ({ id: a.id, ref: a.ref, name: a.name })) };
    }),
    POST: handle(async (req) => {
      const org = orgOf(req);
      const b = await body(req, z.object({
        name: z.string().trim().min(3),
        activity_id: z.number().nullish(),
        source_asset_id: z.number().nullish(),
        destination_asset_id: z.number().nullish(),
        destination_third_party_id: z.number().nullish(),
        data_categories: z.array(z.string()).default([]),
        transfer_mechanism: z.string().nullish(),
        frequency: z.string().nullish(),
        volume_band: z.string().nullish(),
        encryption_in_transit: z.boolean().default(true),
        origin_country: z.string(),
        destination_country: z.string(),
        notes: z.string().nullish(),
      }));
      const id = ropa.createFlow(org, { ...b, encryption_in_transit: b.encryption_in_transit ? 1 : 0 } as never, actorOf(req));
      return { id };
    }),
  },

  "/api/organisations/:orgId/flows/:flowId": {
    DELETE: handle((req) => {
      const org = orgOf(req);
      ropa.deleteFlow(flowOf(req, org), actorOf(req));
      return { ok: true };
    }),
  },

  // ---------- transfer impact assessments ----------
  "/api/organisations/:orgId/flows/:flowId/tia": {
    GET: handle((req) => {
      const org = orgOf(req);
      return ropa.getTia(flowOf(req, org));
    }),
    PUT: handle(async (req) => {
      const org = orgOf(req);
      const flow = ropa.getFlow(Number(req.params.flowId));
      if (!flow || flow.organisation_id !== org) throw new HttpError(404, "Flow not found");
      const b = await body(req, z.object({
        status: z.enum(["draft", "in_review", "approved"]).optional(),
        law_review: z.string().optional(),
        government_access: z.string().optional(),
        safeguards: z.array(z.string()).optional(),
        supplementary_measures: z.array(z.string()).optional(),
        residual_risk: z.enum(["low", "medium", "high"]).optional(),
        conclusion: z.string().optional(),
        assessor: z.string().optional(),
        approver: z.string().optional(),
        approval_date: z.string().optional(),
        review_date: z.string().optional(),
      }));
      if (b.status === "approved" && (!b.approver && !ropa.getTia(flow.id)?.approver)) {
        throw new HttpError(422, "An approver must be named before a transfer impact assessment is approved");
      }
      ropa.upsertTia(org, flow.id, flow.destination_country, b as never, actorOf(req));
      return ropa.getTia(flow.id);
    }),
  },

  "/api/organisations/:orgId/flows/:flowId/tia/draft": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const actor = actorOf(req);
      const flow = ropa.getFlow(Number(req.params.flowId));
      if (!flow || flow.organisation_id !== org) throw new HttpError(404, "Flow not found");
      if (flow.origin_country === flow.destination_country) throw new HttpError(400, "This flow does not cross a border");
      const view = svc.flowsState(org).find((f) => f.flow.id === flow.id)!;
      const { data, model } = await llm.draftTia({
        origin: flow.origin_country,
        destination: flow.destination_country,
        data_categories: flow.data_categories,
        volume: flow.volume_band,
        recipient: view.destination,
        mechanism: flow.transfer_mechanism,
        residency: view.residency.results,
        context: svc.orgContext(org),
      });
      ropa.upsertTia(org, flow.id, flow.destination_country, { llm_draft: { ...data, model, drafted_at: new Date().toISOString() } } as never, actor);
      auditOrg(org, actor, "tia.llm_draft", { flow_id: flow.id, model });
      return data;
    }),
  },

  // ---------- exports ----------
  "/api/organisations/:orgId/register/export": {
    GET: handle((req) => {
      const org = orgOf(req);
      const url = new URL(req.url);
      if (url.searchParams.get("format") === "csv") {
        return new Response(svc.art30Csv(org), {
          headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="ropa-${org}.csv"` },
        });
      }
      return svc.art30Register(org);
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/versions/:version": {
    GET: handle((req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const v = ropa.getVersion(activity.id, Number(req.params.version));
      if (!v) throw new HttpError(404, "Version not found");
      return v;
    }),
  },

  "/api/organisations/:orgId/activities/:activityId/diff": {
    POST: handle(async (req) => {
      const org = orgOf(req);
      const activity = activityOf(req, org);
      const b = await body(req, z.object({ from: z.number(), to: z.number() }));
      const before = ropa.getVersion(activity.id, b.from);
      const after = ropa.getVersion(activity.id, b.to);
      if (!before || !after) throw new HttpError(404, "Version not found");
      const { data, model } = await llm.summariseDiff(before.snapshot, after.snapshot);
      auditOrg(org, actorOf(req), "ropa.llm_diff", { activity_id: activity.id, from: b.from, to: b.to, model });
      return data;
    }),
  },
};

/** Exposed for the residency preview in the flow form, before a flow is saved. */
export const residencyPreviewRoute = {
  "/api/residency/preview": {
    POST: handle(async (req) => {
      const b = await body(req, z.object({
        origin_country: z.string(),
        destination_country: z.string(),
        data_categories: z.array(z.string()).default([]),
        transfer_mechanism: z.string().nullish(),
        licences: z.array(z.string()).default([]),
      }));
      return assessFlow({ ...b, transfer_mechanism: b.transfer_mechanism ?? null });
    }),
  },
};

export { checkCompleteness, type RecordType };
