// VV DOUBLE · 訂單訊息助理 · Cloud Function
// 網頁 → 這裡（Shopline token 在 Secret Manager，前端讀不到）→ Shopline Open API／退貨退款報表
// 資料庫 /ordermsg 只有這支程式讀寫（規則預設全鎖）；客人訊息內容不存資料庫，只存分類與處理狀態。
// 匯款資料只寫進退貨退款報表（Google 試算表），不存資料庫、不回傳給網頁。
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const C = require("./classify");
const { CATS, TEMPLATES, GROUPS, classify, plan, resolveShip, maskDigits, norm } = C;

const SHOPLINE_TOKEN = defineSecret("SHOPLINE_TOKEN"); // 與官網批次中心共用
admin.initializeApp();

const VERSION = "2026-12-16e";
const SL = "https://open.shopline.io/v1";
const TOOL = "ordermsg";
const MAX_AUTO_PER_SCAN = 20;
const TAB = "退貨退款";

const ALLOW_ORIGINS = ["https://yuu7073.github.io", "http://localhost", "http://127.0.0.1"];
function cors(req, res) {
  const origin = req.headers.origin || "";
  const ok = ALLOW_ORIGINS.some((o) => origin === o || origin.startsWith(o + ":"));
  res.set("Access-Control-Allow-Origin", ok ? origin : ALLOW_ORIGINS[0]);
  res.set("Vary", "Origin");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Access-Control-Max-Age", "3600");
}

const db = () => admin.database();
const isId = (s) => /^[a-f0-9]{24}$/.test(String(s || ""));

// ---------- 帳號（共用批次中心 /tools/roles 名單）----------
async function toolUser(req) {
  const m = /^Bearer (.+)$/.exec(req.get("Authorization") || "");
  if (!m) return null;
  let dec;
  try { dec = await admin.auth().verifyIdToken(m[1], true); } catch (e) { return null; }
  const snap = await db().ref(`/tools/roles/${dec.uid}`).get();
  if (!snap.exists()) return null;
  const r = snap.val() || {};
  if (r.disabled) return null;
  return { uid: dec.uid, email: dec.email || r.email || "", name: r.name || "", admin: !!r.admin, tools: r.tools || {} };
}

// ---------- 設定 ----------
const AUTO_KEYS = () => Object.keys(CATS).filter((k) => CATS[k].mode === "reply").concat(["refund_notice"]);
async function loadConfig() {
  const s = await db().ref("/ordermsg/config").get();
  const c = s.exists() ? s.val() : {};
  return { live: c.live === true, record: c.record === true, sheetId: c.sheetId || "", auto: c.auto || {}, templates: c.templates || {} };
}
function cleanConfig(b) {
  const out = { live: b.live === true, record: b.record === true, sheetId: "", auto: {}, templates: {} };
  const m = String(b.sheetId || "").match(/(?:\/d\/)?([A-Za-z0-9_-]{25,})/);
  if (m) out.sheetId = m[1];
  AUTO_KEYS().forEach((k) => { out.auto[k] = !!((b.auto || {})[k]); });
  Object.keys(TEMPLATES).forEach((k) => { out.templates[k] = norm((b.templates || {})[k]).slice(0, 3000); });
  return out;
}

// ---------- Shopline ----------
async function slFetch(path, opt = {}) {
  const headers = { Authorization: "Bearer " + SHOPLINE_TOKEN.value(), Accept: "application/json" };
  if (opt.json) { headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(opt.json); }
  const r = await fetch(SL + path, { method: opt.method || "GET", headers, body: opt.body });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch (e) { body = text; }
  return { status: r.status, body };
}
async function listConversations(page) {
  const r = await slFetch(`/conversations?platform=order_messages&per_page=50&page=${page}`);
  if (r.status !== 200) throw new Error("Shopline 讀取對話失敗（" + r.status + "）");
  return r.body || {};
}
async function getThread(convId, limit) {
  const r = await slFetch(`/conversations/${encodeURIComponent(convId)}/messages?platform=order_messages&limit=${limit || 12}`);
  if (r.status !== 200) throw new Error("Shopline 讀取訊息失敗（" + r.status + "）");
  return ((r.body || {}).items || []).map((it) => {
    const m = it.message || {};
    const c = m.content || {};
    return { id: it.id, note: it.type === "note", byMerchant: m.sender_type !== "User", at: m.created_at || "", type: c.text ? "text" : "image", text: c.text || "" };
  }).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)); // 由新到舊
}
// 客人最後連續傳的幾則（中間沒有店家回覆）合起來判斷
function trailingCustomer(thread) {
  const texts = []; let hasImage = false, lastId = "";
  for (const m of thread) { // 由新到舊
    if (m.note) continue;
    if (m.byMerchant) break;
    if (!lastId) lastId = m.id;
    if (m.type === "image") hasImage = true;
    if (m.text) texts.unshift(m.text);
  }
  return { text: texts.join("\n"), hasImage, lastId };
}
async function getOrder(orderId) {
  const r = await slFetch(`/orders/${encodeURIComponent(orderId)}`);
  return r.status === 200 ? r.body : null;
}
// 問出貨時間的，讀訂單內容分成現貨／預購／轉人工
async function shipOf(orderId) {
  try { const o = await getOrder(orderId); return o ? resolveShip(o) : { cat: "ship_other", why: "訂單讀取失敗" }; }
  catch (e) { return { cat: "ship_other", why: "訂單讀取失敗" }; }
}
async function sendOrderMessage(orderId, text) {
  const body = { text, is_private: false, trackable_type: "Order", trackable_id: orderId };
  const r = await slFetch(`/orders/${encodeURIComponent(orderId)}/messages`, { method: "POST", json: body });
  const ok = r.status >= 200 && r.status < 300;
  return { ok, status: r.status, detail: ok ? "" : (typeof r.body === "string" ? r.body : JSON.stringify(r.body)).slice(0, 300), id: ok && r.body ? (r.body.id || "") : "" };
}

// ---------- 退貨退款報表（Google 試算表；要先把表共用給這支程式的服務帳號）----------
let _auth = null;
function gauth() {
  if (!_auth) { const { GoogleAuth } = require("google-auth-library"); _auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/spreadsheets"] }); }
  return _auth;
}
async function gs(method, sheetId, path, data) {
  const client = await gauth().getClient();
  const r = await client.request({ method, url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}${path}`, data });
  return r.data || {};
}
async function serviceEmail() {
  try { const c = await gauth().getCredentials(); if (c && c.client_email) return c.client_email; } catch (e) {}
  try { const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email", { headers: { "Metadata-Flavor": "Google" } }); return await r.text(); } catch (e) { return ""; }
}
async function sheetRows(sheetId) {
  const d = await gs("GET", sheetId, `/values/${encodeURIComponent(TAB + "!A2:M")}?valueRenderOption=UNFORMATTED_VALUE`);
  return (d.values || []).map((a, i) => C.sheetRow(a, i + 2)).filter((r) => r.orderNumber || r.items || r.bank);
}
// 寫在最後一筆資料的下一列（不用 append：整欄的核取方塊會讓它誤判表格範圍，寫到最底下）
async function sheetAppend(sheetId, arr, rows) {
  const next = Math.max(1, ...rows.map((r) => r.row || 0)) + 1;
  await gs("PUT", sheetId, `/values/${encodeURIComponent(`${TAB}!A${next}:M${next}`)}?valueInputOption=RAW`, { values: [arr] });
  return next;
}
async function sheetSet(sheetId, a1, values) {
  await gs("PUT", sheetId, `/values/${encodeURIComponent(TAB + "!" + a1)}?valueInputOption=RAW`, { values: [values] });
}
function nowTaipei() {
  return new Date().toLocaleString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 16).replace(/-/g, "/");
}
// 把一則退貨申請／匯款資料寫進報表。回傳 "added"｜"updated"｜"exists"
async function recordToSheet(cfg, rows, it, text, cat) {
  const p = C.parseReturn(text);
  const orderNumber = String(it.orderNumber || ""), orderId = String(it.orderId || ""), msgId = String(it.msgId || "");
  if (msgId && rows.some((r) => r.msgId === msgId)) return "exists";
  if (cat === "refund_info") {
    const mine = rows.filter((r) => r.orderNumber === orderNumber && !r.refunded);
    const target = mine.filter((r) => !r.bank && r.row).pop();
    if (target) {
      await sheetSet(cfg.sheetId, `E${target.row}:F${target.row}`, [target.method || p.method || "匯款", p.bank || norm(text)]);
      target.bank = "x"; return "updated";
    }
    const n1 = await sheetAppend(cfg.sheetId, [nowTaipei(), orderNumber, "", "", p.method || "匯款", p.bank || norm(text), "", false, "", "", "只收到匯款資料", orderId, msgId], rows);
    rows.push(C.sheetRow([nowTaipei(), orderNumber, "", "", "匯款", "x", "", false, "", "", "", orderId, msgId], n1));
    return "added";
  }
  const n2 = await sheetAppend(cfg.sheetId, [nowTaipei(), orderNumber, p.items, p.reason, p.method, p.bank, "", false, "", "", "", orderId, msgId], rows);
  rows.push(C.sheetRow([nowTaipei(), orderNumber, p.items, p.reason, p.method, p.bank ? "x" : "", "", false, "", "", "", orderId, msgId], n2));
  return "added";
}

async function addLog(e) { await db().ref("/ordermsg/log").push(Object.assign({ at: Date.now() }, e)); }
async function getStates(ids) {
  const out = {};
  const snaps = await Promise.all(ids.map((id) => db().ref(`/ordermsg/state/${id}`).get()));
  snaps.forEach((s, i) => { if (s.exists()) out[ids[i]] = s.val(); });
  return out;
}

// 一則客人訊息 → 類別＋處理方式（會視類別去讀訂單或報表）
async function decide(base, it, cfg, lazyRows) {
  let cat = base.cat, vars = null, why = "";
  if (cat === "ship_time" || cat === "ship_preorder") { const sh = await shipOf(it.order_id || it.id); cat = sh.cat; vars = sh.vars || null; why = sh.why || ""; }
  if (cat === "refund_status" || cat === "refund_wait" || cat === "refund_done") {
    if (!cfg.sheetId) { cat = "refund_status"; why = "還沒設定報表"; }
    else { try { const lk = C.refundLookup(await lazyRows(), it.order_number); cat = lk.cat; vars = lk.vars || null; why = lk.why || ""; } catch (e) { cat = "refund_status"; why = "報表讀取失敗"; } }
  }
  const p = plan(cat, cfg, vars);
  if (why && !p.why) p.why = why;
  return p;
}

// ---------- 掃描：判斷新進的客人訊息；開了自動才會送出／登記 ----------
async function runScan(by) {
  const cfg = await loadConfig();
  const data = await listConversations(1);
  const items = (data.items || []).filter((it) => it.last_message && it.last_message.sender_type === "User");
  const state = await getStates(items.map((it) => it.id));
  let _rows = null; const lazyRows = async () => { if (!_rows) _rows = await sheetRows(cfg.sheetId); return _rows; };
  const out = { checked: 0, sent: 0, dry: 0, human: 0, skip: 0, failed: 0, recorded: 0, notified: 0, pendingNotice: 0 };
  for (const it of items) {
    const lm = it.last_message;
    const st = state[it.id];
    if (st && st.lastMsgId === lm.id) continue; // 這一則已經處理過
    out.checked++;
    let base = { cat: "other" }, text = lm.value || "";
    try {
      const tr = trailingCustomer(await getThread(it.id, 12));
      text = tr.text || text;
      base = tr.hasImage && !tr.text ? { cat: "image" } : classify({ type: "text", text });
      if (tr.hasImage && base.cat === "other") base = { cat: "image" };
    } catch (e) { base = classify({ type: lm.type, text }); }
    const p = await decide(base, it, cfg, lazyRows);
    let rec = "";
    if (cfg.record && cfg.sheetId && (p.cat === "return_form" || p.cat === "refund_info")) {
      try { rec = await recordToSheet(cfg, await lazyRows(), { orderNumber: it.order_number, orderId: it.order_id || it.id, msgId: lm.id }, text, p.cat); if (rec !== "exists") out.recorded++; }
      catch (e) { rec = "failed"; console.error("record", e.message); }
    }
    let act = p.mode === "skip" ? "skip" : p.mode === "human" ? "human" : "dry";
    let status = 0;
    if (p.mode === "reply" && p.auto && out.sent < MAX_AUTO_PER_SCAN) {
      const r = await sendOrderMessage(it.order_id || it.id, p.text);
      status = r.status; act = r.ok ? "sent" : "failed";
    }
    out[act]++;
    await db().ref(`/ordermsg/state/${it.id}`).set({ lastMsgId: lm.id, msgAt: lm.created_at || "", cat: p.cat, bank: !!base.bank, act, rec, at: Date.now(), orderNumber: it.order_number || "" });
    await addLog({ convId: it.id, orderNumber: it.order_number || "", cat: p.cat, act, rec, by: by || "排程", status });
  }
  // 助理在報表勾了「已退款」→ 通知客人
  if (cfg.sheetId) {
    try {
      const pend = C.pendingNotices(await lazyRows());
      out.pendingNotice = pend.length;
      if (cfg.live && cfg.auto.refund_notice) {
        for (const r of pend.slice(0, MAX_AUTO_PER_SCAN)) {
          const np = C.noticePlan(r, cfg);
          if (!np.ok) continue;
          const s = await sendOrderMessage(r.orderId, np.text);
          if (s.ok) { await sheetSet(cfg.sheetId, `J${r.row}`, [nowTaipei()]); out.notified++; out.pendingNotice--; }
          await addLog({ convId: r.orderId, orderNumber: r.orderNumber, cat: "refund_notice", act: s.ok ? "sent" : "failed", by: by || "排程", status: s.status });
        }
      }
    } catch (e) { console.error("notice", e.message); }
  }
  await db().ref("/ordermsg/meta").update({ lastScanAt: Date.now(), lastScan: out });
  return out;
}

const SLABEL = { pending: "處理中", confirmed: "已確認", completed: "已完成", cancelled: "已取消", removed: "已刪除" };
const DLABEL = { pending: "備貨中", shipping: "發貨中", shipped: "已發貨", arrived: "已到達", collected: "已取貨", returned: "已退貨", returning: "退貨中" };
const PLABEL = { pending: "未付款", completed: "已付款", failed: "付款失敗", expired: "逾期未付", refunding: "退款中", refunded: "已退款", partially_refunded: "部分退款" };

// ---------- 主程式 ----------
exports.ordermsg = onRequest(
  { region: "asia-east1", memory: "512MiB", timeoutSeconds: 180, cors: false, secrets: [SHOPLINE_TOKEN] },
  async (req, res) => {
    cors(req, res);
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    const body = req.body || {};
    const action = String(body.action || "");
    if (action === "version") return res.json({ version: VERSION, sha: "__GIT_SHA__" });

    const user = await toolUser(req);
    if (!user) return res.status(401).json({ error: "請先登入" });
    if (!user.admin && !user.tools[TOOL]) return res.status(403).json({ error: "這個帳號沒有這個工具的權限" });
    const adminOnly = () => { if (!user.admin) { const e = new Error("只有管理者可以操作"); e.code = 403; throw e; } };

    try {
      switch (action) {
        case "me":
          return res.json({ ok: true, user: { email: user.email, name: user.name, admin: user.admin } });

        // 對話列表：內容即時向 Shopline 讀，不存資料庫
        case "list": {
          const page = Math.min(Math.max(parseInt(body.page, 10) || 1, 1), 200);
          const [data, cfg] = await Promise.all([listConversations(page), loadConfig()]);
          const state = await getStates((data.items || []).filter((it) => it.last_message && it.last_message.sender_type === "User").map((it) => it.id));
          let _rows = null; const lazyRows = async () => { if (!_rows) _rows = await sheetRows(cfg.sheetId); return _rows; };
          const items = await Promise.all((data.items || []).map(async (it) => {
            const lm = it.last_message || {};
            const fromCustomer = lm.sender_type === "User";
            const st = state[it.id] && state[it.id].lastMsgId === lm.id ? state[it.id] : null;
            const o = { id: it.id, orderId: it.order_id || it.id, orderNumber: it.order_number || "", at: lm.created_at || "", msgId: lm.id || "", fromCustomer, type: lm.type || "text",
              text: fromCustomer ? maskDigits(lm.value || "") : String(lm.value || ""), cat: "", label: "", mode: "", why: "", auto: false, reply: "", act: st ? st.act : "", rec: st ? (st.rec || "") : "" };
            if (!fromCustomer) return o;
            const done = st && (st.act === "sent" || st.act === "handled");
            const base = st ? { cat: st.cat, bank: st.bank } : classify({ type: lm.type, text: lm.value });
            const p = done ? plan(base.cat, cfg, null) : await decide(base, it, cfg, lazyRows);
            return Object.assign(o, { cat: p.cat, label: p.label, mode: p.mode, why: p.why, auto: p.auto, reply: p.mode === "reply" ? p.text : "" });
          }));
          const meta = (await db().ref("/ordermsg/meta").get()).val() || {};
          return res.json({ ok: true, items, page, total: (data.pagination || {}).total_count || 0, live: cfg.live, record: cfg.record, hasSheet: !!cfg.sheetId, lastScanAt: meta.lastScanAt || 0, pendingNotice: (meta.lastScan || {}).pendingNotice || 0 });
        }

        // 單一對話最近幾則＋訂單摘要（不含姓名、電話、地址）
        case "detail": {
          const id = String(body.id || "");
          if (!isId(id)) return res.status(400).json({ error: "對話編號不對" });
          const oid = isId(body.orderId) ? String(body.orderId) : id;
          const [th, o] = await Promise.all([getThread(id, 30), getOrder(oid).catch(() => null)]);
          let order = null;
          if (o) {
            const sh = resolveShip(o);
            order = {
              number: o.order_number || "", createdAt: o.created_at || "", status: SLABEL[o.status] || o.status || "",
              delivery: DLABEL[(o.order_delivery || {}).status] || "", deliveryName: (((o.order_delivery || {}).name_translations) || {})["zh-hant"] || "",
              payment: PLABEL[(o.order_payment || {}).status] || "", total: ((o.total || {}).label) || "",
              ship: sh.cat === "ship_preorder" ? "預購" : sh.cat === "ship_time" ? "現貨" : "", shipDate: (sh.vars || {})["預計出貨日"] || "",
              items: (o.subtotal_items || []).slice(0, 40).map((x) => {
                const note = norm(((x.preorder_note_translations || {})["zh-hant"]) || "");
                const pre = Number(x.preorder_quantity) > 0 && /預購/.test(note);
                const dm = note.match(/(\d{4})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})/);
                return { name: norm(((x.title_translations || {})["zh-hant"]) || ""), qty: Number(x.quantity) || 1, pre, date: pre && dm ? `${Number(dm[2])}/${Number(dm[3])}` : "" };
              }),
            };
          }
          return res.json({ ok: true, order, thread: th.map((m) => ({ at: m.at, note: m.note, byMerchant: m.byMerchant, type: m.type, text: m.byMerchant ? m.text : maskDigits(m.text) })) });
        }

        // 送出一則回覆
        case "send": {
          const orderId = String(body.orderId || "");
          const text = norm(body.text);
          if (!isId(orderId)) return res.status(400).json({ error: "訂單編號不對" });
          if (!text || text.length > 3000) return res.status(400).json({ error: "回覆內容是空的或太長" });
          const r = await sendOrderMessage(orderId, text);
          await addLog({ convId: orderId, orderNumber: String(body.orderNumber || ""), cat: String(body.cat || ""), act: r.ok ? "sent" : "failed", by: user.email, status: r.status });
          if (r.ok && body.msgId) await db().ref(`/ordermsg/state/${orderId}`).update({ lastMsgId: String(body.msgId), act: "sent", at: Date.now() });
          return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, id: r.id } : { error: "Shopline 沒有收下這則回覆（" + r.status + "）", detail: r.detail });
        }

        // 標成已處理（不用回、或已在別處處理）
        case "handled": {
          const id = String(body.id || "");
          if (!isId(id) || !body.msgId) return res.status(400).json({ error: "對話編號不對" });
          await db().ref(`/ordermsg/state/${id}`).update({ lastMsgId: String(body.msgId), cat: String(body.cat || "other"), act: "handled", at: Date.now(), orderNumber: String(body.orderNumber || "") });
          await addLog({ convId: id, orderNumber: String(body.orderNumber || ""), cat: String(body.cat || ""), act: "handled", by: user.email, status: 0 });
          return res.json({ ok: true });
        }

        // 把這則退貨申請／匯款資料登記到報表
        case "record": {
          const id = String(body.id || "");
          if (!isId(id)) return res.status(400).json({ error: "對話編號不對" });
          const cfg = await loadConfig();
          if (!cfg.sheetId) return res.status(400).json({ error: "還沒設定退貨退款報表" });
          const tr = trailingCustomer(await getThread(id, 12));
          if (!tr.text) return res.status(400).json({ error: "這則沒有文字可以登記" });
          const base = classify({ type: "text", text: tr.text });
          const cat = base.cat === "refund_info" ? "refund_info" : "return_form";
          const rows = await sheetRows(cfg.sheetId);
          const result = await recordToSheet(cfg, rows, { orderNumber: String(body.orderNumber || ""), orderId: isId(body.orderId) ? String(body.orderId) : id, msgId: tr.lastId }, tr.text, cat);
          await db().ref(`/ordermsg/state/${id}`).update({ rec: result });
          await addLog({ convId: id, orderNumber: String(body.orderNumber || ""), cat, act: "recorded", rec: result, by: user.email, status: 0 });
          return res.json({ ok: true, result });
        }

        // 報表摘要（不回傳匯款資料內容）
        case "refunds": {
          const cfg = await loadConfig();
          if (!cfg.sheetId) return res.json({ ok: true, hasSheet: false, rows: [] });
          const rows = await sheetRows(cfg.sheetId);
          return res.json({ ok: true, hasSheet: true, url: `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit`, autoNotice: cfg.live && !!cfg.auto.refund_notice,
            rows: rows.slice(-300).reverse().map((r) => {
              const np = r.refunded && !r.notified ? C.noticePlan(r, cfg) : null;
              return { row: r.row, at: r.at, orderNumber: r.orderNumber, items: r.items.slice(0, 80), method: r.method, hasBank: !!r.bank, amount: r.amount, refunded: r.refunded, refundDate: r.refundDate, notified: r.notified, noticeWhy: np && !np.ok ? np.why : "" };
            }) });
        }

        case "config": {
          const cfg = await loadConfig();
          return res.json({ ok: true, config: cfg, cats: CATS, templates: TEMPLATES, short: C.TPL_SHORT, groups: GROUPS, autoKeys: AUTO_KEYS(), sheetUrl: cfg.sheetId ? `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit` : "" });
        }

        case "saveConfig": {
          adminOnly();
          const c = cleanConfig(body.config || {});
          const before = await loadConfig();
          await db().ref("/ordermsg/config").set(Object.assign(c, { updatedAt: Date.now(), updatedBy: user.email }));
          await addLog({ convId: "", orderNumber: "", cat: "", act: c.live && !before.live ? "config-live" : "config", by: user.email, status: 0 });
          return res.json({ ok: true, config: c });
        }

        // 檢查報表連不連得上（管理者）
        case "sheetCheck": {
          adminOnly();
          const cfg = await loadConfig();
          const email = await serviceEmail();
          if (!cfg.sheetId) return res.json({ ok: true, email, connected: false, why: "還沒設定報表" });
          try { const rows = await sheetRows(cfg.sheetId); return res.json({ ok: true, email, connected: true, rows: rows.length }); }
          catch (e) { return res.json({ ok: true, email, connected: false, why: String(e.message || e).slice(0, 160) }); }
        }

        case "scan": {
          adminOnly();
          return res.json({ ok: true, result: await runScan(user.email) });
        }

        case "log": {
          const s = await db().ref("/ordermsg/log").orderByKey().limitToLast(500).get();
          const rows = []; s.forEach((ch) => { rows.push(ch.val()); });
          const meta = (await db().ref("/ordermsg/meta").get()).val() || {};
          return res.json({ ok: true, rows: rows.reverse(), meta });
        }

        default:
          return res.status(400).json({ error: "不認得的動作" });
      }
    } catch (e) {
      if (e.code !== 403) console.error(action, e);
      return res.status(e.code === 403 ? 403 : 500).json({ error: String(e.message || e) });
    }
  }
);

// 每 10 分鐘掃一次。自動發送、自動登記預設都關閉：沒打開之前只記錄「會怎麼處理」。
exports.ordermsgScan = onSchedule(
  { schedule: "every 10 minutes", region: "asia-east1", timeZone: "Asia/Taipei", memory: "512MiB", timeoutSeconds: 240, secrets: [SHOPLINE_TOKEN] },
  async () => { try { console.log("scan", JSON.stringify(await runScan("排程"))); } catch (e) { console.error("scan failed", e); } }
);
