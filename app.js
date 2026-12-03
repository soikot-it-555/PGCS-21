// ---------- Config ----------
const DEFAULT_MEMBER_PASS = "pgcs1234";               // Members' default password
const ACCESS_ROLES = {
  adminIT: "Super Admin",
  admin: "Admin",
  member: "Member"
};
const DEFAULT_IT_MID = "PGCS-2105";
const DUE_DAY = 25;
const MKEY = "pgcs_members_v1", SKEY = "pgcs_settings_v1";
const IYKEY = "pgcs_income_years_v1", PAKEY = "pgcs_payment_audit_v1";
const DEFAULT_ACCOUNTS = [
  "2914100000145", "2914010013209", "2914010013896", "0314010032207",
  "2914010014942", "2914010013220", "2914010013261", "2914010014958",
  "2914010013165", "0314010029577", "2914010013305", "2914010013331",
  "2914010013987", "2914010013241", "2914010013186", "2914010014963",
  "2914010015981"
];
const _sm = localStorage.getItem(MKEY); if (_sm) { MEMBERS.length = 0; MEMBERS.push(...JSON.parse(_sm)); }
const S = Object.assign({ formOpen: true, methods: ["Magpie-Fund Transfer", "BEFTN", "NPSB", "Cash Payment"], bank: "BASIC Bank PLC", closed: [], amt: {}, accounts: [] }, JSON.parse(localStorage.getItem(SKEY) || "{}"));
const saveMembers = () => localStorage.setItem(MKEY, JSON.stringify(MEMBERS));
const saveS = () => localStorage.setItem(SKEY, JSON.stringify(S));
const saveIncomeYears = () => localStorage.setItem(IYKEY, JSON.stringify(incomeYears));
const savePaymentAudit = () => localStorage.setItem(PAKEY, JSON.stringify(paymentAudit));
let incomeYears = JSON.parse(localStorage.getItem(IYKEY) || "[]");
let paymentAudit = JSON.parse(localStorage.getItem(PAKEY) || "[]");
function slugId(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "installment"; }
function legacyIncomeYears() {
  return Object.entries(YEARS).map(([name, list]) => ({ id: "iy-" + slugId(name), name, startDate: list.filter(i => /^\d/.test(i.due)).map(i => i.due).sort()[0] || `${name.slice(0, 4)}-07-01`, endDate: list.filter(i => /^\d/.test(i.due)).map(i => i.due).sort().pop() || `${Number(name.slice(0, 4)) + 1}-06-30`, defaultAmount: Number(list.find(i => i.key !== "Membership Fee")?.amount || 2000), dueDay: DUE_DAY, status: "Active", installments: list.map((i, n) => ({ id: `${slugId(name)}-${n + 1}`, name: i.key, dueDate: i.due, amount: Number(i.amount || 0), status: "Active", legacyKey: i.key })) }));
}
function refreshYearsFromModel() {
  if (!Array.isArray(incomeYears) || !incomeYears.length) { incomeYears = legacyIncomeYears(); saveIncomeYears(); }
  for (const key of Object.keys(YEARS)) delete YEARS[key];
  incomeYears.filter(y => y.status !== "Inactive").forEach(y => { YEARS[y.name] = (y.installments || []).map(i => ({ key: i.legacyKey || i.name, id: i.id, name: i.name, due: i.dueDate, amount: Number(i.amount || y.defaultAmount || 0), status: i.status || "Active" })); });
}
function syncModelYearFromLegacy(year) {
  const list = YEARS[year] || [], y = incomeYears.find(x => x.name === year);
  if (!y) return;
  y.installments = list.map((i, n) => { const old = (y.installments || []).find(x => x.id === i.id || x.legacyKey === i.key || x.name === i.key); return { id: old?.id || `${y.id}-${n + 1}`, name: i.name || i.key, legacyKey: i.key, dueDate: i.due, amount: Number(i.amount || 0), status: i.status || "Active" }; });
}
refreshYearsFromModel();
function applyAmounts() { for (const y in YEARS) YEARS[y].forEach(i => { const v = S.amt[y + "|" + i.key]; if (v) i.amount = v; }); }
applyAmounts();
const KEY = "pgcs_payments_v3", PWKEY = "pgcs_passwords_v1";

let payments = JSON.parse(localStorage.getItem(KEY)) || INITIAL_PAYMENTS.map(p => ({ ...p }));
let pw = JSON.parse(localStorage.getItem(PWKEY)) || {};
let session = JSON.parse(sessionStorage.getItem("pgcs_session") || "null");
let chart = null, lastSelectedAccount = "", personalEditMode = false, detailMid = null, entrySnap = null;   // detailMid: member shown in Members' Detail (Super Admin can pick anyone)
const save = () => localStorage.setItem(KEY, JSON.stringify(payments));
const $ = id => document.getElementById(String(id).replace(/^#/, ""));
const fy = () => $("fy-select").value;
const insts = () => YEARS[fy()] || [];
// local calendar date (NOT toISOString: that is the UTC date and is one day behind in Bangladesh before 06:00)
const pad2 = n => String(n).padStart(2, "0");
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const allInstallments = () => {
  const seen = new Set();
  return incomeYears.flatMap(y => (y.installments || []).map(i => ({ ...i, fy: y.name, incomeYearId: y.id, yearInactive: y.status === "Inactive", key: i.legacyKey || i.name, due: i.dueDate }))).filter(i => {
    // Legacy and remotely migrated catalogs can contain the same year/name/date
    // under different generated IDs. Count the logical installment once.
    const logicalKey = `${i.fy}|${i.key}|${i.due}`;
    if (seen.has(logicalKey)) return false;
    seen.add(logicalKey); return true;
  }).sort((a, b) => String(a.due).localeCompare(String(b.due)));
};
const paymentCounts = p => p && p.status === "Approved" && !["Voided", "Deleted", "Rejected", "Draft"].includes(p.status);
const paymentMatchesInstallment = (p, i) => p && p.mid && p.fy === i.fy && (p.instId === i.id || p.inst === i.key || p.inst === i.name);
const memberSettlementDate = mid => typeof finSettleDate === "function" ? finSettleDate(mid) : null;
// ===== THE ONE authoritative installment-level receivable calculation =====
// Used by Dashboard cells, Dashboard totals, Financial Statement page, PDF and Excel.
//   outstanding = installment amount - Approved payments (same member + installment, dated on/before asOf), never negative
//   counted only if: installment & Income Year active, not Membership Fee, due on/before asOf,
//   member not finally settled, cancelled members only up to their cancel date.
function receivableDue(m, i, asOf = todayISO()) {
  if (!i || i.yearInactive || i.status === "Inactive" || S.closed.includes(`${i.fy}|${i.key}`)) return 0;
  if (!i.due || i.due > asOf || i.key === "Membership Fee") return 0;
  const settled = memberSettlementDate(m.mid); if (settled && settled <= asOf) return 0;
  if (m.status !== "Active" && (!m.cancelDate || i.due > m.cancelDate)) return 0;
  const paid = payments.filter(p => paymentCounts(p) && (!p.date || p.date <= asOf) && p.mid === m.mid && paymentMatchesInstallment(p, i)).reduce((s, p) => s + Number(p.amount || 0), 0);
  return Math.max(0, Number(i.amount || 0) - paid);
}
function receivableRows(asOf = todayISO()) {
  const list = allInstallments();
  return MEMBERS.map(m => {
    const per = [], comments = []; let due = 0;
    list.forEach(i => { const amount = receivableDue(m, i, asOf); if (!amount) return; due += amount; per.push({ ...i, outstanding: amount }); comments.push(`${instLabel(i)} Payment Due (${amount}/-)`); });
    return { m, paid: 0, due, per, comments, comment: comments.join(", ") };
  }).filter(r => r.due > 0);
}
const accessRole = m => Object.hasOwn(ACCESS_ROLES, m?.accessRole) ? m.accessRole : m?.mid.toUpperCase() === DEFAULT_IT_MID ? "adminIT" : "member";
const currentRole = () => session?.role;
const isAdmin = () => currentRole() === "adminIT";
const isApprover = () => isAdmin() || currentRole() === "admin";
const viewMid = () => (isAdmin() && detailMid && member(detailMid)) ? detailMid : session.mid;
const canAccessPage = page => ({
  adminIT: ["dashboard", "entry", "approvals", "admin", "reports", "member-detail", "financial"],
  admin: ["dashboard", "entry", "approvals", "reports", "member-detail", "financial"],
  member: ["dashboard", "entry", "reports", "member-detail", "financial"]
}[currentRole()] || []).includes(page);
const fmt = n => "Tk " + Number(n).toLocaleString("en-IN");
const member = mid => MEMBERS.find(m => m.mid === mid);
const showToast = msg => { $("toast").textContent = msg; $("toast").classList.remove("hidden"); clearTimeout(showToast.t); showToast.t = setTimeout(() => $("toast").classList.add("hidden"), msg.startsWith("⚠️") ? 8000 : 3000); };
// A save is only reported as successful after the Database confirmed it (never show success for a failed write)
const toast = msg => {
  if (window.DB && DB.pending()) DB.flush().then(ok => showToast(ok ? msg : "⚠️ Not saved to Database — retrying. (" + msg + ")"));
  else showToast(msg);
};

// ---------- Auth ----------
// Login user selector: every Active member as "Name — MID" (members choose their name instead of typing the MID)
function renderLoginMembers() {
  const sel = $("login-user"), keep = sel.value, h = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));   // (esc() lives in finance.js, loaded later)
  sel.innerHTML = `<option value="">— Select Member (Name — MID) —</option>` + MEMBERS.filter(m => m.status === "Active").map(m => `<option value="${h(m.mid)}">${h(m.name)} — ${h(m.mid)}</option>`).join("");
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
}
renderLoginMembers();
$("loginForm").addEventListener("submit", e => {
  e.preventDefault();
  const u = $("login-user").value.trim(), p = $("login-pass").value;
  const m = MEMBERS.find(x => x.mid.toLowerCase() === u.toLowerCase());
  if (!m || m.loginOff || p !== (pw[m.mid] || DEFAULT_MEMBER_PASS)) {
    $("login-err").textContent = m?.loginOff ? "This account is disabled — contact Super Admin" : "Wrong username/MID or password";
    $("login-err").classList.remove("hidden");
    return;
  }
  session = { role: accessRole(m), mid: m.mid };
  sessionStorage.setItem("pgcs_session", JSON.stringify(session));
  startApp();
});
function logout() { sessionStorage.removeItem("pgcs_session"); location.reload(); }
function changePassword() {
  const np = prompt("Enter new password (at least 6 characters):");
  if (!np || np.length < 6) return np === null ? 0 : toast("Password too short");
  pw[session.mid] = np;
  localStorage.setItem(PWKEY, JSON.stringify(pw)); toast("Password changed");
}
function resetData() {
  if (!isAdmin() || !confirm("All data will revert to the original Excel state. Are you sure?")) return;
  if (prompt("This will delete all Payments in the online Database and restore the original Excel data — for everyone. Type RESET to continue:") !== "RESET") return toast("Reset cancelled");
  payments = INITIAL_PAYMENTS.map(p => ({ ...p })); save(); refreshAll(); toast("Reset completed");
}

// ---------- Database Backup / Restore (Super Admin only) ----------
const BACKUP_KEYS = [MKEY, SKEY, KEY, PWKEY, IYKEY, PAKEY];
function downloadDatabaseBackup() {
  if (!isAdmin()) return toast("Only Super Admin can take a Backup");
  const data = {};
  BACKUP_KEYS.forEach(key => { data[key] = localStorage.getItem(key); });
  const backup = {
    app: "PGCS-21",
    backupVersion: 1,
    createdAt: new Date().toISOString(),
    data
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PGCS-21_Database_Backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  toast("Database Backup downloaded");
}
async function restoreDatabaseBackup(file) {
  if (!isAdmin()) return toast("Only Super Admin can Restore");
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text());
    if (backup?.app !== "PGCS-21" || backup?.backupVersion !== 1 || !backup.data || typeof backup.data !== "object") {
      throw new Error("This is not a valid PGCS-21 Backup file");
    }
    const parsed = {};
    for (const key of BACKUP_KEYS) {
      if (!(key in backup.data) || typeof backup.data[key] !== "string") throw new Error("Required data is missing in the Backup file: " + key);
      parsed[key] = JSON.parse(backup.data[key]);
    }
    if (!Array.isArray(parsed[MKEY]) || !parsed[SKEY] || typeof parsed[SKEY] !== "object" || Array.isArray(parsed[SKEY]) ||
        !Array.isArray(parsed[KEY]) || !parsed[PWKEY] || typeof parsed[PWKEY] !== "object" || Array.isArray(parsed[PWKEY]) || !Array.isArray(parsed[IYKEY]) || !Array.isArray(parsed[PAKEY])) {
      throw new Error("The Backup file's data format is incorrect");
    }
    if (!confirm("All current Database data will be replaced with the Backup file's data. Take a Backup of the current data before restoring. Are you sure?")) return;
    BACKUP_KEYS.forEach(key => localStorage.setItem(key, backup.data[key]));
    if (!(await DB.flush())) throw new Error("Restore was not saved to the online Database — check your internet and try again");
    alert("Database Restore completed. The App will restart.");
    location.reload();
  } catch (err) {
    alert("Restore failed: " + (err?.message || "Unknown problem"));
  }
}

// ---------- Calculations ----------
const today = new Date(); today.setHours(0, 0, 0, 0);
const isPastDue = i => new Date(i.due + "T23:59:59") < new Date();
const sameMonth = i => i.due.slice(0, 7) === today.toISOString().slice(0, 7);
const paidOf = (mid, key, st = "Approved") => {
  const current = insts().find(i => i.id === key || i.key === key || i.name === key);
  const keys = new Set([key, current?.id, current?.key, current?.name].filter(Boolean));
  return payments.filter(p => p.fy === fy() && p.mid === mid && (keys.has(p.inst) || keys.has(p.instId)) && (st === "Approved" ? paymentCounts(p) && (!p.date || p.date <= todayISO()) : p.status === st)).reduce((s, p) => s + Number(p.amount || 0), 0);
};

const futureDatedOf = (mid, key) => { const cur = insts().find(i => i.id === key || i.key === key || i.name === key), ks = new Set([key, cur?.id, cur?.key, cur?.name].filter(Boolean)); return payments.filter(p => p.fy === fy() && p.mid === mid && (ks.has(p.inst) || ks.has(p.instId)) && paymentCounts(p) && p.date && p.date > todayISO()).reduce((s, p) => s + Number(p.amount || 0), 0); };
function cell(m, i) {
  const paid = paidOf(m.mid, i.id || i.key), draft = paidOf(m.mid, i.id || i.key, "Draft"), left = Math.max(0, Number(i.amount || 0) - paid);
  const due = receivableDue(m, { ...i, fy: fy() }, todayISO());     // same engine as the Financial Statement
  let html;
  if (paid >= i.amount) html = `<span class="chip bg-emerald-100 text-emerald-700">✓ ${paid}</span>`;
  else if (due > 0) html = `<span class="chip bg-rose-100 text-rose-700">Due ${due}</span>`;
  else if (m.status !== "Active" && !paid) html = `<span class="text-slate-300">—</span>`;
  else html = paid ? `<span class="chip bg-sky-100 text-sky-700">${paid}/${i.amount}</span>` : `<span class="text-slate-400">${left}</span>`;
  if (draft) html += ` <span class="chip bg-amber-100 text-amber-700">Draft ${draft}</span>`;
  return { html, due, paid, left, draft };
}

// ---------- Dashboard ----------
function renderStats() {
  const ap = payments.filter(p => p.fy === fy() && paymentCounts(p));
  const dr = payments.filter(p => p.fy === fy() && p.status === "Draft");
  let overdue = receivableRows(todayISO()).reduce((s, r) => s + r.due, 0), currentMonth = 0;

  // Only show installments that are not unchecked in admin
  const visibleInsts = insts().filter(i => !S.closed.includes(fy() + "|" + i.key));

  MEMBERS.forEach(m => {
    visibleInsts.forEach(i => {
      const c = cell(m, i);
      // `overdue` already contains the cumulative authoritative receivable.
      // Do not add the selected year's cells again, or an older-year balance is double-counted.
      if (sameMonth(i) && m.status === "Active") currentMonth += c.left;
    });
  });

  const card = (t, v, c) => `<div class="bg-white p-4 rounded-xl border"><p class="text-xs text-slate-500">${t}</p><h3 class="text-xl font-bold mt-1 ${c}">${v}</h3></div>`;
  $("stats").innerHTML = card("Total Paid (Approved)", fmt(ap.reduce((s, p) => s + p.amount, 0)), "text-emerald-600")
    + card("Total Due", fmt(overdue), "text-rose-600")
    + card("Payable This Month", fmt(currentMonth), "text-amber-600")
    + card("Draft (Pending)", `${dr.length} / ${fmt(dr.reduce((s, p) => s + p.amount, 0))}`, "text-amber-600")
    + card("Active Members", `${MEMBERS.filter(m => m.status === "Active").length} / ${MEMBERS.length}`, "text-slate-800");

  const totals = visibleInsts.map(i => payments.filter(p => p.fy === fy() && (p.inst === i.key || p.instId === i.id) && paymentCounts(p)).reduce((s, p) => s + Number(p.amount || 0), 0));
  if (chart) chart.destroy();
  chart = new Chart($("monthlyChart"), { type: "bar", data: { labels: visibleInsts.map(i => i.key), datasets: [{ label: "BDT", data: totals, backgroundColor: "#10b981", borderRadius: 4 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } } });
}

function renderMembers() {
  const q = $("search-member").value.toLowerCase();
  const showCancelled = $("filter-status").value === "CANCELLED";   // Cancelled members are shown only under this filter
  const list = MEMBERS.filter(m => (showCancelled ? m.status !== "Active" : m.status === "Active") && (m.name.toLowerCase().includes(q) || m.mid.toLowerCase().includes(q)));

  // Only show installments that are not unchecked in admin
  const visibleInsts = insts().filter(i => !S.closed.includes(fy() + "|" + i.key));

  let head = `<thead><tr><th>MID</th><th>Name</th><th>Total Paid</th><th>Current Month Due</th><th>Total Due</th><th title="Across all Income Years — equals Financial Statement Receivable">Receivable (All Years)</th>${visibleInsts.map(i => `<th>${i.key}</th>`).join("")}<th></th></tr></thead>`;
  const f = $("filter-status").value;
  const allRecv = new Map(receivableRows(todayISO()).map(r => [r.m.mid, r.due]));
  const body = list.map(m => {
    let total = 0, due = 0, cur = 0, dr = 0;
    const cells = visibleInsts.map(i => { const c = cell(m, i); total += c.paid; due += c.due; dr += c.draft; if (sameMonth(i) && m.status === "Active") cur += c.left; return `<td>${c.html}</td>`; }).join("");
    if ((f === "DUE" && !due) || (f === "DRAFT" && !dr) || (f === "FULL" && (due || !total))) return "";
    return `<tr><td class="font-mono font-semibold">${m.mid}</td><td>${m.name}${m.status === "Withdrawn" ? ' <span class="chip bg-slate-200 text-slate-600">Withdrawn</span>' : ""}</td>
      <td class="font-bold">${fmt(total)}</td><td class="${cur ? "text-amber-600" : ""}">${fmt(cur)}</td>
      <td class="font-bold ${due ? "text-rose-600" : "text-emerald-600"}">${fmt(due)}</td>
      <td class="font-bold ${allRecv.get(m.mid) ? "text-rose-600" : "text-emerald-600"}">${fmt(allRecv.get(m.mid) || 0)}</td>${cells}
      <td><button onclick="viewIndividual('${m.mid}')" class="text-blue-600 underline">Details</button></td></tr>`;
  }).join("");
  $("matrix").innerHTML = head + `<tbody>${body || '<tr><td colspan="10" class="p-4">No members found</td></tr>'}</tbody>`;
}

function viewIndividual(mid) {
  const m = member(mid), rows = payments.filter(p => p.fy === fy() && p.mid === mid).sort((a, b) => a.date.localeCompare(b.date));
  const total = rows.filter(paymentCounts).reduce((s, p) => s + Number(p.amount || 0), 0);
  $("modal-title").textContent = `${m.name} (${mid}) — Paid: ${fmt(total)}`;
  $("modal-body").innerHTML = `<table class="w-full text-sm"><tr class="bg-slate-100 text-left"><th class="p-2">Installment</th><th>Method</th><th>Date</th><th>Amount</th><th>Status</th><th>Comment</th></tr>` +
    (rows.map(p => `<tr class="border-b"><td class="p-2">${p.inst}</td><td>${p.method}</td><td>${p.date}</td><td>${fmt(p.amount)}</td><td>${statusChip(p.status)}</td><td>${p.comment || "-"}</td></tr>`).join("") || `<tr><td colspan="6" class="p-3 text-center">No payments</td></tr>`) + "</table>";
  $("modal-pdf").onclick = () => exportIndividualPDF(mid);
  $("individual-modal").classList.remove("hidden");
}
const closeModal = () => $("individual-modal").classList.add("hidden");
const statusChip = s => `<span class="chip ${s === "Approved" ? "bg-emerald-100 text-emerald-700" : s === "Rejected" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-700"}">${s}</span>`;

// ---------- Members' Detail ----------
function renderMemberDetail() {
  const currentMid = viewMid();
  const m = member(currentMid);

  if (!m) {
    $("member-detail-content").innerHTML = `<div class="bg-white p-6 rounded-xl border"><p class="text-center text-slate-500">Member information not found</p></div>`;
    return;
  }

  // Calculate payment statistics
  let totalPaid = 0, totalDue = 0;
  const visibleInsts = insts().filter(i => !S.closed.includes(fy() + "|" + i.key));
  const paymentDetails = visibleInsts.map(i => {
    const c = cell(m, i);
    totalPaid += c.paid;
    totalDue += c.due;
    return { inst: i, cell: c };
  });

  const dueInstallments = paymentDetails.filter(p => p.cell.due > 0);

  const canEditPersonal = !!session && (isAdmin() || currentMid === session.mid);   // own data for everyone; Super Admin: every member
  const lockTag = ` <span class="text-xs text-slate-400" title="Locked — cannot be edited here">🔒 Locked</span>`;
  $("member-detail-content").innerHTML = `
    ${currentMid !== session.mid ? `<div class="bg-sky-50 border border-sky-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm"><span>Viewing / editing <b>${esc(m.name)}</b> (<span class="font-mono">${esc(m.mid)}</span>) as Super Admin</span><button onclick="openMyDetail()" class="bg-slate-700 hover:bg-slate-800 text-white text-xs px-3 py-1.5 rounded-lg">← My own profile</button></div>` : ""}
    <!-- Personal Information Card -->
    <div class="bg-white rounded-xl border p-6">
      <div class="flex items-center justify-between mb-4">
        <h3 class="text-xl font-bold text-slate-800">Personal Information</h3>
        <div class="flex gap-2">
          <span class="chip ${m.status === "Active" ? "bg-emerald-100 text-emerald-700" : "bg-slate-200 text-slate-600"}">${m.status}</span>
          ${canEditPersonal ? `<button onclick="togglePersonalEdit()" class="bg-slate-700 hover:bg-slate-800 text-white text-xs px-3 py-1.5 rounded-lg">${personalEditMode ? "Cancel" : "Edit"}</button>` : ""}
          ${personalEditMode && canEditPersonal ? `<button onclick="savePersonalInfo()" class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs px-3 py-1.5 rounded-lg">Save</button>` : ""}
        </div>
      </div>
      <div class="grid md:grid-cols-2 gap-4">
        <div>
          <p class="text-sm text-slate-500">Name${personalEditMode ? lockTag : ""}</p>
          <p class="font-semibold">${m.name}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Member ID (MID)${personalEditMode ? lockTag : ""}</p>
          <p class="font-semibold font-mono">${m.mid}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Role${personalEditMode ? lockTag : ""}</p>
          <p class="font-semibold">${m.role}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Account Number</p>
          ${personalEditMode ? `<input type="text" id="pi-account" class="border rounded p-2 w-full text-sm font-mono mt-1" value="${esc(m.accountNo || "")}">` : `<p class="font-semibold font-mono">${esc(m.accountNo) || "N/A"}</p>`}
        </div>
        <div>
          <p class="text-sm text-slate-500">Bank</p>
          ${personalEditMode ? `<input type="text" id="pi-bank" class="border rounded p-2 w-full text-sm mt-1" value="${esc(m.bank || S.bank)}">` : `<p class="font-semibold">${esc(m.bank || S.bank)}</p>`}
        </div>
        <div>
          <p class="text-sm text-slate-500">Serial Number</p>
          ${personalEditMode ? `<input type="number" min="1" step="1" id="pi-sl" class="border rounded p-2 w-full text-sm font-mono mt-1" value="${esc(m.sl)}">` : `<p class="font-semibold">${esc(m.sl)}</p>`}
        </div>
        <div>
          <p class="text-sm text-slate-500">Mobile Number</p>
          ${personalEditMode ? `<input type="tel" id="pi-mobile" class="border rounded p-2 w-full text-sm font-mono mt-1" placeholder="01XXXXXXXXX" value="${esc(m.mobile || "")}">` : `<p class="font-semibold font-mono">${esc(m.mobile) || "—"}</p>`}
        </div>
        ${personalEditMode ? `
        <div>
          <p class="text-xs text-slate-500">Nominee</p>
          <input type="text" id="pi-nominee" class="border rounded p-2 w-full text-sm" value="${esc(m.nominee || "")}">
        </div>
        <div>
          <p class="text-xs text-slate-500">Relationship with Nominee</p>
          <input type="text" id="pi-relation" class="border rounded p-2 w-full text-sm" value="${esc(m.nomineeRelation || "")}">
        </div>
        <div>
          <p class="text-xs text-slate-500">Nominee NID</p>
          <input type="text" id="pi-nid" class="border rounded p-2 w-full text-sm font-mono" value="${esc(m.nomineeNID || "")}">
        </div>
        <div>
          <p class="text-xs text-slate-500">Present Address</p>
          <input type="text" id="pi-present" class="border rounded p-2 w-full text-sm" value="${esc(m.presentAddress || "")}">
        </div>
        <div>
          <p class="text-xs text-slate-500">Permanent Address</p>
          <input type="text" id="pi-permanent" class="border rounded p-2 w-full text-sm" value="${esc(m.permanentAddress || "")}">
        </div>
        ` : `
        <div>
          <p class="text-sm text-slate-500">Nominee</p>
          <p class="font-semibold">${m.nominee || "—"}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Relationship with Nominee</p>
          <p class="font-semibold">${m.nomineeRelation || "—"}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Nominee NID</p>
          <p class="font-semibold font-mono">${m.nomineeNID || "—"}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Present Address</p>
          <p class="font-semibold">${m.presentAddress || "—"}</p>
        </div>
        <div>
          <p class="text-sm text-slate-500">Permanent Address</p>
          <p class="font-semibold">${m.permanentAddress || "—"}</p>
        </div>
        `}
      </div>
    </div>

    <!-- Payment Summary Card -->
    <div class="bg-white rounded-xl border p-6">
      <h3 class="text-xl font-bold text-slate-800 mb-4">Payment Summary (${fy()})</h3>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div class="bg-emerald-50 p-4 rounded-lg">
          <p class="text-xs text-emerald-700 mb-1">Total Paid</p>
          <p class="text-2xl font-bold text-emerald-700">${fmt(totalPaid)}</p>
        </div>
        <div class="bg-rose-50 p-4 rounded-lg">
          <p class="text-xs text-rose-700 mb-1">Total Due</p>
          <p class="text-2xl font-bold text-rose-700">${fmt(totalDue)}</p>
        </div>
        <div class="bg-sky-50 p-4 rounded-lg">
          <p class="text-xs text-sky-700 mb-1">Pending Approval</p>
          <p class="text-2xl font-bold text-sky-700">${payments.filter(p => p.fy === fy() && p.mid === currentMid && p.status === "Draft").length}</p>
        </div>
        <div class="bg-amber-50 p-4 rounded-lg">
          <p class="text-xs text-amber-700 mb-1">Due Installments</p>
          <p class="text-2xl font-bold text-amber-700">${dueInstallments.length}</p>
        </div>
      </div>
      ${dueInstallments.length > 0 ? `
        <div class="mt-4 p-4 bg-amber-50 rounded-lg border border-amber-200">
          <p class="text-sm font-semibold text-amber-800 mb-2">⚠️ Due Payments:</p>
          <p class="text-sm text-amber-700">${dueInstallments.map(p => `${instLabel(p.inst)}: ${fmt(p.cell.due)}`).join(", ")}</p>
        </div>
      ` : `
        <div class="mt-4 p-4 bg-emerald-50 rounded-lg border border-emerald-200">
          <p class="text-sm font-semibold text-emerald-700">✓ All payments up to date!</p>
        </div>
      `}
    </div>

    <!-- Payment History -->
    <div class="bg-white rounded-xl border p-6">
      <div class="flex items-center justify-between mb-4">
        <h3 class="text-xl font-bold text-slate-800">Payment History</h3>
        <button onclick="exportIndividualPDF('${currentMid}')" class="bg-sky-600 hover:bg-sky-700 text-white text-sm px-4 py-2 rounded-lg">📄 Download PDF</button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-100">
            <tr>
              <th class="p-3 text-left">Installment</th>
              <th class="p-3 text-left">Due Date</th>
              <th class="p-3 text-left">Amount</th>
              <th class="p-3 text-left">Paid</th>
              <th class="p-3 text-left">Due</th>
              <th class="p-3 text-left">Status</th>
            </tr>
          </thead>
          <tbody>
            ${paymentDetails.map(p => `
              <tr class="border-b hover:bg-slate-50">
                <td class="p-3">${instLabel(p.inst)}</td>
                <td class="p-3">${p.inst.due}</td>
                <td class="p-3 font-semibold">${fmt(p.inst.amount)}</td>
                <td class="p-3 ${p.cell.paid > 0 ? "text-emerald-700 font-semibold" : ""}">${fmt(p.cell.paid)}</td>
                <td class="p-3 ${p.cell.due > 0 ? "text-rose-700 font-semibold" : ""}">${p.cell.due > 0 ? fmt(p.cell.due) : "-"}</td>
                <td class="p-3">
                  ${p.cell.paid >= p.inst.amount
                    ? '<span class="chip bg-emerald-100 text-emerald-700">✓ Paid</span>'
                    : p.cell.due > 0
                      ? '<span class="chip bg-rose-100 text-rose-700">Due</span>'
                      : '<span class="chip bg-slate-100 text-slate-600">Upcoming</span>'}
                  ${p.cell.draft > 0 ? `<span class="chip bg-amber-100 text-amber-700 ml-1">Draft ${p.cell.draft}</span>` : ""}
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>

  `;
  $("security-settings").innerHTML = `
    <div class="bg-white rounded-xl border p-6">
      <h3 class="text-xl font-bold text-slate-800 mb-4">Security Settings</h3>
      <div class="flex items-center justify-between p-4 bg-slate-50 rounded-lg">
        <div>
          <p class="font-semibold">Password</p>
          <p class="text-sm text-slate-500">Change your account password</p>
        </div>
        <button onclick="changePassword()" class="bg-slate-800 hover:bg-slate-900 text-white text-sm px-4 py-2 rounded-lg">Change Password</button>
      </div>
      <div class="mt-3 p-4 bg-blue-50 rounded-lg border border-blue-200">
        <p class="text-sm text-blue-800">💡 <strong>Password Tips:</strong> Use at least 6 characters. Keep your password secure and don't share it with others.</p>
      </div>
    </div>
  `;
}


// ---------- Personal Info Edit Helpers ----------
function togglePersonalEdit() { personalEditMode = !personalEditMode; renderMemberDetail(); }
function openMyDetail() { detailMid = null; personalEditMode = false; showPage("member-detail"); }
function viewMember(mid) {            // Super Admin: open any member's full details (editable)
  if (!isAdmin() || !member(mid)) return;
  detailMid = mid === session.mid ? null : mid; personalEditMode = false;
  showPage("member-detail"); window.scrollTo({ top: 0, behavior: "smooth" });
}
function savePersonalInfo() {
  const mid = viewMid(), m = member(mid);
  if (!m || !(isAdmin() || mid === session.mid)) return toast("No permission to edit this member");
  const v = id => $(id) ? $(id).value.trim() : null;
  const rawMobile = v("pi-mobile"), mobile = rawMobile ? normMobile(rawMobile) : "";
  if (mobile && !/^01\d{9}$/.test(mobile)) return toast("Enter a valid mobile number (01XXXXXXXXX)");   // nothing is saved if any field is invalid
  const slRaw = v("pi-sl"), sl = slRaw === null ? null : Number(slRaw);
  if (sl !== null) {
    if (!/^\d+$/.test(slRaw) || sl < 1) return toast("Serial Number must be a whole number (1 or more)");
    const clash = MEMBERS.find(x => x.mid !== mid && Number(x.sl) === sl);
    if (clash) return toast(`Serial Number ${sl} is already used by ${clash.name} (${clash.mid})`);
  }
  const bank = v("pi-bank");
  const changes = [["mobile", rawMobile === null ? null : mobile], ["nominee", v("pi-nominee")], ["nomineeRelation", v("pi-relation")], ["nomineeNID", v("pi-nid")], ["presentAddress", v("pi-present")], ["permanentAddress", v("pi-permanent")],
    ["accountNo", v("pi-account")], ["sl", sl], ["bank", bank !== null && bank !== (m.bank || S.bank) ? bank : null]];   // Name, MID, Role are never part of this form
  changes.forEach(([f, val]) => { if (val !== null) updMember(mid, f, val); });
  personalEditMode = false;
  renderMemberDetail();
  if (!$("member-directory-container").classList.contains("hidden")) renderMemberDirectory();
  toast("Personal information updated");
}

function normMobile(v) { let s = String(v).replace(/[\s-]/g, ""); if (s.startsWith("+88")) s = s.slice(3); else if (s.startsWith("88") && s.length === 13) s = s.slice(2); return s; }

// ---------- Members' Directory ----------
function renderMemberDirectory() {
  const q = ($("member-search").value || "").toLowerCase().trim();
  $("dir-action-th").classList.toggle("hidden", !isAdmin());
  const list = MEMBERS.filter(m => !q || m.mid.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || (m.accountNo || "").toLowerCase().includes(q));
  $("member-directory-body").innerHTML = list.map(m => `
    <tr class="border-b hover:bg-slate-50">
      <td class="p-3 text-slate-600">${m.sl}</td>
      <td class="p-3 font-mono text-slate-800">${m.mid}</td>
      <td class="p-3 font-semibold">${m.name}</td>
      <td class="p-3 text-slate-600">${m.nominee || "—"}</td>
      <td class="p-3 text-slate-600">${m.nomineeRelation || "—"}</td>
      <td class="p-3 font-mono text-slate-600">${m.nomineeNID || "—"}</td>
      <td class="p-3 text-slate-600">${m.presentAddress || "—"}</td>
      <td class="p-3 text-slate-600">${m.permanentAddress || "—"}</td>
      <td class="p-3 font-mono text-slate-600">${m.mobile || "—"}</td>
      <td class="p-3 font-mono text-slate-600">${m.accountNo || "—"}</td>
      <td class="p-3 text-slate-600">${m.role}</td>
      <td class="p-3"><span class="chip ${m.status === "Active" ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}">${m.status}</span></td>
      ${isAdmin() ? `<td class="p-3 whitespace-nowrap"><button type="button" onclick="viewMember('${m.mid}')" class="text-sky-700 font-semibold hover:underline">View / Edit</button></td>` : ""}
    </tr>`).join("");
  if (q && list.length === 0) $("member-directory-body").innerHTML = '<tr><td colspan="13" class="p-4 text-center text-slate-500">No members found</td></tr>';
  $("member-count").textContent = list.length + " members";
}

function directoryRows() {
  return MEMBERS.map(m => [m.sl, m.mid, m.name, m.nominee || "—", m.nomineeRelation || "—", m.nomineeNID || "—", m.presentAddress || "—", m.permanentAddress || "—", m.mobile || "—", m.accountNo || "—", m.role, m.status]);
}
const DIR_HEAD = ["SL", "MID", "Name", "Nominee", "Relationship", "Nominee NID", "Present Address", "Permanent Address", "Mobile", "Account No", "Role", "Status"];
function downloadMembersDirectoryPDF() {
  if (!isApprover()) return toast("Only Admin / Super Admin can download");
  const { jsPDF } = window.jspdf, doc = new jsPDF({ orientation: "landscape" });
  const y = pdfHead(doc, "PGCS-21 — Members' Directory (" + new Date().toLocaleDateString("en-GB") + ")");
  safeTable(doc, { ...tblStyle, startY: y, styles: { ...tblStyle.styles, fontSize: 7, cellPadding: 1.5 }, head: [DIR_HEAD], body: directoryRows(),
    columnStyles: { 2: { halign: "left" }, 6: { halign: "left", cellWidth: 38 }, 7: { halign: "left", cellWidth: 38 } } });
  doc.save("PGCS-21_Members_Directory.pdf");
  toast("Members' Directory PDF downloaded");
}
function exportMemberListExcel() {
  if (!isApprover()) return toast("Only Admin / Super Admin can download");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([DIR_HEAD, ...directoryRows()]), "Members Directory");
  XLSX.writeFile(wb, "PGCS-21_Members_Directory.xlsx");
  toast("Members' Directory Excel downloaded");
}

// ---------- Entry ----------
function renderEntryOptions() {
  if ($("entry-date")) $("entry-date").max = todayISO();   // a future Payment Date is never counted in Due/Receivable
  const open = S.formOpen || isAdmin();
  $("form-closed").classList.toggle("hidden", open); $("paymentForm").classList.toggle("hidden", !open);
  $("entry-method").innerHTML = S.methods.map(x => `<option>${x}</option>`).join("");
  renderInstallmentCheckboxes();
  renderAccountOptions();
  const em = member($("entry-member")?.value); $("entry-bank").value = (em && em.bank) || S.bank; syncAmount();   // member's own Bank, else the common one
}
function renderInstallmentCheckboxes() {
  const container = $("installment-checkboxes");
  if (!container) return;

  const mid = isAdmin() ? $("entry-member").value : session.mid;
  // Only show installments checked (unclosed) in the Entry Form
  const availableInsts = insts().filter(i => !S.closed.includes(fy() + "|" + i.key));

  container.innerHTML = availableInsts.map(i => {
    const paid = paidOf(mid, i.key);
    const isPaid = paid >= i.amount;
    const hasDraft = paidOf(mid, i.key, "Draft") > 0, hasFuture = futureDatedOf(mid, i.key) > 0;

    return `<label class="flex items-center gap-2 text-sm ${isPaid ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-white'} p-2 rounded">
      <input type="checkbox"
        class="installment-checkbox"
        value="${i.key}"
        data-amount="${i.amount}"
        ${isPaid ? 'checked disabled' : ''}
        onchange="syncAmount()">
      <span>${i.key} (Tk ${i.amount})${isPaid ? ' ✓' : hasFuture ? ' ⚠ Payment date is in the future — not counted yet' : hasDraft ? ' ⏳' : ''}</span>
    </label>`;
  }).join("");
}
function accountNumbers() {
  return [...new Set([...DEFAULT_ACCOUNTS, ...S.accounts, ...MEMBERS.map(m => m.accountNo).filter(Boolean)])];
}
function renderAccountOptions(selected = $("entry-account").value) {
  const select = $("entry-account");
  select.replaceChildren();
  accountNumbers().forEach(account => {
    const option = document.createElement("option");
    option.value = account;
    option.textContent = account;
    select.append(option);
  });
  const addOption = document.createElement("option");
  addOption.value = "__add_account__";
  addOption.textContent = "+ Add account";
  select.append(addOption);
  select.value = accountNumbers().includes(selected) ? selected : "";
  lastSelectedAccount = select.value;
}
function fillAccount() {
  const m = member($("entry-member").value);
  if (m) {
    if (m.accountNo && !accountNumbers().includes(m.accountNo)) renderAccountOptions(m.accountNo);
    $("entry-account").value = m.accountNo || "";
    $("entry-bank").value = m.bank || S.bank;
    entrySnap = { mid: m.mid, account: m.accountNo || "", bank: m.bank || "" };
  }
  // Re-render installment checkboxes when the member changes
  renderInstallmentCheckboxes();
  syncAmount();
}
// When the selected member's Account No / Bank is changed (Members' Detail, Settings, or another device), the open
// Payment Entry form follows it. A value the user picked by hand is kept unless the member's stored value changed.
function syncEntryMemberData() {
  const sel = $("entry-member"), m = sel && member(sel.value);
  if (!m) return;
  if (!entrySnap || entrySnap.mid !== m.mid) return fillAccount();
  const acc = m.accountNo || "", bk = m.bank || "";
  if (acc !== entrySnap.account) { renderAccountOptions(acc); $("entry-account").value = acc; lastSelectedAccount = $("entry-account").value; }
  else renderAccountOptions($("entry-account").value);                     // keeps the list of account numbers current
  if (bk !== entrySnap.bank) $("entry-bank").value = bk || S.bank;
  entrySnap = { mid: m.mid, account: acc, bank: bk };
}
function handleAccountChange() {
  const select = $("entry-account");
  if (select.value !== "__add_account__") {
    lastSelectedAccount = select.value;
    return;
  }
  const account = prompt("Enter new Account No:");
  if (account === null) return renderAccountOptions(lastSelectedAccount);
  const value = account.trim();
  if (!/^\d+$/.test(value)) {
    renderAccountOptions(lastSelectedAccount);
    return toast("Enter a valid Account No (numbers only)");
  }
  if (accountNumbers().includes(value)) {
    renderAccountOptions(value);
    return toast("This Account No already exists");
  }
  S.accounts.push(value);
  saveS();
  renderAccountOptions(value);
}
function syncAmount() {
  const checkboxes = document.querySelectorAll(".installment-checkbox:checked:not([disabled])");
  let totalAmount = 0;
  checkboxes.forEach(cb => {
    totalAmount += Number(cb.dataset.amount || 0);
  });
  $("entry-amount").value = totalAmount || "";
}
function getSelectedInstallments() {
  const checkboxes = document.querySelectorAll(".installment-checkbox:checked:not([disabled])");
  return Array.from(checkboxes).map(cb => cb.value);
}
$("paymentForm").addEventListener("submit", e => {
  e.preventDefault();
  if (!canAccessPage("entry") || (!isAdmin() && $("entry-member").value !== session.mid)) return toast("You do not have permission to make an Entry");

  const selectedInstallments = getSelectedInstallments();
  if (selectedInstallments.length === 0) return toast("Select at least one installment");

  const mid = isAdmin() ? $("entry-member").value : session.mid;
  const method = $("entry-method").value;
  const date = $("entry-date").value;
  if (date > todayISO()) return toast("Payment Date cannot be in the future — please check the date (day/month/year)");
  const totalAmount = Number($("entry-amount").value);
  const account = $("entry-account").value;
  const bank = $("entry-bank").value;
  const comment = $("entry-comment").value;
  const submittedBy = isAdmin() ? "admin" : session.mid;

  // Create a separate payment entry for each selected installment
  const timestamp = Date.now();
  selectedInstallments.forEach((instKey, index) => {
    const inst = insts().find(i => i.key === instKey);
    if (!inst) return;

    payments.push({
      id: timestamp + index,
      fy: fy(),
      mid,
      inst: instKey,
      instId: inst.id,
      method,
      date,
      amount: inst.amount,
      account,
      bank,
      comment: comment + (selectedInstallments.length > 1 ? ` (${selectedInstallments.join(", ")} together)` : ""),
      status: "Draft",
      submittedBy
    });
  });

  save();
  e.target.reset();
  renderEntryOptions();
  fillAccount();
  refreshAll();
  toast(`${selectedInstallments.length} installment(s) submitted as Draft — it will be Final once Admin approves`);
});

// ---------- Approvals ----------
// Pending Approvals = responsive cards. Approve (comment optional) / Reject and Delete (comment required).
// Every action goes through a Warning confirmation (action + comment + impact) before anything is changed.
const APV = {
  Approved: { label: "Approve", title: "Approve Payment", btn: "bg-emerald-600", required: false, warn: "The payment becomes <b>Approved</b>: it is added to the member's Paid amount, the Receivable, the Dashboard and the Financial Statement. An Approved payment can no longer be edited (it can only be Voided by Super Admin)." },
  Rejected: { label: "Reject", title: "Reject Payment", btn: "bg-amber-600", required: true, warn: "The payment status changes from Draft to <b>Rejected</b>. It will not count towards the member's Paid amount and leaves this list." },
  Deleted:  { label: "Delete", title: "Delete Payment", btn: "bg-rose-600", required: true, warn: "The payment is <b>deleted</b> and removed from this list. For audit safety the record is kept as <b>Voided</b> (with your comment, your MID and the date) and cannot be restored or edited. It never counts towards any total." }
};
let apvState = null;
const apvSubmitter = p => { const mid = p.submittedBy || p.mid; return (member(mid)?.name || mid || "—") + (member(mid) ? ` (${mid})` : ""); };
const apvSubmitted = p => { const t = Number(p.id); return t > 1e12 && t < 4e12 ? new Date(t).toLocaleString("en-GB", { hour12: false }) : ""; };
const apvLabel = p => (typeof payInstLabel === "function" ? payInstLabel(p) : p.inst) || "";
function renderApprovals() {
  if (!isApprover()) return;
  const adminIT = isAdmin(), E = typeof esc === "function" ? esc : String;
  $("approvals-title").textContent = adminIT ? "Pending Approvals" : "Draft Approval";
  const rows = payments.filter(p => p.status === "Draft");
  const del = p => adminIT
    ? `<button type="button" onclick="approvalAction(${p.id},'Deleted')" class="apv-btn bg-rose-600 text-white">Delete</button>`
    : `<button type="button" disabled title="Only Super Admin can delete" class="apv-btn bg-slate-200 text-slate-400 cursor-not-allowed">Delete</button>`;
  $("approvals-cards").innerHTML = rows.map(p => `<article class="apv-card" data-pay-id="${p.id}">
      <div class="flex justify-between items-start gap-2 mb-2"><div><p class="text-xs text-slate-500">Payment ID</p><h3 class="font-bold text-base">#${E(p.id)} · ${E(apvLabel(p))}</h3></div>${statusChip(p.status)}</div>
      <dl class="apv-dl">
        <div><dt>Submitted by</dt><dd>${E(apvSubmitter(p))}</dd></div>
        <div><dt>Member</dt><dd>${E(member(p.mid)?.name || p.mid)}</dd></div>
        <div><dt>Date / Time</dt><dd>${E(p.date || "")}${apvSubmitted(p) ? `<br><span class="text-xs text-slate-500">${E(apvSubmitted(p))}</span>` : ""}</dd></div>
        <div><dt>Amount</dt><dd class="font-bold">${fmt(p.amount)}</dd></div>
        <div><dt>Financial Year</dt><dd>${E(p.fy)}</dd></div>
        <div><dt>Method</dt><dd>${E(p.method || "—")}</dd></div>
        ${p.comment ? `<div class="col-span-2"><dt>Comment</dt><dd>${E(p.comment)}</dd></div>` : ""}
      </dl>
      <div class="flex flex-wrap gap-2 mt-3"><button type="button" onclick="approvalAction(${p.id},'Approved')" class="apv-btn bg-emerald-600 text-white">Approve</button><button type="button" onclick="approvalAction(${p.id},'Rejected')" class="apv-btn bg-amber-600 text-white">Reject</button>${del(p)}</div>
    </article>`).join("") || `<p class="apv-empty">Nothing here</p>`;
  $("nav-approvals-label").textContent = `Approvals (${rows.length})`;
}
// Opens the comment dialog. (setStatus keeps its name: Payment Management buttons in admin-ext.js call it too.)
function approvalAction(id, action) {
  const cfg = APV[action]; if (!cfg || !isApprover()) return;
  if (action === "Deleted" && !isAdmin()) return toast("Only Super Admin can delete a payment");
  const p = payments.find(x => String(x.id) === String(id) && x.status === "Draft");
  if (!p) return toast("Only Draft payments can be approved, rejected or deleted");
  apvState = { id: p.id, action };
  const E = typeof esc === "function" ? esc : String;
  $("apv-title").textContent = cfg.title;
  $("apv-details").innerHTML = [["Payment ID", p.id], ["Member", `${member(p.mid)?.name || ""} (${p.mid})`], ["Installment", apvLabel(p)], ["Date", p.date], ["Amount", fmt(p.amount)], ["Submitted by", apvSubmitter(p)], ["Status", p.status]]
    .map(([k, v]) => `<div class="flex justify-between gap-3 border-b py-1"><span class="text-slate-500">${k}</span><span class="font-semibold text-right">${E(v)}</span></div>`).join("");
  $("apv-lbl").textContent = cfg.required ? "Comment * (required)" : "Comment (optional)";
  $("apv-comment").value = ""; $("apv-err").classList.add("hidden");
  $("apv-step-comment").classList.remove("hidden"); $("apv-step-warn").classList.add("hidden");
  $("approval-modal").classList.remove("hidden"); $("apv-comment").focus();
}
function setStatus(id, s) { if (["Approved", "Rejected"].includes(s)) approvalAction(id, s); }
function closeApproval() { apvState = null; $("approval-modal").classList.add("hidden"); }
function approvalNext() {
  if (!apvState) return;
  const cfg = APV[apvState.action], c = $("apv-comment").value.trim();
  if (cfg.required && !c) { $("apv-err").textContent = `A comment is required to ${cfg.label.toLowerCase()} this payment.`; $("apv-err").classList.remove("hidden"); $("apv-comment").focus(); return; }
  const E = typeof esc === "function" ? esc : String, danger = apvState.action !== "Approved";
  $("apv-warn").className = "rounded-lg border p-3 text-sm " + (danger ? "bg-rose-50 border-rose-300 text-rose-900" : "bg-amber-50 border-amber-300 text-amber-900");
  $("apv-warn").innerHTML = `<p class="font-bold mb-1">⚠️ Warning — please confirm</p><p><b>Action:</b> ${cfg.label} (Payment #${E(apvState.id)})</p><p><b>Comment:</b> ${c ? E(c) : "<i>(none)</i>"}</p><p class="mt-2">${cfg.warn}</p>`;
  $("apv-confirm").className = `${cfg.btn} text-white px-4 py-2 rounded-lg text-sm font-semibold`; $("apv-confirm").textContent = `Confirm ${cfg.label}`;
  $("apv-step-comment").classList.add("hidden"); $("apv-step-warn").classList.remove("hidden");
}
function approvalBack() { $("apv-step-warn").classList.add("hidden"); $("apv-step-comment").classList.remove("hidden"); $("apv-comment").focus(); }
function confirmApproval() {
  if (!apvState) return;
  const { id, action } = apvState, cfg = APV[action], c = $("apv-comment").value.trim();
  const p = payments.find(x => x.id === id && x.status === "Draft");
  if (!isApprover() || !p || (cfg.required && !c) || (action === "Deleted" && !isAdmin())) { closeApproval(); return toast("Action could not be completed"); }
  const now = new Date().toISOString();
  if (action === "Approved") { p.status = "Approved"; p.approvedBy = session.mid; p.approvedAt = now; if (c) p.approveComment = c; }
  else if (action === "Rejected") { p.status = "Rejected"; p.rejectedBy = session.mid; p.rejectedAt = now; p.rejectReason = c; }
  else {
    p.previousStatus = "Draft"; p.status = "Voided"; p.voidedAt = now; p.voidedBy = session.mid; p.voidReason = c;
    paymentAudit.push({ id: `pa-${p.id}-${Date.now()}`, paymentId: p.id, deletedBy: session.mid, deletionDate: now, reason: c, previousStatus: "Draft", mid: p.mid, installment: apvLabel(p), amount: p.amount });
    savePaymentAudit();
  }
  save(); closeApproval(); refreshAll();
  toast(action === "Approved" ? "Approved" : action === "Rejected" ? "Rejected" : `Payment #${p.id} deleted (kept as Voided)`);
}
function voidPayment(id) {
  if (!isAdmin()) return toast("Only Super Admin can void an Approved Payment");
  const p = payments.find(x => String(x.id) === String(id));
  if (!p || ["Voided", "Deleted"].includes(p.status)) return toast("Payment not found or already voided");
  if (p.status !== "Approved") return toast("Only Approved payments can be voided (for Draft, Cancel/Reject instead)");
  const detail = `Payment ID: ${p.id}\nMID: ${p.mid}\nInstallment: ${p.inst}\nAmount: ${fmt(p.amount)}\nStatus: ${p.status}`;
  if (!confirm(detail + "\n\nThis payment will be Voided. Continue?")) return;
  const reason = prompt("Enter the deletion reason:");
  if (!reason || !reason.trim()) return toast("Deletion reason is required");
  const previousStatus = p.status;
  p.previousStatus = previousStatus; p.status = "Voided"; p.voidedAt = new Date().toISOString(); p.voidedBy = session.mid; p.voidReason = reason.trim();
  paymentAudit.push({ id: `pa-${p.id}-${Date.now()}`, paymentId: p.id, deletedBy: session.mid, deletionDate: p.voidedAt, reason: p.voidReason, previousStatus, mid: p.mid, installment: p.inst, amount: p.amount });
  savePaymentAudit(); save(); refreshAll(); toast("Payment Voided — financial effect reversed");
}
const delPayment = (...args) => voidPayment(...args);   // late-bound: admin-ext.js provides the dialog version

// ---------- Reports ----------
function summaryRows() {
  const unified = new Map(receivableRows().map(r => [r.m.mid, r]));
  return MEMBERS.map(m => {
    const r = unified.get(m.mid) || { due: 0, paid: 0, per: [], comment: "" };
    const paid = allInstallments().filter(i => i.fy === fy()).reduce((s, i) => s + paidOf(m.mid, i.id || i.key), 0);
    return { m, paid, due: r.due, comment: r.comment, per: r.per };
  });
}
function dueMatrix() {
  return summaryRows().map(r => ({ ...r, per: insts().map(i => (r.per || []).filter(x => x.key === i.key).reduce((s, x) => s + x.outstanding, 0)) }));
}
function exportFullExcel() {
  const wb = XLSX.utils.book_new(), rows = summaryRows();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.map(r => ({ "SL NO.": r.m.sl, MID: r.m.mid, Name: r.m.name, "Paid (Taka)": r.paid, "Due (Taka)": r.due, Status: r.m.status }))), `${fy()} Total`);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dueMatrix().map(x => ({ MID: x.m.mid, Name: x.m.name, Paid: x.paid, ...Object.fromEntries(insts().map((i, k) => [i.key + " Due", x.per[k]])), "Total Due": x.due }))), "Month-wise Due");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(payments.filter(p => p.fy === fy()).map(p => ({ MID: p.mid, Name: member(p.mid).name, Installment: p.inst, Method: p.method, Date: p.date, Amount: p.amount, Bank: p.bank, Comment: p.comment, Status: p.status }))), "Payments");
  XLSX.writeFile(wb, `PGCS_${fy()}.xlsx`);
}
const instLabel = i => { if (!/^\d/.test(i.due) || i.key === "BPPF" || i.key === "Membership Fee") return i.key; const d = new Date(i.due + "T00:00:00"); return d.toLocaleString("en", { month: "long" }) + "/" + String(d.getFullYear()).slice(2); };
function pdfHead(doc, title) {
  const W = doc.internal.pageSize.getWidth(), lw = 130, lh = lw * LH.h / LH.w;
  doc.addImage(LH.data, "PNG", (W - lw) / 2, 8, lw, lh);
  let y = 8 + lh + 14; doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.text(title, W / 2, y, { align: "center" });
  doc.setFontSize(9);
  ["Bank Name: BASIC Bank PLC", "Account No: 2914-010019169", "Account Name: MD. NAZIM UDDIN and SOIKOT RAIHAN, MD. SAKIB SHAHRIYER", "Account Type: Joint Account (SBA)"].forEach((t, k) => doc.text(t, 14, y + 10 + k * 6));
  return y + 38;
}
const tblStyle = { theme: "grid", styles: { fontSize: 8.5, halign: "center", valign: "middle", lineColor: [0, 0, 0], lineWidth: 0.2, textColor: 0 },
  headStyles: { fillColor: [22, 96, 130], textColor: 255 }, bodyStyles: { fillColor: [255, 255, 255] }, alternateRowStyles: { fillColor: [190, 230, 247] } };
// If the table flows to a 2nd page, at least MIN_ROWS rows move together to the new page (no lone 1-2 rows or a lone signature block)
const MIN_ROWS = 4;
function safeTable(doc, opts) {
  const body = opts.body || [], W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const portrait = H > W;
  const dry = new jsPDF({ orientation: portrait ? "portrait" : "landscape" }), pageOf = [];
  dry.autoTable({ ...opts, didDrawCell: d => { if (d.section === "body") pageOf[d.row.index] = dry.internal.getCurrentPageInfo().pageNumber; } });
  const pages = dry.internal.getNumberOfPages(), last = pageOf.filter(p => p === pages).length;
  const signNoFit = portrait && dry.lastAutoTable.finalY + 62 > H - 7;   // if the signature block does not fit
  const needCut = body.length > MIN_ROWS && ((pages > 1 && last < MIN_ROWS) || signNoFit);
  if (!needCut) return doc.autoTable(opts);
  const cut = body.length - MIN_ROWS;
  doc.autoTable({ ...opts, body: body.slice(0, cut) });
  doc.addPage();
  doc.autoTable({ ...opts, body: body.slice(cut), startY: 15 });
}
function signBlock(doc) {
  let y = doc.lastAutoTable.finalY + 22; if (y + 38 > doc.internal.pageSize.getHeight() - 7) { doc.addPage(); y = 30; }
  const W = doc.internal.pageSize.getWidth(); doc.setFontSize(9);
  doc.setFont("helvetica", "bold"); doc.text("Prepared and Checked By", 30, y); doc.text("Checked and Approved By", W - 75, y);
  doc.setFont("helvetica", "normal");
  [["Soikot Raihan", "Member and Account Holder", "MID: PGCS-2105", 45], ["Imran Hassan", "President", "MID: PGCS-2101", W - 60]].forEach(([n, r, m, x]) => {
    doc.text(n, x, y + 24, { align: "center" }); doc.text(r, x, y + 30, { align: "center" }); doc.text(m, x, y + 36, { align: "center" }); });
}
function dueText(m) {
  const d = insts().map(i => ({ l: instLabel(i), v: cell(m, i).due })).filter(x => x.v > 0);
  if (!d.length) return "";
  const names = d.length > 1 ? d.slice(0, -1).map(x => x.l).join(", ") + " & " + d[d.length - 1].l : d[0].l;
  return `${names} Payment Due (${d.reduce((s, x) => s + x.v, 0)}/-)`;
}
function exportSummaryPDF() {
  const doc = new jsPDF(), y = pdfHead(doc, `The Amount of Payments in the ${fy()} Financial Year`);
  const rows = dueMatrix().filter(x => x.m.status === "Active" || x.paid > 0);
  safeTable(doc, { ...tblStyle, startY: y, head: [["SL NO.", "MID", "Name", "Amount (Taka)", "Comment"]],
    body: [...rows.map(x => [String(x.m.sl).padStart(2, "0"), x.m.mid, x.m.name, x.paid + "/-", dueText(x.m) + (x.m.status === "Withdrawn" ? " Withdraw Membership" : "")]),
      [{ content: "Total", colSpan: 3, styles: { halign: "right", fontStyle: "bold" } }, { content: rows.reduce((s, x) => s + x.paid, 0) + "/-", styles: { fontStyle: "bold" } }, ""]],
    columnStyles: { 2: { halign: "left" }, 4: { cellWidth: 60 } } });
  signBlock(doc); doc.save(`PGCS_${fy()}_Summary.pdf`);
}
function exportIndividualPDF(mid) {
  const m = member(mid), doc = new jsPDF(), y = pdfHead(doc, `Individual Payment Statement (${fy()})`);
  doc.setFontSize(9); doc.text(`Name: ${m.name}   |   MID: ${m.mid}   |   A/C: ${m.accountNo}   |   Status: ${m.status}`, 14, y - 6);
  let paid = 0, due = 0;
  const body = insts().map(i => { const c = cell(m, i), ps = payments.filter(p => p.fy === fy() && p.mid === mid && p.inst === i.key); paid += c.paid; due += c.due;
    return [instLabel(i), i.due, i.amount, c.paid, c.due, (c.paid >= i.amount ? "Paid" : c.due ? "Due" : "Upcoming") + (c.draft ? ` (Draft ${c.draft})` : ""), ps.map(p => `${p.date} ${p.method}${p.status !== "Approved" ? " [" + p.status + "]" : ""}`).join("; ") || "-"]; });
  safeTable(doc, { ...tblStyle, startY: y, styles: { ...tblStyle.styles, fontSize: 7.5 }, head: [["Installment", "Due Date", "Amount", "Paid", "Due", "Status", "Payment Details"]],
    body: [...body, [{ content: "Total", colSpan: 3, styles: { halign: "right", fontStyle: "bold" } }, paid, due, "", ""]] });
  signBlock(doc); doc.save(`PGCS_${fy()}_${mid}_Statement.pdf`);
}
function exportMonthlyPDF() {
  const k = $("report-month-select").value, i = insts().find(x => x.key === k), doc = new jsPDF(), y = pdfHead(doc, `${instLabel(i)} Installment Report`);
  safeTable(doc, { ...tblStyle, startY: y, head: [["SL NO.", "MID", "Name", "Method", "Date", "Paid", "Due"]],
    body: MEMBERS.filter(m => m.status === "Active" || cell(m, i).paid).map(m => { const ps = payments.filter(p => p.fy === fy() && p.mid === m.mid && p.inst === k && p.status === "Approved"), c = cell(m, i);
      return [String(m.sl).padStart(2, "0"), m.mid, m.name, ps.map(p => p.method).join(", ") || "-", ps.map(p => p.date).join(", ") || "-", c.paid + "/-", c.due ? c.due + "/-" : "-"]; }),
    columnStyles: { 2: { halign: "left" } } });
  signBlock(doc); doc.save(`PGCS_${k}_Report.pdf`);
}
function exportDashboardTablePDF() {
  const doc = new jsPDF(), y = pdfHead(doc, `Member Payment Status - ${fy()} Financial Year`);

  // Filter members (by search and status filter)
  const q = $("search-member").value.toLowerCase();
  const filterStatus = $("filter-status").value;
  const visibleInsts = insts().filter(i => !S.closed.includes(fy() + "|" + i.key));

  const filteredMembers = MEMBERS.filter(m => {
    if ((filterStatus === "CANCELLED") ? m.status === "Active" : m.status !== "Active") return false;
    if (q && !(m.name.toLowerCase().includes(q) || m.mid.toLowerCase().includes(q))) return false;

    let total = 0, due = 0, draft = 0;
    visibleInsts.forEach(i => {
      const c = cell(m, i);
      total += c.paid;
      due += c.due;
      draft += c.draft;
    });

    if (filterStatus === "DUE" && !due) return false;
    if (filterStatus === "DRAFT" && !draft) return false;
    if (filterStatus === "FULL" && (due || !total)) return false;

    return true;
  });

  // Table header
  const headers = ["MID", "Name", "Total Paid", "Total Due", "Comments"];

  // Table body
  const body = filteredMembers.map(m => {
    let totalPaid = 0, totalDue = 0;
    const dueDetails = [];

    visibleInsts.forEach(i => {
      const c = cell(m, i);
      totalPaid += c.paid;
      totalDue += c.due;

      // Add to comment if Due
      if (c.due > 0) {
        dueDetails.push(`${instLabel(i)}: ${c.due}/-`);
      }
    });

    // Build comment text
    let comment = "";
    if (dueDetails.length > 0) {
      comment = dueDetails.join(", ") + " Payment Due";
    } else if (totalPaid > 0) {
      comment = "All Payments Completed";
    } else {
      comment = "No Payments Yet";
    }

    if (m.status === "Withdrawn") {
      comment += " | Withdraw Membership";
    }

    return [
      m.mid,
      m.name,
      totalPaid + "/-",
      totalDue + "/-",
      comment
    ];
  });

  // Add totals row
  const totalPaid = filteredMembers.reduce((sum, m) => {
    return sum + visibleInsts.reduce((s, i) => s + cell(m, i).paid, 0);
  }, 0);
  const totalDue = filteredMembers.reduce((sum, m) => {
    return sum + visibleInsts.reduce((s, i) => s + cell(m, i).due, 0);
  }, 0);

  body.push([
    { content: "Total", colSpan: 2, styles: { halign: "right", fontStyle: "bold" } },
    { content: totalPaid + "/-", styles: { fontStyle: "bold" } },
    { content: totalDue + "/-", styles: { fontStyle: "bold" } },
    ""
  ]);

  safeTable(doc, {
    ...tblStyle,
    startY: y,
    head: [headers],
    body: body,
    styles: { ...tblStyle.styles, fontSize: 8 },
    columnStyles: {
      0: { cellWidth: 28, halign: "center" },
      1: { cellWidth: 40, halign: "left" },
      2: { cellWidth: 25, halign: "center" },
      3: { cellWidth: 25, halign: "center" },
      4: { cellWidth: 65, halign: "left" }
    }
  });

  signBlock(doc);
  doc.save(`PGCS_${fy()}_Dashboard_Table.pdf`);
  toast("Dashboard Table PDF Downloaded");
}

// ---------- Unified Reports (Reports page) ----------
// Collects every member/payment report across the website into a single selector
// on the Reports page, with a page-local Financial Year filter, report-specific
// dynamic filters, a live HTML preview and PDF download (same branding helpers).
const REPORTS = [
  { id: "members-due", label: "Members & Due", desc: "All members with paid and due status per installment (same engine as Dashboard)." },
  { id: "annual-summary", label: "Annual Summary", desc: "Total amount paid by each member in the selected financial year." },
  { id: "by-installment", label: "Report by Installment", desc: "Payment status of a single installment across all members." },
  { id: "individual", label: "Individual Report", desc: "Payment statement of a specific single member (member selector shown when chosen)." }
];

function reportFy() { return $("report-fy-select") ? $("report-fy-select").value : "All"; }

function renderReportFyOptions() {
  const sel = $("report-fy-select");
  if (!sel) return;
  const keep = sel.value;
  const years = Object.keys(YEARS).slice().sort();
  sel.innerHTML = `<option value="All">All (all years)</option>` + years.map(y => `<option value="${escH(y)}">${escH(y)}</option>`).join("");
  if (years.includes(keep)) sel.value = keep; else sel.value = "All";
}

function reportInstallments() {
  const y = reportFy();
  if (y === "All") return allInstallments();
  return (YEARS[y] || []).map(i => ({ ...i, fy: y }));
}

function instPaidOf(mid, i) {
  return payments.filter(p => paymentCounts(p) && (!p.date || p.date <= todayISO()) && p.mid === mid && paymentMatchesInstallment(p, i))
    .reduce((s, p) => s + Number(p.amount || 0), 0);
}
// ---------- Report data builders ----------

function reportMembersDueData() {
  const insts = reportInstallments();
  const f = $("report-status") ? $("report-status").value : "ALL";
  const q = ( $("report-search")?.value || "" ).toLowerCase().trim();
  const allRecv = new Map(receivableRows(todayISO()).map(r => [r.m.mid, r.due]));
  const curMonth = todayISO().slice(0, 7);
  const rows = MEMBERS.map(m => {
    if (q && !(m.name.toLowerCase().includes(q) || m.mid.toLowerCase().includes(q))) return null;
    let totalPaid = 0, totalDue = 0, draft = 0, cur = 0;
    const cells = insts.map(i => {
      const paid = instPaidOf(m.mid, i);
      const due = receivableDue(m, i, todayISO());
      const d = instDraftOf(m.mid, i);
      totalPaid += paid; totalDue += due; draft += d;
      if (m.status === "Active" && i.due && i.due.slice(0, 7) === curMonth) cur += due;
      return { i, paid, due, draft: d };
    });
    const recv = allRecv.get(m.mid) || 0;
    let keep = true;
    if (f === "DUE" && !totalDue) keep = false;
    if (f === "DRAFT" && !draft) keep = false;
    if (f === "FULL" && (totalDue || !totalPaid)) keep = false;
    if (f === "CANCELLED" ? m.status === "Active" : m.status !== "Active") keep = false;
    if (!keep) return null;
    return { m, totalPaid, totalDue, draft, cur, recv, cells };
  }).filter(Boolean);
  return { insts, rows };
}

// Annual Summary due wording (Preview + PDF share it):
//   one month  -> "November/26 Payment Due (2000/-)"
//   >1 months  -> "October/26 Payment Due (2000/-), November/26 Payment Due (2000/-) — Total Due: 4000/-"
//   no due     -> "" (callers show their existing no-due marker)
function annualDueText(per) {
  if (!per || !per.length) return "";
  const parts = per.map(x => `${instLabel(x)} Payment Due (${x.outstanding}/-)`);
  const total = per.reduce((s, x) => s + Number(x.outstanding || 0), 0);
  return parts.join(", ") + (per.length > 1 ? ` — Total Due: ${total}/-` : "");
}

function reportAnnualSummaryData() {
  const insts = reportInstallments();
  const f = $("report-status") ? $("report-status").value : "ALL";
  const q = ( $("report-search")?.value || "" ).toLowerCase().trim();
  const recvRows = receivableRows(todayISO());
  const allRecv = new Map(recvRows.map(r => [r.m.mid, r.due]));
  const recvPer = new Map(recvRows.map(r => [r.m.mid, r.per]));
  const rows = MEMBERS.map(m => {
    if (q && !(m.name.toLowerCase().includes(q) || m.mid.toLowerCase().includes(q))) return null;
    let paid = 0;
    insts.forEach(i => { paid += instPaidOf(m.mid, i); });
    const due = allRecv.get(m.mid) || 0;
    if (f === "DUE" && !due) return null;
    if (f === "ONLYPAID" && !paid) return null;
    if (f === "CANCELLED" ? m.status === "Active" : m.status !== "Active") return null;
    return { m, paid, due, dueText: annualDueText(recvPer.get(m.mid) || []) };
  }).filter(Boolean);
  return { rows };
}

function reportByInstallmentData() {
  const raw = $("report-installment") ? $("report-installment").value : "";
  const insts = reportInstallments();
  const i = insts.find(x => `${x.fy}||${x.key}` === raw) || (insts[0] || null);
  if (!i) return { inst: null, rows: [] };
  const rows = MEMBERS.map(m => {
    const ps = payments.filter(p => p.fy === i.fy && p.mid === m.mid && (p.inst === i.key || p.instId === i.id) && p.status === "Approved");
    const cPaid = instPaidOf(m.mid, i);
    const cDue = receivableDue(m, i, todayISO());
    if (m.status !== "Active" && !cPaid) return null;
    return { m, ps, paid: cPaid, due: cDue };
  }).filter(Boolean);
  return { inst: i, i, rows };
}

function reportIndividualData() {
  const mid = $("report-member") ? $("report-member").value : "";
  const m = member(mid);
  if (!m) return { m: null, rows: [] };
  const insts = reportInstallments();
  const rows = insts.map(i => {
    const paid = instPaidOf(mid, i);
    const due = receivableDue(m, i, todayISO());
    const draft = instDraftOf(mid, i);
    const ps = payments.filter(p => p.fy === i.fy && p.mid === mid && (p.inst === i.key || p.instId === i.id)).sort((a, b) => a.date.localeCompare(b.date));
    return { i, paid, due, draft, ps };
  });
  const totalPaid = rows.reduce((s, r) => s + r.paid, 0);
  const totalDue = rows.reduce((s, r) => s + r.due, 0);
  return { m, rows, totalPaid, totalDue };
}

function renderReportFilters() {
  const wrap = $("report-filter-wrap");
  const hint = $("report-hint");
  const sel = $("report-select");
  if (!wrap || !sel) return;
  const report = REPORTS.find(r => r.id === sel.value);
  if (!report) { wrap.innerHTML = ""; hint.textContent = ""; return; }
  hint.textContent = report.desc;
  // keep the person's current filter choices across live-sync / Financial Year re-renders
  const keepF = {};
  ["report-status", "report-search", "report-installment", "report-member"].forEach(id => { const el = $(id); if (el) keepF[id] = el.value; });
  let html = "";
  if (report.id === "members-due") {
    html = `
      <label class="lbl block text-xs text-slate-500 mb-1">Member filter</label>
      <select id="report-status" class="w-full border rounded-lg px-3 py-2 text-sm bg-white" onchange="renderReportPreview()">
        <option value="ALL">All members</option>
        <option value="DUE">Only Due</option>
        <option value="DRAFT">Only Draft</option>
        <option value="FULL">Payment Full (No Due)</option>
        <option value="CANCELLED">Cancelled Members</option>
      </select>
      <input id="report-search" type="text" placeholder="Search by Name or MID..." class="w-full border rounded-lg px-3 py-2 text-sm bg-white" oninput="renderReportPreview()">
    `;
  } else if (report.id === "annual-summary") {
    html = `
      <label class="lbl block text-xs text-slate-500 mb-1">Member filter</label>
      <select id="report-status" class="w-full border rounded-lg px-3 py-2 text-sm bg-white" onchange="renderReportPreview()">
        <option value="ALL">All members</option>
        <option value="DUE">Only Due</option>
        <option value="ONLYPAID">Only with Payments</option>
        <option value="CANCELLED">Cancelled Members</option>
      </select>
      <input id="report-search" type="text" placeholder="Search by Name or MID..." class="w-full border rounded-lg px-3 py-2 text-sm bg-white" oninput="renderReportPreview()">
    `;
  } else if (report.id === "by-installment") {
    const opts = reportInstallments().map(i => `<option value="${escH(i.fy)}||${escH(i.key)}">${escH(instLabel(i))} (${escH(i.fy)})</option>`).join("");
    html = `
      <label class="lbl block text-xs text-slate-500 mb-1">Installment</label>
      <select id="report-installment" class="w-full border rounded-lg px-3 py-2 text-sm bg-white" onchange="renderReportPreview()">${opts}</select>
    `;
  } else if (report.id === "individual") {
    const opts = MEMBERS.map(m => `<option value="${escH(m.mid)}">${escH(m.name)} (${escH(m.mid)})</option>`).join("");
    html = `
      <label class="lbl block text-xs text-slate-500 mb-1">Member</label>
      <select id="report-member" class="w-full border rounded-lg px-3 py-2 text-sm bg-white" onchange="renderReportPreview()">${opts}</select>
    `;
  }
  wrap.innerHTML = html;
  Object.entries(keepF).forEach(([id, v]) => { const el = $(id); if (!el) return; if (el.tagName === "SELECT") { if ([...el.options].some(o => o.value === v)) el.value = v; } else el.value = v; });
}
function instDraftOf(mid, i) {
  return payments.filter(p => p.fy === i.fy && p.mid === mid && (p.inst === i.key || p.instId === i.id) && p.status === "Draft")
    .reduce((s, p) => s + Number(p.amount || 0), 0);
}

const escH = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function renderReportPreview() {
  const prev = $("report-preview");
  const sel = $("report-select");
  if (!prev || !sel) return;
  const report = REPORTS.find(r => r.id === sel.value);
  if (!report) { prev.innerHTML = "<p class='p-4 text-slate-500'>Select a report.</p>"; return; }
  const y = reportFy();
  let html = `<div class="p-4"><div class="flex flex-wrap gap-4 items-start"><div><h3 class="font-bold text-slate-800">${escH(report.label)}</h3><p class="text-xs text-slate-500">Financial Year: <span class="font-semibold">${escH(y === "All" ? "All (all years)" : y)}</span></p></div></div>`;
  if (report.id === "members-due") {
    const { insts, rows } = reportMembersDueData();
    if (!rows.length) { html += `<p class="p-4 text-slate-500">No members match the current filters.</p></div>`; prev.innerHTML = html; return; }
    const rowsHtml = rows.map(r => {
      const cells = r.cells.map(c => {
        let chip;
        if (c.paid >= c.i.amount) chip = `<span class="chip bg-emerald-100 text-emerald-700 text-xs">✓ ${fmt(c.paid)}</span>`;
        else if (c.due > 0) chip = `<span class="chip bg-rose-100 text-rose-700 text-xs">Due ${fmt(c.due)}</span>`;
        else if (r.m.status !== "Active" && !c.paid) chip = `<span class="text-slate-300 text-xs">—</span>`;
        else chip = c.paid ? `<span class="chip bg-sky-100 text-sky-700 text-xs">${fmt(c.paid)}/${fmt(c.i.amount)}</span>` : `<span class="text-slate-400 text-xs">${fmt(Math.max(0, Number(c.i.amount || 0) - c.paid))}</span>`;
        if (c.draft > 0) chip += ` <span class="chip bg-amber-100 text-amber-700 text-xs">Draft ${fmt(c.draft)}</span>`;
        return `<td class="p-2">${chip}</td>`;
      }).join("");
      return `<tr class="border-b hover:bg-slate-50"><td class="p-2 font-mono font-semibold">${escH(r.m.mid)}</td><td class="p-2 font-semibold">${escH(r.m.name)}${r.m.status === "Withdrawn" ? ' <span class="chip bg-slate-200 text-slate-600 text-xs">Withdrawn</span>' : ""}</td><td class="p-2 font-bold">${fmt(r.totalPaid)}</td><td class="p-2 ${r.cur ? "text-amber-600" : ""}">${fmt(r.cur)}</td><td class="p-2 font-bold ${r.totalDue ? "text-rose-600" : "text-emerald-600"}">${fmt(r.totalDue)}</td><td class="p-2 font-bold">${fmt(r.recv)}</td>${cells}<td class="p-2"></td></tr>`;
    }).join("");
    const thead = `<thead class="bg-slate-100 sticky top-0"><tr><th class="p-3 text-left text-xs font-semibold">MID</th><th class="p-3 text-left text-xs font-semibold">Name</th><th class="p-3 text-left text-xs font-semibold">Total Paid</th><th class="p-3 text-left text-xs font-semibold">Cur. Month Due</th><th class="p-3 text-left text-xs font-semibold">Total Due</th><th class="p-3 text-left text-xs font-semibold">Receivable (All Years)</th>${insts.map(i => `<th class="p-3 text-left text-xs font-semibold">${escH(instLabel(i))}</th>`).join("")}<th class="p-3 text-left text-xs font-semibold"></th></tr></thead>`;
    html += `<div class="overflow-x-auto mt-3"><table class="w-full text-left border border-slate-200">${thead}<tbody class="text-sm">${rowsHtml}</tbody></table></div>`;
    const totPaid = rows.reduce((s, r) => s + r.totalPaid, 0), totDue = rows.reduce((s, r) => s + r.totalDue, 0), totRecv = rows.reduce((s, r) => s + r.recv, 0);
    html += `<div class="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-lg"><p class="text-xs text-slate-600"><b>Totals:</b> Paid ${fmt(totPaid)} &nbsp;|&nbsp; Due ${fmt(totDue)} &nbsp;|&nbsp; Receivable ${fmt(totRecv)}</p></div>`;
  } else if (report.id === "annual-summary") {
    const { rows } = reportAnnualSummaryData();
    if (!rows.length) { html += `<p class="p-4 text-slate-500">No members match the current filters.</p></div>`; prev.innerHTML = html; return; }
    const rowsHtml = rows.map(r => `<tr class="border-b hover:bg-slate-50"><td class="p-2 font-mono font-semibold">${escH(r.m.mid)}</td><td class="p-2 font-semibold">${escH(r.m.name)}</td><td class="p-2 font-bold">${fmt(r.paid)}/-</td><td class="p-2">${r.due ? escH(r.dueText) : "—"}</td></tr>`).join("");
    const thead = `<thead class="bg-slate-100 sticky top-0"><tr><th class="p-3 text-left text-xs font-semibold">MID</th><th class="p-3 text-left text-xs font-semibold">Name</th><th class="p-3 text-left text-xs font-semibold">Amount Paid (Taka)</th><th class="p-3 text-left text-xs font-semibold">Due</th></tr></thead>`;
    html += `<div class="overflow-x-auto mt-3"><table class="w-full text-left border border-slate-200">${thead}<tbody class="text-sm">${rowsHtml}</tbody></table></div>`;
    const tot = rows.reduce((s, r) => s + r.paid, 0);
    html += `<div class="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-lg"><p class="text-xs text-slate-600"><b>Total Paid:</b> ${fmt(tot)}/- across ${rows.length} member(s).</p></div>`;
  } else if (report.id === "by-installment") {
    const { inst, i, rows } = reportByInstallmentData();
    if (!inst) { html += `<p class="p-4 text-slate-500">No installment available for the selected year.</p></div>`; prev.innerHTML = html; return; }
    html += `<p class="text-xs text-slate-500 mb-2">Installment: <b>${escH(instLabel(i))}</b> (due ${escH(i.due)}, amount ${fmt(i.amount)})</p>`;
    const rowsHtml = rows.map(r => `<tr class="border-b hover:bg-slate-50"><td class="p-2 font-mono text-xs">${String(r.m.sl).padStart(2, "0")}</td><td class="p-2 font-mono text-xs">${escH(r.m.mid)}</td><td class="p-2 font-semibold text-xs">${escH(r.m.name)}</td><td class="p-2 text-xs">${escH(r.ps.map(p => p.method).join(", ")) || "—"}</td><td class="p-2 text-xs">${escH(r.ps.map(p => p.date).join(", ")) || "—"}</td><td class="p-2 font-bold text-xs">${fmt(r.paid)}/-</td><td class="p-2 text-xs ${r.due > 0 ? "text-rose-600 font-bold" : ""}">${r.due > 0 ? fmt(r.due) + "/-" : "—"}</td></tr>`).join("");
    const thead = `<thead class="bg-slate-100 sticky top-0"><tr><th class="p-3 text-left text-xs font-semibold">SL</th><th class="p-3 text-left text-xs font-semibold">MID</th><th class="p-3 text-left text-xs font-semibold">Name</th><th class="p-3 text-left text-xs font-semibold">Method</th><th class="p-3 text-left text-xs font-semibold">Date</th><th class="p-3 text-left text-xs font-semibold">Paid</th><th class="p-3 text-left text-xs font-semibold">Due</th></tr></thead>`;
    html += `<div class="overflow-x-auto mt-3"><table class="w-full text-left border border-slate-200">${thead}<tbody class="text-sm">${rowsHtml}</tbody></table></div>`;
  } else if (report.id === "individual") {
    const { m, rows, totalPaid, totalDue } = reportIndividualData();
    if (!m) { html += `<p class="p-4 text-slate-500">Select a member.</p></div>`; prev.innerHTML = html; return; }
    html += `<p class="text-xs text-slate-500 mb-2"><b>Name:</b> ${escH(m.name)} &nbsp;|&nbsp; <b>MID:</b> ${escH(m.mid)} &nbsp;|&nbsp; <b>A/C:</b> ${escH(m.accountNo)} &nbsp;|&nbsp; <b>Status:</b> ${escH(m.status)}</p>`;
    const rowsHtml = rows.map(r => {
      const ps = r.ps.map(p => `${escH(p.date)} ${escH(p.method)}${p.status !== "Approved" ? " [" + escH(p.status) + "]" : ""}`).join("; ") || "—";
      return `<tr class="border-b hover:bg-slate-50"><td class="p-2 text-xs">${escH(instLabel(r.i))}</td><td class="p-2 text-xs">${escH(r.i.due)}</td><td class="p-2 font-semibold text-xs">${fmt(r.i.amount)}/-</td><td class="p-2 ${r.paid > 0 ? "text-emerald-700" : ""} text-xs">${fmt(r.paid)}/-</td><td class="p-2 ${r.due > 0 ? "text-rose-600" : ""} text-xs">${r.due > 0 ? fmt(r.due) + "/-" : "-"}</td><td class="p-2 text-xs">${r.paid >= r.i.amount ? "Paid" : r.due ? "Due" : "Upcoming"}${r.draft ? " (Draft " + fmt(r.draft) + ")" : ""}</td><td class="p-2 text-xs">${ps}</td></tr>`;
    }).join("");
    const thead = `<thead class="bg-slate-100 sticky top-0"><tr><th class="p-3 text-left text-xs font-semibold">Installment</th><th class="p-3 text-left text-xs font-semibold">Due Date</th><th class="p-3 text-left text-xs font-semibold">Amount</th><th class="p-3 text-left text-xs font-semibold">Paid</th><th class="p-3 text-left text-xs font-semibold">Due</th><th class="p-3 text-left text-xs font-semibold">Status</th><th class="p-3 text-left text-xs font-semibold">Payment Details</th></tr></thead>`;
    html += `<div class="overflow-x-auto mt-3"><table class="w-full text-left border border-slate-200">${thead}<tbody class="text-sm">${rowsHtml}</tbody></table></div>`;
    html += `<div class="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-lg"><p class="text-xs text-slate-600"><b>Total Paid:</b> ${fmt(totalPaid)}/- &nbsp;|&nbsp; <b>Total Due:</b> ${fmt(totalDue)}/-</p></div>`;
  }
  html += `</div>`;
  prev.innerHTML = html;
}

function renderReports() {
  const sel = $("report-select");
  if (!sel) return;
  const keep = sel.value;
  sel.innerHTML = REPORTS.map(r => `<option value="${r.id}">${escH(r.label)}</option>`).join("");
  if (REPORTS.some(r => r.id === keep)) sel.value = keep;
  renderReportFyOptions();
  renderReportFilters();
  renderReportPreview();
}

function downloadReportPDF() {
  const sel = $("report-select");
  if (!sel) return;
  const report = REPORTS.find(r => r.id === sel.value);
  if (!report) return toast("Select a report.");
  const PDFCtor = window.jspdf && window.jspdf.jsPDF;
  if (!PDFCtor) return toast("PDF library not loaded.");
  const fy = reportFy();
  try {
    const doc = new PDFCtor({ orientation: "portrait" });
    const y = pdfHead(doc, `PGCS-21 — ${report.label} (${fy === "All" ? "All Years" : fy})`);
    if (report.id === "members-due") {
      const { insts, rows } = reportMembersDueData();
      if (!rows.length) return toast("No data to export.");
      // SUMMARY report: one row per member with totals only (no per-installment detail columns)
      const head = [["MID", "Name", "Total Paid", "Current Month Due", "Total Due", "Receivable (All Years)"]];
      const body = rows.map(r => [r.m.mid, r.m.name, r.totalPaid + "/-", r.cur + "/-", r.totalDue + "/-", r.recv + "/-"]);
      body.push(["", "Total", rows.reduce((s, r) => s + r.totalPaid, 0) + "/-", rows.reduce((s, r) => s + r.cur, 0) + "/-", rows.reduce((s, r) => s + r.totalDue, 0) + "/-", rows.reduce((s, r) => s + r.recv, 0) + "/-"]);
      safeTable(doc, { ...tblStyle, startY: y, head, body, styles: { ...tblStyle.styles, fontSize: 8.5 }, columnStyles: { 1: { halign: "left" } } });
    } else if (report.id === "annual-summary") {
      const { rows } = reportAnnualSummaryData();
      if (!rows.length) return toast("No data to export.");
      const head = [["SL NO.", "MID", "Name", "Amount Paid (Taka)", "Comment"]];
      const body = rows.map(r => [String(r.m.sl).padStart(2, "0"), r.m.mid, r.m.name, r.paid + "/-", (r.due ? r.dueText : "No due")]);
      safeTable(doc, { ...tblStyle, startY: y, head, body, styles: { ...tblStyle.styles, fontSize: 8 }, columnStyles: { 2: { halign: "left" }, 4: { cellWidth: 70, halign: "left" } } });
    } else if (report.id === "by-installment") {
      const { inst, i, rows } = reportByInstallmentData();
      if (!inst || !rows.length) return toast("No data to export.");
      const head = [["SL NO.", "MID", "Name", "Method", "Date", "Paid", "Due"]];
      const body = rows.map(r => [String(r.m.sl).padStart(2, "0"), r.m.mid, r.m.name, r.ps.map(p => p.method).join(", ") || "—", r.ps.map(p => p.date).join(", ") || "—", r.paid + "/-", r.due ? r.due + "/-" : "—"]);
      safeTable(doc, { ...tblStyle, startY: y, head, body, styles: { ...tblStyle.styles, fontSize: 8 }, columnStyles: { 2: { halign: "left" } } });
    } else if (report.id === "individual") {
      const { m, rows, totalPaid, totalDue } = reportIndividualData();
      if (!m || !rows.length) return toast("No data to export.");
      doc.setFontSize(9);
      doc.text(`Name: ${m.name}   |   MID: ${m.mid}   |   A/C: ${m.accountNo}   |   Status: ${m.status}`, 14, y - 6);
      const head = [["Installment", "Due Date", "Amount", "Paid", "Due", "Status", "Payment Details"]];
      const body = rows.map(r => [instLabel(r.i), r.i.due, r.i.amount + "/-", r.paid + "/-", r.due ? r.due + "/-" : "-", (r.paid >= r.i.amount ? "Paid" : r.due ? "Due" : "Upcoming") + (r.draft ? ` (Draft ${r.draft})` : ""), r.ps.map(p => `${p.date} ${p.method}${p.status !== "Approved" ? " [" + p.status + "]" : ""}`).join("; ") || "—"]);
      safeTable(doc, { ...tblStyle, startY: y, styles: { ...tblStyle.styles, fontSize: 7.5 }, head, body, columnStyles: { 0: { cellWidth: 30 }, 6: { cellWidth: 55 } } });
      doc.text(`Total Paid: ${totalPaid}/-   |   Total Due: ${totalDue}/-`, 14, (doc.lastAutoTable.finalY || y) + 8);
    }
    signBlock(doc);
    doc.save(`PGCS_${report.label.replace(/\s+/g, "_")}_${fy === "All" ? "AllYears" : fy}.pdf`);
    toast(`${report.label} PDF downloaded`);
  } catch (e) {
    console.error(e);
    toast("PDF export failed: " + (e.message || e));
  }
}

const jsPDF = window.jspdf && window.jspdf.jsPDF;   // may be undefined if the CDN script is blocked; PDF handlers guard for this

// ---------- Navigation ----------
function adminNavigate(target, button) {
  if (!isAdmin()) return toast("Only Super Admin can view this section");
  document.querySelectorAll("#admin-subnav .admin-subnav-btn").forEach(b => b.classList.toggle("active", b === button));
  document.querySelectorAll("#page-admin .admin-section").forEach(section => section.classList.toggle("hidden", section.id !== target));
  $(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (target === "admin-finance-section" && typeof renderFinConfig === "function") renderFinConfig();
}
function toggleMenu() {
  const open = document.querySelector(".sidebar").classList.toggle("open");
  $("sidebar-backdrop").classList.toggle("show", open);
  $("menu-toggle").setAttribute("aria-expanded", String(open));
}
function closeMenu() {
  document.querySelector(".sidebar").classList.remove("open");
  $("sidebar-backdrop").classList.remove("show");
  $("menu-toggle").setAttribute("aria-expanded", "false");
}
window.addEventListener("resize", () => { if (window.innerWidth >= 768) closeMenu(); });
window.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });

// Mobile drawer gestures: drag left to close, swipe right from the left edge to open
function bindDrawerGestures() {
  const sb = document.querySelector(".sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const toggle = document.getElementById("menu-toggle");
  if (!sb || !backdrop || !toggle) return;
  const isMobile = () => window.matchMedia("(max-width: 767px)").matches;

  const setOpen = open => {
    sb.classList.toggle("open", open);
    backdrop.classList.toggle("show", open);
    toggle.setAttribute("aria-expanded", String(open));
  };

  let startX = 0, startY = 0, startLeft = 0, axis = null, w = 0, active = false, pendingCleanup = null;

  sb.addEventListener("touchstart", e => {
    if (!isMobile()) return;
    if (pendingCleanup) { clearTimeout(pendingCleanup); pendingCleanup = null; }
    active = true; axis = null;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    w = sb.getBoundingClientRect().width;
    startLeft = sb.classList.contains("open") ? 0 : -w;
    sb.style.transition = "none";
  }, { passive: true });

  sb.addEventListener("touchmove", e => {
    if (!active) return;
    const x = e.touches[0].clientX, y = e.touches[0].clientY;
    if (axis === null) {
      const dx = x - startX, dy = y - startY;
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    }
    if (axis !== "x") return;
    const left = Math.max(-w, Math.min(0, startLeft + (x - startX)));
    sb.style.transform = `translateX(${left}px)`;
  }, { passive: true });

  const endDrag = () => {
    if (!active) return;
    active = false;
    const m = /translateX\((-?[\d.]+)px\)/.exec(sb.style.transform || "");
    const left = m ? parseFloat(m[1]) : (sb.classList.contains("open") ? 0 : -w);
    setOpen(left > -w * 0.4);
    sb.style.transition = "transform .32s cubic-bezier(.32, .72, .22, 1)";
    sb.style.transform = sb.classList.contains("open") ? "translateX(0)" : "translateX(-104%)";
    const cleanup = () => { sb.style.transition = ""; sb.style.transform = ""; sb.removeEventListener("transitionend", cleanup); if (pendingCleanup) { pendingCleanup = null; } };
    sb.addEventListener("transitionend", cleanup);
    pendingCleanup = setTimeout(cleanup, 420);
  };
  sb.addEventListener("touchend", endDrag);
  sb.addEventListener("touchcancel", endDrag);

  let ex = 0, ey = 0, edgeOn = false;
  document.addEventListener("touchstart", e => {
    if (!isMobile() || sb.classList.contains("open")) return;
    const t = e.touches[0];
    if (t.clientX <= 28) { edgeOn = true; ex = t.clientX; ey = t.clientY; }
  }, { passive: true });
  document.addEventListener("touchmove", e => {
    if (!edgeOn || sb.classList.contains("open")) return;
    const t = e.touches[0];
    if (Math.abs(t.clientY - ey) > Math.abs(t.clientX - ex)) { edgeOn = false; return; }
    if (t.clientX - ex > 44) { edgeOn = false; setOpen(true); }
  }, { passive: true });
  document.addEventListener("touchend", () => { edgeOn = false; }, { passive: true });
}
bindDrawerGestures();

function showPage(id) {
  if (!canAccessPage(id)) return toast("No permission to view this page");
  closeMenu();
  document.querySelectorAll(".page-section").forEach(s => s.classList.add("hidden"));
  $("page-" + id).classList.remove("hidden");
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
  $("nav-" + id).classList.add("active");
  if (id === "admin") {
    const active = document.querySelector("#admin-subnav .admin-subnav-btn.active");
    adminNavigate(active?.dataset.adminTarget || "admin-entry-section", active || document.querySelector("#admin-subnav .admin-subnav-btn"));
  }
  if (id === "financial" && typeof renderFinance === "function") renderFinance();
  if (id === "reports" && typeof renderReports === "function") renderReports();
  if (id === "member-detail") {
    renderMemberDetail();
    const role = currentRole();
    const showDir = role === "adminIT" || role === "admin";
    $("member-directory-container").classList.toggle("hidden", !showDir);
    $("dir-export-btns").classList.toggle("hidden", !showDir);
    if (showDir) renderMemberDirectory();
  }
}
function renderAdmin() {
  if (!isAdmin()) return;
  const k = i => fy() + "|" + i.key;
  renderPaymentManagement(); renderIncomeYearManagement();
  if (typeof renderFinConfig === "function") renderFinConfig();
  if (typeof renderEntrySettings === "function") renderEntrySettings();
  $("admin-backup").innerHTML = `<div class="flex flex-wrap gap-2"><button type="button" class="bg-emerald-600 text-white rounded-lg px-3 py-2" onclick="downloadDatabaseBackup()">⬇ Download Database Backup</button>
    <label class="bg-blue-600 text-white rounded-lg px-3 py-2 cursor-pointer">⬆ Restore Database Backup<input type="file" accept=".json,application/json" class="hidden" onchange="restoreDatabaseBackup(this.files[0]);this.value=''"></label></div>
    <p class="text-xs text-slate-600 mt-2">The backup file will contain Members, Payment, Settings and Password data. Keep it in a safe place. Restoring will replace the current data.</p>`;
  const ad = { mid: $("m-mid")?.value || "", name: $("m-name")?.value || "" };
  $("admin-add").innerHTML = `<div class="border rounded-xl p-3 bg-slate-50"><p class="font-semibold mb-2 text-sm">Add New Member</p>
    <div class="grid md:grid-cols-2 gap-3">
      <div><label class="lbl">MID (Username)</label><input class="inp" id="m-mid" value="${ad.mid}"></div>
      <div><label class="lbl">Name</label><input class="inp" id="m-name" value="${ad.name}"></div>
      <div><label class="lbl">Membership Role</label><input class="inp" id="m-role" value="Member"></div>
      <div><label class="lbl">Role Name</label><select class="inp" id="m-roleName">${Object.entries(ACCESS_ROLES).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
      <div><label class="lbl">Status</label><select class="inp" id="m-status"><option value="Active">Active</option><option value="Withdrawn">Withdrawn</option></select></div>
      <div><label class="lbl">Password (6+ chars, blank = default)</label><input class="inp" id="m-pw"></div>
      <div><label class="lbl">Mobile Number</label><input class="inp" id="m-mobile"></div>
      <div><label class="lbl">Login</label><input type="checkbox" id="m-login" checked> Enabled</div>
    </div><button onclick="addMember()" class="bg-emerald-600 text-white text-sm px-4 py-2 rounded-lg mt-3">+ Add Member</button></div>`;
  const inp = (mid, f, v, w = "w-32") => `<input class="border rounded p-1 ${w}" value="${v || ""}" onchange="updMember('${mid}','${f}',this.value)">`;
  $("admin-users").innerHTML = `<tr class="bg-slate-100"><th class="p-2">MID (Username)</th><th>Name</th><th>Account No</th><th>Mobile</th><th>Membership Role</th><th>Role Name</th><th>Status</th><th>Password</th><th>Login</th><th></th></tr>` +
    MEMBERS.map(m => `<tr class="border-b"><td class="p-2 font-mono">${m.mid}</td><td>${inp(m.mid, "name", m.name, "w-44")}</td><td>${inp(m.mid, "accountNo", m.accountNo)}</td><td>${inp(m.mid, "mobile", m.mobile)}</td><td>${inp(m.mid, "role", m.role, "w-40")}</td>
      <td><select class="border rounded p-1" onchange="setAccessRole('${m.mid}',this.value)">${Object.entries(ACCESS_ROLES).map(([value, label]) => `<option value="${value}" ${accessRole(m) === value ? "selected" : ""}>${label}</option>`).join("")}</select></td>
      <td><select class="border rounded p-1" onchange="updMember('${m.mid}','status',this.value)"><option ${m.status === "Active" ? "selected" : ""}>Active</option><option ${m.status === "Withdrawn" ? "selected" : ""}>Withdrawn</option></select>${m.cancelDate ? `<div class="text-[10px] text-slate-500">Cancelled: ${m.cancelDate}</div>` : ""}</td>
      <td><input type="text" class="border rounded p-1 w-32 font-mono" value="${(pw[m.mid] || DEFAULT_MEMBER_PASS).replace(/"/g, "&quot;")}" onchange="editPw('${m.mid}',this.value)"></td>
      <td><label><input type="checkbox" ${m.loginOff ? "" : "checked"} onchange="updMember('${m.mid}','loginOff',!this.checked)"> Login</label></td>
      <td><button class="text-rose-600" onclick="delMember('${m.mid}')">Delete</button></td></tr>`).join("");
  if (typeof renderFinConfig === "function") renderFinConfig();
}
function renderPaymentManagement() {
  const box = $("admin-payments"); if (!box || !isAdmin()) return;
  if (!box.dataset.pmBound) {
    const rerender = event => {
      const target = event.target;
      if (!target.matches("[data-pm-q], [data-pm-year], [data-pm-inst], [data-pm-status], [data-pm-date]")) return;
      const isSearch = target.matches("[data-pm-q]");
      const isDate = target.matches("[data-pm-date]");
      const focusKey = isSearch ? "[data-pm-q]" : isDate ? "[data-pm-date]" : target.matches("[data-pm-year]") ? "[data-pm-year]" : target.matches("[data-pm-inst]") ? "[data-pm-inst]" : "[data-pm-status]";
      const caret = isSearch ? target.selectionStart : null;
      renderPaymentManagement();
      const next = box.querySelector(focusKey);
      if (next) {
        // Replacing the table HTML during the input event can otherwise let the
        // browser restore focus to the old, detached input after this handler.
        setTimeout(() => {
          const current = box.querySelector(focusKey);
          if (!current) return;
          current.focus({ preventScroll: true });
          if (caret !== null && typeof current.setSelectionRange === "function") {
            const position = Math.min(caret, current.value.length);
            current.setSelectionRange(position, position);
          }
        }, 0);
      }
    };
    box.addEventListener("input", event => {
      if (event.target.matches("[data-pm-q], [data-pm-date]")) rerender(event);
    });
    box.addEventListener("change", event => {
      if (event.target.matches("[data-pm-year], [data-pm-inst], [data-pm-status], [data-pm-date]")) rerender(event);
    });
    box.dataset.pmBound = "true";
  }
  const q = (box.querySelector("[data-pm-q]")?.value || "").toLowerCase();
  const status = box.querySelector("[data-pm-status]")?.value || "ALL";
  const year = box.querySelector("[data-pm-year]")?.value || "ALL";
  const installment = box.querySelector("[data-pm-inst]")?.value || "ALL";
  const date = box.querySelector("[data-pm-date]")?.value || "";
  const list = payments.filter(p => {
    const m = member(p.mid);
    const memberName = m?.name || p.memberName || "";
    const hay = `${p.id} ${p.mid} ${memberName} ${p.inst} ${p.method || ""} ${p.status || ""} ${p.fy || ""}`.toLocaleLowerCase();
    const selectedInstallment = installment === "ALL" || p.inst === installment || p.instId === installment;
    return (!q || hay.includes(q)) && (status === "ALL" || p.status === status) && (year === "ALL" || p.fy === year) && selectedInstallment && (!date || (p.date || "") === date);
  });
  const installmentOptions = [...new Map(payments.map(p => [p.instId || p.inst, p.instId ? `${p.instId} — ${p.inst}` : p.inst])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const escValue = value => String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  box.innerHTML = `<div class="flex flex-wrap gap-2 mb-3"><input data-pm-q data-pm-search class="border rounded-lg px-3 py-2 text-sm flex-1 min-w-48" placeholder="Search MID, Member, Payment ID, installment..." value="${escValue(q)}"><select data-pm-year class="border rounded-lg px-3 py-2 text-sm"><option value="ALL">All Financial Years</option>${Object.keys(YEARS).map(y => `<option value="${escValue(y)}" ${year === y ? "selected" : ""}>${escValue(y)}</option>`).join("")}</select><select data-pm-inst class="border rounded-lg px-3 py-2 text-sm"><option value="ALL">All Installments</option>${installmentOptions.map(([value, label]) => `<option value="${escValue(value)}" ${installment === value ? "selected" : ""}>${escValue(label)}</option>`).join("")}</select><select data-pm-status class="border rounded-lg px-3 py-2 text-sm">${["ALL", "Draft", "Approved", "Rejected", "Voided"].map(x => `<option value="${x}" ${status === x ? "selected" : ""}>${x === "ALL" ? "All Statuses" : x}</option>`).join("")}</select><input data-pm-date type="date" class="border rounded-lg px-3 py-2 text-sm" value="${escValue(date)}"><button type="button" data-pm-clear class="border rounded-lg px-3 py-2 text-sm hover:bg-slate-100">Clear</button></div><div class="overflow-x-auto"><table class="w-full text-xs text-left"><thead class="bg-slate-100"><tr><th class="p-2">SL</th><th>Financial Year</th><th>MID</th><th>Member Name</th><th>Installment</th><th>Payment Date</th><th>Amount (BDT)</th><th>Payment Method</th><th>Status</th><th>Action</th></tr></thead><tbody>${list.map((p, n) => `<tr class="border-b"><td class="p-2">${n + 1}</td><td>${p.fy}</td><td class="font-mono">${p.mid}</td><td>${member(p.mid)?.name || p.mid}</td><td>${p.inst}</td><td>${p.date || "-"}</td><td>${fmt(p.amount)}</td><td>${p.method || "-"}</td><td>${statusChip(p.status)}</td><td>${p.status !== "Voided" ? `<button class="text-rose-600 underline" onclick="voidPayment(${p.id})">Void/Delete</button>` : `<span class="text-slate-500">${p.voidReason || "Voided"}</span>`}</td></tr>`).join("") || `<tr><td colspan="10" class="p-4 text-center text-slate-500">No payments found</td></tr>`}</tbody></table></div>`;
  box.querySelector("[data-pm-clear]").addEventListener("click", () => { box.querySelector("[data-pm-q]").value = ""; box.querySelector("[data-pm-year]").value = "ALL"; box.querySelector("[data-pm-inst]").value = "ALL"; box.querySelector("[data-pm-status]").value = "ALL"; box.querySelector("[data-pm-date]").value = ""; renderPaymentManagement(); });
}
const validISO = s => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false; const [y, m, d] = s.split("-").map(Number); return m >= 1 && m <= 12 && d >= 1 && d <= new Date(y, m, 0).getDate(); };
// one installment per calendar month from the start month to the end month (12 for a normal year);
// due day is clamped to the month length (Feb 29/28, 30-day months) and dates are built without timezone conversion
function genIncomeYearInstallments(name, startDate, endDate, amount, dueDay) {
  const out = []; let [y, m] = startDate.split("-").map(Number); const [ey, em] = endDate.split("-").map(Number);
  while (y * 12 + m <= ey * 12 + em && out.length < 36) {
    const day = Math.min(dueDay, new Date(y, m, 0).getDate());
    out.push({ id: `iy-${slugId(name)}-${out.length + 1}`, name: MONTH_FULL[m - 1] + "/" + String(y).slice(-2), dueDate: `${y}-${pad2(m)}-${pad2(day)}`, amount, status: "Active" });
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function renderIncomeYearManagement() {
  const box = $("admin-years"); if (!box || !isAdmin()) return;
  box.innerHTML = `<form id="income-year-form" class="grid md:grid-cols-6 gap-2 mb-4"><input id="iy-name" class="inp" placeholder="Income Year (2027-28)" required><input id="iy-start" type="date" class="inp" required><input id="iy-end" type="date" class="inp" required><input id="iy-amount" type="number" min="1" class="inp" placeholder="Monthly Amount" required><input id="iy-day" type="number" min="1" max="31" class="inp" placeholder="Due Day" value="25" required><button class="bg-emerald-600 text-white rounded-lg px-3 py-2">Create Income Year</button></form>${incomeYears.map(y => `<div class="border rounded-lg p-3 mb-3"><div class="flex flex-wrap gap-2 items-center"><input class="border rounded p-1 font-semibold" value="${y.name}" onchange="editIncomeYear('${y.id}','name',this.value)"><input type="date" class="border rounded p-1" value="${y.startDate}" onchange="editIncomeYear('${y.id}','startDate',this.value)"><input type="date" class="border rounded p-1" value="${y.endDate}" onchange="editIncomeYear('${y.id}','endDate',this.value)"><input type="number" class="border rounded p-1 w-28" value="${y.defaultAmount}" onchange="editIncomeYear('${y.id}','defaultAmount',this.value)"><input type="number" class="border rounded p-1 w-20" value="${y.dueDay}" onchange="editIncomeYear('${y.id}','dueDay',this.value)"><select class="border rounded p-1" onchange="editIncomeYear('${y.id}','status',this.value)"><option ${y.status === "Active" ? "selected" : ""}>Active</option><option ${y.status === "Inactive" ? "selected" : ""}>Inactive</option></select></div><div class="overflow-x-auto mt-3"><table class="w-full text-xs"><thead class="bg-slate-100"><tr><th>SL</th><th>Name</th><th>Due Date</th><th>Amount</th><th>Status</th><th>Payments</th><th>Action</th></tr></thead><tbody>${(y.installments || []).map((i, n) => `<tr class="border-b"><td>${n + 1}</td><td><input class="border rounded p-1" value="${i.name}" onchange="editInstallment('${y.id}','${i.id}','name',this.value)"></td><td><input type="date" class="border rounded p-1" value="${i.dueDate}" onchange="editInstallment('${y.id}','${i.id}','dueDate',this.value)"></td><td><input type="number" class="border rounded p-1 w-24" value="${i.amount}" onchange="editInstallment('${y.id}','${i.id}','amount',this.value)"></td><td><select class="border rounded p-1" onchange="editInstallment('${y.id}','${i.id}','status',this.value)"><option ${i.status === "Active" ? "selected" : ""}>Active</option><option ${i.status === "Inactive" ? "selected" : ""}>Inactive</option></select></td><td>${payments.filter(p => p.fy === y.name && (p.instId === i.id || p.inst === i.legacyKey || p.inst === i.name)).length}</td><td><button class="text-rose-600" onclick="archiveInstallment('${y.id}','${i.id}');return false">Archive</button></td></tr>`).join("")}</tbody></table></div></div>`)}`;
  $("income-year-form").onsubmit = e => { e.preventDefault(); createIncomeYear(); };
}
function createIncomeYear() {
  if (!isAdmin()) return;
  const name = $("iy-name").value.trim(), startDate = $("iy-start").value, endDate = $("iy-end").value, defaultAmount = Number($("iy-amount").value), dueDay = Number($("iy-day").value);
  if (!/^\d{4}-\d{2}$/.test(name)) return toast("Enter the Income Year name in this format: 2027-28");
  if (!validISO(startDate) || !validISO(endDate) || endDate <= startDate) return toast("Enter valid Start Date and End Date (End Date must be after Start Date)");
  if (!(defaultAmount > 0)) return toast("Monthly Amount must be greater than 0");
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return toast("Due Day must be between 1 and 31");
  if (incomeYears.some(y => y.name === name)) return toast(`Income Year "${name}" already exists`);
  const clash = incomeYears.find(y => y.status !== "Inactive" && startDate <= y.endDate && endDate >= y.startDate);
  if (clash) return toast(`This period overlaps with "${clash.name}"`);
  const installments = genIncomeYearInstallments(name, startDate, endDate, defaultAmount, dueDay);
  incomeYears.push({ id: `iy-${slugId(name)}-${Date.now()}`, name, startDate, endDate, defaultAmount, dueDay, status: "Active", installments });
  saveIncomeYears(); refreshYearsFromModel();
  const sel = $("fy-select"), keep = sel.value; sel.innerHTML = Object.keys(YEARS).reverse().map(y => `<option>${y}</option>`).join(""); sel.value = YEARS[keep] ? keep : sel.value;
  renderIncomeYearManagement(); refreshAll(); renderEntryOptions();
  toast(`Income Year ${name} created — ${installments.length} installments added automatically`);
}
function editIncomeYear(id, field, value) { if (!isAdmin()) return; const y = incomeYears.find(x => x.id === id); if (!y) return; if (field === "name" && incomeYears.some(x => x.id !== id && x.name === value.trim())) return toast("Income Year already exists"); y[field] = ["defaultAmount", "dueDay"].includes(field) ? Number(value) : value; saveIncomeYears(); refreshYearsFromModel(); renderIncomeYearManagement(); refreshAll(); }
function editInstallment(yid, iid, field, value) { if (!isAdmin()) return; const y = incomeYears.find(x => x.id === yid), i = y?.installments.find(x => x.id === iid); if (!i) return; if (field === "name" && !i.legacyKey) i.legacyKey = i.name;   /* old name kept so older payments stay linked */ i[field] = field === "amount" ? Number(value) : value; saveIncomeYears(); refreshYearsFromModel(); renderIncomeYearManagement(); refreshAll(); }
function archiveInstallment(yid, iid) { if (!isAdmin()) return; const y = incomeYears.find(x => x.id === yid), i = y?.installments.find(x => x.id === iid); if (!i) return; if (payments.some(p => p.fy === y.name && (p.instId === iid || p.inst === i.legacyKey || p.inst === i.name))) return toast("Payment associated — deactivate instead of deleting"); if (confirm("Archive this installment?")) { i.status = "Inactive"; saveIncomeYears(); refreshYearsFromModel(); renderIncomeYearManagement(); refreshAll(); } }
function setS(k, v) { if (!isAdmin()) return; S[k] = v; saveS(); renderEntryOptions(); toast("Saved"); }
function toggleInst(k, on) { if (!isAdmin()) return; S.closed = S.closed.filter(x => x !== k); if (!on) S.closed.push(k); saveS(); renderEntryOptions(); refreshAll(); }
function setAmt(k, v) { if (!isAdmin()) return; S.amt[k] = Number(v); saveS(); applyAmounts(); refreshAll(); toast("Saved"); }
function addInstallment() {
  if (!isAdmin()) return;
  const key = prompt("Enter New Installment Name (e.g., July, BPPF):");
  if (!key || !key.trim()) return;
  const trimmedKey = key.trim();
  if (insts().find(i => i.key === trimmedKey)) return toast("Installment name already exists");
  const due = prompt("Due Date (YYYY-MM-DD format, e.g. 2025-07-25):");
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return toast("Enter correct date (YYYY-MM-DD)");
  const amount = prompt("Amount (Taka):");
  if (!amount || isNaN(amount) || Number(amount) <= 0) return toast("Enter a valid amount");
  YEARS[fy()].push({ key: trimmedKey, due, amount: Number(amount) });
  S.amt[fy() + "|" + trimmedKey] = Number(amount);
  saveS();
  refreshAll();
  toast("New installment added");
}
function editInstName(oldKey, newKey) {
  if (!isAdmin() || !newKey || !newKey.trim()) return;
  const trimmedKey = newKey.trim();
  if (trimmedKey === oldKey) return;
  if (insts().find(i => i.key === trimmedKey)) {
    renderAdmin();
    return toast("Installment name already exists");
  }
  const inst = insts().find(i => i.key === oldKey);
  if (!inst) return;
  inst.key = trimmedKey;
  const oldK = fy() + "|" + oldKey;
  const newK = fy() + "|" + trimmedKey;
  if (S.amt[oldK]) { S.amt[newK] = S.amt[oldK]; delete S.amt[oldK]; }
  if (S.closed.includes(oldK)) { S.closed = S.closed.filter(x => x !== oldK); S.closed.push(newK); }
  payments.forEach(p => { if (p.fy === fy() && p.inst === oldKey) p.inst = trimmedKey; });
  save();
  saveS();
  refreshAll();
  toast("Installment name changed");
}
function editInstDue(key, newDue) {
  if (!isAdmin() || !newDue || !/^\d{4}-\d{2}-\d{2}$/.test(newDue)) return;
  const inst = insts().find(i => i.key === key);
  if (!inst) return;
  inst.due = newDue;
  saveS();
  refreshAll();
  toast("Due Date updated");
}
function deleteInstallment(key) {
  if (!isAdmin()) return;
  if (payments.some(p => p.fy === fy() && p.inst === key)) {
    return toast("This installment has payments — it cannot be deleted");
  }
  if (!confirm(`Delete installment "${key}"?`)) return;
  const idx = insts().findIndex(i => i.key === key);
  if (idx !== -1) {
    insts().splice(idx, 1);
    const k = fy() + "|" + key;
    delete S.amt[k];
    S.closed = S.closed.filter(x => x !== k);
    saveS();
    refreshAll();
    toast("Installment deleted");
  }
}
function updMember(mid, f, v) {
  if (!["name", "accountNo", "role", "status", "loginOff", "mobile", "nominee", "nomineeRelation", "nomineeNID", "presentAddress", "permanentAddress", "cancelDate", "bank", "sl"].includes(f)) return;
  // A member may change only his own personal data (never Name / Role / status / login); Super Admin may change anyone's
  if (!isAdmin() && (mid !== session?.mid || !["mobile", "nominee", "nomineeRelation", "nomineeNID", "presentAddress", "permanentAddress", "accountNo", "bank", "sl"].includes(f))) return;
  const m = member(mid);
  if (!m) return toast("Member not found");
  if (f === "loginOff" && v && accessRole(m) === "adminIT" && MEMBERS.filter(x => accessRole(x) === "adminIT").length === 1) {
    renderAdmin();
    return toast("The only Super Admin login cannot be disabled");
  }
  if (f === "status") {                       // Cancel / reactivate membership
    if (v === "Withdrawn" && m.status !== "Withdrawn") {
      const dt = prompt("Membership cancellation date (YYYY-MM-DD):", new Date().toISOString().slice(0, 10));
      if (!dt || !/^\d{4}-\d{2}-\d{2}$/.test(dt)) { renderAdmin(); return toast("Not cancelled — enter a valid date"); }
      if (!confirm(m.name + " (" + mid + ")'s membership will be cancelled on " + dt + ". They will be removed from Dashboard and Payment Entry; history will remain. Are you sure?")) { renderAdmin(); return; }
      m.cancelDate = dt;
    } else if (v === "Active" && typeof finSettleDate === "function" && finSettleDate(mid)) {
      renderAdmin(); return toast("Final Settlement already done — cannot be reactivated");
    } else if (v === "Active") delete m.cancelDate;
  }
  if (f === "cancelDate" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
  if (f === "sl") {
    v = Number(v);
    if (!Number.isInteger(v) || v < 1) return toast("Serial Number must be a whole number (1 or more)");
    const clash = MEMBERS.find(x => x.mid !== mid && Number(x.sl) === v);
    if (clash) return toast(`Serial Number ${v} is already used by ${clash.name} (${clash.mid})`);
  }
  m[f] = v; saveMembers(); refreshAll();
  if (["accountNo", "bank"].includes(f) && $("entry-member")) syncEntryMemberData();
}
function setAccessRole(mid, role) {
  if (!isAdmin() || !Object.hasOwn(ACCESS_ROLES, role)) return;
  const m = member(mid);
  if (!m) return toast("Member not found");
  if (accessRole(m) === "adminIT" && role !== "adminIT" && MEMBERS.filter(x => accessRole(x) === "adminIT").length === 1) {
    renderAdmin();
    return toast("There must be at least one Super Admin");
  }
  m.accessRole = role;
  saveMembers();
  if (session?.mid === mid) {
    session.role = role;
    sessionStorage.setItem("pgcs_session", JSON.stringify(session));
    startApp();
  } else {
    refreshAll();
  }
}
function editPw(mid, v) {
  if (!isAdmin()) return;
  v = v.trim();
  if (v.length < 6) { renderAdmin(); return toast("Password must be at least 6 characters"); }
  if (v === DEFAULT_MEMBER_PASS) delete pw[mid]; else pw[mid] = v;
  localStorage.setItem(PWKEY, JSON.stringify(pw)); renderAdmin(); toast(mid + " — password updated");
}
function doAddMember() {
  if (!isAdmin()) return;
  const mid = $("#m-mid").value.trim();
  if (!mid || member(mid)) return toast("MID is not valid or already exists");
  const name = $("#m-name").value.trim();
  if (!name) return toast("Name is required");
  const role = $("#m-role").value.trim() || "Member";
  const accessRole = $("#m-roleName").value;
  const status = $("#m-status").value;
  if (!["Active", "Withdrawn"].includes(status)) return toast("Choose correct Status");
  const password = $("#m-pw").value.trim();
  const mobile = $("#m-mobile").value.trim();
  const loginOff = !$("#m-login").checked;
  const newMember = {
    sl: Math.max(...MEMBERS.map(m => m.sl)) + 1,
    mid, name, accountNo: "", mobile, status, role, accessRole, loginOff
  };
  MEMBERS.push(newMember);
  saveMembers();
  if (password.length >= 6) {
    pw[mid] = password;
    localStorage.setItem(PWKEY, JSON.stringify(pw));
  }
  $("#m-mid").value = "";
  $("#m-name").value = "";
  $("#m-role").value = "Member";
  $("#m-pw").value = "";
  $("#m-mobile").value = "";
  $("#m-login").checked = true;
  renderAdmin();
  toast("New member added successfully");
}

function validateAddMember() {
  const mid = $("#m-mid").value.trim();
  if (mid && member(mid)) return toast("MID already exists");
  const name = $("#m-name").value.trim();
  if (!name) return toast("Name is required");
  const status = $("#m-status").value;
  if (!["Active", "Withdrawn"].includes(status)) return toast("Choose correct Status");
}

function addMember() {
  if (!isAdmin()) return;
  doAddMember();
}
function delMember(mid) {
  if (!isAdmin()) return;
  const m = member(mid);
  if (m && accessRole(m) === "adminIT" && MEMBERS.filter(x => accessRole(x) === "adminIT").length === 1) return toast("The only Super Admin cannot be deleted");
  if (payments.some(p => p.mid === mid)) return toast("A member with payments cannot be deleted — set Status to 'Withdrawn'");
  if (confirm("Delete " + mid + "?")) { MEMBERS.splice(MEMBERS.findIndex(m => m.mid === mid), 1); saveMembers(); refreshAll(); }
}
function refreshAll() { renderStats(); renderMembers(); renderApprovals(); renderAdmin(); if (typeof renderFinance === "function" && !$("page-financial").classList.contains("hidden")) renderFinance(); }

function startApp() {
  const currentMember = member(session?.mid);
  if (!currentMember) {
    sessionStorage.removeItem("pgcs_session");
    session = null;
    $("app").classList.add("hidden");
    $("login-screen").classList.remove("hidden");
    return;
  }
  session.role = accessRole(currentMember);
  sessionStorage.setItem("pgcs_session", JSON.stringify(session));
  $("login-screen").classList.add("hidden"); $("app").classList.remove("hidden");
  $("who").textContent = `${ACCESS_ROLES[currentRole()]} — ${currentMember.name} (${session.mid})`;
  $("reset-btn").classList.toggle("hidden", !isAdmin());
  ["dashboard", "entry", "approvals", "admin", "reports"].forEach(page => {
    $("nav-" + page).classList.toggle("hidden", !canAccessPage(page));
  });
  refreshYearsFromModel();
  $("fy-select").innerHTML = Object.keys(YEARS).reverse().map(y => `<option>${y}</option>`).join("");
  const opts = () => insts().map(i => `<option>${i.key}</option>`).join("");
  $("fy-select").onchange = () => { renderEntryOptions(); const rms = $("report-month-select"); if (rms) rms.innerHTML = opts(); syncAmount(); refreshAll(); };
  $("entry-member").innerHTML = (isAdmin() ? MEMBERS.filter(m => m.status === "Active") : [member(session.mid)]).map(m => `<option value="${m.mid}">${m.name} (${m.mid})</option>`).join("");
  $("entry-member").disabled = !isAdmin(); $("entry-member").onchange = fillAccount;
  $("entry-account").onchange = handleAccountChange;
  const rmsel = $("report-member-select");
  if (rmsel) rmsel.innerHTML = MEMBERS.map(m => `<option value="${m.mid}">${m.name} (${m.mid})</option>`).join("");
  // Unified Reports page: populate selector, Financial Year filter and report-specific filters (preview renders on showPage)
  if (typeof renderReportFyOptions === "function") renderReportFyOptions();
  const rsel = $("report-select");
  if (rsel && typeof REPORTS !== "undefined") rsel.innerHTML = REPORTS.map(r => `<option value="${r.id}">${escH(r.label)}</option>`).join("");
  if (typeof renderReportFilters === "function") renderReportFilters();
  $("entry-note").textContent = isAdmin() ? "As Super Admin, you can enter for any member; it stays Draft until approved." : "You can only add your own payment. It will appear in the final database once Admin approves.";
  $("fy-select").onchange();
  fillAccount();
  showPage(isAdmin() ? "dashboard" : currentRole() === "admin" ? "approvals" : "entry");
}
// ---------- Remote updates (Supabase Realtime / resync) ----------
// db.js has already updated localStorage (cache) WITHOUT writing back to the database; here we only
// refresh the in-memory data and the screen.
function remoteRefresh(what) {
  if (!session) return;
  const me = member(session.mid);
  if (!me || me.loginOff) { alert("Your account has been changed/disabled. Please log in again."); return logout(); }
  if (accessRole(me) !== session.role) return startApp();            // role changed by an admin
  const entryOpen = !$("page-entry").classList.contains("hidden");
  const checked = [...document.querySelectorAll(".installment-checkbox:checked:not(:disabled)")].map(x => x.value);
  if (what === "members") {
    const keepM = $("entry-member").value, keepR = $("report-member-select") ? $("report-member-select").value : null;
    $("entry-member").innerHTML = (isAdmin() ? MEMBERS.filter(m => m.status === "Active") : [member(session.mid)]).map(m => `<option value="${m.mid}">${m.name} (${m.mid})</option>`).join("");
    if ([...$("entry-member").options].some(o => o.value === keepM)) $("entry-member").value = keepM;
    const rm = $("report-member-select");
    if (rm) {
      rm.innerHTML = MEMBERS.map(m => `<option value="${m.mid}">${m.name} (${m.mid})</option>`).join("");
      if ([...rm.options].some(o => o.value === keepR)) rm.value = keepR;
    }
    if ($("page-reports") && !$("page-reports").classList.contains("hidden") && typeof renderReports === "function") renderReports();
    $("who").textContent = `${ACCESS_ROLES[currentRole()]} — ${me.name} (${session.mid})`;
    syncEntryMemberData();
  }
  if (what === "settings") {
    applyAmounts();
    const keep = { m: $("entry-method").value, a: $("entry-account").value, amt: $("entry-amount").value };
    renderEntryOptions(); if (S.methods.includes(keep.m)) $("entry-method").value = keep.m; renderAccountOptions(keep.a);
  }
  if (["payments", "settings", "members"].includes(what) && entryOpen) {   // keep half-filled Payment Entry form intact
    renderInstallmentCheckboxes();
    document.querySelectorAll(".installment-checkbox:not(:disabled)").forEach(x => { x.checked = checked.includes(x.value); });
    syncAmount();
  }
  refreshAll();
  if (!$("page-member-detail").classList.contains("hidden") && !personalEditMode) { renderMemberDetail(); if (!$("member-directory-container").classList.contains("hidden")) renderMemberDirectory(); }
}
DB.subscribe("payments", v => { payments = v; remoteRefresh("payments"); });
DB.subscribe("incomeYears", v => { incomeYears = Array.isArray(v) ? v : []; refreshYearsFromModel(); if (session) startApp(); });
DB.subscribe("paymentAudit", v => { paymentAudit = Array.isArray(v) ? v : []; });
DB.subscribe("members", v => { MEMBERS.length = 0; MEMBERS.push(...v); renderLoginMembers(); remoteRefresh("members"); });
DB.subscribe("passwords", v => { pw = v || {}; });
DB.subscribe("settings", v => {
  for (const k of Object.keys(S)) delete S[k];
  Object.assign(S, { formOpen: true, methods: ["Magpie-Fund Transfer", "BEFTN", "NPSB", "Cash Payment"], bank: "BASIC Bank PLC", closed: [], amt: {}, accounts: [] }, v);
  remoteRefresh("settings");
});
// a save that lost a conflict was replaced by the newest server copy: re-render so the screen matches
window.addEventListener("db-conflict", () => remoteRefresh("payments"));

if (session) startApp();
