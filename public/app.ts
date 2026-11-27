import {
  $app, $banner, $nav, api, badge, bindQuestions, busy, esc, label, renderQuestion, store, toast,
  type Any,
} from "./ui.ts";
import { renderOrgView } from "./ropa.ts";
import { currentSession, renderAccountView, requireSession } from "./account.ts";

window.addEventListener("auth-required", () => { location.hash = "#/"; route(); });

let meta: Any = null;

// ---------- routing ----------
function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  render(parts).catch((e) => { $app.innerHTML = `<div class="notice bad">${esc((e as Error).message)}</div>`; });
}
window.addEventListener("hashchange", route);

async function render(parts: string[]) {
  // Nothing renders until there is a signed-in user with a permanent password.
  if (!(await requireSession())) return;
  if (parts[0] === "account" || parts[0] === "admin") return renderAccountView(parts);
  meta ??= await api("/api/meta");
  $app.onclick = null;
  $banner.innerHTML = meta.llm_key_present ? "" :
    `<div class="notice warn">ANTHROPIC_API_KEY is not set. The questionnaire and rules engine work, but AI features (pre-fill, reviews, justification checks, gap scoring) will fail until you add the key to <span class="mono">.env</span> and restart.</div>`;
  if (parts[0] === "o") return renderOrgView(parts.slice(1), meta);
  if (parts[0] !== "a") { $nav.innerHTML = ""; return renderHome(); }
  const id = Number(parts[1]);
  const view = parts[2] ?? "questions";
  renderNav(id, view === "fw" ? `fw/${parts[3]}` : view);
  if (view === "questions") return renderQuestions(id);
  if (view === "applicability") return renderApplicability(id);
  if (view === "fw") return renderFramework(id, parts[3], parts[4] ?? "scoping");
  if (view === "tasks") return renderTasks(id);
  if (view === "report") return renderReport(id);
  if (view === "audit") return renderAudit(id);
}

async function renderNav(id: number, active: string) {
  const app = await api(`/api/assessments/${id}/applicability`);
  const fws = app.determinations.filter((d: Any) => d.in_scope && d.has_catalog);
  const links = [
    ["questions", "1. Questionnaire"],
    ["applicability", "2. Applicability"],
    ...fws.map((d: Any) => [`fw/${d.framework_id}`, d.framework]),
    ["tasks", "Tasks"],
    ["report", "Report"],
    ["audit", "Audit log"],
  ];
  $nav.innerHTML = links.map(([k, l]) => `<a href="#/a/${id}/${k}" class="${active === k ? "active" : ""}">${esc(l)}</a>`).join("");
}

// ---------- home ----------
async function renderHome() {
  const [orgs, assessments] = await Promise.all([api("/api/organisations"), api("/api/assessments")]);
  const byOrg = new Map<number, Any[]>();
  for (const a of assessments) byOrg.set(a.organisation_id ?? 0, [...(byOrg.get(a.organisation_id ?? 0) ?? []), a]);

  $app.innerHTML = `
    <h1>Organisations</h1>
    <p class="muted">An organisation holds its gap assessments and its record of processing activities. The register outlives any single assessment.</p>
    ${currentSession()?.user.is_firm ? `<div class="card"><form id="new-org" class="row">
      <input name="name" placeholder="Organisation name" required style="flex:1;min-width:14rem" />
      <button class="primary">Create organisation</button>
    </form></div>` : ""}
    ${orgs.length ? "" : `<p class="muted">You don't have access to any organisation yet. Ask a privacy manager or your firm administrator to add you.</p>`}
    ${orgs.map((o: Any) => `<div class="card">
      <div class="spread">
        <div><h3 style="margin:0">${esc(o.name)}</h3>
          <div class="small muted">${o.activities} activities · ${o.assets} assets · ${o.assessments} assessment(s)</div></div>
        <div class="row">
          <a href="#/o/${o.id}/register"><button>Register (ROPA)</button></a>
          <a href="#/o/${o.id}/discovery"><button>Discovery</button></a>
          <a href="#/o/${o.id}/flows"><button>Flows</button></a>
          <a href="#/o/${o.id}/departments"><button>Departments</button></a>
          <a href="#/o/${o.id}/members"><button>Members</button></a>
        </div>
      </div>
      <table class="small" style="margin-top:.5rem">
        ${(byOrg.get(o.id) ?? []).map((a: Any) => `<tr><td><a href="#/a/${a.id}/questions">${esc(a.name)}</a></td>
          <td>${a.answers} answers</td><td>${a.open_tasks} open tasks</td><td class="muted">${esc(a.created_at.slice(0, 10))}</td></tr>`).join("")
          || `<tr><td class="muted">No assessments yet</td></tr>`}
      </table>
      <form data-new-assessment="${o.id}" class="row" style="margin-top:.4rem">
        <input name="name" placeholder="New assessment name" required style="flex:1;min-width:12rem" />
        <button>Start assessment</button>
      </form>
    </div>`).join("")}
    ${(byOrg.get(0) ?? []).length ? `<div class="card"><h3>Not linked to an organisation</h3>
      <table class="small">${(byOrg.get(0) ?? []).map((a: Any) => `<tr><td><a href="#/a/${a.id}/questions">${esc(a.name)}</a></td></tr>`).join("")}</table></div>` : ""}`;

  const newOrg = $app.querySelector<HTMLFormElement>("#new-org");
  if (newOrg) newOrg.onsubmit = (ev) => {
    ev.preventDefault();
    const name = new FormData(ev.target as HTMLFormElement).get("name");
    busy(null, async () => {
      const o = await api("/api/organisations", { method: "POST", body: { name } });
      location.hash = `#/o/${o.id}/register`;
    });
  };
  $app.querySelectorAll<HTMLFormElement>("form[data-new-assessment]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const name = new FormData(f).get("name");
      busy(f.querySelector("button"), async () => {
        const a = await api("/api/assessments", { method: "POST", body: { name, organisation_id: Number(f.dataset.newAssessment) } });
        location.hash = `#/a/${a.id}/questions`;
      });
    };
  });
}

// ---------- Layer A ----------
async function renderQuestions(id: number) {
  const [assessment, state] = await Promise.all([api(`/api/assessments/${id}`), api(`/api/assessments/${id}/layer-a`)]);
  const answered = state.questions.filter((q: Any) => state.answers[q.id]).length;
  const openTasks = state.tasks.filter((t: Any) => t.status === "open").length;
  $app.innerHTML = `
    <div class="spread"><div><h1>${esc(assessment.name)}</h1>
    <p class="muted">Layer A — applicability questionnaire. ${answered} of ${state.questions.length} visible questions answered${openTasks ? `, ${openTasks} open task(s)` : ""}.</p></div>
    <a href="#/a/${id}/applicability"><button class="primary">See applicability →</button></a></div>
    <div class="card ai">
      <h3>Pre-fill with AI</h3>
      <p class="small">Describe the business (what it sells, to whom, where, how it takes payments, what data it holds). Claude suggests answers; nothing is saved until you accept each one.</p>
      <textarea id="desc" rows="4">${esc(assessment.business_description ?? "")}</textarea>
      <div class="row" style="margin-top:.5rem"><button class="ai" id="prefill">Suggest answers</button>
      ${state.suggestions.length ? `<span class="small">${state.suggestions.length} suggestion(s) pending below</span>` : ""}</div>
    </div>
    ${meta.sections.map((s: Any) => {
      const qs = state.questions.filter((q: Any) => q.section === s.id);
      return `<section class="card"><h2 style="margin-top:0">${esc(s.id)}. ${esc(s.title)}</h2>${qs.map((q: Any) => renderQuestion(q, state)).join("")}</section>`;
    }).join("")}`;
  bindQuestions($app, state, {
    save: (qid, body) => api(`/api/assessments/${id}/answers/${qid}`, { method: "PUT", body }),
    rerender: () => renderQuestions(id),
    verify: (qid, note) => api(`/api/assessments/${id}/answers/${qid}/verify`, { method: "POST", body: { note } }),
    suggestion: (qid, action) => api(`/api/assessments/${id}/suggestions/${qid}/${action}`, { method: "POST" }),
    askAssignee: true,
  });
  const prefill = $app.querySelector<HTMLButtonElement>("#prefill")!;
  prefill.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const description = $app.querySelector<HTMLTextAreaElement>("#desc")!.value;
    busy(prefill, async () => {
      const r = await api(`/api/assessments/${id}/prefill`, { method: "POST", body: { description } });
      toast(`${r.suggestions.length} suggestion(s)${r.skipped_already_answered ? `, ${r.skipped_already_answered} skipped (already answered)` : ""}`);
      await renderQuestions(id);
    });
  });
}

// ---------- Applicability ----------
async function renderApplicability(id: number) {
  const [st, assessment] = await Promise.all([api(`/api/assessments/${id}/applicability`), api(`/api/assessments/${id}`)]);
  const review = st.review?.output;
  const reviewFor = (fw: string) => review?.reviews?.find((r: Any) => r.framework_id === fw);
  const order = ["applicable", "likely_applicable", "undetermined", "not_applicable"];
  const dets = [...st.determinations].sort((a: Any, b: Any) => order.indexOf(a.status) - order.indexOf(b.status));

  const card = (d: Any) => {
    const r = reviewFor(d.framework_id);
    const derived = Object.entries(d.derived);
    return `<div class="card" id="fw-${esc(d.framework_id)}">
      <div class="spread">
        <div><h3>${esc(d.framework)} <span class="muted small">${esc(d.version)}</span></h3>
          <div class="row">${badge(d.status)} ${d.override ? `<span class="badge warn">overridden (engine: ${esc(label(d.engine_status))})</span>` : ""}
          <span class="badge">${esc(d.obligation)}</span><span class="badge">confidence: ${esc(d.confidence)}</span>
          ${d.requires_human_review ? `<span class="badge bad">human review</span>` : ""}</div></div>
        <label class="row small"><input type="checkbox" data-scope="${esc(d.framework_id)}" ${d.in_scope ? "checked" : ""}/> In this assessment's scope</label>
      </div>
      <p>${esc(d.rationale)}</p>
      <dl class="kv"><dt>Basis</dt><dd>${esc(d.basis)}</dd>
        ${derived.length ? `<dt>Derived</dt><dd>${derived.map(([k, v]) => `<span class="mono">${esc(k)}</span>: ${esc(Array.isArray(v) ? v.join(", ") : v)}`).join("<br/>")}</dd>` : ""}
        ${d.review_reason ? `<dt>Review reason</dt><dd>${esc(d.review_reason)}</dd>` : ""}
        ${d.open_inputs.length ? `<dt>Open inputs</dt><dd>${d.open_inputs.map((q: string) => `<a href="#/a/${id}/questions" class="mono">${esc(q)}</a>`).join(", ")}</dd>` : ""}
      </dl>
      ${d.triggered_by.length ? `<details><summary>Triggered by ${d.triggered_by.length} answer(s)</summary><ul class="tight small">${d.triggered_by.map((t: Any) => `<li><span class="mono">${esc(t.question_id)}</span> — ${esc(t.question)} → <b>${esc(t.answer)}</b></li>`).join("")}</ul></details>` : ""}
      ${r ? `<div class="suggestion small"><b>AI review:</b> ${r.agrees_with_engine ? "agrees" : `suggests <b>${esc(label(r.suggested_status))}</b>`} (${esc(r.confidence)} confidence)
        ${r.concerns.length ? `<ul class="tight">${r.concerns.map((c: string) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
        ${r.follow_up_questions.length ? `<div>Ask the client:</div><ul class="tight">${r.follow_up_questions.map((c: string) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div>` : ""}
      <details><summary>Override determination (C1)</summary>
        <form data-override="${esc(d.framework_id)}" class="form-grid">
          <label>New status<select name="new_status">${order.filter((s) => s !== d.status).map((s) => `<option value="${s}" ${r && !r.agrees_with_engine && r.suggested_status === s ? "selected" : ""}>${label(s)}</option>`).join("")}</select></label>
          <label style="grid-column:1/-1">Reason (kept permanently with the original determination)<textarea name="reason" required minlength="30"></textarea></label>
          <div><button class="primary">Record override</button></div>
        </form>
        ${d.override_history.length ? `<table class="small"><tr><th>When</th><th>Who</th><th>From → to</th><th>Reason</th></tr>${d.override_history.map((o: Any) => `<tr><td>${esc(o.created_at.slice(0, 16))}</td><td>${esc(o.actor)}</td><td>${esc(label(o.original.status))} → ${esc(label(o.new_status))}</td><td>${esc(o.reason)}</td></tr>`).join("")}</table>` : ""}
      </details>
    </div>`;
  };

  $app.innerHTML = `
    <div class="spread"><div><h1>Applicability</h1><p class="muted">Rules decide; AI reviews; you override with a reason. ${esc(meta.legal_disclaimer)}</p></div>
    <button class="ai" id="review">${review ? "Re-run AI review" : "Run AI review"}</button></div>
    <div class="card"><h3>Assessment scope statement</h3>
      <p class="small muted">Applicability is about the whole entity; scope is the boundary you are assessing or certifying (e.g. an ISMS covering only the data centre and core platform). Used as context for AI gap scoring.</p>
      <textarea id="scope-statement" rows="3">${esc(assessment.scope_statement ?? "")}</textarea>
      <div class="row" style="margin-top:.4rem"><button id="save-scope">Save scope</button></div></div>
    ${st.review?.stale ? `<div class="notice warn">Answers changed since the last AI review (${esc(st.review.created_at.slice(0, 16))}). Re-run it.</div>` : ""}
    ${review ? `<div class="card ai"><h3>AI review summary</h3><p>${esc(review.overall)}</p>
      ${review.missing_considerations.length ? `<div><b>Possibly missing:</b></div><ul class="tight">${review.missing_considerations.map((m: string) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
      <div class="small muted">${esc(st.review.model)} · ${esc(st.review.created_at.slice(0, 16))}</div></div>` : ""}
    ${st.notes.length ? `<div class="notice info">${st.notes.map(esc).join("<br/>")}</div>` : ""}
    ${st.rbi_instruments.length ? `<div class="card"><h3>RBI instruments (lookup by entity type and tier)</h3><p class="small muted">Indicative — verify against current RBI directions.</p>
      <table>${st.rbi_instruments.map((i: Any) => `<tr><td>${esc(i.name)}</td><td class="small muted">${esc(i.applies_because)}</td></tr>`).join("")}</table></div>` : ""}
    ${dets.map(card).join("")}`;

  const saveScope = $app.querySelector<HTMLButtonElement>("#save-scope")!;
  saveScope.onclick = () => busy(saveScope, async () => {
    const scope_statement = $app.querySelector<HTMLTextAreaElement>("#scope-statement")!.value;
    await api(`/api/assessments/${id}`, { method: "PATCH", body: { scope_statement } });
    toast("Scope saved");
  });
  const reviewBtn = $app.querySelector<HTMLButtonElement>("#review")!;
  reviewBtn.onclick = () => busy(reviewBtn, async () => { await api(`/api/assessments/${id}/applicability/review`, { method: "POST" }); await renderApplicability(id); });
  $app.querySelectorAll<HTMLInputElement>("input[data-scope]").forEach((cb) => {
    cb.onchange = () => busy(null, async () => {
      await api(`/api/assessments/${id}/scope/${cb.dataset.scope}`, { method: "PUT", body: { in_scope: cb.checked } });
      renderNav(id, "applicability");
    });
  });
  $app.querySelectorAll<HTMLFormElement>("form[data-override]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = new FormData(f);
      busy(f.querySelector("button"), async () => {
        await api(`/api/assessments/${id}/overrides`, { method: "POST", body: { framework_id: f.dataset.override, new_status: fd.get("new_status"), reason: fd.get("reason") } });
        await renderApplicability(id);
      });
    };
  });
}

// ---------- Framework (Layer B + C + gap) ----------
async function renderFramework(id: number, fw: string, tab: string) {
  const st = await api(`/api/assessments/${id}/frameworks/${fw}`);
  const res = st.result;
  const s = res.summary;
  const tabs = [["scoping", "Scoping questions"], ["requirements", "Requirements & tailoring"], ["gap", "Gap assessment"]];
  $app.innerHTML = `
    <h1>${esc(st.framework.name)} <span class="muted small">${esc(st.framework.version)}</span></h1>
    <div class="grid">
      <div class="stat"><b>${s.in_assessment}</b>in assessment</div>
      <div class="stat"><b>${s.mandatory}</b>mandatory</div>
      <div class="stat"><b>${s.conditional_active}</b>conditional active</div>
      <div class="stat"><b>${s.conditional_inactive}</b>inactive</div>
      <div class="stat"><b>${s.excluded}</b>excluded</div>
    </div>
    ${res.saq ? `<div class="card"><div class="spread"><div><h3>Selected: SAQ ${esc(res.saq.saq)}</h3><p style="margin:0">${esc(res.saq.reason)}</p></div>${badge(`confidence: ${res.saq.confidence}`, res.saq.confidence === "high" ? "ok" : "warn")}</div>
      <p class="small">≈${res.saq.approx_count} requirements vs ≈${res.saq.approx_count_saq_d} under SAQ D${res.saq.saq !== "D" && res.saq.saq !== "D-SP" ? ` — about ${res.saq.approx_count_saq_d - res.saq.approx_count} fewer.` : "."} Counts are indicative; confirm against the published SAQ.</p></div>` : ""}
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/a/${id}/fw/${fw}/${k}" class="${tab === k ? "active" : ""}">${l}</a>`).join("")}</div>
    <div id="tab"></div>`;
  const $tab = $app.querySelector<HTMLElement>("#tab")!;
  const rerender = () => renderFramework(id, fw, tab);
  if (tab === "scoping") return renderScoping(id, fw, st, $tab, rerender);
  if (tab === "requirements") return renderRequirements(id, fw, st, $tab, rerender);
  return renderGap(id, fw, st, $tab, rerender);
}

function renderScoping(id: number, fw: string, st: Any, $tab: HTMLElement, rerender: () => Promise<void>) {
  const review = st.review?.output;
  $tab.innerHTML = `
    <div class="card">${st.result.questions.length ? st.result.questions.map((q: Any) => renderQuestion(q, { answers: st.answers })).join("") : `<p class="muted">No scoping questions for this framework.</p>`}</div>
    <div class="spread"><h2>AI scoping review</h2><button class="ai" id="review">${review ? "Re-run" : "Run"} AI review</button></div>
    ${st.review?.stale ? `<div class="notice warn">Answers or statuses changed since this review.</div>` : ""}
    ${review ? `<div class="card ai"><p>${esc(review.summary)}</p>
      ${review.scoping_advice.length ? `<b>Scoping advice</b><ul class="tight">${review.scoping_advice.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${review.flags.length ? `<b>Flags</b><table class="small"><tr><th>Ref</th><th>Current</th><th>Suggested</th><th>Severity</th><th>Concern</th></tr>
        ${review.flags.map((f: Any) => `<tr><td class="mono">${esc(f.ref)}</td><td>${esc(label(f.current_status))}</td><td>${esc(label(f.suggested_status))}</td><td>${badge(f.severity, f.severity === "high" ? "bad" : f.severity === "medium" ? "warn" : "")}</td><td>${esc(f.concern)}</td></tr>`).join("")}</table>` : "<p>No requirement flags.</p>"}
      <div class="small muted">${esc(st.review.model)} · ${esc(st.review.created_at.slice(0, 16))}</div></div>` : ""}`;
  bindQuestions($tab, { questions: st.result.questions, answers: st.answers }, {
    save: (qid, body) => api(`/api/assessments/${id}/answers/${qid}`, { method: "PUT", body }),
    rerender,
    askAssignee: true,
  });
  const btn = $tab.querySelector<HTMLButtonElement>("#review")!;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    busy(btn, async () => { await api(`/api/assessments/${id}/frameworks/${fw}/review`, { method: "POST" }); await rerender(); });
  });
}

function renderRequirements(id: number, fw: string, st: Any, $tab: HTMLElement, rerender: () => Promise<void>) {
  const filter = store.get(`filter:${fw}`) ?? "all";
  const reqs = st.result.requirements.filter((r: Any) =>
    filter === "all" ? true : filter === "in" ? r.in_assessment : filter === "out" ? !r.in_assessment : r.excluded);
  const cats = [...new Set(reqs.map((r: Any) => r.category))] as string[];
  const canExclude = (r: Any) => r.tier === "justification_required" && r.status === "conditional_active" && !r.excluded;
  const today = new Date().toISOString().slice(0, 10);
  const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

  $tab.innerHTML = `
    <div class="row"><span class="small muted">Show</span>
      <select id="filter">${[["all", "All"], ["in", "In assessment"], ["out", "Not in assessment"], ["excluded", "Excluded"]].map(([k, l]) => `<option value="${k}" ${filter === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <span class="small muted">Tiers: <b>locked</b> can never be excluded · <b>justification required</b> needs an approved justification · <b>freely optional</b> is elected</span></div>
    ${cats.map((c) => `<div class="card table-wrap"><h3>${esc(c)}</h3><table>
      <tr><th style="width:7rem">Ref</th><th>Requirement</th><th style="width:10rem">Status</th><th style="width:9rem">Tier</th></tr>
      ${reqs.filter((r: Any) => r.category === c).map((r: Any) => `
        <tr class="${r.in_assessment ? "" : "inactive"}">
          <td class="mono">${esc(r.ref)}${r.source === "custom" ? ` ${badge("custom", "accent")}` : ""}</td>
          <td>${esc(r.title)}<div class="small muted">${esc(r.reason)}</div>
            ${r.triggered_by.length ? `<details class="small"><summary>Why</summary><ul class="tight">${r.triggered_by.map((t: Any) => `<li>${esc(t.question)} → <b>${esc(t.answer)}</b></li>`).join("")}</ul></details>` : ""}
            ${r.excluded ? `<div class="notice warn small"><b>Excluded</b> — approved by ${esc(r.exclusion.approver)} on ${esc(r.exclusion.approval_date)}, review ${esc(r.exclusion.review_date)}<br/>${esc(r.exclusion.justification)}
              <div><button class="danger" data-revoke="${r.exclusion.id}">Revoke exclusion</button></div></div>` : ""}
            ${canExclude(r) ? `<details class="small"><summary>Mark not applicable (C2)</summary>
              <form data-exclude="${esc(r.ref)}" class="form-grid">
                <label style="grid-column:1/-1">Justification (specific facts; "N/A" is rejected)<textarea name="justification" required></textarea></label>
                <label>Approver (named person with authority at the client)<input name="approver" required /></label>
                <label>Approval date<input name="approval_date" type="date" value="${today}" required /></label>
                <label>Review date<input name="review_date" type="date" value="${nextYear}" required /></label>
                <div><button class="primary">Check & save</button></div>
                <div class="check" style="grid-column:1/-1"></div>
              </form></details>` : ""}
          </td>
          <td>${badge(r.status)}${r.status === "optional" ? ` ${badge(r.elected ? "elected" : "not elected", r.elected ? "ok" : "")}` : ""}
            ${st.register_evidence?.[r.ref] ? `<div class="small" title="${esc(st.register_evidence[r.ref].detail)}">${st.register_evidence[r.ref].ready ? badge("ROPA evidence", "ok") : badge("ROPA incomplete", "warn")}<div class="muted">${esc(st.register_evidence[r.ref].summary)}</div></div>` : ""}</td>
          <td class="small">${esc(label(r.tier))}</td>
        </tr>`).join("")}
    </table></div>`).join("")}
    <details class="card"><summary>Add custom requirement (C3)</summary>
      <form id="custom" class="form-grid">
        <label>Reference<input name="ref" required placeholder="CUST-1" /></label>
        <label style="grid-column:span 2">Requirement text<input name="title" required minlength="10" /></label>
        <label>Owner<input name="owner" /></label>
        <label>Source (contract clause, group policy…)<input name="origin" /></label>
        <label>Tailors existing ref (optional)<input name="tailors_ref" /></label>
        <label style="grid-column:1/-1">Evidence expectation<input name="evidence_expectation" /></label>
        <label style="grid-column:1/-1">Test procedure<input name="test_procedure" /></label>
        <div><button class="primary">Add requirement</button></div>
      </form></details>`;

  $tab.querySelector<HTMLSelectElement>("#filter")!.onchange = (ev) => { store.set(`filter:${fw}`, (ev.target as HTMLSelectElement).value); rerender(); };
  $tab.querySelectorAll<HTMLButtonElement>("button[data-revoke]").forEach((b) => {
    b.onclick = () => confirm("Revoke this exclusion? The requirement returns to the assessment.") &&
      busy(b, async () => { await api(`/api/assessments/${id}/exclusions/${b.dataset.revoke}`, { method: "DELETE" }); await rerender(); });
  });
  $tab.querySelectorAll<HTMLFormElement>("form[data-exclude]").forEach((f) => {
    const submit = (acceptWeak: boolean) => {
      const fd = Object.fromEntries(new FormData(f));
      const $check = f.querySelector<HTMLElement>(".check")!;
      busy(f.querySelector("button"), async () => {
        const r = await api(`/api/assessments/${id}/frameworks/${fw}/exclusions`, { method: "POST", body: { ref: f.dataset.exclude, ...fd, accept_weak: acceptWeak } });
        if (r.saved) { toast("Exclusion saved"); return rerender(); }
        const c = r.check;
        $check.innerHTML = `<div class="suggestion"><b>AI check: ${esc(c.verdict)}</b> — ${esc(c.auditor_view)}
          ${c.issues.length ? `<ul class="tight">${c.issues.map((i: string) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
          ${c.contradicts_answers.length ? `<div>Contradicts answers:</div><ul class="tight">${c.contradicts_answers.map((i: string) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
          <div><b>Suggested draft:</b> ${esc(c.improved_draft)}</div>
          <div class="row" style="margin-top:.3rem"><button type="button" class="ai" data-use-draft>Use draft</button>
          ${c.verdict === "weak" ? `<button type="button" data-accept-weak>Save anyway (recorded as weak)</button>` : ""}</div></div>`;
        $check.querySelector<HTMLButtonElement>("[data-use-draft]")!.onclick = () => { f.querySelector<HTMLTextAreaElement>("textarea")!.value = c.improved_draft; };
        const weak = $check.querySelector<HTMLButtonElement>("[data-accept-weak]");
        if (weak) weak.onclick = () => submit(true);
      });
    };
    f.onsubmit = (ev) => { ev.preventDefault(); submit(false); };
  });
  $tab.querySelector<HTMLFormElement>("#custom")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const fd = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim() || null]));
    busy(f.querySelector("button"), async () => { await api(`/api/assessments/${id}/frameworks/${fw}/custom`, { method: "POST", body: fd }); toast("Custom requirement added"); await rerender(); });
  };
}

function renderGap(id: number, fw: string, st: Any, $tab: HTMLElement, rerender: () => Promise<void>) {
  const live = st.result.requirements.filter((r: Any) => r.in_assessment);
  const byRef = new Map(st.findings.map((f: Any) => [f.ref, f]));
  const done = live.filter((r: Any) => (byRef.get(r.ref) as Any)?.implementation_status).length;
  const opts = (vals: string[], cur: string | null) => vals.map((v) => `<option value="${v}" ${cur === v ? "selected" : ""}>${label(v)}</option>`).join("");
  const scoreOpts = (cur: number | null) => `<option value="">—</option>${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${cur === n ? "selected" : ""}>${n}</option>`).join("")}`;

  $tab.innerHTML = `
    <p class="muted">${done} of ${live.length} in-scope requirements assessed. Describe current practice and evidence, then let Claude score the gap; adjust the scores as the consultant.</p>
    ${live.map((r: Any) => {
      const f: Any = byRef.get(r.ref) ?? {};
      const l = f.llm;
      return `<details class="card" data-ref="${esc(r.ref)}" ${store.get(`open:${fw}:${r.ref}`) ? "open" : ""}>
        <summary class="spread" style="color:var(--text)"><span><span class="mono">${esc(r.ref)}</span> ${esc(r.title)}</span>
          <span class="row">${f.implementation_status ? badge(f.implementation_status) : `<span class="badge">not assessed</span>`}
          ${f.design_score != null ? `<span class="badge">D ${f.design_score}/5</span>` : ""}${f.operating_score != null ? `<span class="badge">O ${f.operating_score}/5</span>` : ""}</span></summary>
        <form class="gap">
          <div class="form-grid">
            <label style="grid-column:1/-1">Current practice<textarea name="current_practice">${esc(f.current_practice ?? "")}</textarea></label>
            <label style="grid-column:1/-1">Evidence available<textarea name="evidence">${esc(f.evidence ?? "")}</textarea></label>
          </div>
          <div class="row"><button type="submit">Save</button><button type="button" class="ai" data-score>Save & assess with AI</button></div>
          ${l ? `<div class="suggestion small" style="margin-top:.6rem">
            <b>AI assessment</b> (${esc(l.confidence)} confidence): ${esc(label(l.implementation_status))}, design ${l.design_score}/5, operating ${l.operating_score ?? "n/a"}/5, maturity ${esc(l.maturity)}
            <p>${esc(l.gap_summary)}</p>
            ${l.gaps.length ? `<b>Gaps</b><ul class="tight">${l.gaps.map((g: string) => `<li>${esc(g)}</li>`).join("")}</ul>` : ""}
            ${l.recommended_actions.length ? `<b>Actions</b><ul class="tight">${l.recommended_actions.map((a: Any) => `<li>[${esc(a.priority)}] ${esc(a.action)}</li>`).join("")}</ul>` : ""}
            ${l.evidence_to_request.length ? `<b>Evidence to request</b><ul class="tight">${l.evidence_to_request.map((e: string) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
            ${l.clarifying_questions.length ? `<b>Clarifying questions</b><ul class="tight">${l.clarifying_questions.map((e: string) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
            <div class="muted">${esc(l.model)} · ${esc(String(l.scored_at).slice(0, 16))}</div></div>` : ""}
          <div class="form-grid" style="margin-top:.6rem">
            <label>Consultant status<select name="implementation_status"><option value="">—</option>${opts(["not_implemented", "partially_implemented", "implemented", "not_assessable"], f.implementation_status)}</select></label>
            <label>Design score<select name="design_score">${scoreOpts(f.design_score)}</select></label>
            <label>Operating score<select name="operating_score">${scoreOpts(f.operating_score)}</select></label>
            <label>Maturity<select name="maturity"><option value="">—</option>${opts(["nonexistent", "initial", "repeatable", "defined", "managed", "optimised"], f.maturity)}</select></label>
            <label style="grid-column:1/-1">Consultant notes<textarea name="consultant_notes">${esc(f.consultant_notes ?? "")}</textarea></label>
          </div>
        </form></details>`;
    }).join("")}`;

  $tab.querySelectorAll<HTMLDetailsElement>("details[data-ref]").forEach((d) => {
    const ref = d.dataset.ref!;
    d.ontoggle = () => (d.open ? store.set(`open:${fw}:${ref}`, "1") : store.set(`open:${fw}:${ref}`, ""));
    const form = d.querySelector<HTMLFormElement>("form")!;
    const collect = () => {
      const fd = new FormData(form);
      const num = (k: string) => (fd.get(k) === "" ? null : Number(fd.get(k)));
      const body: Any = { ref, current_practice: fd.get("current_practice"), evidence: fd.get("evidence"), consultant_notes: fd.get("consultant_notes"), design_score: num("design_score"), operating_score: num("operating_score") };
      if (fd.get("implementation_status")) body.implementation_status = fd.get("implementation_status");
      if (fd.get("maturity")) body.maturity = fd.get("maturity");
      return body;
    };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      busy(form.querySelector("button[type=submit]"), async () => { await api(`/api/assessments/${id}/frameworks/${fw}/findings`, { method: "PUT", body: collect() }); toast("Saved"); await rerender(); });
    };
    const scoreBtn = form.querySelector<HTMLButtonElement>("[data-score]")!;
    scoreBtn.onclick = () => busy(scoreBtn, async () => {
      const { current_practice, evidence } = collect();
      await api(`/api/assessments/${id}/frameworks/${fw}/findings`, { method: "PUT", body: { ref, current_practice, evidence } });
      await api(`/api/assessments/${id}/frameworks/${fw}/findings/score`, { method: "POST", body: { ref } });
      await rerender();
    });
  });
}

// ---------- Tasks / report / audit ----------
async function renderTasks(id: number) {
  const tasks = await api(`/api/assessments/${id}/tasks`);
  $app.innerHTML = `<h1>Tasks</h1><p class="muted">"I don't know" answers become tasks. Answering the question closes its task.</p>
    <div class="card table-wrap">${tasks.length ? `<table><tr><th>Task</th><th>Assignee</th><th>Status</th><th></th></tr>
      ${tasks.map((t: Any) => `<tr class="${t.status === "done" ? "inactive" : ""}"><td>${esc(t.title)}<div class="small muted mono">${esc(t.question_id)}</div></td>
        <td><input data-assignee="${t.id}" value="${esc(t.assignee ?? "")}" placeholder="Unassigned" /></td><td>${badge(t.status, t.status === "open" ? "warn" : "ok")}</td>
        <td><button data-toggle="${t.id}" data-status="${t.status === "open" ? "done" : "open"}">${t.status === "open" ? "Mark done" : "Reopen"}</button></td></tr>`).join("")}</table>` : `<p class="muted">No tasks.</p>`}</div>`;
  $app.querySelectorAll<HTMLInputElement>("input[data-assignee]").forEach((i) => {
    i.onchange = () => busy(null, async () => { await api(`/api/assessments/${id}/tasks/${i.dataset.assignee}`, { method: "PATCH", body: { assignee: i.value } }); toast("Saved"); });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-toggle]").forEach((b) => {
    b.onclick = () => busy(b, async () => { await api(`/api/assessments/${id}/tasks/${b.dataset.toggle}`, { method: "PATCH", body: { status: b.dataset.status } }); await renderTasks(id); });
  });
}

async function renderReport(id: number) {
  const r = await api(`/api/assessments/${id}/report`);
  const applicable = r.applicability.filter((d: Any) => d.status !== "not_applicable");
  $app.innerHTML = `
    <div class="spread"><div><h1>Report — ${esc(r.assessment.name)}</h1><p class="muted">${esc(meta.legal_disclaimer)}</p></div><button id="dl">Download JSON</button></div>
    <div class="card table-wrap"><h3>Applicability</h3><table><tr><th>Framework</th><th>Status</th><th>Basis</th><th>Scope</th><th>Review</th></tr>
      ${applicable.map((d: Any) => `<tr><td>${esc(d.framework)}</td><td>${badge(d.status)}${d.override ? " (overridden)" : ""}</td><td class="small">${esc(d.basis)}</td><td>${d.in_scope ? "in scope" : "out of scope"}</td><td>${d.requires_human_review ? badge("required", "bad") : ""}</td></tr>`).join("")}
    </table>
    <details><summary>Not applicable (${r.applicability.length - applicable.length})</summary><ul class="tight small">${r.applicability.filter((d: Any) => d.status === "not_applicable").map((d: Any) => `<li><b>${esc(d.framework)}</b>: ${esc(d.rationale)}</li>`).join("")}</ul></details></div>
    ${r.frameworks.map((f: Any) => `<div class="card table-wrap"><h3>${esc(f.framework)} ${esc(f.version)}${f.saq ? ` — SAQ ${esc(f.saq.saq)}` : ""}</h3>
      <div class="grid">
        <div class="stat"><b>${f.totals.in_assessment}</b>in assessment</div>
        <div class="stat"><b>${f.totals.assessed}</b>assessed</div>
        <div class="stat"><b>${f.totals.implemented}</b>implemented</div>
        <div class="stat"><b>${f.totals.partial}</b>partial</div>
        <div class="stat"><b>${f.totals.not_implemented}</b>not implemented</div>
        <div class="stat"><b>${f.totals.avg_design ?? "—"}</b>avg design</div>
        <div class="stat"><b>${f.totals.avg_operating ?? "—"}</b>avg operating</div>
      </div>
      <details><summary>Statement of applicability</summary><table class="small"><tr><th>Ref</th><th>Requirement</th><th>Included</th><th>Justification / reason</th><th>Finding</th></tr>
        ${f.requirements.map((q: Any) => `<tr class="${q.in_assessment ? "" : "inactive"}"><td class="mono">${esc(q.ref)}</td><td>${esc(q.title)}</td><td>${q.in_assessment ? "Yes" : "No"}</td>
          <td>${esc(q.exclusion ? `${q.exclusion.justification} (approved by ${q.exclusion.approver}, ${q.exclusion.approval_date})` : q.reason)}</td>
          <td>${q.finding?.implementation_status ? badge(q.finding.implementation_status) : ""}</td></tr>`).join("")}
      </table></details></div>`).join("")}
    ${r.open_tasks.length ? `<div class="notice warn">${r.open_tasks.length} open task(s) — some determinations rest on unanswered questions.</div>` : ""}`;
  $app.querySelector<HTMLButtonElement>("#dl")!.onclick = () => {
    const blob = new Blob([JSON.stringify(r, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gap-assessment-${id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
}

async function renderAudit(id: number) {
  const rows = await api(`/api/assessments/${id}/audit`);
  $app.innerHTML = `<h1>Audit log</h1><div class="card table-wrap"><table><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr>
    ${rows.map((r: Any) => `<tr><td class="small">${esc(r.at.slice(0, 19).replace("T", " "))}</td><td>${esc(r.actor)}</td><td class="mono">${esc(r.action)}</td><td class="small mono" style="word-break:break-word">${esc(JSON.stringify(r.detail))}</td></tr>`).join("")}
  </table></div>`;
}

route();

export {};
