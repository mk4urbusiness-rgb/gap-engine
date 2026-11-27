import { z } from "zod";
import { FRAMEWORKS, FRAMEWORK_BY_ID, LEGAL_DISCLAIMER } from "../catalog/frameworks.ts";
import { LAYER_B_BY_ID } from "../catalog/modulators.ts";
import { LAYER_A_BY_ID, LAYER_A_SECTIONS } from "../catalog/questions.ts";
import * as store from "../db.ts";
import { CATALOGS } from "../engine/modulation.ts";
import { validateExclusion } from "../engine/tailoring.ts";
import { MODEL, hashInput } from "../llm/client.ts";
import * as llm from "../llm/tasks.ts";
import * as svc from "../service.ts";
import { AnswerBody, HttpError, actorOf, body, handle, validateValue, type Req } from "../routes/shared.ts";
import { canAccessOrg, userOf } from "../auth/guard.ts";
import { accessibleOrganisationIds, setMembership } from "../store/auth.ts";

const idOf = (req: Req) => {
  const id = Number(req.params.id);
  if (!store.getAssessment(id)) throw new HttpError(404, "Assessment not found");
  return id;
};

const fwOf = (req: Req) => {
  const fw = req.params.fw;
  if (!CATALOGS[fw]) throw new HttpError(404, `No requirement catalog for ${fw}`);
  return fw;
};

const ExclusionBody = z.object({
  ref: z.string(),
  justification: z.string(),
  approver: z.string(),
  approval_date: z.string(),
  review_date: z.string(),
  accept_weak: z.boolean().default(false),
});

/** Gap assessment routes: questionnaire, applicability, frameworks, findings, report. */
export const assessmentRoutes = {
    "/api/meta": {
      GET: handle(() => ({
        sections: LAYER_A_SECTIONS,
        frameworks: FRAMEWORKS,
        model: MODEL,
        llm_key_present: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
        legal_disclaimer: LEGAL_DISCLAIMER,
      })),
    },

    "/api/assessments": {
      GET: handle((req) => {
        const allowed = accessibleOrganisationIds(userOf(req)!);
        const all = store.listAssessments() as { organisation_id: number | null }[];
        return allowed === "all" ? all : all.filter((a) => a.organisation_id !== null && allowed.includes(a.organisation_id));
      }),
      POST: handle(async (req) => {
        const user = userOf(req)!;
        const b = await body(req, z.object({ name: z.string().trim().min(1), organisation_id: z.number().nullish() }));
        if (b.organisation_id) {
          if (!canAccessOrg(req, b.organisation_id, true)) throw new HttpError(404, "Organisation not found");
          return store.createAssessment(b.name, actorOf(req), b.organisation_id);
        }
        // Without an organisation, a new one is created alongside — a firm action.
        if (!user.is_firm) throw new HttpError(403, "Choose one of your organisations.");
        const created = store.createAssessment(b.name, actorOf(req), null);
        if (!user.is_admin && created.organisation_id) setMembership(user.id, created.organisation_id, "privacy_manager", user.email);
        return created;
      }),
    },

    "/api/assessments/:id": {
      GET: handle((req) => store.getAssessment(idOf(req))),
      PATCH: handle(async (req) => {
        const id = idOf(req);
        const b = await body(req, z.object({ scope_statement: z.string().optional(), business_description: z.string().optional() }));
        store.updateAssessment(id, b);
        store.audit(id, actorOf(req), "assessment.update", b);
        return store.getAssessment(id);
      }),
    },

    // ---------- Layer A ----------
    "/api/assessments/:id/layer-a": { GET: handle((req) => svc.layerAState(idOf(req))) },

    "/api/assessments/:id/answers/:qid": {
      PUT: handle(async (req) => {
        const id = idOf(req);
        const actor = actorOf(req);
        const q = LAYER_A_BY_ID[req.params.qid] ?? LAYER_B_BY_ID[req.params.qid];
        if (!q) throw new HttpError(404, "Unknown question");
        const b = await body(req, AnswerBody);
        const value = b.unknown ? null : validateValue(q, b.value);
        store.saveAnswer(id, q.id, { value, unknown: b.unknown, provenance: b.provenance, note: b.note }, actor);
        if (b.unknown) store.openTask(id, q.id, `Find out: ${q.text}`, b.assignee);
        else store.resolveTasksFor(id, q.id);
        return { ok: true };
      }),
    },

    "/api/assessments/:id/answers/:qid/verify": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const { note } = await body(req, z.object({ note: z.string().trim().min(3, "Describe the evidence used to verify") }));
        if (!store.getAnswers(id)[req.params.qid]) throw new HttpError(404, "No answer to verify");
        store.setProvenance(id, req.params.qid, "verified", note, actorOf(req));
        return { ok: true };
      }),
    },

    "/api/assessments/:id/prefill": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const actor = actorOf(req);
        const { description } = await body(req, z.object({ description: z.string().trim().min(40, "Describe the business in at least a few sentences") }));
        store.updateAssessment(id, { business_description: description });
        const { suggestions, model } = await llm.prefillFromDescription(description);
        const answered = store.getAnswers(id);
        const fresh = suggestions.filter((s) => !answered[s.question_id]);
        store.replaceSuggestions(id, fresh);
        store.audit(id, actor, "llm.prefill", { model, suggested: fresh.map((s) => s.question_id) });
        return { suggestions: fresh, skipped_already_answered: suggestions.length - fresh.length };
      }),
    },

    "/api/assessments/:id/suggestions/:qid/:action": {
      POST: handle((req) => {
        const id = idOf(req);
        const actor = actorOf(req);
        const s = store.getSuggestions(id).find((x) => x.question_id === req.params.qid);
        if (!s) throw new HttpError(404, "No pending suggestion");
        if (req.params.action === "accept") {
          store.saveAnswer(id, s.question_id, { value: s.value, unknown: false, provenance: "inferred", note: `AI suggestion: ${s.rationale ?? ""}` }, actor);
          store.resolveTasksFor(id, s.question_id);
          store.setSuggestionStatus(id, s.question_id, "accepted");
        } else if (req.params.action === "dismiss") {
          store.setSuggestionStatus(id, s.question_id, "dismissed");
        } else throw new HttpError(400, "Unknown action");
        return { ok: true };
      }),
    },

    "/api/assessments/:id/tasks": { GET: handle((req) => store.listTasks(idOf(req))) },
    "/api/assessments/:id/tasks/:taskId": {
      PATCH: handle(async (req) => {
        const id = idOf(req);
        const b = await body(req, z.object({ assignee: z.string().optional(), status: z.enum(["open", "done"]).optional() }));
        const taskId = Number(req.params.taskId);
        if (!(store.listTasks(id) as { id: number }[]).some((t) => t.id === taskId)) throw new HttpError(404, "Task not found");
        store.updateTask(taskId, b);
        store.audit(id, actorOf(req), "task.update", { task_id: Number(req.params.taskId), ...b });
        return { ok: true };
      }),
    },

    // ---------- Applicability ----------
    "/api/assessments/:id/applicability": {
      GET: handle((req) => {
        const { reviewInput: _r, answers: _a, ...state } = svc.applicabilityState(idOf(req));
        return state;
      }),
    },

    "/api/assessments/:id/applicability/review": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const actor = actorOf(req);
        const state = svc.applicabilityState(id);
        const { data, model } = await llm.reviewApplicability(state.answers, state.reviewInput.determinations, store.getAssessment(id)!.business_description);
        store.saveReview(id, "applicability", hashInput(state.reviewInput), data, model);
        store.audit(id, actor, "llm.applicability_review", { model });
        return { ok: true };
      }),
    },

    "/api/assessments/:id/overrides": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const b = await body(req, z.object({
          framework_id: z.string(),
          new_status: z.enum(["applicable", "likely_applicable", "not_applicable", "undetermined"]),
          reason: z.string().trim().min(30, "Explain the override in at least 30 characters"),
        }));
        const d = svc.applicabilityState(id).determinations.find((x) => x.framework_id === b.framework_id);
        if (!d) throw new HttpError(404, "Unknown framework");
        if (d.status === b.new_status) throw new HttpError(400, "New status equals the current status");
        const { override_history: _h, override: _o, ...original } = d;
        store.addOverride(id, b.framework_id, original, b.new_status, b.reason, actorOf(req));
        return { ok: true };
      }),
    },

    "/api/assessments/:id/scope/:fw": {
      PUT: handle(async (req) => {
        const id = idOf(req);
        if (!FRAMEWORK_BY_ID[req.params.fw]) throw new HttpError(404, "Unknown framework");
        const { in_scope } = await body(req, z.object({ in_scope: z.boolean() }));
        store.setScope(id, req.params.fw, in_scope, actorOf(req));
        return { ok: true };
      }),
    },

    // ---------- Layer B / C per framework ----------
    "/api/assessments/:id/frameworks/:fw": {
      GET: handle((req) => {
        const { reviewInput: _r, ...state } = svc.frameworkState(idOf(req), fwOf(req))!;
        return state;
      }),
    },

    "/api/assessments/:id/frameworks/:fw/review": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const fw = fwOf(req);
        const state = svc.frameworkState(id, fw)!;
        const { data, model } = await llm.reviewModulation(state.framework.name, state.result, state.answers);
        store.saveReview(id, `modulation:${fw}`, hashInput(state.reviewInput), data, model);
        store.audit(id, actorOf(req), "llm.modulation_review", { framework_id: fw, model });
        return { ok: true };
      }),
    },

    "/api/assessments/:id/frameworks/:fw/exclusions": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const fw = fwOf(req);
        const actor = actorOf(req);
        const b = await body(req, ExclusionBody);
        const state = svc.frameworkState(id, fw)!;
        const r = state.result.requirements.find((x) => x.ref === b.ref);
        const errors = validateExclusion(r, b, actor);
        if (errors.length) throw new HttpError(422, errors[0], { errors });
        const { data: check } = await llm.checkJustification(state.framework.name, r!, b.justification, state.answers);
        if (check.verdict === "reject") return Response.json({ saved: false, check }, { status: 422 });
        if (check.verdict === "weak" && !b.accept_weak) return Response.json({ saved: false, check });
        store.addExclusion(id, fw, b.ref, { ...b, llm_verdict: check }, actor);
        return { saved: true, check };
      }),
    },

    "/api/assessments/:id/exclusions/:exId": {
      DELETE: handle((req) => {
        store.revokeExclusion(idOf(req), Number(req.params.exId), actorOf(req));
        return { ok: true };
      }),
    },

    "/api/assessments/:id/frameworks/:fw/custom": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const fw = fwOf(req);
        const b = await body(req, z.object({
          ref: z.string().trim().min(1),
          title: z.string().trim().min(10),
          owner: z.string().nullable().default(null),
          evidence_expectation: z.string().nullable().default(null),
          test_procedure: z.string().nullable().default(null),
          origin: z.string().nullable().default(null),
          tailors_ref: z.string().nullable().default(null),
        }));
        const clash = svc.frameworkState(id, fw)!.result.requirements.some((r) => r.ref === b.ref);
        if (clash) throw new HttpError(409, `Reference ${b.ref} already exists in this framework`);
        store.addCustomRequirement(id, { framework_id: fw, ...b }, actorOf(req));
        return { ok: true };
      }),
    },

    "/api/assessments/:id/frameworks/:fw/findings": {
      PUT: handle(async (req) => {
        const id = idOf(req);
        const fw = fwOf(req);
        const b = await body(req, z.object({
          ref: z.string(),
          current_practice: z.string().optional(),
          evidence: z.string().optional(),
          implementation_status: z.enum(["not_implemented", "partially_implemented", "implemented", "not_assessable"]).optional(),
          design_score: z.number().int().min(0).max(5).nullable().optional(),
          operating_score: z.number().int().min(0).max(5).nullable().optional(),
          maturity: z.enum(["nonexistent", "initial", "repeatable", "defined", "managed", "optimised"]).optional(),
          consultant_notes: z.string().optional(),
        }));
        const { ref, ...fields } = b;
        if (!svc.frameworkState(id, fw)!.result.requirements.some((r) => r.ref === ref)) throw new HttpError(404, "Unknown requirement");
        store.upsertFinding(id, fw, ref, fields, actorOf(req));
        return { ok: true };
      }),
    },

    "/api/assessments/:id/frameworks/:fw/findings/score": {
      POST: handle(async (req) => {
        const id = idOf(req);
        const fw = fwOf(req);
        const actor = actorOf(req);
        const { ref } = await body(req, z.object({ ref: z.string() }));
        const state = svc.frameworkState(id, fw)!;
        const r = state.result.requirements.find((x) => x.ref === ref);
        if (!r) throw new HttpError(404, "Unknown requirement");
        if (!r.in_assessment) throw new HttpError(400, "Requirement is not in the assessment");
        const f = state.findings.find((x) => x.ref === ref);
        if (!f?.current_practice?.trim() && !f?.evidence?.trim()) throw new HttpError(400, "Describe the current practice or evidence first");
        const { data, model } = await llm.scoreGap({
          framework: state.framework.name, req: r,
          current_practice: f.current_practice ?? "", evidence: f.evidence ?? "",
          context: svc.orgContext(id),
        });
        store.upsertFinding(id, fw, ref, {
          llm: { ...data, model, scored_at: store.now() },
          llm_input_hash: hashInput([f.current_practice, f.evidence]),
          implementation_status: data.implementation_status,
          design_score: data.design_score,
          operating_score: data.operating_score,
          maturity: data.maturity,
        }, actor);
        return data;
      }),
    },

    "/api/assessments/:id/report": { GET: handle((req) => svc.report(idOf(req))) },
    "/api/assessments/:id/audit": { GET: handle((req) => store.getAudit(idOf(req))) },
};
