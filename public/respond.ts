/** The page an assignee sees. It knows only about its own activity — there is no organisation view here. */
type Any = any;

const $app = document.getElementById("app")!;
const $who = document.getElementById("who")!;
const $toast = document.getElementById("toast")!;
const token = decodeURIComponent(location.pathname.split("/")[2] ?? "");

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const label = (s: string) => String(s ?? "").replace(/_/g, " ");

function toast(msg: string) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  setTimeout(() => $toast.classList.remove("show"), 3500);
}

async function api(path: string, opts: { method?: string; body?: unknown } = {}): Promise<Any> {
  const res = await fetch(path, {
    method: opts.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

async function busy(btn: HTMLButtonElement | null, fn: () => Promise<void>) {
  if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent ?? ""; btn.textContent = "Working…"; }
  try { await fn(); } catch (e) { toast((e as Error).message); }
  finally { if (btn?.isConnected) { btn.disabled = false; btn.textContent = btn.dataset.label ?? ""; } }
}

function renderQuestion(q: Any, answers: Any, editable: boolean) {
  const a = answers[q.id];
  const selected = new Set<string>(a && !a.unknown ? (Array.isArray(a.value) ? a.value : [a.value]) : []);
  const required = q.required_for?.length ? ` <span class="badge warn">required</span>` : "";
  let control: string;
  if (q.type === "text") {
    control = `<div class="row" style="margin:.4rem 0"><textarea data-text="${esc(q.id)}" rows="2" ${editable ? "" : "disabled"}>${esc(a && !a.unknown ? a.value ?? "" : "")}</textarea>
      ${editable ? `<button data-action="save-text" data-q="${esc(q.id)}">Save</button>` : ""}</div>`;
  } else {
    control = `<div class="options">${(q.options ?? []).map((o: Any) =>
      `<button class="opt ${selected.has(o.value) ? "selected" : ""}" data-action="pick" data-q="${esc(q.id)}" data-v="${esc(o.value)}" ${editable ? "" : "disabled"}>${esc(o.label)}</button>`).join("")}</div>`;
  }
  return `<div class="question">
    <div class="qtext">${esc(q.text)}${required}</div>
    ${q.help ? `<div class="small muted">${esc(q.help)}</div>` : ""}
    ${control}
    ${editable ? `<div class="row small"><button data-action="unknown" data-q="${esc(q.id)}">I don't know</button></div>` : ""}
  </div>`;
}

async function render() {
  let view: Any;
  try {
    view = await api(`/api/respond/${encodeURIComponent(token)}`);
  } catch (e) {
    $app.innerHTML = `<div class="notice bad">${esc((e as Error).message)}</div>
      <p class="muted">Ask whoever sent you this link for a new one.</p>`;
    return;
  }

  const { assignment, activity, completeness } = view;
  const editable = assignment.role === "process_owner" && ["assigned", "in_progress", "needs_update"].includes(activity.status);
  const ev = view.evaluation;
  $who.textContent = `${assignment.person_name} — ${label(assignment.role)}`;

  const bySection = view.sections.map((s: Any) => {
    const qs = view.questions.filter((q: Any) => q.section === s.id);
    if (!qs.length) return "";
    return `<section class="card"><h2 style="margin-top:0">${esc(s.title)}</h2>
      ${qs.map((q: Any) => renderQuestion(q, view.answers, editable)).join("")}</section>`;
  }).join("");

  const actions = () => {
    if (assignment.role === "signing_authority") {
      if (activity.status === "signed") return `<div class="notice ok">Signed. Nothing further is needed.</div>`;
      if (!view.is_signing_authority) {
        return `<div class="notice bad">This record's signing authority is now ${esc(view.signing_authority?.name ?? "someone else")}, so this link can no longer sign it.</div>`;
      }
      if (activity.status !== "approved") return `<div class="notice info">You will be able to sign once this record has been evaluated and approved by the privacy team.</div>`;
      return `<div class="card"><h3>What you are signing</h3>
        <table class="small">
          <tr><th>Approved by</th><td>${esc(ev.approved_by ?? "")} on ${esc((ev.approved_at ?? "").slice(0, 10))}${ev.approval_comment ? `<div><i>${esc(ev.approval_comment)}</i></div>` : ""}</td></tr>
          <tr><th>DPIA</th><td>${ev.dpia_decision === "required" ? "A DPIA is required" : "No DPIA needed"}${ev.dpia_note ? ` — ${esc(ev.dpia_note)}` : ""}</td></tr>
          <tr><th>Data flows</th><td>${ev.flows.length ? ev.flows.map((f: Any) => `${esc(f.name)} <span class="mono">${esc(f.route)}</span> <span class="badge">${esc(label(f.outcome))}</span>`).join("<br>") : "None mapped"}</td></tr>
          <tr><th>Accepted risks</th><td>${ev.risks.length ? ev.risks.map((r: Any) => `<b>${esc(r.title)}</b> <span class="badge ${r.band === "high" ? "bad" : r.band === "medium" ? "warn" : ""}">${esc(r.band)}</span>${r.treatment_plan ? ` — ${esc(r.treatment_plan)}` : ""}`).join("<br>") : "None recorded"}</td></tr>
        </table>
        <p class="small muted">The full record is below.</p></div>
        <div class="card"><h3>Sign this record</h3>
        <p class="small muted">Your name, the time, and a fingerprint of the exact content are recorded. If the record changes afterwards, the signature is marked as no longer covering it.</p>
        <textarea id="statement" rows="3" placeholder="e.g. I confirm this record accurately describes how my department processes personal data."></textarea>
        <div class="row" style="margin-top:.5rem"><button class="primary" id="sign">Sign</button></div></div>`;
    }
    if (assignment.role === "reviewer") {
      return `<div class="card"><h3>Review</h3>
        <textarea id="note" rows="3" placeholder="What needs to change?"></textarea>
        <div class="row" style="margin-top:.5rem"><button id="changes">Request changes</button></div></div>`;
    }
    if (!editable) {
      const where: Record<string, string> = {
        submitted: "with the privacy team", flow_mapping: "with the privacy team, who are mapping its data flows",
        evaluation: "being evaluated by the privacy team", approved: "approved and waiting for signature", signed: "signed",
      };
      return `<div class="notice ok">Submitted — the record is now ${esc(where[activity.status] ?? label(activity.status))}. If anything needs to change, this link will open for editing again.</div>`;
    }
    return `<div class="card"><div class="spread">
      <div><b>${completeness.answered} of ${completeness.visible} answered.</b>
      ${completeness.missing.length ? `<div class="small muted">Still required: ${completeness.missing.map((m: Any) => esc(m.text)).join("; ")}</div>` : `<div class="small">Everything required is answered.</div>`}</div>
      <button class="primary" id="submit" ${completeness.complete ? "" : "disabled"}>Submit</button>
    </div></div>`;
  };

  // Auditor findings are answered by the process owner; others only see them.
  const findingsBlock = () => {
    const open = view.findings.filter((f: Any) => f.status !== "closed");
    if (!view.findings.length) return "";
    const canRespond = assignment.role === "process_owner";
    return `<div class="card"><h3>Audit findings ${open.length ? `<span class="badge bad">${open.length} open</span>` : ""}</h3>
      ${view.findings.map((f: Any) => `<div class="question">
        <div class="spread"><div><span class="badge ${f.severity === "high" ? "bad" : f.severity === "medium" ? "warn" : ""}">${esc(f.severity)}</span> ${esc(f.text)}</div>
          <span class="badge ${f.status === "closed" ? "ok" : ""}">${esc(f.status)}</span></div>
        ${f.response ? `<div class="small"><b>Your response:</b> ${esc(f.response)}</div>` : ""}
        ${canRespond && f.status !== "closed" ? `<div class="row" style="margin-top:.3rem"><textarea data-finding-text="${f.id}" rows="2" placeholder="What was done, or why no change is needed">${esc(f.response ?? "")}</textarea>
          <button data-finding="${f.id}">${f.response ? "Update response" : "Respond"}</button></div>` : ""}
      </div>`).join("")}
      <p class="small muted">The auditor closes a finding once satisfied with the response.</p></div>`;
  };

  $app.innerHTML = `
    <h1>${esc(activity.name)}</h1>
    <p class="muted">${esc(view.organisation_name)} · ${esc(activity.ref)} · ${esc(label(activity.record_type))} record
      ${assignment.due_date ? ` · due ${esc(assignment.due_date)}` : ""}</p>
    <div class="notice info">${assignment.role === "signing_authority"
      ? `You have been asked, as <b>signing authority</b>, to confirm this record of how your department uses personal data.`
      : `You have been asked, as <b>${esc(label(assignment.role))}</b>, to complete this record of how your department uses personal data.`} Only this record is visible through this link.</div>
    ${activity.status === "needs_update" && assignment.role === "process_owner" ? `<div class="notice warn">The privacy team sent this back for changes. Update the answers and submit again.</div>` : ""}
    ${findingsBlock()}
    ${actions()}
    ${bySection}`;

  const save = (qid: string, body: Any) => api(`/api/respond/${encodeURIComponent(token)}/answers/${qid}`, { method: "PUT", body });

  $app.onclick = (ev) => {
    const btn = (ev.target as HTMLElement).closest("button[data-action]") as HTMLButtonElement | null;
    if (!btn) return;
    const qid = btn.dataset.q!;
    const q = view.questions.find((x: Any) => x.id === qid);
    if (btn.dataset.action === "pick") {
      const a = view.answers[qid];
      let value: Any = btn.dataset.v;
      if (q.type === "multi") {
        const cur: string[] = a && !a.unknown && Array.isArray(a.value) ? a.value : [];
        const exclusive = new Set((q.options ?? []).filter((o: Any) => o.exclusive).map((o: Any) => o.value));
        const opt = q.options.find((o: Any) => o.value === value);
        if (cur.includes(value)) value = cur.filter((x) => x !== value);
        else value = opt.exclusive ? [value] : [...cur.filter((x) => !exclusive.has(x)), value];
        if (!value.length) value = null;
      }
      busy(null, async () => { await save(qid, { value }); await render(); });
    }
    if (btn.dataset.action === "save-text") {
      const ta = $app.querySelector<HTMLTextAreaElement>(`textarea[data-text="${CSS.escape(qid)}"]`)!;
      busy(btn, async () => { await save(qid, { value: ta.value }); toast("Saved"); await render(); });
    }
    if (btn.dataset.action === "unknown") {
      busy(btn, async () => { await save(qid, { value: null, unknown: true }); await render(); });
    }
  };

  const submit = $app.querySelector<HTMLButtonElement>("#submit");
  if (submit) submit.onclick = () => busy(submit, async () => {
    await api(`/api/respond/${encodeURIComponent(token)}/submit`, { method: "POST" });
    toast("Submitted");
    await render();
  });

  const sign = $app.querySelector<HTMLButtonElement>("#sign");
  if (sign) sign.onclick = () => busy(sign, async () => {
    const statement = $app.querySelector<HTMLTextAreaElement>("#statement")!.value;
    await api(`/api/respond/${encodeURIComponent(token)}/sign`, { method: "POST", body: { statement } });
    toast("Signed");
    await render();
  });

  $app.querySelectorAll<HTMLButtonElement>("button[data-finding]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      const response = $app.querySelector<HTMLTextAreaElement>(`textarea[data-finding-text="${b.dataset.finding}"]`)!.value;
      await api(`/api/respond/${encodeURIComponent(token)}/findings/${b.dataset.finding}`, { method: "POST", body: { response } });
      toast("Response sent");
      await render();
    });
  });

  const changes = $app.querySelector<HTMLButtonElement>("#changes");
  if (changes) changes.onclick = () => busy(changes, async () => {
    const note = $app.querySelector<HTMLTextAreaElement>("#note")!.value;
    await api(`/api/respond/${encodeURIComponent(token)}/request-changes`, { method: "POST", body: { note } });
    toast("Sent back for changes");
    await render();
  });
}

render();

export {};
