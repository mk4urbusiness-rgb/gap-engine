import {
  $app, $nav, api, badge, bindQuestions, busy, esc, fieldValue, label, renderQuestion, store, toast, type Any,
} from "./ui.ts";
import { canWrite, myRole, renderDepartments, renderMembers } from "./account.ts";
import { bindCopy, linkBox, renderActivity, renderOverview } from "./activity.ts";

let ropaMeta: Any = null;

export async function renderOrgView(parts: string[], _meta: Any) {
  const orgId = Number(parts[0]);
  ropaMeta ??= await api("/api/ropa/meta");
  const view = parts[1] ?? "register";
  await renderNav(orgId, parts[1] === "act" ? "register" : view);
  $app.onclick = null;
  if (view === "act") return renderActivity(orgId, Number(parts[2]), ropaMeta);
  if (view === "overview") return renderOverview(orgId);
  if (view === "assets") return renderAssets(orgId);
  if (view === "flows") return renderFlows(orgId);
  if (view === "discovery") return renderDiscovery(orgId, parts[2] ? Number(parts[2]) : null);
  if (view === "questionnaire") return renderQuestionnaire(orgId);
  if (view === "assignments") return renderAssignments(orgId);
  if (view === "departments") return renderDepartments(orgId);
  if (view === "members") return renderMembers(orgId);
  return renderRegister(orgId);
}

async function renderNav(orgId: number, active: string) {
  const org = await api(`/api/organisations/${orgId}`);
  const team = myRole(orgId) !== "auditor";
  const links = [
    ...(team ? [["overview", "Overview"]] : []),
    ["register", "Register (ROPA)"],
    ["assets", "Assets & people"],
    ["flows", "Data flows"],
    ["discovery", "Discovery"],
    ["assignments", "Assignments"],
    ["questionnaire", "Customise questions"],
    ["departments", "Departments"],
    ["members", "Members"],
  ];
  $nav.innerHTML = `<a href="#/">${esc(org.organisation.name)}</a>` +
    links.map(([k, l]) => `<a href="#/o/${orgId}/${k}" class="${active === k ? "active" : ""}">${l}</a>`).join("") +
    (org.assessments[0] ? `<a href="#/a/${org.assessments[0].id}/applicability">Gap assessment →</a>` : "");
}

const countryOptions = (selected?: string) =>
  ropaMeta.countries.map((c: Any) => `<option value="${c.code}" ${selected === c.code ? "selected" : ""}>${esc(c.name)}</option>`).join("");

// ---------- register ----------
async function renderRegister(orgId: number) {
  const write = canWrite(orgId);
  const [state, proposed, tree] = await Promise.all([
    api(`/api/organisations/${orgId}/activities`),
    write ? api(`/api/organisations/${orgId}/activities/suggest`) : { suggestions: [] },
    api(`/api/organisations/${orgId}/departments`),
  ]);
  const review = state.review;
  const subs: { id: number; name: string; hod_name: string | null }[] = tree.flatMap((top: Any) =>
    top.children.map((c: Any) => ({ id: c.id, name: `${top.name} / ${c.name}`, hod_name: c.hod_name })));
  const byDept = new Map<string, Any[]>();
  for (const a of state.activities) {
    const key = subs.find((d) => d.id === a.department_id)?.name ?? "Not placed in a department";
    byDept.set(key, [...(byDept.get(key) ?? []), a]);
  }

  $app.innerHTML = `
    <div class="spread"><div><h1>Record of processing activities</h1>
      <p class="muted">${state.activities.length} activities. Each one is completed by the department that owns it and signed by someone with authority.</p></div>
      <div class="row">
        ${write ? `<button class="ai" id="suggest">${proposed.suggestions.length ? "Re-propose activities" : "Propose activities"}</button>
        <button class="ai" id="review">${review ? "Re-run AI review" : "AI review register"}</button>` : ""}
        <a href="/api/organisations/${orgId}/register/export?format=csv"><button>Export CSV</button></a>
      </div></div>

    ${state.contradictions.length ? `<div class="notice bad">The register records ${state.contradictions.map((c: string) => esc(label(c))).join(", ")}, which the assessment questionnaire said was not processed. One of the two is wrong.</div>` : ""}

    ${proposed.suggestions.length ? `<div class="card ai">
      <div class="spread"><div><h3 style="margin:0">Proposed activities</h3>
        <p class="small" style="margin:.2rem 0">Worked out from the assessment answers, the asset list and anything discovery found. Tick what is real — each one is created with its answers pre-filled as <b>inferred</b>, ready for the department to correct.</p></div>
        <span class="small muted">${esc(proposed.model ?? "")} · ${esc((proposed.generated_at ?? "").slice(0, 16))}</span></div>
      ${["core", "likely", "possible"].map((tier) => {
        const group = proposed.suggestions.filter((x: Any) => x.priority === tier);
        if (!group.length) return "";
        return `<div style="margin-top:.6rem"><b class="small">${tier === "core" ? "Certainly applies" : tier === "likely" ? "Likely" : "Worth asking about"}</b>
          ${group.map((x: Any) => `<label class="question" style="display:block;cursor:pointer">
            <div class="row"><input type="checkbox" data-suggest-ref="${esc(x.ref)}" ${tier === "core" ? "checked" : ""} />
              <b>${esc(x.ref)} · ${esc(x.name)}</b> ${badge(label(x.record_type))} ${badge(x.confidence)}
              <span class="small muted">${esc(label(x.department ?? ""))}</span></div>
            <div class="small" style="margin-left:1.4rem">${esc(x.purpose)}</div>
            <div class="small muted" style="margin-left:1.4rem">
              ${esc((x.data_categories ?? []).map(label).join(", ") || "no categories inferred")}
              ${x.retention_period ? ` · keeps for ${esc(x.retention_period)}` : " · no retention inferred"}
              ${x.cross_border === "yes" ? " · crosses a border" : ""}</div>
            <div class="small muted" style="margin-left:1.4rem"><i>Why: ${esc(x.evidence)}</i></div>
          </label>`).join("")}</div>`;
      }).join("")}
      ${proposed.notes?.length ? `<div class="small" style="margin-top:.5rem"><b>Before accepting:</b><ul class="tight">${proposed.notes.map((n: string) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
      <div class="row" style="margin-top:.5rem"><button class="primary" id="accept-suggestions">Create selected</button>
        <span class="small muted">Nothing is created until you press this.</span></div>
    </div>` : ""}

    ${state.issues.length ? `<div class="card"><h3>Register checks</h3>
      <table class="small">${state.issues.map((i: Any) => `<tr><td>${badge(i.severity)}</td><td class="mono">${esc(i.activity_ref)}</td><td>${esc(i.issue)}</td></tr>`).join("")}</table></div>` : ""}

    ${review ? `<div class="card ai"><h3>AI review</h3><p>${esc(review.summary)}</p>
      ${review.findings.length ? `<table class="small"><tr><th>Ref</th><th>Severity</th><th>Issue</th><th>Suggested fix</th></tr>
        ${review.findings.map((f: Any) => `<tr><td class="mono">${esc(f.activity_ref)}</td><td>${badge(f.severity)}</td><td>${esc(f.issue)}</td><td>${esc(f.suggested_fix)}</td></tr>`).join("")}</table>` : ""}
      ${review.missing_activities.length ? `<div><b>Processing you probably have but have not recorded:</b><ul class="tight">${review.missing_activities.map((m: string) => `<li>${esc(m)}</li>`).join("")}</ul></div>` : ""}
      <div class="small muted">${esc(state.review_meta?.model ?? "")} · ${esc((state.review_meta?.created_at ?? "").slice(0, 16))}</div></div>` : ""}

    ${[...byDept.entries()].map(([dept, list]) => `<div class="card table-wrap">
      <h3>${esc(dept)}</h3>
      <table><tr><th>Ref</th><th>Activity</th><th>Type</th><th>Status</th><th>Complete</th><th>Sign-off</th></tr>
      ${list.map((a: Any) => `<tr>
        <td class="mono">${esc(a.ref)}</td>
        <td><a href="#/o/${orgId}/act/${a.id}">${esc(a.name)}</a>
          <div class="small muted">${esc(fieldValue(a.fields.purpose ?? ""))}</div></td>
        <td class="small">${a.record_type === "unknown" ? `<span class="badge warn">role unconfirmed</span>` : esc(label(a.record_type))}</td>
        <td>${badge(a.status)}</td>
        <td class="small">${a.completeness.answered}/${a.completeness.visible}${a.completeness.complete ? "" : ` <span class="badge warn">${a.completeness.missing.length} required</span>`}</td>
        <td>${a.signed ? (a.signature_stale ? `<span class="badge bad">signed, then edited</span>` : badge("signed")) : `<span class="muted small">—</span>`}</td>
      </tr>`).join("")}</table></div>`).join("")}

    ${write ? `<div class="card"><h3>Add an activity</h3>
      ${subs.length ? `<form id="new-activity" class="form-grid">
        <label>Reference<input name="ref" required placeholder="ROPA-01" /></label>
        <label>Name<input name="name" required minlength="3" placeholder="Payroll administration" /></label>
        <label>Sub-department<select name="department_id" required><option value="">— choose —</option>
          ${subs.map((d) => `<option value="${d.id}">${esc(d.name)}${d.hod_name ? ` (HOD ${esc(d.hod_name)})` : ""}</option>`).join("")}</select></label>
        <label>Record type<select name="record_type">${ropaMeta.record_types.map((r: string) => `<option value="${r}">${r === "unknown" ? "I don't know yet" : label(r)}</option>`).join("")}</select></label>
        <fieldset style="grid-column:1/-1"><legend class="small">Process owner (optional — their link is created straight away)</legend>
          <div class="form-grid">
            <label>Name<input name="po_name" /></label>
            <label>Email<input name="po_email" type="email" /></label>
            <label>Due date<input name="po_due" type="date" /></label></div></fieldset>
        <div><button class="primary">Create</button></div>
      </form><div id="create-out"></div>
      <p class="small muted">The sub-department's HOD becomes the signing authority; you can change that on the activity.</p>`
      : `<p class="small">Set up departments and sub-departments first — every activity belongs to one. <a href="#/o/${orgId}/departments">Departments →</a></p>`}</div>` : ""}`;

  const suggestBtn = $app.querySelector<HTMLButtonElement>("#suggest");
  if (suggestBtn) suggestBtn.onclick = () => busy(suggestBtn, async () => {
    const r = await api(`/api/organisations/${orgId}/activities/suggest`, { method: "POST" });
    toast(`${r.suggestions.length} activities proposed`);
    await renderRegister(orgId);
  });

  const acceptBtn = $app.querySelector<HTMLButtonElement>("#accept-suggestions");
  if (acceptBtn) acceptBtn.onclick = () => busy(acceptBtn, async () => {
    const refs = [...$app.querySelectorAll<HTMLInputElement>("input[data-suggest-ref]:checked")].map((i) => i.dataset.suggestRef!);
    if (!refs.length) return toast("Nothing selected");
    const r = await api(`/api/organisations/${orgId}/activities/suggest/accept`, { method: "POST", body: { refs } });
    toast(`${r.created.length} created${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}`);
    await renderRegister(orgId);
  });

  const reviewBtn = $app.querySelector<HTMLButtonElement>("#review");
  if (reviewBtn) reviewBtn.onclick = () => busy(reviewBtn, async () => {
    await api(`/api/organisations/${orgId}/register/review`, { method: "POST" });
    await renderRegister(orgId);
  });

  const form = $app.querySelector<HTMLFormElement>("#new-activity");
  if (form) form.onsubmit = (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (!!f.po_name !== !!f.po_email) return toast("Give both the process owner's name and email, or neither");
    const body = {
      ref: f.ref, name: f.name, record_type: f.record_type, department_id: Number(f.department_id),
      process_owner: f.po_name ? { name: f.po_name, email: f.po_email, due_date: f.po_due || null } : null,
    };
    busy(form.querySelector("button"), async () => {
      const r = await api(`/api/organisations/${orgId}/activities`, { method: "POST", body });
      if (!r.process_owner_link) { location.hash = `#/o/${orgId}/act/${r.id}`; return; }
      // Stay here long enough to copy the link, which is shown only once.
      form.reset();
      $app.querySelector("#create-out")!.innerHTML = linkBox(r.process_owner_link.link, r.process_owner_link.expires_at,
        `For ${esc(f.po_name)}. <a href="#/o/${orgId}/act/${r.id}">Open the activity →</a>`);
      bindCopy($app);
    });
  };
}

// ---------- assets and people ----------
async function renderAssets(orgId: number) {
  const [assets, people, parties, suggested] = await Promise.all([
    api(`/api/organisations/${orgId}/assets`),
    api(`/api/organisations/${orgId}/people`),
    api(`/api/organisations/${orgId}/third-parties`),
    api(`/api/organisations/${orgId}/assets/suggest`),
  ]);

  $app.innerHTML = `
    <h1>Assets, people and third parties</h1>

    ${suggested.suggestions?.length ? `<div class="card"><h3>Suggested from the assessment answers</h3>
      <p class="small muted">Derived from what was already answered about infrastructure, hosting regions, premises and licences. Tick the ones that are real.</p>
      ${suggested.suggestions.map((sg: Any, i: number) => `<label class="row small" style="display:flex;gap:.4rem">
        <input type="checkbox" data-suggest="${esc(sg.name)}" checked />
        <span><b>${esc(sg.name)}</b> · ${esc(label(sg.kind))}${sg.country ? ` · ${esc(sg.country)}` : ""}
        <span class="muted">${esc(sg.description)}</span>
        <span class="mono muted"> (${esc(sg.from)})</span></span></label>`).join("")}
      <div class="row" style="margin-top:.5rem"><button class="primary" id="create-suggested">Create selected</button></div></div>`
      : suggested.reason ? `<div class="notice info small">${esc(suggested.reason)} Link one to get starter asset suggestions.</div>` : ""}

    <details class="card"><summary>Bulk import from a spreadsheet</summary>
      <div class="form-grid" style="margin-top:.5rem">
        <label style="grid-column:1/-1">Assets — one per line: <span class="mono">name, kind, provider, country, description</span>
          <textarea id="asset-paste" rows="4" placeholder="Core lending platform, application, on-prem, IN, System of record&#10;HR file share, file_share, , IN"></textarea></label>
        <div><button id="import-assets">Import assets</button></div>
        <label style="grid-column:1/-1">People — paste any export with a name and an email column
          <textarea id="people-paste" rows="4" placeholder="Name,Email,Department&#10;Priya Menon,priya@example.com,Operations"></textarea></label>
        <div class="row"><button id="import-people">Import people</button>
          <label class="small row"><input type="checkbox" id="from-tasks" /> also add task assignees from the assessment</label></div>
      </div>
      <div id="import-out"></div></details>

    <div class="card table-wrap"><h3>Systems and stores</h3>
      ${assets.length ? `<table><tr><th>Name</th><th>Kind</th><th>Hosting</th><th>Country</th><th>Source</th><th></th></tr>
        ${assets.map((a: Any) => `<tr><td>${esc(a.name)}<div class="small muted">${esc(a.description ?? "")}</div></td>
          <td>${esc(label(a.kind))}</td><td class="small">${esc(a.provider ?? a.hosting ?? "")}</td><td>${esc(a.country ?? "—")}</td>
          <td>${a.source === "discovered" ? badge("discovered", "ai") : `<span class="small muted">manual</span>`}</td>
          <td><button class="danger" data-del-asset="${a.id}">Delete</button></td></tr>`).join("")}</table>` : `<p class="muted">No assets yet. Add them here, or import a scan under Discovery.</p>`}
      <form id="new-asset" class="form-grid">
        <label>Name<input name="name" required /></label>
        <label>Kind<select name="kind">${ropaMeta.asset_kinds.map((k: string) => `<option value="${k}">${label(k)}</option>`).join("")}</select></label>
        <label>Provider / vendor<input name="provider" /></label>
        <label>Country<select name="country"><option value="">—</option>${countryOptions()}</select></label>
        <label style="grid-column:1/-1">Description<input name="description" /></label>
        <div><button class="primary">Add asset</button></div>
      </form></div>

    <div class="card table-wrap"><h3>People</h3>
      ${people.length ? `<table><tr><th>Name</th><th>Email</th><th>Department</th></tr>
        ${people.map((p: Any) => `<tr><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${esc(p.department ?? "")}</td></tr>`).join("")}</table>` : `<p class="muted">Nobody yet — people are added when you assign an activity.</p>`}</div>

    <div class="card table-wrap"><h3>Third parties</h3>
      ${parties.length ? `<table><tr><th>Name</th><th>Role</th><th>Country</th><th>DPA</th></tr>
        ${parties.map((t: Any) => `<tr><td>${esc(t.name)}</td><td>${esc(label(t.role))}</td><td>${esc(t.country ?? "—")}</td>
          <td>${t.dpa_in_place ? badge("in place", "ok") : `<span class="badge bad">missing</span>`}</td></tr>`).join("")}</table>` : `<p class="muted">None recorded.</p>`}
      <form id="new-party" class="form-grid">
        <label>Name<input name="name" required /></label>
        <label>Role<select name="role">
          <option value="processor">Processor</option><option value="sub_processor">Sub-processor</option>
          <option value="joint_controller">Joint controller</option><option value="recipient">Recipient</option></select></label>
        <label>Country<select name="country"><option value="">—</option>${countryOptions()}</select></label>
        <label>DPA in place<select name="dpa_in_place"><option value="false">No</option><option value="true">Yes</option></select></label>
        <div><button class="primary">Add third party</button></div>
      </form></div>`;

  $app.querySelector<HTMLFormElement>("#new-asset")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    busy(f.querySelector("button"), async () => {
      await api(`/api/organisations/${orgId}/assets`, { method: "POST", body: Object.fromEntries(new FormData(f)) });
      await renderAssets(orgId);
    });
  };
  $app.querySelector<HTMLFormElement>("#new-party")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const fd = Object.fromEntries(new FormData(f)) as Any;
    busy(f.querySelector("button"), async () => {
      await api(`/api/organisations/${orgId}/third-parties`, { method: "POST", body: { ...fd, dpa_in_place: fd.dpa_in_place === "true" } });
      await renderAssets(orgId);
    });
  };
  const createSuggested = $app.querySelector<HTMLButtonElement>("#create-suggested");
  if (createSuggested) createSuggested.onclick = () => busy(createSuggested, async () => {
    const names = [...$app.querySelectorAll<HTMLInputElement>("input[data-suggest]:checked")].map((i) => i.dataset.suggest!);
    if (!names.length) return toast("Nothing selected");
    const r = await api(`/api/organisations/${orgId}/assets/suggest`, { method: "POST", body: { names } });
    toast(`${r.created} assets created`);
    await renderAssets(orgId);
  });

  const importAssets = $app.querySelector<HTMLButtonElement>("#import-assets")!;
  importAssets.onclick = () => busy(importAssets, async () => {
    const text = $app.querySelector<HTMLTextAreaElement>("#asset-paste")!.value.trim();
    if (!text) return toast("Paste something first");
    const r = await api(`/api/organisations/${orgId}/assets/import`, { method: "POST", body: { text } });
    $app.querySelector("#import-out")!.innerHTML = `<div class="notice info small">Imported ${r.imported}${r.duplicates ? `, ${r.duplicates} already existed` : ""}${r.skipped.length ? `, ${r.skipped.length} line(s) skipped` : ""}.</div>`;
    await renderAssets(orgId);
  });

  const importPeople = $app.querySelector<HTMLButtonElement>("#import-people")!;
  importPeople.onclick = () => busy(importPeople, async () => {
    const text = $app.querySelector<HTMLTextAreaElement>("#people-paste")!.value.trim();
    const fromTasks = $app.querySelector<HTMLInputElement>("#from-tasks")!.checked;
    if (!text && !fromTasks) return toast("Paste something, or tick the task assignees box");
    const r = await api(`/api/organisations/${orgId}/people/import`, { method: "POST", body: { text, include_task_assignees: fromTasks } });
    $app.querySelector("#import-out")!.innerHTML = `<div class="notice info small">Imported ${r.imported} people${r.skipped.length ? `, ${r.skipped.length} line(s) had no usable email` : ""}.</div>`;
    await renderAssets(orgId);
  });

  $app.querySelectorAll<HTMLButtonElement>("button[data-del-asset]").forEach((b) => {
    b.onclick = () => confirm("Delete this asset?") && busy(b, async () => {
      await api(`/api/organisations/${orgId}/assets/${b.dataset.delAsset}`, { method: "DELETE" });
      await renderAssets(orgId);
    });
  });
}

// ---------- flows and transfer assessments ----------
async function renderFlows(orgId: number) {
  const st = await api(`/api/organisations/${orgId}/flows`);
  const crossBorder = st.flows.filter((f: Any) => f.residency.cross_border);

  const diagram = () => {
    const groups = new Map<string, Set<string>>();
    for (const f of st.flows) {
      for (const [country, name] of [[f.flow.origin_country, f.source], [f.flow.destination_country, f.destination]]) {
        groups.set(country, (groups.get(country) ?? new Set()).add(name));
      }
    }
    return [...groups.entries()].map(([country, names]) => `<div class="stat">
      <b>${esc(ropaMeta.countries.find((c: Any) => c.code === country)?.name ?? country)}</b>
      ${[...names].map((n) => `<div class="small">${esc(n)}</div>`).join("")}</div>`).join("");
  };

  $app.innerHTML = `
    <h1>Data flows</h1>
    <p class="muted">${st.flows.length} flows, ${crossBorder.length} crossing a border. Residency rules run on every one.</p>
    ${st.flows.length ? `<div class="grid">${diagram()}</div>` : ""}

    ${st.flows.map((f: Any) => {
      const r = f.residency;
      return `<div class="card">
        <div class="spread"><div>
          <h3 style="margin:0">${esc(f.flow.name)}</h3>
          <div class="small muted">${esc(f.source)} → ${esc(f.destination)}${f.activity ? ` · ${esc(f.activity.ref)} ${esc(f.activity.name)}` : ""}</div>
          <div class="small">${esc(f.flow.data_categories.map(label).join(", ") || "no categories recorded")}</div>
        </div><div class="row">${badge(r.overall)}${r.tia_required ? `<span class="badge warn">TIA required</span>` : ""}
          <button class="danger" data-del-flow="${f.flow.id}">Delete</button></div></div>

        <table class="small" style="margin-top:.5rem"><tr><th>Regime</th><th>Outcome</th><th>Needs</th><th>Basis</th></tr>
          ${r.results.map((x: Any) => `<tr><td>${esc(x.regime)}</td><td>${badge(x.outcome)}</td>
            <td>${esc(x.required_mechanisms.join("; ") || "—")}</td>
            <td>${esc(x.rationale)}<div class="muted">${esc(x.citations.join(" · "))}</div></td></tr>`).join("")}
        </table>
        <div class="small muted">Adequacy and localisation lists last verified ${esc(r.sources_last_verified)}.</div>

        ${r.tia_required ? `<details ${f.tia ? "open" : ""}><summary>Transfer impact assessment</summary>
          <div class="row"><button class="ai" data-tia-draft="${f.flow.id}">${f.tia?.llm_draft ? "Re-draft with AI" : "Draft with AI"}</button>
            ${f.tia ? `<span class="badge">${esc(label(f.tia.status))}</span>` : ""}</div>
          ${f.tia?.llm_draft ? `<div class="suggestion small">
            <b>Draft — verify before adopting.</b>
            <p><b>Law:</b> ${esc(f.tia.llm_draft.law_review)}</p>
            <p><b>Government access:</b> ${esc(f.tia.llm_draft.government_access)}</p>
            <p><b>Supplementary measures:</b></p><ul class="tight">${(f.tia.llm_draft.supplementary_measures ?? []).map((m: string) => `<li>${esc(m)}</li>`).join("")}</ul>
            <p><b>Residual risk:</b> ${badge(f.tia.llm_draft.residual_risk)} — ${esc(f.tia.llm_draft.conclusion)}</p>
            ${(f.tia.llm_draft.open_points ?? []).length ? `<p><b>Open points:</b></p><ul class="tight">${f.tia.llm_draft.open_points.map((m: string) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
          </div>` : ""}
          <form data-tia="${f.flow.id}" class="form-grid">
            <label style="grid-column:1/-1">Conclusion (your words, not the model's)<textarea name="conclusion">${esc(f.tia?.conclusion ?? "")}</textarea></label>
            <label>Residual risk<select name="residual_risk">${["low", "medium", "high"].map((x) => `<option ${f.tia?.residual_risk === x ? "selected" : ""}>${x}</option>`).join("")}</select></label>
            <label>Assessor<input name="assessor" value="${esc(f.tia?.assessor ?? "")}" /></label>
            <label>Approver<input name="approver" value="${esc(f.tia?.approver ?? "")}" /></label>
            <label>Review date<input name="review_date" type="date" value="${esc(f.tia?.review_date ?? "")}" /></label>
            <label>Status<select name="status">${["draft", "in_review", "approved"].map((x) => `<option ${f.tia?.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></label>
            <div><button class="primary">Save assessment</button></div>
          </form></details>` : ""}
      </div>`;
    }).join("")}

    <div class="card"><h3>Add a flow</h3>
      <form id="new-flow" class="form-grid">
        <label>Name<input name="name" required minlength="3" placeholder="Payroll export to processor" /></label>
        <label>Activity<select name="activity_id"><option value="">—</option>${st.activities.map((a: Any) => `<option value="${a.id}">${esc(a.ref)} ${esc(a.name)}</option>`).join("")}</select></label>
        <label>From asset<select name="source_asset_id"><option value="">—</option>${st.assets.map((a: Any) => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select></label>
        <label>To asset<select name="destination_asset_id"><option value="">—</option>${st.assets.map((a: Any) => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select></label>
        <label>Or to third party<select name="destination_third_party_id"><option value="">—</option>${st.third_parties.map((t: Any) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label>
        <label>Origin country<select name="origin_country">${countryOptions("IN")}</select></label>
        <label>Destination country<select name="destination_country">${countryOptions("US")}</select></label>
        <label>Transfer mechanism<select name="transfer_mechanism">
          <option value="">—</option><option value="adequacy">Adequacy</option><option value="sccs">SCCs</option>
          <option value="uk_idta">UK IDTA</option><option value="bcrs">BCRs</option><option value="derogation">Derogation</option>
          <option value="none_yet">Nothing in place</option></select></label>
        <label>Frequency<select name="frequency"><option value="">—</option>${["continuous", "daily", "weekly", "monthly", "ad_hoc"].map((x) => `<option value="${x}">${label(x)}</option>`).join("")}</select></label>
        <label style="grid-column:1/-1">Data categories
          <select name="data_categories" multiple size="5">${ropaMeta.data_categories.map((c: Any) => `<option value="${c.id}">${esc(c.label)}</option>`).join("")}</select></label>
        <div><button class="primary">Add flow</button></div>
      </form></div>`;

  $app.querySelector<HTMLFormElement>("#new-flow")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const fd = new FormData(f);
    const num = (k: string) => (fd.get(k) ? Number(fd.get(k)) : null);
    busy(f.querySelector("button"), async () => {
      await api(`/api/organisations/${orgId}/flows`, {
        method: "POST",
        body: {
          name: fd.get("name"),
          activity_id: num("activity_id"),
          source_asset_id: num("source_asset_id"),
          destination_asset_id: num("destination_asset_id"),
          destination_third_party_id: num("destination_third_party_id"),
          origin_country: fd.get("origin_country"),
          destination_country: fd.get("destination_country"),
          transfer_mechanism: fd.get("transfer_mechanism") || null,
          frequency: fd.get("frequency") || null,
          data_categories: fd.getAll("data_categories"),
        },
      });
      await renderFlows(orgId);
    });
  };

  $app.querySelectorAll<HTMLButtonElement>("button[data-del-flow]").forEach((b) => {
    b.onclick = () => confirm("Delete this flow?") && busy(b, async () => {
      await api(`/api/organisations/${orgId}/flows/${b.dataset.delFlow}`, { method: "DELETE" });
      await renderFlows(orgId);
    });
  });

  $app.querySelectorAll<HTMLButtonElement>("button[data-tia-draft]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`/api/organisations/${orgId}/flows/${b.dataset.tiaDraft}/tia/draft`, { method: "POST" });
      await renderFlows(orgId);
    });
  });

  $app.querySelectorAll<HTMLFormElement>("form[data-tia]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      busy(f.querySelector("button"), async () => {
        await api(`/api/organisations/${orgId}/flows/${f.dataset.tia}/tia`, { method: "PUT", body: Object.fromEntries(new FormData(f)) });
        toast("Saved");
        await renderFlows(orgId);
      });
    };
  });
}

// ---------- discovery ----------
async function renderDiscovery(orgId: number, scanId: number | null) {
  const scans = await api(`/api/organisations/${orgId}/scans`);
  if (!scanId && scans.length) scanId = scans[0].id;

  const detail = scanId ? await api(`/api/organisations/${orgId}/scans/${scanId}`) : null;
  const counts = detail ? Object.fromEntries(detail.counts.map((c: Any) => [c.status, c.n])) : {};

  $app.innerHTML = `
    <h1>Discovery</h1>
    <p class="muted">Run <span class="mono">gap-scan</span> on the client's machines, then import the report here. Reports contain metadata only — paths, formats, identifier types and counts — never personal data.</p>

    <div class="card"><h3>Import a scan report</h3>
      <div class="row"><input type="file" id="report-file" accept="application/json" />
        <button class="primary" id="import">Import</button></div>
      <details class="small" style="margin-top:.5rem"><summary>How to produce one</summary>
        <pre class="mono">bun run sample-data                                         # synthetic data to try it on
bun run scan -- --path sample-data --out report.json
bun run scan -- --db sqlite:sample-data/lending.sqlite --out db-report.json
bun run scan -- --path ~/some/folder --out report.json      # a real folder
bun run scan -- --path ~/some/folder --baseline last.json --out report.json</pre>
        <p>The last form adds change frequency by comparing against a previous report. Reports are written where you run the command.</p></details></div>

    ${scans.length ? `<div class="card table-wrap"><h3>Scans</h3><table>
      <tr><th>Host</th><th>When</th><th>Findings</th><th>Targets</th><th></th></tr>
      ${scans.map((s: Any) => `<tr class="${s.id === scanId ? "" : "inactive"}">
        <td>${esc(s.host)}</td><td class="small">${esc(s.imported_at.slice(0, 16))}</td><td>${s.finding_count}</td>
        <td class="small">${esc((s.targets ?? []).map((t: Any) => t.target).join(", "))}</td>
        <td><a href="#/o/${orgId}/discovery/${s.id}"><button>Open</button></a></td></tr>`).join("")}</table></div>` : ""}

    ${detail ? `
      <div class="grid">
        <div class="stat"><b>${detail.scan.finding_count}</b>findings</div>
        <div class="stat"><b>${counts.pending ?? 0}</b>pending review</div>
        <div class="stat"><b>${counts.accepted ?? 0}</b>accepted</div>
        <div class="stat"><b>${counts.rejected ?? 0}</b>rejected</div>
      </div>
      <div class="spread"><h2>Clusters</h2><button class="ai" id="cluster">${detail.clusters.length ? "Re-cluster with AI" : "Cluster with AI"}</button></div>
      <p class="small muted">Findings are grouped deterministically by folder or table first; only those groups go to the model, never the file list.</p>
      ${detail.clusters.map((c: Any) => `<div class="card">
        <div class="spread"><div><h3 style="margin:0">${esc(c.name)}</h3>
          <div class="small muted">${esc(c.description ?? "")}</div>
          <div class="small mono">${esc(c.key_prefix)}</div></div>
          <div class="row">${badge(c.status)}${c.confidence ? badge(c.confidence) : ""}
            ${c.false_positive_risk === "high" ? `<span class="badge bad">false positives likely</span>` : ""}</div></div>
        <div class="small">${c.finding_count} findings · ${esc((c.data_types ?? []).map(label).join(", "))}</div>
        ${c.suggested_activity ? `<div class="suggestion small"><b>Suggested activity:</b> ${esc(c.suggested_activity.name)} (${esc(c.suggested_activity.department)})
          <div>${esc(c.suggested_activity.purpose)}</div>
          <div class="muted">Retention: ${esc(c.suggested_activity.suggested_retention)} · ${esc(c.suggested_activity.notes ?? "")}</div></div>` : ""}
        ${c.status === "pending" ? `<form data-promote="${c.id}" class="form-grid">
          <label>Asset name<input name="asset_name" value="${esc(c.name)}" required /></label>
          <label>Asset kind<select name="asset_kind">${ropaMeta.asset_kinds.map((k: string) => `<option value="${k}" ${k === c.store_kind ? "selected" : ""}>${label(k)}</option>`).join("")}</select></label>
          <label>Country<select name="country"><option value="">—</option>${countryOptions()}</select></label>
          <label>Also create activity<select name="create_activity"><option value="false">No</option><option value="true">Yes</option></select></label>
          <label>Activity ref<input name="activity_ref" placeholder="ROPA-0x" /></label>
          <label>Activity name<input name="activity_name" value="${esc(c.suggested_activity?.name ?? "")}" /></label>
          <label>Department<input name="department" value="${esc(c.suggested_activity?.department ?? "")}" /></label>
          <div class="row"><button class="primary">Accept</button><button type="button" class="danger" data-reject="${c.id}">Reject</button></div>
        </form>` : `<div class="small muted">${c.asset_id ? `Promoted to asset #${c.asset_id}` : ""}${c.activity_id ? `, activity #${c.activity_id}` : ""}</div>`}
      </div>`).join("")}
      <details class="card"><summary>Raw findings (first 200 pending)</summary><div id="findings">Loading…</div></details>
    ` : `<p class="muted">No scans imported yet.</p>`}`;

  const importBtn = $app.querySelector<HTMLButtonElement>("#import")!;
  importBtn.onclick = () => busy(importBtn, async () => {
    const input = $app.querySelector<HTMLInputElement>("#report-file")!;
    const file = input.files?.[0];
    if (!file) return toast("Choose a report file first");
    const report = JSON.parse(await file.text());
    const r = await api(`/api/organisations/${orgId}/scans`, { method: "POST", body: report });
    toast(`Imported ${r.imported} findings${r.unreadable ? `, ${r.unreadable} path(s) unreadable` : ""}`);
    location.hash = `#/o/${orgId}/discovery/${r.scan_id}`;
  });

  const clusterBtn = $app.querySelector<HTMLButtonElement>("#cluster");
  if (clusterBtn) clusterBtn.onclick = () => busy(clusterBtn, async () => {
    const r = await api(`/api/organisations/${orgId}/scans/${scanId}/cluster`, { method: "POST" });
    toast(`${r.clusters.length} clusters`);
    await renderDiscovery(orgId, scanId);
  });

  $app.querySelectorAll<HTMLFormElement>("form[data-promote]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(f)) as Any;
      busy(f.querySelector("button"), async () => {
        await api(`/api/organisations/${orgId}/scans/${scanId}/clusters/${f.dataset.promote}/promote`, {
          method: "POST",
          body: { ...fd, create_activity: fd.create_activity === "true" },
        });
        toast("Promoted");
        await renderDiscovery(orgId, scanId);
      });
    };
  });

  $app.querySelectorAll<HTMLButtonElement>("button[data-reject]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`/api/organisations/${orgId}/scans/${scanId}/clusters/${b.dataset.reject}/reject`, { method: "POST" });
      await renderDiscovery(orgId, scanId);
    });
  });

  const findingsBox = $app.querySelector<HTMLElement>("#findings");
  if (findingsBox && scanId) {
    const findings = await api(`/api/organisations/${orgId}/scans/${scanId}/findings?status=pending&limit=200`);
    findingsBox.innerHTML = `<table class="small"><tr><th>Location</th><th>Format</th><th>Types</th><th>Readable by</th><th>Modified</th></tr>
      ${findings.map((f: Any) => `<tr><td class="mono" style="word-break:break-all">${esc(f.location)}</td>
        <td>${esc(f.format ?? "")}${f.parsed ? "" : ` <span class="badge warn">not parsed</span>`}</td>
        <td>${esc(f.data_types.map(label).join(", "))}</td>
        <td>${f.readable_by === "everyone" ? `<span class="badge bad">everyone</span>` : esc(f.readable_by ?? "")}</td>
        <td>${esc((f.last_modified ?? "").slice(0, 10))}${f.change_frequency ? ` <span class="badge">${esc(label(f.change_frequency))}</span>` : ""}</td></tr>`).join("")}</table>`;
  }
}

// ---------- assignments overview ----------
async function renderAssignments(orgId: number) {
  const rows = await api(`/api/organisations/${orgId}/assignments`);
  const today = new Date().toISOString().slice(0, 10);
  $app.innerHTML = `
    <h1>Assignments</h1>
    <p class="muted">Who owes what, and by when. Links are per person and per role.</p>
    <div class="card table-wrap">${rows.length ? `<table>
      <tr><th>Activity</th><th>Person</th><th>Role</th><th>Due</th><th>Status</th></tr>
      ${rows.map((r: Any) => `<tr>
        <td><a href="#/o/${orgId}/act/${r.activity_id}">${esc(r.ref)} ${esc(r.activity_name)}</a> ${badge(r.activity_status)}</td>
        <td>${esc(r.person_name)}<div class="small muted">${esc(r.person_email)}</div></td>
        <td>${esc(label(r.role))}</td>
        <td>${r.due_date ? `${esc(r.due_date)} ${r.due_date < today && r.status !== "done" ? `<span class="badge bad">overdue</span>` : ""}` : "—"}</td>
        <td>${badge(r.status)}</td></tr>`).join("")}</table>` : `<p class="muted">Nothing assigned yet.</p>`}</div>`;
}

// ---------- questionnaire customisation ----------
async function renderQuestionnaire(orgId: number) {
  const st = await api(`/api/organisations/${orgId}/questionnaire`);
  const hidden = new Set(st.overrides.filter((o: Any) => o.hidden).map((o: Any) => o.question_id));

  $app.innerHTML = `
    <h1>Customise the ROPA questionnaire</h1>
    <p class="muted">Template ${esc(st.template_version)}. Hide questions that do not apply, reword them in the client's language, or add your own. Custom questions appear in exports alongside the standard ones.</p>

    ${st.sections.map((s: Any) => {
      const qs = st.questions.filter((q: Any) => q.section === s.id);
      return `<div class="card"><h3>${esc(s.title)}</h3>
        <table class="small"><tr><th>Question</th><th>Type</th><th>Maps to</th><th></th></tr>
        ${qs.map((q: Any) => `<tr class="${hidden.has(q.id) ? "inactive" : ""}">
          <td>${esc(q.text)}${q.custom ? ` ${badge("custom", "accent")}` : ""}${q.required_for?.length ? ` ${badge("required", "warn")}` : ""}</td>
          <td>${esc(q.type)}</td><td class="mono">${esc(q.maps_to ?? "—")}</td>
          <td class="row">
            <button data-rename="${esc(q.id)}">Reword</button>
            ${q.custom ? `<button class="danger" data-delete-custom="${esc(q.id)}">Delete</button>`
              : `<button data-toggle="${esc(q.id)}" data-hidden="${hidden.has(q.id) ? "1" : "0"}">${hidden.has(q.id) ? "Show" : "Hide"}</button>`}
          </td></tr>`).join("")}</table></div>`;
    }).join("")}

    <div class="card"><h3>Add a question</h3>
      <form id="new-question" class="form-grid">
        <label>Id<input name="question_id" required placeholder="ropa_internal_ref" pattern="[a-z0-9_]+" /></label>
        <label>Section<select name="section">${st.sections.map((s: Any) => `<option value="${s.id}">${esc(s.title)}</option>`).join("")}</select></label>
        <label>Type<select name="type"><option value="text">Text</option><option value="single">Single choice</option><option value="multi">Multi choice</option></select></label>
        <label>Maps to field (optional)<input name="maps_to" placeholder="internal_reference" /></label>
        <label style="grid-column:1/-1">Question<input name="text" required minlength="5" /></label>
        <label style="grid-column:1/-1">Options (comma separated, for choice questions)<input name="options" placeholder="yes, no, not sure" /></label>
        <div><button class="primary">Add</button></div>
      </form></div>`;

  const save = (body: Any) => api(`/api/organisations/${orgId}/questionnaire`, { method: "POST", body });

  $app.querySelectorAll<HTMLButtonElement>("button[data-toggle]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await save({ question_id: b.dataset.toggle, hidden: b.dataset.hidden !== "1" });
      await renderQuestionnaire(orgId);
    });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-rename]").forEach((b) => {
    b.onclick = () => {
      const text = prompt("New wording for this question:");
      if (!text) return;
      busy(b, async () => { await save({ question_id: b.dataset.rename, text_override: text }); await renderQuestionnaire(orgId); });
    };
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-delete-custom]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`/api/organisations/${orgId}/questionnaire/custom`, { method: "DELETE", body: { question_id: b.dataset.deleteCustom } });
      await renderQuestionnaire(orgId);
    });
  });
  $app.querySelector<HTMLFormElement>("#new-question")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const fd = Object.fromEntries(new FormData(f)) as Any;
    const options = String(fd.options ?? "").split(",").map((o: string) => o.trim()).filter(Boolean)
      .map((o: string) => ({ value: o.toLowerCase().replace(/[^a-z0-9]+/g, "_"), label: o }));
    busy(f.querySelector("button"), async () => {
      await api(`/api/organisations/${orgId}/questionnaire/custom`, {
        method: "POST",
        body: { ...fd, maps_to: fd.maps_to || null, options: options.length ? options : null },
      });
      await renderQuestionnaire(orgId);
    });
  };
}

export { store };
