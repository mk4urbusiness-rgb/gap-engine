/** The page a head of department sees: only their sub-department's activities, and who owns each. */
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

function signBlock(a: Any) {
  const s = a.summary;
  return `<div class="notice info"><h4 style="margin:.2rem 0">Ready for your signature</h4>
    <table class="small">
      <tr><th>Purpose</th><td>${esc(Array.isArray(s.purpose) ? s.purpose.join(", ") : s.purpose ?? "")}</td></tr>
      <tr><th>Data</th><td>${esc((s.data_categories ?? []).map(label).join(", "))}</td></tr>
      <tr><th>Approved by</th><td>${esc(s.approved_by ?? "")} on ${esc((s.approved_at ?? "").slice(0, 10))}${s.approval_comment ? ` — <i>${esc(s.approval_comment)}</i>` : ""}</td></tr>
      <tr><th>DPIA</th><td>${s.dpia_decision === "required" ? "Required" : "Not needed"}${s.dpia_note ? ` — ${esc(s.dpia_note)}` : ""}</td></tr>
      <tr><th>Data flows</th><td>${s.flows.length ? s.flows.map((f: Any) => `${esc(f.name)} <span class="mono">${esc(f.route)}</span> (${esc(label(f.outcome))})`).join("<br>") : "None mapped"}</td></tr>
      <tr><th>Risks</th><td>${s.risks.length ? s.risks.map((r: Any) => `${esc(r.title)} (${esc(r.band)})${r.treatment_plan ? ` — ${esc(r.treatment_plan)}` : ""}`).join("<br>") : "None recorded"}</td></tr>
    </table>
    <p class="small muted">Your name, the time and a fingerprint of the exact content are recorded. If the record changes afterwards, the signature is marked as no longer covering it.</p>
    <textarea data-statement="${a.id}" rows="2" placeholder="I confirm this record accurately describes how my department processes personal data."></textarea>
    <div class="row" style="margin-top:.4rem"><button class="primary" data-sign="${a.id}">Sign</button></div></div>`;
}

async function render() {
  let view: Any;
  try {
    view = await api(`/api/hod/${encodeURIComponent(token)}`);
  } catch (e) {
    $app.innerHTML = `<div class="notice bad">${esc((e as Error).message)}</div><p class="muted">Ask whoever sent you this link for a new one.</p>`;
    return;
  }
  $who.textContent = `${view.hod.name} — head of department`;
  const dept = view.department.parent ? `${view.department.parent} / ${view.department.name}` : view.department.name;

  $app.innerHTML = `
    <h1>${esc(dept)}</h1>
    <p class="muted">${esc(view.organisation_name)}</p>
    <div class="notice info">These are your sub-department's records of how it uses personal data. Give each one to the person who runs that process — they get their own link to complete it.</div>
    <div id="link-out"></div>
    ${view.activities.length ? view.activities.map((a: Any) => `<div class="card">
      <div class="spread"><div>
        <h3 style="margin:0"><span class="mono">${esc(a.ref)}</span> · ${esc(a.name)}</h3>
        <div class="small muted">${esc(label(a.record_type))} record · ${esc(label(a.status))}</div>
        <div class="small">Process owner: ${a.process_owners ? esc(a.process_owners) : `<span class="badge warn">not allocated</span>`}</div>
        ${a.is_signing_authority ? `<div class="small">You sign this record${a.status === "signed" ? " — <b>signed</b>" : a.can_sign ? " — <b>ready for your signature</b>" : " once it is approved"}.</div>` : ""}
      </div></div>
      ${a.can_sign ? signBlock(a) : ""}
      <details ${a.process_owners ? "" : "open"}><summary>${a.process_owners ? "Allocate someone else" : "Allocate a process owner"}</summary>
        <form class="form-grid" data-allocate="${a.id}">
          <label>Name<input name="name" required /></label>
          <label>Email<input name="email" type="email" required /></label>
          <label>Due date<input name="due_date" type="date" /></label>
          <div><button class="primary">Create their link</button></div>
        </form></details>
    </div>`).join("") : `<p class="muted">No activities have been placed in this sub-department yet.</p>`}`;

  $app.querySelectorAll<HTMLButtonElement>("button[data-sign]").forEach((b) => {
    b.onclick = async () => {
      const statement = $app.querySelector<HTMLTextAreaElement>(`textarea[data-statement="${b.dataset.sign}"]`)!.value;
      b.disabled = true;
      try {
        await api(`/api/hod/${encodeURIComponent(token)}/sign`, { method: "POST", body: { activity_id: Number(b.dataset.sign), statement } });
        toast("Signed");
        await render();
      } catch (e) {
        toast((e as Error).message);
        b.disabled = false;
      }
    };
  });

  $app.querySelectorAll<HTMLFormElement>("form[data-allocate]").forEach((f) => {
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const btn = f.querySelector("button")!;
      btn.disabled = true;
      const fd = Object.fromEntries(new FormData(f)) as Any;
      try {
        const r = await api(`/api/hod/${encodeURIComponent(token)}/allocate`, {
          method: "POST",
          body: { activity_id: Number(f.dataset.allocate), name: fd.name, email: fd.email, due_date: fd.due_date || null },
        });
        await render();
        const url = `${location.origin}${r.link}`;
        $app.querySelector("#link-out")!.innerHTML = `<div class="notice info"><b>Link for ${esc(fd.name)} — copy it now, it is not shown again.</b>
          <div class="row" style="margin-top:.3rem"><input value="${esc(url)}" readonly style="flex:1;min-width:16rem" id="link-value" />
          <button id="copy">Copy</button></div><div class="small">Expires ${esc(r.expires_at.slice(0, 10))}</div></div>`;
        $app.querySelector<HTMLButtonElement>("#copy")!.onclick = async () => {
          try { await navigator.clipboard.writeText(url); toast("Copied"); } catch { $app.querySelector<HTMLInputElement>("#link-value")!.select(); }
        };
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (e) {
        toast((e as Error).message);
        btn.disabled = false;
      }
    };
  });
}

render();

export {};
