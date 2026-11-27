/** Shared UI helpers for the consultant console. */
export type Any = any;

export const $app = document.getElementById("app")!;
export const $nav = document.getElementById("assessment-nav")!;
export const $banner = document.getElementById("banner")!;
export const $whoami = document.getElementById("whoami")!;
const $toast = document.getElementById("toast")!;

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

export function toast(msg: string) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  setTimeout(() => $toast.classList.remove("show"), 3500);
}

export async function api(path: string, opts: { method?: string; body?: unknown } = {}): Promise<Any> {
  const res = await fetch(path, {
    method: opts.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  // A lost or expired session sends the console back to the sign-in screen.
  if (res.status === 401 && !path.startsWith("/api/auth/login")) {
    window.dispatchEvent(new CustomEvent("auth-required"));
    throw new Error(data.error ?? "Sign in to continue.");
  }
  if (!res.ok && !(res.status === 422 && data.check)) {
    // Validation failures arrive as an array of issues; show the first one rather than "Invalid request body".
    const issues: Any[] = Array.isArray(data.details) ? data.details : [];
    const detail = issues.length
      ? issues.slice(0, 2).map((i) => [i.path?.join("."), i.message].filter(Boolean).join(": ")).join("; ")
      : (data.details?.errors ?? data.details?.blockers)?.join(" ") ?? "";
    throw new Error(`${data.error ?? res.statusText}${detail && detail !== data.error ? ` — ${detail}` : ""}`);
  }
  return data;
}

export async function busy(btn: HTMLButtonElement | null, fn: () => Promise<void>) {
  if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent ?? ""; btn.textContent = "Working…"; }
  try { await fn(); }
  catch (e) { toast((e as Error).message); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = btn.dataset.label ?? ""; } }
}

export const STATUS_BADGE: Record<string, string> = {
  applicable: "ok", likely_applicable: "warn", not_applicable: "", undetermined: "bad",
  mandatory: "accent", conditional_active: "ok", conditional_inactive: "", optional: "",
  implemented: "ok", partially_implemented: "warn", not_implemented: "bad", not_assessable: "",
  // ROPA
  draft: "", assigned: "accent", in_progress: "accent", submitted: "warn", flow_mapping: "warn", evaluation: "warn",
  approved: "ok", signed: "ok", needs_update: "bad",
  proposed: "ai", accepted: "ok", rejected: "", closed: "", open: "bad", responded: "warn",
  allowed: "ok", allowed_with_safeguards: "warn", restricted: "bad", prohibited: "bad",
  high: "bad", medium: "warn", low: "",
};

export const label = (s: string) => String(s ?? "").replace(/_/g, " ");
export const badge = (s: string, cls = STATUS_BADGE[s] ?? "") => `<span class="badge ${cls}">${esc(label(s))}</span>`;

export const fieldValue = (v: Any) => (Array.isArray(v) ? v.map(label).join(", ") : v === null || v === undefined ? "" : label(String(v)));

/** Question renderer shared by the Layer A/B questionnaire and the ROPA questionnaire. */
export function renderQuestion(q: Any, state: { answers: Any; suggestions?: Any[]; stale?: string[] }) {
  const a = state.answers[q.id];
  const s = state.suggestions?.find((x: Any) => x.question_id === q.id);
  const stale = state.stale?.includes(q.id);
  const selected = new Set<string>(a && !a.unknown ? (Array.isArray(a.value) ? a.value : [a.value]) : []);
  let control = "";
  if (q.type === "text") {
    control = `<div class="row" style="margin:.5rem 0"><textarea data-text="${esc(q.id)}" rows="2">${esc(a && !a.unknown ? a.value ?? "" : "")}</textarea>
      <button data-action="save-text" data-q="${esc(q.id)}">Save</button></div>`;
  } else {
    let lastGroup = "";
    control = `<div class="options">${(q.options ?? []).map((o: Any) => {
      const g = o.group && o.group !== lastGroup ? `<div class="opt-group">${esc(o.group)}</div>` : "";
      lastGroup = o.group ?? lastGroup;
      return `${g}<button class="opt ${selected.has(o.value) ? "selected" : ""}" data-action="pick" data-q="${esc(q.id)}" data-v="${esc(o.value)}">${esc(o.label)}</button>`;
    }).join("")}</div>`;
  }
  const valueLabel = (v: Any) => (Array.isArray(v) ? v : [v]).map((x) => q.options?.find((o: Any) => o.value === x)?.label ?? x).join(", ");
  return `<div class="question" id="q-${esc(q.id)}">
    <div class="spread">
      <div class="qtext">${esc(q.text)}${q.required_for?.length ? ` <span class="badge warn">required</span>` : ""}${q.custom ? ` <span class="badge accent">custom</span>` : ""}</div>
      <div class="row">
        ${a ? badge(a.unknown ? "I don't know" : a.provenance, a.unknown ? "bad" : a.provenance === "verified" ? "ok" : a.provenance === "inferred" ? "ai" : "") : ""}
        ${stale ? `<span class="badge warn" title="Older than this question's review interval">stale</span>` : ""}
      </div>
    </div>
    ${q.help ? `<div class="small muted">${esc(q.help)}</div>` : ""}
    ${control}
    <div class="row small">
      <button data-action="unknown" data-q="${esc(q.id)}">I don't know</button>
      ${state.suggestions !== undefined && a && !a.unknown && a.provenance !== "verified" ? `<button data-action="verify" data-q="${esc(q.id)}">Mark verified</button>` : ""}
      ${q.evidence_prompt ? `<span class="muted">Evidence: ${esc(q.evidence_prompt)}</span>` : ""}
      ${a?.note ? `<span class="muted">Note: ${esc(a.note)}</span>` : ""}
    </div>
    ${s ? `<div class="suggestion small"><b>AI suggests:</b> ${esc(valueLabel(s.value))} <span class="badge ai">${esc(s.confidence)} confidence</span>
      <div>${esc(s.rationale)}</div>
      <div class="row" style="margin-top:.3rem"><button class="ai" data-action="accept" data-q="${esc(q.id)}">Accept</button><button data-action="dismiss" data-q="${esc(q.id)}">Dismiss</button></div></div>` : ""}
  </div>`;
}

/** Wires the shared question controls to whichever save endpoint the caller provides. */
export function bindQuestions(
  root: HTMLElement,
  state: { questions: Any[]; answers: Any },
  handlers: {
    save: (qid: string, body: Any) => Promise<unknown>;
    rerender: () => Promise<void>;
    verify?: (qid: string, note: string) => Promise<unknown>;
    suggestion?: (qid: string, action: "accept" | "dismiss") => Promise<unknown>;
    askAssignee?: boolean;
  },
) {
  root.onclick = (ev) => {
    const btn = (ev.target as HTMLElement).closest("button[data-action]") as HTMLButtonElement | null;
    if (!btn) return;
    const qid = btn.dataset.q!;
    const action = btn.dataset.action;
    const q = state.questions.find((x: Any) => x.id === qid);

    if (action === "pick") {
      const a = state.answers[qid];
      let value: Any = btn.dataset.v;
      if (q.type === "multi") {
        const opt = q.options.find((o: Any) => o.value === value);
        const cur: string[] = a && !a.unknown && Array.isArray(a.value) ? a.value : [];
        const exclusive = new Set(q.options.filter((o: Any) => o.exclusive).map((o: Any) => o.value));
        if (cur.includes(value)) value = cur.filter((x) => x !== value);
        else value = opt.exclusive ? [value] : [...cur.filter((x) => !exclusive.has(x)), value];
        if (!value.length) value = null;
      }
      busy(null, async () => { await handlers.save(qid, { value }); await handlers.rerender(); });
    }
    if (action === "save-text") {
      const ta = root.querySelector<HTMLTextAreaElement>(`textarea[data-text="${CSS.escape(qid)}"]`)!;
      busy(btn, async () => { await handlers.save(qid, { value: ta.value }); toast("Saved"); await handlers.rerender(); });
    }
    if (action === "unknown") {
      const assignee = handlers.askAssignee ? prompt("Who should find this out? (name or email, optional)") : "";
      if (assignee === null) return;
      busy(btn, async () => { await handlers.save(qid, { value: null, unknown: true, assignee: assignee || null }); await handlers.rerender(); });
    }
    if (action === "verify" && handlers.verify) {
      const note = prompt("What evidence verified this answer?");
      if (!note) return;
      busy(btn, async () => { await handlers.verify!(qid, note); await handlers.rerender(); });
    }
    if ((action === "accept" || action === "dismiss") && handlers.suggestion) {
      busy(btn, async () => { await handlers.suggestion!(qid, action); await handlers.rerender(); });
    }
  };
}
