import { canManage, canWrite, myRole } from "./account.ts";
import { $app, api, badge, bindQuestions, busy, esc, label, renderQuestion, toast, type Any } from "./ui.ts";

/**
 * One processing activity, laid out in the order the work happens: the process owner fills it in,
 * the privacy team maps its data flows, evaluates it, the manager approves, the signing authority signs.
 */

const STAGES = ["draft", "assigned", "in_progress", "submitted", "flow_mapping", "evaluation", "approved", "signed"];
const STAGE_LABEL: Record<string, string> = {
  draft: "Draft", assigned: "Assigned", in_progress: "Being filled in", submitted: "Submitted",
  flow_mapping: "Flow mapping", evaluation: "Evaluation", approved: "Approved", signed: "Signed",
};

const linkBox = (link: string, expires: string, note = "") => {
  const url = `${location.origin}${link}`;
  return `<div class="notice info"><b>Link created — copy it now, it is not shown again.</b>${note ? `<div class="small">${note}</div>` : ""}
    <div class="row" style="margin-top:.3rem"><input value="${esc(url)}" readonly style="flex:1;min-width:16rem" class="link-value" />
    <button class="copy-link" data-url="${esc(url)}">Copy</button></div>
    <div class="small">Expires ${esc(expires.slice(0, 10))}</div></div>`;
};

/** Copy buttons inside a freshly rendered link box. */
export function bindCopy(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>("button.copy-link").forEach((b) => {
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.url!); toast("Copied"); }
      catch { b.parentElement?.querySelector<HTMLInputElement>("input")?.select(); }
    };
  });
}
export { linkBox };

function stepper(status: string) {
  if (status === "needs_update") return `<div class="notice warn">Sent back for changes. The process owner updates it and submits again.</div>`;
  const at = STAGES.indexOf(status);
  return `<div class="stepper">${STAGES.map((s, i) =>
    `<span class="step ${i < at ? "done" : i === at ? "current" : ""}">${STAGE_LABEL[s]}</span>`).join("")}</div>`;
}

const countryOptions = (meta: Any, selected?: string | null, blank = true) =>
  (blank ? `<option value="">— choose —</option>` : "") +
  meta.countries.map((c: Any) => `<option value="${c.code}" ${selected === c.code ? "selected" : ""}>${esc(c.name)}</option>`).join("");

function riskMatrix(risks: Any[]) {
  const live = risks.filter((r) => r.status === "accepted");
  const cell = (l: number, i: number) => {
    const n = live.filter((r) => r.likelihood === l && r.impact === i).length;
    const band = l * i >= 15 ? "high" : l * i >= 8 ? "medium" : "low";
    return `<td class="rm ${band}" title="Likelihood ${l} × impact ${i}">${n || ""}</td>`;
  };
  return `<table class="risk-matrix small"><tr><th></th>${[1, 2, 3, 4, 5].map((i) => `<th>${i}</th>`).join("")}</tr>
    ${[5, 4, 3, 2, 1].map((l) => `<tr><th>${l}</th>${[1, 2, 3, 4, 5].map((i) => cell(l, i)).join("")}</tr>`).join("")}
    <tr><th></th><th colspan="5" class="muted">impact →</th></tr></table>
    <div class="small muted">Likelihood ↑ · accepted risks only</div>`;
}

export async function renderActivity(orgId: number, activityId: number, meta: Any) {
  const base = `/api/organisations/${orgId}/activities/${activityId}`;
  const [st, flowmap] = await Promise.all([api(base), canWrite(orgId) ? api(`${base}/map-flows`) : null]);
  const a = st.activity;
  const rerender = () => renderActivity(orgId, activityId, meta);
  const write = canWrite(orgId);
  const manager = canManage(orgId);
  const role = myRole(orgId);
  const auditor = role === "auditor";
  const editable = ["draft", "assigned", "in_progress", "needs_update"].includes(a.status);
  const reviewStage = ["submitted", "flow_mapping", "evaluation", "approved", "signed"].includes(a.status);
  const dept = st.department;
  const sa = st.signing_authority;

  // ---- the next step, for whoever is looking ----
  const actions: string[] = [];
  if (write) {
    if (["draft", "assigned", "in_progress", "needs_update"].includes(a.status)) actions.push(`<button data-tr="submit">${a.status === "draft" ? "Submit" : "Submit on the owner's behalf"}</button>`);
    if (a.status === "submitted") actions.push(`<button class="primary" data-tr="start_mapping">Start flow mapping</button>`);
    if (a.status === "flow_mapping") actions.push(`<button class="primary" data-tr="finish_mapping">Mapping done — evaluate</button>`);
    if (a.status === "approved") actions.push(`<button class="primary" id="signing-link" ${sa ? "" : "disabled"}>Send to signing authority</button>`);
    if (["submitted", "flow_mapping", "evaluation", "approved"].includes(a.status)) actions.push(`<button data-tr="request_changes">Send back for changes</button>`);
    if (["approved", "signed"].includes(a.status)) actions.push(`<button data-tr="reopen">Reopen</button>`);
  }

  const owners = st.assignments.filter((x: Any) => x.role === "process_owner");
  const review = st.review;

  $app.innerHTML = `
    <div class="spread"><div>
      <h1>${esc(a.name)}</h1>
      <p class="muted"><span class="mono">${esc(a.ref)}</span> ·
        ${a.record_type === "unknown" ? `<span class="badge warn">role unconfirmed</span>` : `${esc(label(a.record_type))} record`} ·
        ${dept ? `${esc(dept.parent ? `${dept.parent} / ` : "")}${esc(dept.name)}` : `<span class="badge bad">no department</span>`} · version ${a.version}</p>
      <div class="row">${badge(a.status)}
        ${st.completeness.complete ? badge("complete", "ok") : `<span class="badge warn">${st.completeness.missing.length} required answers missing</span>`}
        ${st.signature_stale ? `<span class="badge bad">signed, then edited</span>` : ""}</div>
    </div><div class="row">
      <a href="${base}/export"><button>Download CSV${a.status === "signed" ? "" : " (draft)"}</button></a>
      <a href="#/o/${orgId}/register"><button>← Register</button></a></div></div>

    ${stepper(a.status)}

    ${actions.length ? `<div class="card"><div class="row">${actions.join("")}</div><div id="action-out"></div></div>` : ""}

    ${a.record_type === "unknown" ? `<div class="card warn-card"><h3>Controller or processor?</h3>
      <p class="small">The process owner did not know. Until someone confirms it, the stricter controller questions apply, and the record cannot be approved or signed.</p>
      ${write ? `<div class="row"><button class="ai" id="suggest-role">Suggest role</button></div><div id="role-out"></div>` : ""}</div>` : ""}

    <div class="card"><h3>People</h3>
      <table class="small">
        <tr><th>Department</th><td>${dept ? `${esc(dept.parent ? `${dept.parent} / ` : "")}${esc(dept.name)} · HOD ${esc(dept.hod_name ?? "not named")}` : "Not placed — answer the department question below."}</td></tr>
        <tr><th>Signing authority</th><td>${sa ? `${esc(sa.name)} <span class="muted">${esc(sa.email ?? "")}</span>${dept?.hod_person_id === sa.id ? ` <span class="badge">HOD</span>` : ""}` : `<span class="badge warn">not set</span>`}
          ${write && a.status !== "signed" ? `<details style="display:inline-block;margin-left:.5rem"><summary class="small">Change</summary>
            <form id="sa-form" class="form-grid">
              <label>Name<input name="name" required /></label><label>Email<input name="email" type="email" required /></label>
              <div class="row"><button class="primary">Set</button>${dept?.hod_person_id && dept.hod_person_id !== sa?.id ? `<button type="button" id="sa-hod">Use the HOD</button>` : ""}</div>
            </form></details>` : ""}</td></tr>
        <tr><th>Process owner${owners.length === 1 ? "" : "s"}</th><td>${owners.length ? owners.map((x: Any) =>
          `<div class="${x.revoked_at ? "inactive" : ""}">${esc(x.person_name)} <span class="muted">${esc(x.person_email)}</span> ${x.revoked_at ? badge("revoked", "bad") : badge(x.status)}
            ${x.due_date ? `<span class="small muted">due ${esc(x.due_date)}</span>` : ""}
            ${write && !x.revoked_at ? `<button class="danger small-btn" data-revoke="${x.id}">Revoke link</button>` : ""}</div>`).join("") : `<span class="muted">Nobody yet</span>`}</td></tr>
      </table>
      ${write ? `<details><summary class="small">Add a process owner</summary>
        <form id="assign" class="form-grid">
          <label>Name<input name="name" required /></label>
          <label>Email<input name="email" type="email" required /></label>
          <label>Due date<input name="due_date" type="date" /></label>
          <label>Link valid for (days)<input name="expires_in_days" type="number" value="30" min="1" max="365" /></label>
          <div><button class="primary">Create link</button></div>
        </form></details>` : ""}
      <div id="link-out"></div>
      ${st.signoffs.length ? `<table class="small" style="margin-top:.5rem"><tr><th>Signed by</th><th>When</th><th>Statement</th></tr>
        ${st.signoffs.map((s: Any) => `<tr><td>${esc(s.person_name)}<div class="muted">${esc(s.person_email)} · via ${esc(label(s.via))}</div></td><td>${esc(s.signed_at.slice(0, 16))}</td><td>${esc(s.statement)}</td></tr>`).join("")}</table>` : ""}
    </div>

    ${reviewStage || st.flows.length ? flowCard(st, flowmap, meta, write) : ""}
    ${reviewStage ? evaluationCard(orgId, st, write, manager) : ""}
    ${findingsCard(st, auditor || manager, write)}
    ${!auditor ? reviewCard(review, write) : ""}

    ${write && editable ? `<div class="card ai"><h3>Draft from a description</h3>
      <p class="small">Paste what the department says it does. Claude fills in what the description supports and lists what it could not answer; every suggestion is marked as inferred for you to confirm.</p>
      <textarea id="desc" rows="3" placeholder="We run monthly payroll for all employees using…"></textarea>
      <div class="row" style="margin-top:.5rem"><button class="ai" id="draft">Draft answers</button></div>
      <div id="draft-out"></div></div>` : ""}

    <div id="questions">${st.sections.map((s: Any) => {
      const qs = st.questions.filter((q: Any) => q.section === s.id);
      if (!qs.length) return "";
      return `<section class="card"><h2 style="margin-top:0">${esc(s.title)}</h2>
        ${qs.map((q: Any) => renderQuestion(q, { answers: a.answers })).join("")}</section>`;
    }).join("")}</div>

    ${st.versions.length ? `<div class="card"><h3>Versions</h3>
      <table class="small"><tr><th>Version</th><th>When</th><th>By</th><th>Note</th></tr>
      ${st.versions.map((v: Any) => `<tr><td>${v.version}</td><td>${esc(v.created_at.slice(0, 16))}</td><td>${esc(v.created_by)}</td><td>${esc(v.note ?? "")}</td></tr>`).join("")}</table>
      ${st.versions.length > 1 && write ? `<div class="row" style="margin-top:.4rem">
        <select id="diff-from">${st.versions.map((v: Any) => `<option value="${v.version}">v${v.version}</option>`).join("")}</select>
        <select id="diff-to">${st.versions.map((v: Any) => `<option value="${v.version}">v${v.version}</option>`).join("")}</select>
        <button class="ai" id="diff">Summarise changes</button></div><div id="diff-out"></div>` : ""}</div>` : ""}`;

  // Questions bind to their own container so the rest of the page's buttons are not intercepted.
  const questions = $app.querySelector<HTMLElement>("#questions")!;
  if (write) {
    bindQuestions(questions, { questions: st.questions, answers: a.answers }, {
      save: (qid, body) => api(`${base}/answers/${qid}`, { method: "PUT", body }),
      rerender,
    });
  } else {
    questions.querySelectorAll("button").forEach((b) => (b.disabled = true));
  }

  const $ = <T extends HTMLElement>(sel: string) => $app.querySelector<T>(sel);
  const all = <T extends HTMLElement>(sel: string) => [...$app.querySelectorAll<T>(sel)];

  // ---- workflow ----
  all<HTMLButtonElement>("button[data-tr]").forEach((b) => {
    b.onclick = () => {
      const action = b.dataset.tr!;
      let note: string | undefined;
      if (action === "request_changes" || action === "reopen") {
        const n = prompt(action === "reopen" ? "Why is it being reopened?" : "What needs to change? The process owner sees this.");
        if (!n) return;
        note = n;
      }
      busy(b, async () => {
        await api(`${base}/transition`, { method: "POST", body: { action, note } });
        await rerender();
      });
    };
  });

  const signLink = $<HTMLButtonElement>("#signing-link");
  if (signLink) signLink.onclick = () => busy(signLink, async () => {
    const r = await api(`${base}/signing-link`, { method: "POST", body: {} });
    $("#action-out")!.innerHTML = linkBox(r.link, r.expires_at, `For ${esc(r.person?.name ?? "the signing authority")}. Only this person can sign. If they are the HOD, they can also sign from their department link.`);
    bindCopy($app);
  });

  // ---- role ----
  const suggestRole = $<HTMLButtonElement>("#suggest-role");
  if (suggestRole) suggestRole.onclick = () => busy(suggestRole, async () => {
    const r = await api(`${base}/suggest-role`, { method: "POST", body: {} });
    $("#role-out")!.innerHTML = `<div class="suggestion small"><b>AI suggests: ${esc(label(r.record_type))}</b> <span class="badge ai">${esc(r.confidence)} confidence</span>
      <p>${esc(r.rationale)}</p>
      ${r.confirm_with?.length ? `<b>To settle it, ask:</b><ul class="tight">${r.confirm_with.map((q: string) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
      <div class="row">${["controller", "processor", "joint_controller"].map((t) =>
        `<button class="${t === r.record_type ? "primary" : ""}" data-set-role="${t}">Confirm ${esc(label(t))}</button>`).join("")}</div></div>`;
    all<HTMLButtonElement>("button[data-set-role]").forEach((btn) => {
      btn.onclick = () => busy(btn, async () => {
        await api(`${base}/answers/ropa_record_type`, { method: "PUT", body: { value: btn.dataset.setRole } });
        toast("Record type confirmed");
        await rerender();
      });
    });
  });

  // ---- people ----
  const saForm = $<HTMLFormElement>("#sa-form");
  if (saForm) saForm.onsubmit = (ev) => {
    ev.preventDefault();
    const fd = new FormData(saForm);
    busy(saForm.querySelector("button"), async () => {
      await api(`${base}/signing-authority`, { method: "PUT", body: { person: { name: fd.get("name"), email: fd.get("email") } } });
      await rerender();
    });
  };
  const saHod = $<HTMLButtonElement>("#sa-hod");
  if (saHod) saHod.onclick = () => busy(saHod, async () => {
    await api(`${base}/signing-authority`, { method: "PUT", body: { person_id: dept.hod_person_id } });
    await rerender();
  });

  const assign = $<HTMLFormElement>("#assign");
  if (assign) assign.onsubmit = (ev) => {
    ev.preventDefault();
    const fd = new FormData(assign);
    busy(assign.querySelector("button"), async () => {
      const r = await api(`${base}/assignments`, {
        method: "POST",
        body: {
          person: { name: fd.get("name"), email: fd.get("email") },
          role: "process_owner",
          due_date: fd.get("due_date") || null,
          expires_in_days: Number(fd.get("expires_in_days") || 30),
        },
      });
      await rerender();
      $("#link-out")!.innerHTML = linkBox(r.link, r.expires_at);
      bindCopy($app);
    });
  };

  all<HTMLButtonElement>("button[data-revoke]").forEach((b) => {
    b.onclick = () => confirm("Revoke this link? The person will no longer be able to open it.") && busy(b, async () => {
      await api(`/api/organisations/${orgId}/assignments/${b.dataset.revoke}`, { method: "DELETE" });
      await rerender();
    });
  });

  bindFlowCard(base, flowmap, rerender);
  bindEvaluation(base, st, rerender);
  bindFindings(base, rerender);

  const reviewBtn = $<HTMLButtonElement>("#activity-review");
  if (reviewBtn) reviewBtn.onclick = () => busy(reviewBtn, async () => {
    await api(`${base}/review`, { method: "POST", body: {} });
    await rerender();
  });

  const draft = $<HTMLButtonElement>("#draft");
  if (draft) draft.onclick = () => busy(draft, async () => {
    const description = $<HTMLTextAreaElement>("#desc")!.value;
    const r = await api(`${base}/draft`, { method: "POST", body: { description } });
    toast(`${r.answered} answers drafted`);
    await rerender();
    if (r.open_questions.length) {
      $("#draft-out")!.innerHTML = `<div class="suggestion small"><b>Still to ask the department:</b><ul class="tight">${r.open_questions.map((q: string) => `<li>${esc(q)}</li>`).join("")}</ul></div>`;
    }
  });

  const diff = $<HTMLButtonElement>("#diff");
  if (diff) diff.onclick = () => busy(diff, async () => {
    const from = Number($<HTMLSelectElement>("#diff-from")!.value);
    const to = Number($<HTMLSelectElement>("#diff-to")!.value);
    const r = await api(`${base}/diff`, { method: "POST", body: { from, to } });
    $("#diff-out")!.innerHTML = `<div class="suggestion small"><p>${esc(r.summary)}</p>
      ${r.material_changes.length ? `<table><tr><th>Field</th><th>Change</th><th>Significance</th></tr>
        ${r.material_changes.map((c: Any) => `<tr><td>${esc(c.field)}</td><td>${esc(c.change)}</td><td>${badge(c.significance)}</td></tr>`).join("")}</table>` : ""}
      ${r.requires_resignature ? `<div class="notice warn">This change is significant enough that the previous sign-off should not stand.</div>` : ""}</div>`;
  });
}

// ---------- flow mapping ----------

function flowCard(st: Any, proposal: Any, meta: Any, write: boolean) {
  const mapped = st.flows.length ? `<table class="small"><tr><th>Flow</th><th>Route</th><th>Outcome</th><th>TIA</th></tr>
    ${st.flows.map((f: Any) => `<tr><td>${esc(f.name)}<div class="muted">${esc(f.source)} → ${esc(f.destination)}</div></td>
      <td class="mono">${esc(f.route)}</td><td>${badge(f.outcome)}</td>
      <td>${f.tia_required ? (f.tia_has_conclusion ? badge("concluded", "ok") : `<span class="badge warn">needed</span>`) : `<span class="muted">—</span>`}</td></tr>`).join("")}</table>`
    : `<p class="muted small">No flows mapped yet.</p>`;

  // An organisation with no saved proposal gets {ok:true} back rather than null.
  const p = proposal?.flows ? proposal : null;
  // A flow's ends take the country already chosen for that system or third party, never a guess.
  const countryOf = (name: string) =>
    p?.assets.find((x: Any) => x.name === name)?.country ?? p?.third_parties.find((x: Any) => x.name === name)?.country ?? null;
  const kinds = meta.asset_kinds as string[];
  const grid = p ? `<div class="suggestion" id="flowmap">
    <div class="spread"><b>Proposed map</b><span class="small muted">${esc(p.model ?? "")} · ${esc((p.created_at ?? "").slice(0, 16))}</span></div>
    <p class="small">Tick what is right and fix anything that is not. <b>Countries are never guessed</b>: a flow cannot be created until both ends have one, because the country decides which transfer rules apply.</p>
    ${p.assets.length ? `<h4>Systems</h4><table class="small"><tr><th></th><th>Name</th><th>Kind</th><th>Country</th><th>Why</th></tr>
      ${p.assets.map((x: Any, i: number) => `<tr data-asset="${i}"><td><input type="checkbox" checked /></td>
        <td><input name="name" value="${esc(x.name)}" />${x.existing_id ? ` <span class="badge">existing</span>` : ` <span class="badge ai">new</span>`}${x.from_unconfirmed ? ` <span class="badge warn">unconfirmed answer</span>` : ""}</td>
        <td><select name="kind">${kinds.map((k) => `<option ${k === x.kind ? "selected" : ""} value="${k}">${esc(label(k))}</option>`).join("")}</select></td>
        <td><select name="country">${countryOptions(meta, x.country)}</select></td>
        <td class="muted">${esc(x.evidence)}</td></tr>`).join("")}</table>` : ""}
    ${p.third_parties.length ? `<h4>Third parties</h4><table class="small"><tr><th></th><th>Name</th><th>Role</th><th>Country</th><th>Why</th></tr>
      ${p.third_parties.map((x: Any, i: number) => `<tr data-party="${i}"><td><input type="checkbox" checked /></td>
        <td><input name="name" value="${esc(x.name)}" />${x.existing_id ? ` <span class="badge">existing</span>` : ` <span class="badge ai">new</span>`}${x.from_unconfirmed ? ` <span class="badge warn">unconfirmed answer</span>` : ""}</td>
        <td><select name="role">${["processor", "sub_processor", "joint_controller", "recipient"].map((r) => `<option ${r === x.role ? "selected" : ""} value="${r}">${esc(label(r))}</option>`).join("")}</select></td>
        <td><select name="country">${countryOptions(meta, x.country)}</select></td>
        <td class="muted">${esc(x.evidence)}</td></tr>`).join("")}</table>` : ""}
    ${p.flows.length ? `<h4>Flows</h4><table class="small"><tr><th></th><th>Flow</th><th>From</th><th>To</th><th>Data</th></tr>
      ${p.flows.map((f: Any, i: number) => `<tr data-flow="${i}"><td><input type="checkbox" checked /></td>
        <td><input name="name" value="${esc(f.name)}" />${f.from_unconfirmed ? ` <span class="badge warn">unconfirmed answer</span>` : ""}</td>
        <td>${esc(f.source)}<br><select name="origin_country">${countryOptions(meta, countryOf(f.source))}</select></td>
        <td>${esc(f.destination)}<br><select name="destination_country">${countryOptions(meta, countryOf(f.destination))}</select></td>
        <td class="muted">${esc((f.data_categories ?? []).map(label).join(", "))}${f.transfer_mechanism ? `<br>${esc(f.transfer_mechanism)}` : ""}</td></tr>`).join("")}</table>` : ""}
    ${p.notes?.length ? `<div class="small"><b>Notes:</b><ul class="tight">${p.notes.map((n: string) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
    <div class="row"><button class="primary" id="accept-map">Create ticked items</button><span class="small muted">Nothing is created until you press this.</span></div>
  </div>` : "";

  return `<div class="card"><div class="spread"><h3 style="margin:0">Data flow mapping</h3>
      ${write ? `<button class="ai" id="map-flows">${p ? "Re-map with AI" : "Map this activity with AI"}</button>` : ""}</div>
    <p class="small muted">From the record's answers to the systems and third parties involved, then the flows between them. Each step is reviewed before anything is saved. Transfer impact assessments are written on the Data flows page.</p>
    ${mapped}${write ? grid : ""}</div>`;
}

function bindFlowCard(base: string, proposal: Any, rerender: () => Promise<void>) {
  const mapBtn = $app.querySelector<HTMLButtonElement>("#map-flows");
  if (mapBtn) mapBtn.onclick = () => busy(mapBtn, async () => {
    const r = await api(`${base}/map-flows`, { method: "POST", body: {} });
    toast(`${r.assets.length} systems, ${r.third_parties.length} third parties, ${r.flows.length} flows proposed`);
    await rerender();
  });
  const accept = $app.querySelector<HTMLButtonElement>("#accept-map");
  if (!accept || !proposal?.flows) return;
  accept.onclick = () => {
    const rows = (attr: string) => [...$app.querySelectorAll<HTMLTableRowElement>(`tr[data-${attr}]`)]
      .filter((tr) => tr.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked);
    const val = (tr: HTMLElement, name: string) => (tr.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLSelectElement).value;

    const assets = rows("asset").map((tr) => {
      const x = proposal.assets[Number(tr.dataset.asset)];
      return { name: val(tr, "name"), kind: val(tr, "kind"), country: val(tr, "country") || null, existing_id: x.existing_id };
    });
    const parties = rows("party").map((tr) => {
      const x = proposal.third_parties[Number(tr.dataset.party)];
      return { name: val(tr, "name"), role: val(tr, "role"), country: val(tr, "country") || null, existing_id: x.existing_id };
    });
    // Endpoints are matched by name, so a renamed system must carry its new name into the flows.
    const renamed = new Map<string, string>();
    rows("asset").forEach((tr) => renamed.set(proposal.assets[Number(tr.dataset.asset)].name, val(tr, "name")));
    rows("party").forEach((tr) => renamed.set(proposal.third_parties[Number(tr.dataset.party)].name, val(tr, "name")));
    const flowRows = rows("flow");
    const missing = flowRows.filter((tr) => !val(tr, "origin_country") || !val(tr, "destination_country"));
    if (missing.length) {
      missing.forEach((tr) => tr.classList.add("needs-country"));
      return toast(`${missing.length} ticked flow${missing.length === 1 ? " needs" : "s need"} both countries`);
    }
    const flows = flowRows.map((tr) => {
      const f = proposal.flows[Number(tr.dataset.flow)];
      return {
        name: val(tr, "name"), source: renamed.get(f.source) ?? f.source, destination: renamed.get(f.destination) ?? f.destination,
        data_categories: f.data_categories, transfer_mechanism: f.transfer_mechanism,
        origin_country: val(tr, "origin_country"), destination_country: val(tr, "destination_country"),
      };
    });
    busy(accept, async () => {
      const r = await api(`${base}/map-flows/accept`, { method: "POST", body: { assets, third_parties: parties, flows } });
      toast(`${r.created_flows} flows created${r.skipped.length ? `; skipped: ${r.skipped.join("; ")}` : ""}`);
      await rerender();
    });
  };
}

// ---------- evaluation ----------

function evaluationCard(orgId: number, st: Any, write: boolean, manager: boolean) {
  const d = st.dpia;
  const s = d.screening;
  const outcomeCls: Record<string, string> = { required: "bad", recommended: "warn", borderline: "warn", not_required: "ok" };
  const tiaFlows = st.flows.filter((f: Any) => f.tia_required);
  const risks = st.risks;
  const ap = st.approval;
  const inEvaluation = st.activity.status === "evaluation";

  return `<div class="card"><h3>Evaluation</h3>
    <div class="eval-step"><h4>1 · DPIA needs assessment ${d.decision ? badge(d.decision === "required" ? "DPIA required" : "DPIA not required", "ok") : `<span class="badge warn">decision needed</span>`}</h4>
      <p class="small">Screening: <span class="badge ${outcomeCls[s.outcome]}">${esc(label(s.outcome))}</span> — ${esc(s.basis)}</p>
      ${s.triggers.length ? `<ul class="tight small">${s.triggers.map((t: Any) => `<li><b>${esc(t.label)}</b>${t.mandatory_alone ? ` <span class="badge bad">mandatory on its own</span>` : ""} — ${esc(t.detail)}</li>`).join("")}</ul>` : ""}
      <div class="small muted">${s.regimes.map((r: Any) => `${esc(r.regime)}: ${esc(r.note)}`).join(" · ")}</div>
      ${d.decision ? `<p class="small">Decided by ${esc(d.decided_by)} on ${esc((d.decided_at ?? "").slice(0, 10))}: <i>${esc(d.note)}</i></p>` : ""}
      ${write ? `<form id="dpia-form" class="form-grid">
        <label>Decision<select name="decision">
          <option value="required" ${(d.decision ?? (s.outcome === "required" ? "required" : "")) === "required" ? "selected" : ""}>A DPIA is required</option>
          <option value="not_required" ${(d.decision ?? (s.outcome === "not_required" ? "not_required" : "")) === "not_required" ? "selected" : ""}>No DPIA needed</option></select></label>
        <label style="grid-column:1/-1">Reasoning<textarea name="note" required minlength="10" placeholder="Why, with reference to the criteria above">${esc(d.note ?? "")}</textarea></label>
        <div><button class="primary">${d.decision ? "Update decision" : "Record decision"}</button></div></form>` : ""}
    </div>

    <div class="eval-step"><h4>2 · Transfer impact assessments</h4>
      ${tiaFlows.length ? `<table class="small"><tr><th>Flow</th><th>Route</th><th>Status</th></tr>
        ${tiaFlows.map((f: Any) => `<tr><td>${esc(f.name)}</td><td class="mono">${esc(f.route)}</td>
          <td>${f.tia_has_conclusion ? badge(f.tia_status ?? "concluded", "ok") : `<span class="badge warn">${esc(f.tia_status ? label(f.tia_status) : "not started")} — needs a conclusion</span>`}</td></tr>`).join("")}</table>
        <a href="#/o/${orgId}/flows" class="small">Write them on the Data flows page →</a>`
        : `<p class="small muted">${st.flows.length ? "None of this activity's flows needs one." : "Map the data flows first; the transfer rules decide which need a TIA."}</p>`}
    </div>

    <div class="eval-step"><h4>3 · Risks</h4>
      <div class="row" style="align-items:flex-start;gap:1.5rem">
        <div>${riskMatrix(risks)}</div>
        <div style="flex:1;min-width:18rem">
          ${risks.length ? `<table class="small"><tr><th>Risk</th><th>L×I</th><th>Treatment</th><th>Status</th><th></th></tr>
            ${risks.map((r: Any) => `<tr class="${r.status === "rejected" ? "inactive" : ""}">
              <td><b>${esc(r.title)}</b>${r.source === "ai" ? ` <span class="badge ai">AI</span>` : ""}<div class="muted">${esc(r.description ?? "")}</div></td>
              <td>${r.likelihood}×${r.impact} ${badge(r.band)}</td>
              <td>${esc(label(r.treatment))}<div class="muted">${esc(r.treatment_plan ?? "")}</div></td>
              <td>${badge(r.status, r.status === "proposed" ? "ai" : r.status === "accepted" ? "ok" : "")}</td>
              <td>${write ? `${r.status === "proposed" ? `<button data-risk="${r.id}" data-status="accepted">Accept</button><button data-risk="${r.id}" data-status="rejected">Reject</button>` : ""}
                ${r.status === "accepted" ? `<button data-risk-edit="${r.id}" data-l="${r.likelihood}" data-i="${r.impact}">Re-rate</button><button data-risk="${r.id}" data-status="closed">Close</button>` : ""}
                <button class="danger" data-risk-del="${r.id}">×</button>` : ""}</td></tr>`).join("")}</table>`
            : `<p class="small muted">No risks recorded.</p>`}
          ${write ? `<div class="row" style="margin-top:.4rem"><button class="ai" id="suggest-risks">Suggest risks with AI</button></div>
            <details><summary class="small">Add a risk</summary><form id="risk-form" class="form-grid">
              <label style="grid-column:1/-1">Title<input name="title" required minlength="3" /></label>
              <label style="grid-column:1/-1">What could happen to people<textarea name="description"></textarea></label>
              <label>Likelihood (1–5)<input name="likelihood" type="number" min="1" max="5" value="3" required /></label>
              <label>Impact (1–5)<input name="impact" type="number" min="1" max="5" value="3" required /></label>
              <label>Treatment<select name="treatment">${["mitigate", "accept", "transfer", "avoid"].map((t) => `<option value="${t}">${t}</option>`).join("")}</select></label>
              <label style="grid-column:1/-1">Plan<textarea name="treatment_plan"></textarea></label>
              <div><button class="primary">Add</button></div></form></details>` : ""}
        </div></div>
    </div>

    <div class="eval-step"><h4>4 · Approval ${st.activity.approved_at ? badge("approved", "ok") : ""}</h4>
      ${st.activity.approved_at ? `<p class="small">Approved by ${esc(st.activity.approved_by)} on ${esc(st.activity.approved_at.slice(0, 10))}${st.activity.approval_comment ? `: <i>${esc(st.activity.approval_comment)}</i>` : ""}</p>` : ""}
      ${ap.blockers.length ? `<div class="notice bad small"><b>Not ready:</b><ul class="tight">${ap.blockers.map((b: string) => `<li>${esc(b)}</li>`).join("")}</ul></div>` : (inEvaluation ? `<div class="notice ok small">Nothing blocks approval.</div>` : "")}
      ${ap.warnings.length ? `<div class="small"><b>Worth checking:</b><ul class="tight">${ap.warnings.map((w: string) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
      ${inEvaluation && manager ? `<form id="approve-form" class="form-grid">
        <label style="grid-column:1/-1">Approval comment<textarea name="note" placeholder="Anything the signing authority should know"></textarea></label>
        <div><button class="primary" ${ap.blockers.length ? "disabled" : ""}>Approve</button></div></form>`
        : inEvaluation ? `<p class="small muted">A privacy manager approves.</p>` : ""}
    </div>
  </div>`;
}

function bindEvaluation(base: string, st: Any, rerender: () => Promise<void>) {
  const $ = <T extends HTMLElement>(sel: string) => $app.querySelector<T>(sel);
  const dpia = $<HTMLFormElement>("#dpia-form");
  if (dpia) dpia.onsubmit = (ev) => {
    ev.preventDefault();
    busy(dpia.querySelector("button"), async () => {
      await api(`${base}/dpia`, { method: "PUT", body: Object.fromEntries(new FormData(dpia)) });
      toast("DPIA decision recorded");
      await rerender();
    });
  };

  const suggest = $<HTMLButtonElement>("#suggest-risks");
  if (suggest) suggest.onclick = () => busy(suggest, async () => {
    const r = await api(`${base}/risks/suggest`, { method: "POST", body: {} });
    toast(`${r.proposed} risks proposed — accept or reject each`);
    await rerender();
  });

  $app.querySelectorAll<HTMLButtonElement>("button[data-risk]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`${base}/risks/${b.dataset.risk}`, { method: "PATCH", body: { status: b.dataset.status } });
      await rerender();
    });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-risk-edit]").forEach((b) => {
    b.onclick = () => {
      const v = prompt("New likelihood and impact, e.g. 3 4", `${b.dataset.l} ${b.dataset.i}`);
      const m = v?.match(/^\s*([1-5])\D+([1-5])\s*$/);
      if (!m) return v && toast("Enter two numbers from 1 to 5");
      busy(b, async () => {
        await api(`${base}/risks/${b.dataset.riskEdit}`, { method: "PATCH", body: { likelihood: Number(m[1]), impact: Number(m[2]) } });
        await rerender();
      });
    };
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-risk-del]").forEach((b) => {
    b.onclick = () => confirm("Delete this risk?") && busy(b, async () => {
      await api(`${base}/risks/${b.dataset.riskDel}`, { method: "DELETE" });
      await rerender();
    });
  });

  const riskForm = $<HTMLFormElement>("#risk-form");
  if (riskForm) riskForm.onsubmit = (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(riskForm)) as Record<string, string>;
    busy(riskForm.querySelector("button"), async () => {
      await api(`${base}/risks`, { method: "POST", body: { ...f, likelihood: Number(f.likelihood), impact: Number(f.impact) } });
      await rerender();
    });
  };

  const approve = $<HTMLFormElement>("#approve-form");
  if (approve) approve.onsubmit = (ev) => {
    ev.preventDefault();
    const note = String(new FormData(approve).get("note") ?? "").trim();
    busy(approve.querySelector("button"), async () => {
      await api(`${base}/transition`, { method: "POST", body: { action: "approve", note: note || undefined } });
      toast("Approved — send it to the signing authority");
      await rerender();
    });
  };
  void st;
}

// ---------- auditor findings ----------

function findingsCard(st: Any, canRaise: boolean, _write: boolean) {
  const f = st.findings as Any[];
  if (!f.length && !canRaise) return "";
  return `<div class="card"><h3>Audit findings</h3>
    ${f.length ? `<table class="small"><tr><th>Severity</th><th>Finding</th><th>Response</th><th>Status</th><th></th></tr>
      ${f.map((x) => `<tr class="${x.status === "closed" ? "inactive" : ""}"><td>${badge(x.severity)}</td>
        <td>${esc(x.text)}<div class="muted">${esc(x.raised_by)} · ${esc(x.created_at.slice(0, 10))}</div></td>
        <td>${x.response ? `${esc(x.response)}<div class="muted">${esc(x.responded_by ?? "")}</div>` : `<span class="muted">awaiting the process owner</span>`}</td>
        <td>${badge(x.status, x.status === "closed" ? "ok" : x.status === "responded" ? "warn" : "bad")}</td>
        <td>${canRaise ? (x.status === "closed" ? `<button data-finding="${x.id}" data-status="open">Reopen</button>` : `<button data-finding="${x.id}" data-status="closed">Close</button>`) : ""}</td></tr>`).join("")}</table>`
      : `<p class="small muted">No findings.</p>`}
    <p class="small muted">The process owner answers findings through their link. Open findings block approval.</p>
    ${canRaise ? `<details><summary class="small">Raise a finding</summary><form id="finding-form" class="form-grid">
      <label>Severity<select name="severity"><option>high</option><option selected>medium</option><option>low</option></select></label>
      <label style="grid-column:1/-1">Finding<textarea name="text" required minlength="10"></textarea></label>
      <div><button class="primary">Raise</button></div></form></details>` : ""}
  </div>`;
}

function bindFindings(base: string, rerender: () => Promise<void>) {
  const form = $app.querySelector<HTMLFormElement>("#finding-form");
  if (form) form.onsubmit = (ev) => {
    ev.preventDefault();
    busy(form.querySelector("button"), async () => {
      await api(`${base}/audit-findings`, { method: "POST", body: Object.fromEntries(new FormData(form)) });
      await rerender();
    });
  };
  $app.querySelectorAll<HTMLButtonElement>("button[data-finding]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`${base}/audit-findings/${b.dataset.finding}`, { method: "PATCH", body: { status: b.dataset.status } });
      await rerender();
    });
  });
}

// ---------- per-activity AI review ----------

function reviewCard(review: Any, write: boolean) {
  return `<div class="card ai"><div class="spread"><h3 style="margin:0">AI review of this activity
      ${review?.stale ? `<span class="badge warn">out of date</span>` : ""}</h3>
    ${write ? `<button class="ai" id="activity-review">${review ? "Re-run review" : "Review this activity"}</button>` : ""}</div>
    ${review ? `<p>${esc(review.summary)}</p>
      <p class="small">${review.ready_for_approval ? badge("ready for approval on this evidence", "ok") : badge("not ready for approval", "warn")}</p>
      ${review.issues.length ? `<table class="small"><tr><th>Severity</th><th>Area</th><th>Issue</th><th>Suggested fix</th></tr>
        ${review.issues.map((i: Any) => `<tr><td>${badge(i.severity)}</td><td>${esc(label(i.area))}</td><td>${esc(i.issue)}</td><td>${esc(i.suggested_fix)}</td></tr>`).join("")}</table>` : ""}
      ${review.questions_for_owner.length ? `<div class="small"><b>Ask the process owner:</b><ul class="tight">${review.questions_for_owner.map((q: string) => `<li>${esc(q)}</li>`).join("")}</ul></div>` : ""}
      <div class="small muted">${esc(review.model ?? "")} · ${esc((review.created_at ?? "").slice(0, 16))}</div>`
      : `<p class="small muted">Checks purpose, lawful basis, categories against flows, retention, transfers, the DPIA decision and the risks for consistency. A suggestion only.</p>`}
  </div>`;
}

// ---------- overview ----------

export async function renderOverview(orgId: number) {
  const o = await api(`/api/organisations/${orgId}/overview`);
  const link = (x: Any) => `<a href="#/o/${orgId}/act/${x.id}">${esc(x.ref)} · ${esc(x.name)}</a>`;
  const tile = (n: number | string, l: string, cls = "") => `<div class="tile ${cls}"><div class="tile-n">${n}</div><div class="small">${esc(l)}</div></div>`;
  $app.innerHTML = `<h1>Overview</h1>
    <p class="muted">${o.total} activities. For the privacy team; auditors and link holders do not see this page.</p>
    <div class="tiles">
      ${tile(o.awaiting.mapping, "submitted, awaiting flow mapping", o.awaiting.mapping ? "warn" : "")}
      ${tile(o.awaiting.evaluation, "in mapping or evaluation")}
      ${tile(o.awaiting.approval_ready, "ready to approve", o.awaiting.approval_ready ? "ok" : "")}
      ${tile(o.awaiting.signature, "approved, awaiting signature")}
      ${tile(o.by_status.signed ?? 0, "signed", "ok")}
      ${tile(o.findings.open, "open audit findings", o.findings.open ? "bad" : "")}
      ${tile(`${o.tia.with_conclusion}/${o.tia.needed}`, "TIAs concluded", o.tia.with_conclusion < o.tia.needed ? "warn" : "")}
      ${tile(o.risks.by_band.high ?? 0, "high risks accepted", o.risks.by_band.high ? "bad" : "")}
    </div>
    <div class="card"><h3>By status</h3><div class="row">${Object.entries(o.by_status).map(([s, n]) => `${badge(s)} ${n}`).join(" &nbsp; ")}</div></div>
    ${o.role_unconfirmed.length ? `<div class="card"><h3>Controller or processor still unconfirmed</h3><ul class="tight">${o.role_unconfirmed.map((x: Any) => `<li>${link(x)}</li>`).join("")}</ul></div>` : ""}
    ${o.unplaced.length ? `<div class="card"><h3>Not placed in a department</h3><ul class="tight">${o.unplaced.map((x: Any) => `<li>${link(x)}</li>`).join("")}</ul></div>` : ""}
    ${o.dpia.required_by_screening.length ? `<div class="card"><h3>DPIA required by screening</h3>
      <table class="small">${o.dpia.required_by_screening.map((x: Any) => `<tr><td>${link(x)}</td><td>${x.decision ? badge(x.decision === "required" ? "DPIA required" : "decided not required", x.decision === "required" ? "ok" : "warn") : `<span class="badge warn">undecided</span>`}</td></tr>`).join("")}</table></div>` : ""}
    ${o.risks.high.length ? `<div class="card"><h3>High risks</h3><table class="small">${o.risks.high.map((r: Any) => `<tr><td class="mono">${esc(r.activity_ref)}</td><td>${esc(r.title)}</td><td>${r.score}</td></tr>`).join("")}</table></div>` : ""}
    ${o.restricted_flows.length ? `<div class="card"><h3>Restricted transfers</h3><table class="small">${o.restricted_flows.map((f: Any) => `<tr><td>${esc(f.name)}</td><td class="mono">${esc(f.route)}</td><td>${badge(f.outcome)}</td></tr>`).join("")}</table></div>` : ""}
    ${o.findings.items.length ? `<div class="card"><h3>Open audit findings</h3><table class="small">${o.findings.items.map((f: Any) => `<tr><td>${badge(f.severity)}</td><td>${esc(f.text)}</td><td>${badge(f.status)}</td></tr>`).join("")}</table></div>` : ""}
    ${o.overdue_assignments.length ? `<div class="card"><h3>Overdue links</h3><table class="small">${o.overdue_assignments.map((x: Any) => `<tr><td class="mono">${esc(x.ref)}</td><td>${esc(x.person_name)}</td><td>${esc(label(x.role))}</td><td>due ${esc(x.due_date)}</td></tr>`).join("")}</table></div>` : ""}`;
}
