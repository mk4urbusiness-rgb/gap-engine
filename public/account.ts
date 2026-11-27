import { $app, $nav, $whoami, api, badge, busy, esc, label, toast, type Any } from "./ui.ts";

/** Sign-in, accounts, members and the department tree. */

let session: Any = null;

export const currentSession = () => session;

const ROLE_LABEL: Record<string, string> = {
  privacy_manager: "Privacy manager",
  privacy_analyst: "Privacy analyst",
  auditor: "Auditor",
  admin: "Firm admin",
};

/** The role the signed-in user holds in an organisation, as the server will judge it. */
export function myRole(orgId: number): string | null {
  if (!session) return null;
  if (session.user.is_admin) return "admin";
  return session.memberships.find((m: Any) => m.organisation_id === orgId)?.role ?? null;
}

export const canManage = (orgId: number) => ["admin", "privacy_manager"].includes(myRole(orgId) ?? "");
export const canWrite = (orgId: number) => ["admin", "privacy_manager", "privacy_analyst"].includes(myRole(orgId) ?? "");

/**
 * Resolves the session before anything renders. Uses fetch directly rather than api(), because a 401
 * here is the normal signed-out state, not an event to react to.
 */
export async function requireSession(): Promise<boolean> {
  const res = await fetch("/api/auth/me", { credentials: "same-origin" });
  if (res.status === 401) {
    session = null;
    $whoami.innerHTML = "";
    $nav.innerHTML = "";
    renderLogin();
    return false;
  }
  session = await res.json();
  if (session.user.must_change_password) {
    renderWhoami();
    renderChangePassword(true);
    return false;
  }
  renderWhoami();
  return true;
}

function renderWhoami() {
  const u = session.user;
  const kind = u.is_admin ? "Firm admin" : u.is_firm ? "Firm" : "";
  $whoami.innerHTML = `<span>${esc(u.name)}${kind ? ` <span class="badge">${kind}</span>` : ""}</span>
    ${u.is_admin ? `<a href="#/admin/users">Users</a>` : ""}
    <a href="#/account">Account</a>
    <button id="sign-out">Sign out</button>`;
  $whoami.querySelector<HTMLButtonElement>("#sign-out")!.onclick = async () => {
    await fetch("/api/auth/logout", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin" });
    session = null;
    location.hash = "#/";
    await requireSession();
  };
}

function renderLogin() {
  $app.onclick = null;
  $app.innerHTML = `
    <div class="card" style="max-width:420px;margin:3rem auto">
      <h1>Sign in</h1>
      <form id="login" class="form-grid" style="grid-template-columns:1fr">
        <label>Email<input name="email" type="email" autocomplete="username" required autofocus /></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" required /></label>
        <div><button class="primary">Sign in</button></div>
        <div id="login-error" class="small"></div>
      </form>
      <p class="small muted">Department heads and process owners don't need an account — they use the private link they were sent.</p>
    </div>`;
  const form = $app.querySelector<HTMLFormElement>("#login")!;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector("button")!;
    btn.disabled = true;
    const fd = Object.fromEntries(new FormData(form));
    const res = await fetch("/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify(fd),
    });
    btn.disabled = false;
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      form.querySelector("#login-error")!.innerHTML = `<div class="notice bad">${esc(data.error ?? "Sign-in failed.")}</div>`;
      return;
    }
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };
}

function renderChangePassword(forced: boolean) {
  $app.onclick = null;
  $nav.innerHTML = "";
  $app.innerHTML = `
    <div class="card" style="max-width:460px;margin:3rem auto">
      <h1>${forced ? "Choose your password" : "Change password"}</h1>
      ${forced ? `<p class="muted">You signed in with a temporary password. Choose your own to continue.</p>` : ""}
      <form id="pw" class="form-grid" style="grid-template-columns:1fr">
        <label>${forced ? "Temporary password" : "Current password"}<input name="current_password" type="password" autocomplete="current-password" required /></label>
        <label>New password (at least 10 characters)<input name="new_password" type="password" autocomplete="new-password" minlength="10" required /></label>
        <label>Repeat new password<input name="repeat" type="password" autocomplete="new-password" minlength="10" required /></label>
        <div><button class="primary">Save password</button></div>
      </form>
    </div>`;
  const form = $app.querySelector<HTMLFormElement>("#pw")!;
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(form)) as Any;
    if (fd.new_password !== fd.repeat) return toast("The two new passwords don't match.");
    busy(form.querySelector("button"), async () => {
      await api("/api/auth/password", { method: "POST", body: { current_password: fd.current_password, new_password: fd.new_password } });
      toast("Password saved");
      location.hash = "#/";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  };
}

export async function renderAccountView(parts: string[]) {
  $nav.innerHTML = "";
  if (parts[0] === "account") return renderChangePassword(false);
  if (parts[0] === "admin" && parts[1] === "users") return renderAdminUsers();
}

/** Shown once, because only a hash is stored. */
const secretNotice = (title: string, secret: string, note: string) => `
  <div class="notice info"><b>${esc(title)}</b> — copy it now, it is not shown again.
    <div class="row" style="margin-top:.3rem"><input value="${esc(secret)}" readonly style="flex:1;min-width:14rem" class="mono" data-secret />
    <button type="button" data-copy>Copy</button></div>
    <div class="small">${esc(note)}</div></div>`;

function bindCopy(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) => {
    b.onclick = async () => {
      const input = b.parentElement!.querySelector<HTMLInputElement>("[data-secret]")!;
      try { await navigator.clipboard.writeText(input.value); toast("Copied"); } catch { input.select(); }
    };
  });
}

// ---------- firm administration ----------

async function renderAdminUsers() {
  const [users, orgs] = await Promise.all([api("/api/admin/users"), api("/api/organisations")]);
  $app.innerHTML = `
    <h1>Users</h1>
    <p class="muted">Firm users can be granted access to any client organisation. Client staff are added from each organisation's Members page and only ever see that organisation.</p>
    <div id="secret"></div>
    <div class="card table-wrap"><table>
      <tr><th>Name</th><th>Type</th><th>Access</th><th>Last sign-in</th><th></th></tr>
      ${users.map((u: Any) => `<tr class="${u.disabled_at ? "inactive" : ""}">
        <td>${esc(u.name)}<div class="small muted">${esc(u.email)}</div></td>
        <td>${u.is_admin ? badge("firm admin", "accent") : u.is_firm ? badge("firm") : badge("client")}${u.disabled_at ? ` ${badge("disabled", "bad")}` : ""}</td>
        <td class="small">${u.is_admin ? "All organisations" : u.memberships.map((m: Any) => `${esc(m.organisation_name)} <span class="muted">(${esc(ROLE_LABEL[m.role] ?? m.role)})</span>`).join("<br/>") || `<span class="muted">none</span>`}
          ${u.is_firm && !u.is_admin ? `<form class="row" data-grant="${u.id}" style="margin-top:.3rem">
            <select name="organisation_id">${orgs.map((o: Any) => `<option value="${o.id}">${esc(o.name)}</option>`).join("")}</select>
            <select name="role"><option value="privacy_manager">Privacy manager</option><option value="privacy_analyst">Privacy analyst</option><option value="auditor">Auditor</option><option value="">Remove access</option></select>
            <button>Apply</button></form>` : ""}</td>
        <td class="small">${esc((u.last_login_at ?? "never").slice(0, 16))}</td>
        <td class="row">${u.id === session.user.id ? "" : `
          <button data-reset="${u.id}">Reset password</button>
          <button class="${u.disabled_at ? "" : "danger"}" data-disable="${u.id}" data-to="${u.disabled_at ? "false" : "true"}">${u.disabled_at ? "Enable" : "Disable"}</button>`}</td>
      </tr>`).join("")}
    </table></div>
    <div class="card"><h3>Add a firm user</h3>
      <form id="new-user" class="form-grid">
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Administrator<select name="is_admin"><option value="false">No</option><option value="true">Yes — access to everything</option></select></label>
        <div><button class="primary">Create</button></div>
      </form></div>`;

  const rerender = () => renderAdminUsers();
  const showSecret = (title: string, secret: string) => {
    $app.querySelector("#secret")!.innerHTML = secretNotice(title, secret, "They will be asked to choose their own password at first sign-in.");
    bindCopy($app);
  };

  $app.querySelector<HTMLFormElement>("#new-user")!.onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const fd = Object.fromEntries(new FormData(f)) as Any;
    busy(f.querySelector("button"), async () => {
      const r = await api("/api/admin/users", { method: "POST", body: { ...fd, is_admin: fd.is_admin === "true" } });
      await rerender();
      showSecret(`Temporary password for ${r.user.email}`, r.temporary_password);
    });
  };
  $app.querySelectorAll<HTMLFormElement>("form[data-grant]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(f)) as Any;
      busy(f.querySelector("button"), async () => {
        await api(`/api/admin/users/${f.dataset.grant}/grants`, { method: "POST", body: { organisation_id: Number(fd.organisation_id), role: fd.role || null } });
        toast("Access updated");
        await rerender();
      });
    };
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-reset]").forEach((b) => {
    b.onclick = () => confirm("Issue a new temporary password? Their current password stops working.") && busy(b, async () => {
      const r = await api(`/api/admin/users/${b.dataset.reset}`, { method: "PATCH", body: { reset_password: true } });
      await rerender();
      showSecret("New temporary password", r.temporary_password);
    });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-disable]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      await api(`/api/admin/users/${b.dataset.disable}`, { method: "PATCH", body: { disabled: b.dataset.to === "true" } });
      await rerender();
    });
  });
}

// ---------- an organisation's members ----------

export async function renderMembers(orgId: number) {
  const members = await api(`/api/organisations/${orgId}/members`);
  const manage = canManage(orgId);
  $app.innerHTML = `
    <h1>Members</h1>
    <p class="muted">People who sign in to work on this organisation. Department heads and process owners are not members — they work through private links from the Departments page and each activity.</p>
    <div id="secret"></div>
    <div class="card table-wrap"><table>
      <tr><th>Name</th><th>Role</th><th>Last sign-in</th><th></th></tr>
      ${members.map((m: Any) => `<tr>
        <td>${esc(m.name)}${m.is_firm ? ` ${badge("firm")}` : ""}<div class="small muted">${esc(m.email)}</div></td>
        <td>${manage && m.id !== session.user.id ? `<select data-role="${m.id}">
            ${["privacy_manager", "privacy_analyst", "auditor"].map((r) => `<option value="${r}" ${m.role === r ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}
          </select>` : esc(ROLE_LABEL[m.role] ?? m.role)}</td>
        <td class="small">${esc((m.last_login_at ?? "never").slice(0, 16))}</td>
        <td>${manage && m.id !== session.user.id ? `<button class="danger" data-remove="${m.id}">Remove</button>` : ""}</td>
      </tr>`).join("") || `<tr><td class="muted">No members yet.</td></tr>`}
    </table></div>
    ${manage ? `<div class="card"><h3>Add a member</h3>
      <form id="add-member" class="form-grid">
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Role<select name="role">
          <option value="privacy_analyst">Privacy analyst — maps flows, evaluates</option>
          <option value="privacy_manager">Privacy manager — everything, approves</option>
          <option value="auditor">Auditor — read-only, raises findings</option>
        </select></label>
        <div><button class="primary">Add</button></div>
      </form></div>` : ""}`;

  const rerender = () => renderMembers(orgId);
  const form = $app.querySelector<HTMLFormElement>("#add-member");
  if (form) form.onsubmit = (ev) => {
    ev.preventDefault();
    busy(form.querySelector("button"), async () => {
      const r = await api(`/api/organisations/${orgId}/members`, { method: "POST", body: Object.fromEntries(new FormData(form)) });
      await rerender();
      if (r.temporary_password) {
        $app.querySelector("#secret")!.innerHTML = secretNotice(`Temporary password for ${r.user.email}`, r.temporary_password,
          "Send it to them privately. They choose their own password at first sign-in.");
        bindCopy($app);
      } else toast("Existing account added");
    });
  };
  $app.querySelectorAll<HTMLSelectElement>("select[data-role]").forEach((s) => {
    s.onchange = () => busy(null, async () => {
      await api(`/api/organisations/${orgId}/members/${s.dataset.role}`, { method: "PATCH", body: { role: s.value } });
      toast("Role updated");
    });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-remove]").forEach((b) => {
    b.onclick = () => confirm("Remove this person's access to the organisation?") && busy(b, async () => {
      await api(`/api/organisations/${orgId}/members/${b.dataset.remove}`, { method: "DELETE" });
      await rerender();
    });
  });
}

// ---------- the department tree ----------

export async function renderDepartments(orgId: number) {
  const [tree, register] = await Promise.all([
    api(`/api/organisations/${orgId}/departments`),
    api(`/api/organisations/${orgId}/activities`),
  ]);
  const manage = canManage(orgId);
  const unplaced = register.activities.filter((a: Any) => !a.department_id);
  const subOptions = tree.flatMap((d: Any) => d.children.map((c: Any) => `<option value="${c.id}">${esc(d.name)} / ${esc(c.name)}</option>`)).join("");

  $app.innerHTML = `
    <h1>Departments</h1>
    <p class="muted">Two levels: departments, and the sub-departments inside them. Activities and HODs belong to sub-departments. Each HOD gets a private link listing only their sub-department's activities, from which they allocate process owners.</p>
    <div id="secret"></div>

    ${unplaced.length ? `<div class="notice warn">${unplaced.length} ${unplaced.length === 1 ? "activity has" : "activities have"} no sub-department:
      ${unplaced.map((a: Any) => `<span class="mono">${esc(a.ref)}</span>`).join(", ")}.
      ${manage && subOptions ? `<form id="place" class="row" style="margin-top:.4rem">
        <select name="activity_id">${unplaced.map((a: Any) => `<option value="${a.id}">${esc(a.ref)} ${esc(a.name)}</option>`).join("")}</select>
        <select name="department_id">${subOptions}</select><button>Move</button></form>` : ""}</div>` : ""}

    ${tree.map((d: Any) => `<div class="card">
      <div class="spread"><h3 style="margin:0">${esc(d.name)}</h3>
        ${manage ? `<div class="row"><button data-rename="${d.id}" data-name="${esc(d.name)}">Rename</button>
          <button class="danger" data-delete="${d.id}">Delete</button></div>` : ""}</div>
      <table class="small" style="margin-top:.5rem">
        <tr><th>Sub-department</th><th>HOD</th><th>Activities</th><th></th></tr>
        ${d.children.map((c: Any) => `<tr>
          <td>${esc(c.name)}</td>
          <td>${c.hod_name ? `${esc(c.hod_name)}<div class="muted">${esc(c.hod_email)}</div>` : `<span class="badge warn">no HOD</span>`}
            ${manage ? `<details><summary>${c.hod_name ? "Change" : "Set"} HOD</summary>
              <form class="row" data-hod="${c.id}"><input name="name" placeholder="Name" required /><input name="email" type="email" placeholder="Email" required /><button>Save</button></form></details>` : ""}</td>
          <td>${c.activity_count}</td>
          <td class="row">${manage && c.hod_person_id ? `<button data-hod-link="${c.id}">HOD link</button>` : ""}
            ${manage ? `<button data-rename="${c.id}" data-name="${esc(c.name)}">Rename</button><button class="danger" data-delete="${c.id}">Delete</button>` : ""}</td>
        </tr>`).join("") || `<tr><td class="muted">No sub-departments yet.</td></tr>`}
      </table>
      ${manage ? `<form class="row" data-add-sub="${d.id}" style="margin-top:.4rem"><input name="name" placeholder="New sub-department" required /><button>Add</button></form>` : ""}
    </div>`).join("")}

    ${manage ? `<div class="card"><h3>Add a department</h3>
      <form id="add-dept" class="row"><input name="name" placeholder="e.g. Finance" required style="flex:1" /><button class="primary">Add</button></form></div>` : ""}`;

  const rerender = () => renderDepartments(orgId);
  const post = (body: Any) => api(`/api/organisations/${orgId}/departments`, { method: "POST", body });

  const addDept = $app.querySelector<HTMLFormElement>("#add-dept");
  if (addDept) addDept.onsubmit = (ev) => {
    ev.preventDefault();
    busy(addDept.querySelector("button"), async () => { await post({ name: new FormData(addDept).get("name") }); await rerender(); });
  };
  $app.querySelectorAll<HTMLFormElement>("form[data-add-sub]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      busy(f.querySelector("button"), async () => {
        await post({ name: new FormData(f).get("name"), parent_id: Number(f.dataset.addSub) });
        await rerender();
      });
    };
  });
  $app.querySelectorAll<HTMLFormElement>("form[data-hod]").forEach((f) => {
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(f));
      busy(f.querySelector("button"), async () => {
        await api(`/api/organisations/${orgId}/departments/${f.dataset.hod}`, { method: "PATCH", body: { hod: fd } });
        await rerender();
      });
    };
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-rename]").forEach((b) => {
    b.onclick = () => {
      const name = prompt("New name:", b.dataset.name);
      if (!name || name === b.dataset.name) return;
      busy(b, async () => { await api(`/api/organisations/${orgId}/departments/${b.dataset.rename}`, { method: "PATCH", body: { name } }); await rerender(); });
    };
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-delete]").forEach((b) => {
    b.onclick = () => confirm("Delete this department?") && busy(b, async () => {
      await api(`/api/organisations/${orgId}/departments/${b.dataset.delete}`, { method: "DELETE" });
      await rerender();
    });
  });
  $app.querySelectorAll<HTMLButtonElement>("button[data-hod-link]").forEach((b) => {
    b.onclick = () => busy(b, async () => {
      const r = await api(`/api/organisations/${orgId}/departments/${b.dataset.hodLink}/hod-links`, { method: "POST", body: {} });
      $app.querySelector("#secret")!.innerHTML = secretNotice("HOD link", `${location.origin}${r.link}`,
        `Valid until ${r.expires_at.slice(0, 10)}. It shows only this sub-department's activities.`);
      bindCopy($app);
    });
  });
  const place = $app.querySelector<HTMLFormElement>("#place");
  if (place) place.onsubmit = (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(place)) as Any;
    busy(place.querySelector("button"), async () => {
      await api(`/api/organisations/${orgId}/activities/${fd.activity_id}`, { method: "PATCH", body: { department_id: Number(fd.department_id) } });
      await rerender();
    });
  };
}

export { label };
