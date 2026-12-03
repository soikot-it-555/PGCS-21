// Reports-page PDF/preview checks. Runs the REAL index.html + scripts in Chromium against the fake Supabase,
// with a *recording* jsPDF stub (no real PDF bytes) so every report dropdown option executes its full PDF code path
// and we can assert on the table content that would be drawn. Clock fixed at 2026-11-15, Asia/Dhaka.
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const { Server } = require("./harness.js");
const root = path.join(__dirname, "..");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const results = []; let failed = 0;
const ok = (name, cond, extra = "") => { results.push([cond ? "PASS" : "FAIL", name + (cond ? "" : " :: " + extra)]); if (!cond) failed++; };

// Recording jsPDF stub, injected in place of the CDN script
const JSPDF_STUB = `(()=>{
  window.__pdf = { saves: [], tables: [], texts: [] };
  function jsPDF(o){
    const portrait = !o || o.orientation !== "landscape", self = this; let pages = 1;
    const W = portrait ? 210 : 297, H = portrait ? 297 : 210;
    this.internal = { pageSize: { getWidth: () => W, getHeight: () => H }, getCurrentPageInfo: () => ({ pageNumber: pages }), getNumberOfPages: () => pages };
    for (const m of ["addImage","setFont","setFontSize","setTextColor","setFillColor","setDrawColor","line","rect"]) this[m] = () => this;
    this.text = (t) => { (window.__pdf.texts).push(String(t)); return this; };
    this.addPage = () => { pages++; return this; };
    this.autoTable = (opts) => { self.lastAutoTable = { finalY: 100 }; if (self === window.__pdf.cur) window.__pdf.tables.push({ head: opts.head, body: opts.body }); };
    this.save = (n) => { window.__pdf.saves.push(n); };
    window.__pdf.cur = this;
  }
  window.jspdf = { jsPDF };
})();`;

(async () => {
  const tailwindCss = await require("./tw-local.js")(root);
  const server = new Server();
  for (const k of ["pgcs_income_years_v1", "pgcs_payment_audit_v1"]) server.t.app_state.set(k, { key: k, value: [], version: 1, created_at: new Date().toISOString() + "0000" + k.length, updated_at: new Date().toISOString() });
  const web = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(q.url.split("?")[0]).replace(/^\/$/, "/index.html")); if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { "Content-Type": mime[path.extname(f)] || "application/octet-stream" }); r.end(fs.readFileSync(f)); }).listen(0);
  await new Promise(r => web.on("listening", r));
  const base = "http://127.0.0.1:" + web.address().port + "/index.html";
  const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Dhaka", reducedMotion: "reduce" });
  await ctx.clock.setFixedTime(new Date("2026-11-15T12:00:00+06:00"));
  await ctx.route("**/rest/v1/**", async route => { const q = route.request(), h = q.headers(); const res = await server.handle(q.url(), { method: q.method(), headers: { Prefer: h.prefer || "" }, body: q.postData() || undefined }); await route.fulfill({ status: res.status, body: await res.text(), contentType: "application/json" }); });
  await ctx.route(/cdn\.tailwindcss/, route => route.fulfill({ status: 200, contentType: "text/javascript", body: `(()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(tailwindCss)};document.head.appendChild(s)})()` }));
  await ctx.route(/cdn\.jsdelivr|cdnjs/, route => { const u = route.request().url(); const js = /chart/.test(u) ? "window.Chart=class{constructor(){}destroy(){}};" : /xlsx/.test(u) ? "window.XLSX={utils:{}};" : /autotable/.test(u) ? "" : /jspdf/.test(u) ? JSPDF_STUB : ""; route.fulfill({ status: 200, contentType: "text/javascript", body: js }); });
  const P = await ctx.newPage(); const errs = [];
  P.on("pageerror", e => errs.push(e.message));
  P.on("dialog", d => d.accept());
  try {
    await P.goto(base); await P.waitForFunction(() => window.__appReady === true, null, { timeout: 15000 });
    await P.selectOption("#login-user", "PGCS-2105"); await P.fill("#login-pass", "pgcs1234"); await P.click("#loginForm button:has-text('Login')"); await P.waitForSelector("#app:not(.hidden)");
    ok("App boots with no page error", errs.length === 0, errs.join("|"));
    await P.click("#nav-reports"); await P.waitForTimeout(200);
    const reports = await P.evaluate(() => [...document.querySelectorAll("#report-select option")].map(o => o.value));
    ok("Reports dropdown lists all 4 reports", reports.length === 4, JSON.stringify(reports));
    const fys = await P.evaluate(() => [...document.querySelectorAll("#report-fy-select option")].map(o => o.value));
    for (const rep of reports) for (const fy of fys) {
      await P.selectOption("#report-select", rep); await P.evaluate(() => renderReportFilters()); await P.selectOption("#report-fy-select", fy);
      await P.evaluate(() => { renderReportFilters(); renderReportPreview(); window.__pdf.saves.length = 0; window.__pdf.tables.length = 0; window.__toasts = []; });
      const toast = await P.evaluate(() => { let t = ""; const orig = window.toast; window.toast = m => { t = m; }; try { downloadReportPDF(); } catch (e) { t = "THROW " + e.message; } window.toast = orig; return t; });
      const saved = await P.evaluate(() => window.__pdf.saves.slice());
      ok(`PDF export OK: report=${rep} FY=${fy}`, saved.length === 1 && !/failed|THROW|not defined/i.test(toast), `toast=${toast} saved=${saved}`);
    }
    // ---- Members & Due PDF is a SUMMARY (6 columns, no per-installment detail columns)
    await P.selectOption("#report-select", "members-due"); await P.selectOption("#report-fy-select", "All");
    const md = await P.evaluate(() => { renderReportFilters(); window.__pdf.tables.length = 0; downloadReportPDF(); return { t: window.__pdf.tables.slice(), n: reportMembersDueData().insts.length }; });
    ok("Members & Due PDF: summary header only (6 columns, installment detail columns absent)", md.t.length === 1 && md.t[0].head[0].length === 6 && md.n > 6 && md.t[0].body.every(r => r.length === 6), JSON.stringify(md.t[0] && md.t[0].head));
    // ---- Annual Summary: preview + PDF month-wise due text
    await P.selectOption("#report-select", "annual-summary"); await P.selectOption("#report-fy-select", "All");
    const an = await P.evaluate(() => { renderReportFilters(); renderReportPreview(); window.__pdf.tables.length = 0; downloadReportPDF();
      const { rows } = reportAnnualSummaryData(); const prevRows = [...document.querySelectorAll("#report-preview tbody tr")].map(tr => tr.children[3].textContent.trim());
      return { rows: rows.map(r => ({ mid: r.m.mid, due: r.due, text: r.dueText })), prevRows, pdf: window.__pdf.tables[0].body.map(b => b[4]), mids: rows.map(r => r.m.mid) }; });
    const dueRows = an.rows.filter(r => r.due > 0), multi = dueRows.filter(r => /, /.test(r.text.split(" — ")[0])), single = dueRows.filter(r => !/, /.test(r.text));
    const fmtRe = /^[A-Za-z]+\/\d{2} Payment Due \(\d+\/-\)$/;
    ok("Annual Summary: test data has single- and multi-month due members", single.length > 0 && multi.length > 0, `single=${single.length} multi=${multi.length}`);
    ok("Annual Summary: single-month due is exactly 'Month/YY Payment Due (N/-)'", single.every(r => fmtRe.test(r.text)) && single.length >= 0, JSON.stringify(single.slice(0, 2)));
    ok("Annual Summary: multi-month due is comma-separated and ends with the total", multi.every(r => { const [list, tot] = r.text.split(" — Total Due: "); const parts = list.split(", "); const sum = parts.reduce((a, p) => a + Number(p.match(/\((\d+)\/-\)/)[1]), 0); return parts.every(p => fmtRe.test(p)) && tot === sum + "/-" && sum === r.due; }), JSON.stringify(multi.slice(0, 2)));
    ok("Annual Summary: no-due members keep '—' in preview and 'No due' in PDF", an.rows.every((r, k) => r.due > 0 || (an.prevRows[k] === "—" && an.pdf[k] === "No due")));
    ok("Annual Summary: preview and PDF show the same due text", an.rows.every((r, k) => r.due === 0 || (an.prevRows[k] === r.text && an.pdf[k] === r.text)));
    // deterministic sample incl. 'November/26 Payment Due (2000/-)'
    const fx = await P.evaluate(() => [annualDueText([{ key: "Nov", due: "2026-11-25", outstanding: 2000 }]), annualDueText([{ key: "Oct", due: "2026-10-25", outstanding: 2000 }, { key: "Nov", due: "2026-11-25", outstanding: 2000 }]), annualDueText([])]);
    ok("annualDueText: November/26 Payment Due (2000/-)", fx[0] === "November/26 Payment Due (2000/-)", fx[0]);
    ok("annualDueText: two months -> comma list + total 4000/-", fx[1] === "October/26 Payment Due (2000/-), November/26 Payment Due (2000/-) — Total Due: 4000/-", fx[1]);
    ok("annualDueText: no due -> empty", fx[2] === "");
    ok("No page errors during all report flows", errs.length === 0, errs.join("|"));
  } catch (e) { console.log("ABORTED:", e.message); ok("Completed", false, e.message); }
  await browser.close(); web.close();
  for (const [r, n] of results) console.log(r, "-", n);
  console.log(`${results.filter(r => r[0] === "PASS").length}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
