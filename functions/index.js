// VV DOUBLE · 訂單訊息助理 · Cloud Function
// 網頁 → 這裡（Shopline token 在 Secret Manager，前端讀不到）→ Shopline Open API／退貨退款報表
// 資料庫 /ordermsg 只有這支程式讀寫（規則預設全鎖）；客人訊息內容不存資料庫，只存分類與處理狀態。
// 匯款資料只寫進退貨退款報表（Google 試算表），不存資料庫、不回傳給網頁。
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const C = require("./classify");
const AI = require("./ai");
const { CATS, TEMPLATES, GROUPS, classify, plan, resolveShip, maskDigits, norm } = C;

const SHOPLINE_TOKEN = defineSecret("SHOPLINE_TOKEN"); // 與官網批次中心共用
const ANTHROPIC_KEY = defineSecret("ANTHROPIC_KEY"); // 與官網批次中心共用；AI 判讀用
admin.initializeApp();

const VERSION = "2026-12-24b";
const RULES_V = 18; // 判斷規則改版時加一：還沒處理的訊息會用新規則重新判一次
const SL = "https://open.shopline.io/v1";
const TOOL = "ordermsg";
const PERMS = ["config", "auto", "scan"]; // /ordermsg/perm/<uid> 可以開的三項
const MAX_AUTO_PER_SCAN = 20;
const MAX_AI_PER_SCAN = 24;
const MAX_AI_TRY = 3; // AI 沒回應時，隔一輪再問，最多問幾次

// ---------- AI 判讀（只比對，不影響回覆）----------
const aiKey = () => { try { return ANTHROPIC_KEY.value() || ""; } catch (e) { return ""; } };
// 請 AI 判讀一次客人發話。任何錯誤都只回 { err }，不往外丟
async function aiJudge(tr, text, cfg) {
  const key = aiKey();
  if (!key) return { err: "沒有設定 AI 金鑰" };
  try {
    const a = await AI.judge(key, { text, prev: (tr && tr.prev) || "", hasImage: !!(tr && tr.hasImage), history: (tr && tr.history) || [], extra: customForAI(cfg) });
    return { cat: a.cat, lines: a.lines || [], method: a.method || "", more: !!a.more, upset: !!a.upset, usage: a.usage };
  } catch (e) { return { err: String(e.message || e).slice(0, 200) }; }
}
// 退貨申請拆欄位：AI 有把每一行分好就用 AI 的分法（內容都取自原文），沒有就用規則；AI 沒分到匯款資料但規則有抓到，補回來
function parseForm(text, labels) {
  const pr = C.parseReturn(text);
  const pa = labels && labels.lines && labels.lines.length ? AI.parseWithLabels(text, labels.lines, labels.method) : null;
  if (!pa) return pr;
  if (!pa.bank && pr.bank) { pa.bank = pr.bank; if (!pa.method) pa.method = pr.method; }
  if (!pa.items && pr.items) pa.items = pr.items;
  if (!pa.reason && pr.reason) pa.reason = pr.reason;
  if (!pa.method && pr.method) pa.method = pr.method;
  return pa;
}
// 退貨申請有沒有寫退款方式：欄位拆得出來就算有；客人把說明的括號留著、後面才寫的也算
function formMethod(text, labels) {
  const m = parseForm(text, labels).method;
  if (m) return m;
  const line = norm(text).split("\n").filter((l) => /退款方式|退費方式/.test(l)).map((l) => l.replace(/[(（][^()（）]*[)）]/g, " ")).join(" ");
  return line ? C.pickRefundMethod(line) || "" : "";
}
// 規則認不出來（或只當成客套）的類別：AI 判得出來時，改用 AI 的類別帶建議給客服
const VAGUE = ["other", "answer", "return_other", "ship_other", "after_notice", "closing", "thanks"];
const AI_NO_ADOPT = ["other", "answer", "multi", "closing"];
// 照 AI 的類別帶入時給客服看的說明
function useNote(ruleCat, aiCat, cfg) {
  const lb = C.labelOf(aiCat, cfg);
  return VAGUE.indexOf(ruleCat) >= 0 ? "規則認不出來，照 AI 判的「" + lb + "」帶入，請確認" : "規則判「" + C.labelOf(ruleCat, cfg) + "」，但符合自訂情境，照 AI 判的「" + lb + "」帶入，請確認";
}
// 規則和 AI 的判斷合起來：回傳實際要用的類別、要不要擋自動回覆、給客服看的說明
function gateOf(base, ai, cfg) {
  if (!ai) return { eff: base, hold: false, note: "" };
  if (ai.err) return { eff: base, hold: true, note: "AI 還沒判讀，先不自動回" };
  const same = AI.agree(base.cat, ai.cat);
  if (same) return { eff: base, hold: false, note: "", same: true };
  const aiLabel = C.labelOf(ai.cat, cfg), aiCat = C.catOf(ai.cat, cfg);
  // 客服自訂的情境只有 AI 認得：AI 判到就帶入它的範本給客服確認（自訂情境一律不自動送、不自動登記）
  if ((aiCat && aiCat.custom) || (VAGUE.indexOf(base.cat) >= 0 && AI_NO_ADOPT.indexOf(ai.cat) < 0 && aiCat))
    return { eff: Object.assign({}, base, { cat: ai.cat }), hold: true, use: true, same: false, note: useNote(base.cat, ai.cat, cfg) };
  return { eff: base, hold: true, same: false, note: "AI 判成「" + aiLabel + "」，和規則不一樣，請確認" };
}
// 一串訊息（由新到舊）裡最近一次客人發話：連續的客人訊息、客服在那之前說的上一句、客服後來怎麼回
function lastCustomerTurn(thread) {
  const pub = thread.filter((m) => !m.note);
  let i = 0; let after = "";
  while (i < pub.length && pub[i].byMerchant) { after = pub[i].text || after; i++; }
  const parts = []; const texts = []; let hasImage = false, at = "", imgs = 0;
  while (i < pub.length && !pub[i].byMerchant) { const m = pub[i]; if (!at) at = m.at; if (isImg(m)) { hasImage = true; imgs++; } if (m.text) texts.unshift(m.text); parts.unshift({ type: m.type, text: m.text || "" }); i++; }
  const prev = i < pub.length ? (pub[i].text || "") : "";
  return parts.length ? { text: texts.join("\n"), parts, hasImage, imgs, prev, after, at, history: historyOf(pub.slice(i + 1)) } : null;
}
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
const AUTO_KEYS = () => Object.keys(CATS).filter((k) => CATS[k].mode === "reply").concat(["refund_notice", "pickup_remind", "overdue_notice"]);
// 回覆規則圖的資料另外放一個節點：自訂情境、刪除（可還原）、改過的名稱、客服確認。存設定時不會動到這裡
//   v：任何變動加一（還沒處理的訊息會重新判一次）；av：會影響 AI 判讀的變動才加一（自訂情境的名稱、說明、增減）
const SCN_GROUPS = ["ship", "return", "order", "product", "misc"];
const isCustomKey = (k) => /^c_[a-f0-9]{8}$/.test(String(k || ""));
async function loadScn() {
  const s = await db().ref("/ordermsg/scn").get();
  const v = (s.exists() && s.val()) || {};
  return { custom: v.custom || {}, off: v.off || {}, names: v.names || {}, tpl: v.tpl || {}, review: v.review || {}, hand: v.hand || {}, guard: v.guard || {}, v: v.v || 0, av: v.av || 0 };
}
// 交給 AI 的自訂類別：只給還在用的，說明是「名稱＋客人會說什麼」
function customForAI(cfg) {
  const scn = (cfg && cfg.scn) || {}, cu = scn.custom || {};
  return Object.keys(cu).filter((id) => isCustomKey(id) && cu[id] && !(scn.off || {})[id]).map((id) => [id, cu[id].name + "。客人會說：" + cu[id].trig]);
}
// 新增的範本在資料庫裡還沒有那一欄時，用預設內容；存過（就算清空）就照資料庫的
function withTplDefault(t) { const out = Object.assign({}, t || {}); Object.keys(C.TPL_DEFAULT).forEach((k) => { if (out[k] === undefined || out[k] === null) out[k] = C.TPL_DEFAULT[k]; }); return out; }
async function loadConfig() {
  const [s, scn] = await Promise.all([db().ref("/ordermsg/config").get(), loadScn()]);
  const c = s.exists() ? s.val() : {};
  return { live: c.live === true, record: c.record === true, sheetId: c.sheetId || "", auto: c.auto || {}, templates: withTplDefault(c.templates), remindDay: remindDayOf(c.remindDay),
    shipDays: shipDaysOf(c.shipDays), openers: C.listOf(c.openers), closers: C.listOf(c.closers), ai: c.ai !== false, scn };
}
// 給畫面用的設定：類別名稱套上改過的名字，自訂情境併進類別、群組、可改分類的清單
function configView(cfg) {
  const scn = cfg.scn, cats = {}, short = Object.assign({}, C.TPL_SHORT), noticeLabels = {};
  Object.keys(CATS).forEach((k) => { const c = C.catOf(k, cfg); cats[k] = Object.assign({ label: C.labelOf(k, cfg), mode: c.mode }, c.tpl ? { tpl: c.tpl } : {}, c.op ? { op: c.op } : {}, c.own ? { own: true } : {}); if (c.own) short[k] = C.labelOf(k, cfg); });
  Object.keys(scn.custom).forEach((id) => { const c = C.catOf(id, cfg); cats[id] = { label: c.label, mode: c.mode, tpl: c.mode === "reply" ? id : "", custom: true }; short[id] = c.label; });
  Object.keys(C.NOTICE_LABEL).forEach((k) => { noticeLabels[k] = scn.names[k] || C.NOTICE_LABEL[k]; });
  const active = Object.keys(scn.custom).filter((id) => !scn.off[id]);
  const pub = Object.assign({}, cfg); delete pub.scn;
  return { ok: true, config: pub, cats, templates: TEMPLATES, short, groups: GROUPS.map((g) => Object.assign({}, g, { cats: g.cats.concat(active.filter((id) => scn.custom[id].group === g.key)) })), baseCats: C.BASE_CATS.concat(active),
    noticeLabels, autoKeys: AUTO_KEYS(), lineTags: C.LINE_TAGS, shipDayOptions: SHIP_DAYS, sheetUrl: cfg.sheetId ? `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit` : "",
    map: C.MAP, desc: C.DESC, scn: { custom: scn.custom, off: scn.off, names: scn.names, tpl: scn.tpl, review: scn.review, hand: scn.hand },
    guards: C.GUARDS.map((g) => ({ key: g.key, label: g.label, desc: g.desc, sw: !!g.sw, on: C.guardOn(g.key, cfg) })), scnApi: 3 };
}
const SHIP_DAYS = ["3-5", "5-7", "7-10"]; // 現貨出貨天數（工作天），客服可以隨時在工作台切換
const shipDaysOf = (v) => (SHIP_DAYS.indexOf(String(v)) >= 0 ? String(v) : SHIP_DAYS[0]);
const phrases = (v) => C.listOf(v).map((x) => x.slice(0, 40));
const remindDayOf = (v) => { const n = parseInt(v, 10); return n >= 1 && n <= 7 ? n : 5; }; // 到店後第幾天提醒取件
// 沒帶的欄位沿用原本的，不要被清掉（自動回覆的類別、範本現在在回覆規則圖上改，設定頁存檔不會帶）
function cleanConfig(b, before) {
  const out = { live: b.live === true, record: b.record === true, sheetId: "", auto: {}, templates: {}, remindDay: remindDayOf(b.remindDay),
    shipDays: b.shipDays == null ? before.shipDays : shipDaysOf(b.shipDays), openers: b.openers == null ? before.openers : phrases(b.openers), closers: b.closers == null ? before.closers : phrases(b.closers),
    ai: b.ai == null ? before.ai !== false : b.ai !== false }; // AI 把關：預設開；畫面沒有這個開關，舊頁面存檔不會動到它
  const m = String(b.sheetId || "").match(/(?:\/d\/)?([A-Za-z0-9_-]{25,})/);
  if (m) out.sheetId = m[1];
  const au = b.auto == null ? before.auto || {} : b.auto, tp = b.templates == null ? before.templates || {} : b.templates;
  AUTO_KEYS().forEach((k) => { out.auto[k] = !!au[k]; });
  // 送來的範本裡沒有的新範本（畫面是舊的、或根本沒送）：留原本的，不要洗成空白
  Object.keys(TEMPLATES).forEach((k) => { out.templates[k] = norm(tp[k] === undefined && C.TPL_DEFAULT[k] !== undefined ? (before.templates || {})[k] : tp[k]).slice(0, 3000); });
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
// 訊息附的圖片：只認 Shopline 自己圖床的網址，其他一律不帶到畫面上。網址不存進資料庫，每次都是現讀
const IMG_OK = /^https:\/\/img\.shoplineapp\.com\/media\/image_clips\/[0-9a-f]{24}\/[A-Za-z0-9._-]{1,40}(?:\?[A-Za-z0-9=&_.%-]{0,160})?$/;
function imgOf(m) { const a = (m && m.attachment) || {}; const u = String(a.image_url || ""); return a.type === "image" && IMG_OK.test(u) ? u : ""; }
const isImg = (m) => m.type === "image" || !!m.att; // 只傳圖，或文字連同圖片一起傳
async function getThread(convId, limit) {
  const r = await slFetch(`/conversations/${encodeURIComponent(convId)}/messages?platform=order_messages&limit=${limit || 12}`);
  if (r.status !== 200) throw new Error("Shopline 讀取訊息失敗（" + r.status + "）");
  return ((r.body || {}).items || []).map((it) => {
    const m = it.message || {};
    const c = m.content || {};
    return { id: it.id, note: it.type === "note", byMerchant: m.sender_type !== "User", at: m.created_at || "", type: c.text ? "text" : "image", text: c.text || "", img: imgOf(m), att: !!m.attachment };
  }).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)); // 由新到舊
}
// 客人最後連續傳的幾則（中間沒有店家回覆）合起來判斷
function trailingCustomer(thread) {
  const texts = [], parts = []; let hasImage = false, lastId = "", prev = "", prevAt = "", imgs = 0;
  let older = [];
  const pub = thread.filter((m) => !m.note);
  for (let i = 0; i < pub.length; i++) { // 由新到舊
    const m = pub[i];
    if (m.byMerchant) { prev = m.text || ""; prevAt = m.at || ""; older = pub.slice(i + 1); break; }
    if (!lastId) lastId = m.id;
    if (isImg(m)) { hasImage = true; imgs++; }
    if (m.text) texts.unshift(m.text);
    parts.unshift({ type: m.type, text: m.text || "" });
  }
  return { text: texts.join("\n"), hasImage, imgs, lastId, parts, prev, prevAt, history: historyOf(older) };
}
// 這次發話之前的最近幾則（由舊到新），給 AI 當前文；只留誰說的和文字
function historyOf(olderNewestFirst) {
  return (olderNewestFirst || []).slice(0, 6).reverse().map((m) => ({ who: m.byMerchant ? "客服" : "客人", text: m.text ? m.text + (m.att ? "（附圖片）" : "") : (isImg(m) ? "（圖片）" : "") })).filter((m) => m.text);
}
const baseOf = (tr) => C.classifyTurn({ parts: tr.parts, prev: tr.prev });
async function getOrder(orderId) {
  let r = await slFetch(`/orders/${encodeURIComponent(orderId)}`);
  if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 900)); r = await slFetch(`/orders/${encodeURIComponent(orderId)}`); } // Shopline 一時忙：等一下再讀一次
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

// 取消訂單：購物金、點數退回，註記是店家操作；不另外寄取消信（客人會收到我們的回覆）
async function cancelOrder(orderId) {
  const r = await slFetch(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: "PATCH", json: {
    cancelled_reason: { key: "other", message: "顧客於訂單訊息要求取消" }, revert_credits: { strategy: "revert" }, revert_member_points: { strategy: "revert" }, operated_by: "merchant", mail_notify: false } });
  const ok = r.status >= 200 && r.status < 300;
  return { ok, status: r.status, detail: ok ? "" : (typeof r.body === "string" ? r.body : JSON.stringify(r.body)).slice(0, 300) };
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
const REC_CATS = ["return_form", "refund_info", "sent_bank", "refund_method", "bank_ask"];
//   note 以「匯款資料」開頭＝帳號對不上：F 欄留空，免得助理照錯的帳號匯款
async function recordToSheet(cfg, rows, it, text, cat, note, labels) {
  const p = parseForm(text, labels);
  const badBank = /^匯款資料/.test(note || "");
  if (badBank) p.bank = "";
  const orderNumber = String(it.orderNumber || ""), orderId = String(it.orderId || ""), msgId = String(it.msgId || "");
  if (cat === "refund_method" || cat === "bank_ask") { // 客人只回了退款方式 → 寫進這張訂單還沒退款的那一列
    const m = C.pickRefundMethod(text); if (!m) return "failed";
    const target = rows.filter((r) => r.orderNumber === orderNumber && !r.refunded && r.row).pop();
    if (target) { if (target.method === m) return "exists"; await sheetSet(cfg.sheetId, `E${target.row}`, [m]); target.method = m; return "updated"; }
    const n0 = await sheetAppend(cfg.sheetId, [nowTaipei(), orderNumber, "", "", m, "", "", false, "", "", "只收到退款方式", orderId, msgId], rows);
    rows.push(C.sheetRow([nowTaipei(), orderNumber, "", "", m, "", "", false, "", "", "", orderId, msgId], n0));
    return "added";
  }
  if (msgId && rows.some((r) => r.msgId === msgId)) return "exists";
  if (cat === "refund_info" || cat === "sent_bank") {
    const mine = rows.filter((r) => r.orderNumber === orderNumber && !r.refunded);
    const target = mine.filter((r) => !r.bank && r.row).pop();
    if (target) {
      if (badBank) { if (target.note !== note) { await sheetSet(cfg.sheetId, `K${target.row}`, [note]); target.note = note; } return "updated"; }
      await sheetSet(cfg.sheetId, `E${target.row}:F${target.row}`, [p.method || "匯款", p.bank || norm(text)]);
      if (/^匯款資料/.test(target.note || "")) { await sheetSet(cfg.sheetId, `K${target.row}`, ["已重新提供匯款資料"]); target.note = ""; }
      target.bank = "x"; return "updated";
    }
    if (badBank) return "skipped"; // 只有一段對不上的匯款資料：先不登記，等客人重給
    const filled = mine.filter((r) => r.bank && r.row).pop();
    if (filled) { // 這張訂單還沒退款的那一列已經有匯款資料：一樣就不動，不一樣就更新同一列，不另外加一列
      const dg = (v) => C.half(String(v || "")).replace(/\D/g, "");
      const nb = p.bank || norm(text);
      if (filled.bank === "x" || dg(filled.bank) === dg(nb)) return "exists";
      await sheetSet(cfg.sheetId, `E${filled.row}:F${filled.row}`, [p.method || "匯款", nb]);
      const k = (filled.note ? filled.note + "；" : "") + "客人更新了匯款資料（" + nowTaipei().slice(5, 10) + "）";
      await sheetSet(cfg.sheetId, `K${filled.row}`, [k]); filled.note = k; filled.bank = "x";
      return "updated";
    }
    const n1 = await sheetAppend(cfg.sheetId, [nowTaipei(), orderNumber, "", "", p.method || "匯款", p.bank || norm(text), "", false, "", "", note || "只收到匯款資料", orderId, msgId], rows);
    rows.push(C.sheetRow([nowTaipei(), orderNumber, "", "", "匯款", "x", "", false, "", "", "", orderId, msgId], n1));
    return "added";
  }
  const open = rows.filter((r) => r.orderNumber === orderNumber && !r.refunded && r.row);
  const half = open.filter((r) => !r.items).pop();
  if (half) { // 之前只收到匯款資料或退款方式的那一列：把退貨品項補進去，不另外加一列
    await sheetSet(cfg.sheetId, `C${half.row}:D${half.row}`, [p.items, p.reason]);
    if (p.method && !half.method) { await sheetSet(cfg.sheetId, `E${half.row}`, [p.method]); half.method = p.method; }
    if (p.bank && !half.bank) { await sheetSet(cfg.sheetId, `F${half.row}`, [p.bank]); half.bank = "x"; }
    await sheetSet(cfg.sheetId, `K${half.row}`, [note || ""]); half.note = note || ""; half.items = p.items || "x";
    return "updated";
  }
  const dup = open.filter((r) => r.items).pop();
  if (dup) note = [note, "同一張訂單還有另一筆未退款的登記（第 " + dup.row + " 列），請確認是否重複"].filter(Boolean).join("；");
  const n2 = await sheetAppend(cfg.sheetId, [nowTaipei(), orderNumber, p.items, p.reason, p.method, p.bank, "", false, "", "", note || "", orderId, msgId], rows);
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
const DUP_WINDOW = 3 * 86400000; // 三天內同一張訂單不重複回同一個範本
//   opt.full：text 是客人這一輪完整的內容（才做匯款資料檢查）；opt.bankWhy：排程之前檢查的結果
async function decide(base, it, cfg, lazyRows, st, text, opt) {
  let cat = base.cat, vars = null, why = "", done = false;
  const oid = it.order_id || it.id;
  const o = opt || {};
  let bankWhy = "", bankAsk = "";
  if (o.full) {
    const bankText = cat === "return_form" ? parseForm(text, o.labels).bank : text; // 退貨申請只看匯款那幾行，商品名稱不算
    if (cat === "refund_info" || cat === "sent_bank" || cat === "bank_check" || (cat === "return_form" && (base.bank || o.labels) && bankText)) { const bc = C.bankCheck(bankText); if (!bc.ok) { bankWhy = bc.why; bankAsk = bc.ask || ""; } }
  }
  else { bankWhy = o.bankWhy || ""; bankAsk = o.bankAsk || ""; }
  if (cat === "bank_check" && !bankWhy) cat = o.full ? "refund_info" : "bank_check";
  if (bankWhy && (cat === "refund_info" || cat === "sent_bank")) cat = "bank_check"; // 對不上的匯款資料不登記，免得助理照著匯
  if (cat === "bank_check") vars = { "問題": bankAsk }; // 回覆只講哪裡對不上，不重複客人的帳號
  // 39 折以下、貼身衣物：第一次說明不提供退貨；客人再要求（已回過一次）就照一般退貨
  let holdWhy = "", flag = "";
  if (cat === "return_no" || cat === "return_store" || cat === "return_late") cat = (st && st.baseCat) || "return_ask"; // 從紀錄讀回來的：用原本的類別重新判斷
  if (cat === "return_ask" || cat === "return_form") {
    try {
      const o = await getOrder(oid);
      if (!o || !o.order_delivery) throw new Error("no order"); // 讀不到訂單就不能確認能不能退：不自動回，給客服看
      // 門市買的、取貨超過 7 天的：不走線上退貨（不給申請表、不登記報表），改回說明的範本
      const inFlow = st && (st.lastTpl === "return_form" || st.lastTpl === "return_guide") ? st.lastTplAt || 0 : 0;
      const rb = o ? C.returnBlock(o, Date.parse((it.last_message || {}).created_at || "") || Date.now(), inFlow) : null;
      const nr = !rb && o && !(st && st.noReturn) ? C.nonReturnable(o) : null;
      if (rb) { cat = rb.kind === "store" ? "return_store" : "return_late"; vars = rb.vars; flag = rb.kind === "store" ? "門市訂單" : "超過鑑賞期"; }
      else if (nr && nr.list.length) {
        flag = nr.list.map((x) => x.flag).filter((x, i, a) => a.indexOf(x) === i).join("、");
        if (nr.all) { cat = "return_no"; vars = { "不可退品項": nr.list.map((x) => x.title).join("\n") }; }
        else holdWhy = "訂單裡有不提供退貨的商品：" + nr.list.map((x) => x.title + "（" + x.why + "）").join("、") + "；看客人要退哪件";
      }
    } catch (e) { holdWhy = "訂單讀取失敗，沒辦法確認商品能不能退"; }
  }
  // 退貨申請：沒寫退款方式的，回覆第一句要先提醒（範本用 [未填退款方式]／[已填退款方式] 開頭的行）
  let noMethod = false;
  if (cat === "return_form") {
    noMethod = o.full ? !formMethod(text, o.labels) && !base.bank : !!o.noMethod; // 直接給了匯款帳戶，就是要匯款，不用再提醒補退款方式
    vars = Object.assign({}, vars, { "退款方式狀態": noMethod ? "未填退款方式" : "已填退款方式" });
    if (noMethod && !why) why = "客人沒寫退款方式，回覆第一句已加上提醒";
  }
  if (cat === "exchange" && base.swap) { // 「可以換小一號嗎」：訂單還沒出貨是改單（回無法修改訂單），已經出貨或收到才是換貨
    try { const od = await getOrder(oid); if (od && od.status && ["completed", "cancelled", "removed"].indexOf(od.status) < 0 && ((od.order_delivery || {}).status || "") === "pending") cat = "modify"; } catch (e) { /* 讀不到訂單就照換貨，給客服看 */ }
  }
  if (cat === "thanks" && ((st && st.thanked) || !norm((cfg.templates || {}).thanks))) cat = "closing"; // 同一張訂單道謝只回一次；沒設定範本就照舊不用回
  if (cat === "ship_time" || cat === "ship_preorder") { const sh = await shipOf(oid); cat = sh.cat; vars = sh.vars || null; why = sh.why || ""; }
  if (cat === "cancel" || cat === "cancel_ok" || cat === "cancel_no" || cat === "cancel_done") {
    try { const rc = C.resolveCancel(await getOrder(oid)); cat = rc.cat; vars = rc.vars || null; why = rc.why || ""; done = !!rc.done; } catch (e) { cat = "cancel"; why = "訂單讀取失敗"; }
  }
  if (cat === "refund_status" || cat === "refund_wait" || cat === "refund_done") {
    if (!cfg.sheetId) { cat = "refund_status"; why = "還沒設定報表"; }
    else { try { const lk = C.refundLookup(await lazyRows(), it.order_number); cat = lk.cat; vars = lk.vars || null; why = lk.why || ""; } catch (e) { cat = "refund_status"; why = "報表讀取失敗"; } }
  }
  if (cat === "refund_method") {
    const m = C.pickRefundMethod(text);
    if (!m) { cat = "other"; why = "看不出選哪一種退款方式"; } else if (m === "匯款") cat = "bank_ask"; else vars = { "退款方式": m };
  }
  const p = plan(cat, cfg, vars, it.id + "|" + ((it.last_message || {}).id || ""));
  if (why && !p.why) p.why = why;
  if (cat === "bank_check") p.why = bankWhy || "匯款資料要確認";
  else if (bankWhy && !p.why) p.why = bankWhy;
  p.bankWhy = bankWhy; p.bankAsk = bankAsk; p.noMethod = noMethod;
  if (holdWhy) { p.auto = false; p.why = holdWhy; p.blk = "g_noreturn"; } // 有範本也先給客服看
  if (cat === "return_form" && bankWhy && p.mode === "reply") {
    const rc = recheckTail(cfg, bankAsk);
    if (rc) p.text = p.text + "\n\n" + rc; else { p.auto = false; } // 沒有「請客人再確認」的範本就不自動送，讓客服看
  }
  p.done = done; p.flag = flag;
  if (p.cat !== "other" && C.isOff(p.cat, cfg)) { // 規則圖上刪掉的情境：歸到「其他」，由客服回覆（不自動回、不登記）
    const lb = p.label, q = plan("other", cfg, null);
    Object.assign(p, { cat: q.cat, label: q.label, mode: q.mode, tpl: "", op: "", text: "", auto: false, why: "「" + lb + "」已刪除，由客服回覆" });
  }
  if (p.mode === "reply" && st && st.lastTpl === p.tpl && Date.now() - (st.lastTplAt || 0) < DUP_WINDOW) {
    p.mode = "human"; p.auto = false; p.text = ""; p.op = ""; p.why = "這張訂單剛回過同一個範本"; p.blk = "g_dup";
  }
  return p;
}

// 「匯款資料要確認」範本拿掉開頭稱呼，接在寄回說明後面
function recheckTail(cfg, ask) {
  const tpl = norm((cfg.templates || {}).bank_recheck);
  if (!tpl || !ask) return "";
  const lines = C.fill(tpl, { "問題": ask }).split("\n");
  const ops = ["DEAR 您好", "DEAR"].concat(cfg.openers || []).sort((a, b) => b.length - a.length);
  const first = lines[0].trim(), op = ops.find((o) => first.indexOf(o) === 0);
  if (op) { const rest = first.slice(op.length).trim(); if (rest) lines[0] = rest; else lines.shift(); }
  const out = lines.join("\n").trim();
  return /\{[^{}]+\}/.test(out) ? "" : "另外，" + out;
}

// ---------- 主動通知：取件提醒、逾期未取退回 ----------
const DAY = 86400000;
async function searchOrders(params) {
  const out = [];
  const qs = Object.keys(params).map((k) => (Array.isArray(params[k]) ? params[k].map((v) => `${k}[]=${encodeURIComponent(v)}`).join("&") : `${k}=${encodeURIComponent(params[k])}`)).join("&");
  for (let page = 1; page <= 8; page++) {
    const r = await slFetch(`/orders/search?${qs}&per_page=50&page=${page}`);
    if (r.status !== 200) throw new Error("Shopline 讀取訂單失敗（" + r.status + "）");
    const items = (r.body || {}).items || [];
    out.push(...items);
    if (items.length < 50) break;
  }
  return out;
}
// 要提醒／通知的訂單清單（含之前是否發過）
async function noticeCandidates(cfg) {
  const now = Date.now();
  const day0 = Date.parse(new Date(now - cfg.remindDay * DAY + 8 * 3600000).toISOString().slice(0, 10) + "T00:00:00+08:00"); // 台北時間那一天的 00:00
  const [arr, ret] = await Promise.all([
    searchOrders({ delivery_status: "arrived", arrived_after: new Date(day0).toISOString(), arrived_before: new Date(day0 + DAY - 1000).toISOString() }),
    searchOrders({ delivery_statuses: ["returned", "returning"], returned_after: new Date(now - 6 * DAY).toISOString() }),
  ]);
  const list = arr.map((o) => C.noticeOf(o, "pickup_remind")).concat(ret.map((o) => C.noticeOf(o, "overdue_notice"))).filter(Boolean).filter((c) => !C.isOff(c.kind, cfg)); // 規則圖上刪掉的通知不列
  const seen = await Promise.all(list.map((c) => db().ref(`/ordermsg/notice/${c.orderId}/${c.kind}`).get()));
  list.forEach((c, i) => { const v = seen[i].exists() ? seen[i].val() : null; c.sentAt = v ? v.at || 0 : 0; c.sentBy = v ? v.by || "" : ""; });
  return list;
}
// 發一則通知；逾期未取會先看客服是不是已經手動通知過
async function sendNotice(c, cfg, by) {
  const ref = db().ref(`/ordermsg/notice/${c.orderId}/${c.kind}`);
  if ((await ref.get()).exists()) return { ok: true, result: "already" };
  const t = C.noticeText(c, cfg);
  if (!t.ok) return { ok: false, why: t.why };
  if (c.kind === "overdue_notice") {
    try { const th = await getThread(c.orderId, 12); if (th.some((m) => m.byMerchant && !m.note && /逾期未取|退回來/.test(m.text))) { await ref.set({ at: Date.now(), by: "客服已通知" }); return { ok: true, result: "already" }; } } catch (e) {}
  }
  const r = await sendOrderMessage(c.orderId, t.text);
  await addLog({ src: "notice", convId: c.orderId, orderNumber: c.orderNumber, cat: c.kind, act: r.ok ? "sent" : "failed", by, status: r.status });
  if (!r.ok) return { ok: false, why: "Shopline 沒有收下（" + r.status + "）" };
  await ref.set({ at: Date.now(), by });
  return { ok: true, result: "sent" };
}
// 排程：開了自動才發，只在台北時間 10:00–20:00、一小時最多跑一次
async function runNotices(cfg, out) {
  if (!cfg.live || !(cfg.auto.pickup_remind || cfg.auto.overdue_notice)) return;
  const hr = new Date(Date.now() + 8 * 3600000).getUTCHours();
  if (hr < 10 || hr >= 20) return;
  const last = (await db().ref("/ordermsg/meta/noticeRunAt").get()).val() || 0;
  if (Date.now() - last < 55 * 60000) return;
  await db().ref("/ordermsg/meta").update({ noticeRunAt: Date.now() });
  const list = (await noticeCandidates(cfg)).filter((c) => !c.sentAt && cfg.auto[c.kind]).slice(0, 60);
  for (const c of list) { const r = await sendNotice(c, cfg, "排程"); if (r.ok && r.result === "sent") out.notified++; }
}

// 紀錄只留 120 天（一天清一次）
async function pruneLog() {
  const last = (await db().ref("/ordermsg/meta/prunedAt").get()).val() || 0;
  if (Date.now() - last < 86400000) return;
  const cut = Date.now() - 120 * 86400000;
  const s = await db().ref("/ordermsg/log").orderByKey().limitToFirst(400).get();
  const del = {}; s.forEach((ch) => { const r = ch.val(); if (r && r.at < cut) del[ch.key] = null; });
  if (Object.keys(del).length) await db().ref("/ordermsg/log").update(del);
  await db().ref("/ordermsg/meta").update({ prunedAt: Date.now() });
}

// 狀態裡留一份 AI 的判讀（同一則之後沿用）；欄位分法只留標記，不含客人內容
function aiState(ai, g, aiTry, labels, aiV) {
  if (!ai) return {};
  if (ai.err) return { aiErr: ai.err, aiTry: aiTry || 0 };
  return Object.assign({ ai: ai.cat, aiSame: !!g.same, aiV }, g.use ? { aiUse: true } : {}, ai.more ? { aiMore: true } : {}, ai.upset ? { aiUpset: true } : {}, labels ? { aiLines: labels.lines, aiMethod: labels.method || "" } : {});
}
// 「一律轉人工」的狀況（規則圖上那一支，管理者可以個別關掉）：回傳符合的那一條，沒有就空字串
const AGAIN_GAP = 2 * 60000; // 客人前面那一則店家訊息，和工具上次自動回的時間差在這之內，就當成是工具回的那一則
function guardOf(p, text, ai, tr, st, cfg) {
  if (p.mode !== "reply") return "";
  const aiOk = ai && !ai.err;
  if (C.guardOn("g_fit", cfg) && aiOk && ai.more) return "g_fit";
  if (C.guardOn("g_tone", cfg) && (C.isUrgent("", text) || (aiOk && ai.upset))) return "g_tone"; // 看語氣，不看類別（瑕疵、催促本身另外有急件標記）
  if (C.guardOn("g_image", cfg) && tr && tr.hasImage && p.cat !== "return_sent" && p.cat !== "sent_bank") return "g_image";
  if (C.guardOn("g_again", cfg) && st && st.autoAt && tr && tr.prevAt && Math.abs(Date.parse(tr.prevAt) - st.autoAt) < AGAIN_GAP) return "g_again";
  return "";
}
const addWhy = (p, t) => { if (t && (p.why || "").indexOf(t) < 0) p.why = p.why ? p.why + "；" + t : t; };
// 畫面上給客服看的 AI 說明（從狀態讀回來）
function aiNoteOf(st, cfg) {
  if (!st) return "";
  if (st.aiErr) return "AI 還沒判讀，先不自動回";
  if (!st.ai || st.aiSame !== false) return "";
  const lb = C.labelOf(st.ai, cfg);
  return st.aiUse ? useNote(st.ruleCat || "other", st.ai, cfg) : "AI 判成「" + lb + "」，和規則不一樣，請確認";
}

// ---------- 掃描：判斷新進的客人訊息；開了自動才會送出／登記 ----------
async function runScan(by) {
  const cfg = await loadConfig();
  // 規則圖有變動時，還沒處理的訊息也重新判一次；還沒人動過規則圖時版本和以前一樣，上線當下不會整批重判
  const RV = String(cfg.scn.v ? RULES_V + "." + cfg.scn.v : RULES_V), AIV = String(cfg.scn.av ? AI.AI_V + "." + cfg.scn.av : AI.AI_V);
  const data = await listConversations(1);
  const all = (data.items || []).filter((it) => it.last_message);
  const state = await getStates(all.map((it) => it.id));
  let _rows = null; const lazyRows = async () => { if (!_rows) _rows = await sheetRows(cfg.sheetId); return _rows; };
  const out = { checked: 0, sent: 0, dry: 0, human: 0, skip: 0, failed: 0, recorded: 0, notified: 0, pendingNotice: 0 };
  let threadBudget = 45, aiLeft = MAX_AI_PER_SCAN, imgBudget = 30;
  for (const it of all) {
    const lm = it.last_message;
    const st = state[it.id] || null;
    const settled = st && ["sent", "handled", "merchant", "recat"].indexOf(st.act) >= 0;
    const same = !!(st && st.lastMsgId === lm.id && !settled && !st.manual);
    // 開了自動登記之後，還在待處理、之前沒登記到（或登記失敗）的，補登記一次
    const catchUp = same && cfg.record && !!cfg.sheetId && REC_CATS.indexOf(st.cat) >= 0 && (!st.rec || st.rec === "failed") && !st.aiUse;
    // AI 上次沒回應的，隔一輪再問（有次數上限）
    const aiRetry = cfg.ai && same && !!st.aiErr && (st.aiTry || 0) < MAX_AI_TRY;
    const redo = (same && String(st.rv) !== RV) || catchUp || aiRetry; // 規則改版後重判，不重複記紀錄
    if (st && st.lastMsgId === lm.id && !redo) { // 這一則已經看過
      // 舊紀錄沒有圖片張數：只補張數，不重判、不重回
      if (st.img === undefined && !settled && st.act !== "skip" && imgBudget > 0) {
        try { imgBudget--; const t0 = trailingCustomer(await getThread(it.id, 12)); await db().ref(`/ordermsg/state/${it.id}/img`).set(t0.imgs || 0); } catch (e) {}
      }
      continue;
    }
    const ref = db().ref(`/ordermsg/state/${it.id}`);
    const keep = st && st.lastTpl ? { lastTpl: st.lastTpl, lastTplAt: st.lastTplAt || 0 } : {};
    if (st && st.thanked) keep.thanked = true;
    if (st && st.noReturn) keep.noReturn = true;
    if (st && st.autoAt) keep.autoAt = st.autoAt;
    const fromCustomer = lm.sender_type === "User";
    const oid = it.order_id || it.id;
    if (!fromCustomer && threadBudget <= 0) continue; // 這輪看不完，下一輪再看
    let tr = null;
    try { threadBudget--; tr = trailingCustomer(await getThread(it.id, 12)); } catch (e) {}
    if (!fromCustomer && !tr) continue; // 對話讀取失敗，下一輪再看
    if (!fromCustomer && !tr.text && !tr.hasImage) {
      // 最後一則是店家真的回覆了 → 記下來就好
      await ref.set(Object.assign({ lastMsgId: lm.id, act: "merchant", at: Date.now(), orderNumber: it.order_number || "" }, keep));
      continue;
    }
    // 走到這裡：最後一則是客人，或最後一則只是內部備註、底下還有客人訊息沒被回覆
    if (!redo && st && st.act && tr && tr.lastId && (st.custMsgId === tr.lastId || st.lastMsgId === tr.lastId)) {
      await ref.update({ lastMsgId: lm.id, custMsgId: tr.lastId, under: !fromCustomer }); // 同一則客人訊息之前處理過，只是多了備註
      continue;
    }
    if (!redo) out.checked++;
    const text = (tr && tr.text) || (fromCustomer ? (lm.value || "") : "");
    let base;
    base = tr ? baseOf(tr) : classify({ type: lm.type, text });
    const custId0 = (tr && tr.lastId) || lm.id;
    // AI 把關：有文字的訊息都請 AI 判一次；只有圖片的照規則。同一則判過就沿用，不重問
    let ai = null, aiTry = 0;
    if (cfg.ai && norm(text)) {
      if (st && st.ai && st.custMsgId === custId0 && String(st.aiV) === AIV) ai = { cat: st.ai, lines: st.aiLines || [], method: st.aiMethod || "", more: !!st.aiMore, upset: !!st.aiUpset, kept: true };
      else if (aiLeft > 0) { aiLeft--; ai = await aiJudge(tr, text, cfg); aiTry = ((st && st.custMsgId === custId0 && st.aiTry) || 0) + (ai.err ? 1 : 0); if (ai.err) console.error("ai", ai.err); }
      else { ai = { err: "這一輪判讀的則數用完了" }; aiTry = (st && st.custMsgId === custId0 && st.aiTry) || 0; }
    }
    const g = gateOf(base, ai, cfg);
    const labels = ai && !ai.err && (g.eff.cat === "return_form" || g.eff.cat === "refund_info" || g.eff.cat === "sent_bank") && ai.lines.length ? { lines: ai.lines, method: ai.method } : null;
    const p = await decide(g.eff, it, cfg, lazyRows, st, text, { full: true, labels });
    if (g.hold) { p.auto = false; p.why = p.why ? p.why + "；" + g.note : g.note; }
    if (!fromCustomer) p.auto = false; // 上面有內部備註＝客服看過了，只列待處理，不自動回
    const scnAuto = !!(cfg.live && cfg.auto[p.cat]) && !C.isHand(p.cat, cfg); // 這個情境開著自動回覆
    if (same && String(st.rv) !== RV && !aiRetry) p.auto = false; // 規則或情境改過之後的重判：只更新分類和建議回覆，不回頭補發舊訊息
    const gd = guardOf(p, text, ai, tr, st, cfg);
    if (gd) { p.auto = false; addWhy(p, C.GUARD_NOTE[gd]); }
    if (!fromCustomer && p.done) { // 客人要取消、訂單已取消、客服也留了備註 → 已經處理完
      out.checked--;
      await ref.set(Object.assign({ lastMsgId: lm.id, custMsgId: (tr && tr.lastId) || "", act: "merchant", cat: p.cat, at: Date.now(), orderNumber: it.order_number || "" }, keep));
      continue;
    }
    const custId = (tr && tr.lastId) || lm.id;
    const prevRec = st && st.rec && st.custMsgId === custId ? st.rec : "";
    const recDone = ["added", "updated", "exists"].indexOf(prevRec) >= 0; // 這一則之前登記過了（排程或客服手動）
    let rec = "";
    // 類別是照 AI 帶入的（規則認不出來）就不自動登記，等客服確認後自己按登記，免得把不是退貨申請的留言寫進報表
    if (cfg.record && cfg.sheetId && REC_CATS.indexOf(p.cat) >= 0 && !recDone && !g.use && base.loose && !g.same) rec = "held"; // 不是照表格填的退貨申請，AI 沒有一樣的判斷：先不登記，客服確認後自己按登記
    else if (cfg.record && cfg.sheetId && REC_CATS.indexOf(p.cat) >= 0 && !recDone && !g.use) {
      try { rec = await recordToSheet(cfg, await lazyRows(), { orderNumber: it.order_number, orderId: oid, msgId: (tr && tr.lastId) || lm.id }, text, p.cat, p.bankWhy ? "匯款資料請先確認：" + p.bankWhy : "", labels); if (rec !== "exists") out.recorded++; }
      catch (e) { rec = "failed"; console.error("record", e.message); }
    }
    let act = p.mode === "skip" ? "skip" : p.mode === "human" ? "human" : "dry";
    let status = 0, op = "";
    // 回覆內容寫的是「已登記」，所以一定要真的寫進報表才自動回
    const needRec = REC_CATS.indexOf(p.cat) >= 0;
    const recOk = recDone || rec === "added" || rec === "updated" || rec === "exists";
    if (p.mode === "reply" && p.auto && (!needRec || recOk) && out.sent < MAX_AUTO_PER_SCAN) {
      let go = true;
      if (p.op === "cancel") { op = "cancel"; const c = await cancelOrder(oid); status = c.status; if (!c.ok) { go = false; act = "failed"; } }
      if (go) {
        const r = await sendOrderMessage(oid, p.text);
        status = r.status; act = r.ok ? "sent" : "failed";
        if (r.ok) { keep.lastTpl = p.tpl; keep.lastTplAt = Date.now(); keep.autoAt = Date.now(); if (p.tpl === "thanks") keep.thanked = true; if (p.tpl === "return_no") keep.noReturn = true; }
      }
    }
    // 開著自動回覆的情境這次沒有自動送：記下是被哪一條擋下來（統計用）
    const blk = !scnAuto || act === "sent" || act === "failed" ? "" : !fromCustomer ? "g_note" : p.blk || (g.hold ? "g_ai" : gd || (needRec && !recOk ? "rec" : "other"));
    out[act]++;
    await ref.set(Object.assign({ lastMsgId: lm.id, custMsgId: (tr && tr.lastId) || lm.id, under: !fromCustomer, msgAt: lm.created_at || "", cat: p.cat, baseCat: g.eff.cat, ruleCat: base.cat, bank: !!base.bank, bankWhy: p.bankWhy || "", bankAsk: p.bankAsk || "", noMethod: !!p.noMethod, urgent: !!base.urgent, guard: gd, img: tr ? tr.imgs || 0 : (lm.type === "image" ? 1 : 0), rv: RV, act, rec: rec || prevRec || "", at: Date.now(), orderNumber: it.order_number || "" }, keep, aiState(ai, g, aiTry, labels, AIV)));
    if (!redo || act === "sent" || act === "failed" || (rec && rec !== "exists")) await addLog(Object.assign({ src: "scan", convId: it.id, orderNumber: it.order_number || "", cat: p.cat, act, rec, op, tpl: act === "sent" ? p.tpl : "", msgAt: lm.created_at || "", by: by || "排程", status }, blk ? { blk } : {}, ai && !ai.err ? { ai: ai.cat, aiSame: !!g.same, rule: base.cat } : {}, g.use ? { aiUse: 1 } : {}, ai && ai.err ? { aiErr: 1 } : {}));
  }
  // 助理在報表勾了「已退款」→ 通知客人
  if (cfg.sheetId) {
    try {
      const pend = C.pendingNotices(await lazyRows());
      out.pendingNotice = pend.length;
      if (cfg.live && cfg.auto.refund_notice && !C.isOff("refund_notice", cfg)) {
        for (const r of pend.slice(0, MAX_AUTO_PER_SCAN)) {
          const np = C.noticePlan(r, cfg);
          if (!np.ok) continue;
          const s = await sendOrderMessage(r.orderId, np.text);
          if (s.ok) { await sheetSet(cfg.sheetId, `J${r.row}`, [nowTaipei()]); out.notified++; out.pendingNotice--; }
          await addLog({ src: "notice", convId: r.orderId, orderNumber: r.orderNumber, cat: "refund_notice", act: s.ok ? "sent" : "failed", by: by || "排程", status: s.status });
        }
      }
    } catch (e) { console.error("notice", e.message); }
  }
  try { await runNotices(cfg, out); } catch (e) { console.error("notices", e.message); }
  await db().ref("/ordermsg/meta").update({ lastScanAt: Date.now(), lastScan: out });
  try { await pruneLog(); } catch (e) { console.error("prune", e.message); }
  return out;
}

const SLABEL = { pending: "處理中", confirmed: "已確認", completed: "已完成", cancelled: "已取消", removed: "已刪除" };
const DLABEL = { pending: "備貨中", shipping: "發貨中", shipped: "已發貨", arrived: "已到達", collected: "已取貨", returned: "已退貨", returning: "退貨中" };
const PLABEL = { pending: "未付款", completed: "已付款", failed: "付款失敗", expired: "逾期未付", refunding: "退款中", refunded: "已退款", partially_refunded: "部分退款" };

// ---------- 主程式 ----------
exports.ordermsg = onRequest(
  { region: "asia-east1", memory: "512MiB", timeoutSeconds: 180, cors: false, secrets: [SHOPLINE_TOKEN, ANTHROPIC_KEY] },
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
    // 「開關與報表」那一頁：管理者，或管理者開了權限的帳號（/ordermsg/perm/<uid>/config）。規則圖上的自動回覆開關不在這個權限裡
    // 另外兩項也是一個帳號一個開關：auto＝規則圖上把情境開成自動回覆，scan＝立即掃描。「一律轉人工」的開關不在這裡，只有管理者
    let permMine = null;
    const myPerm = async () => { if (permMine === null) permMine = (await db().ref("/ordermsg/perm/" + user.uid).get()).val() || {}; return permMine; };
    const can = async (what) => user.admin || (await myPerm())[what] === true;
    const canConfig = () => can("config");
    const configOnly = async () => { if (!(await canConfig())) { const e = new Error("這個帳號不能改這一頁的設定"); e.code = 403; throw e; } };
    const permOnly = async (what, msg) => { if (!(await can(what))) { const e = new Error(msg); e.code = 403; throw e; } };
    // 有這個工具權限、但不是管理者的帳號
    const toolUsers = async () => { const all = (await db().ref("/tools/roles").get()).val() || {}; return Object.keys(all).filter((u) => all[u] && !all[u].admin && !all[u].disabled && (all[u].tools || {})[TOOL]).map((u) => ({ uid: u, email: all[u].email || "", name: all[u].name || "" })); };

    try {
      switch (action) {
        case "me":
          return res.json({ ok: true, user: { email: user.email, name: user.name, admin: user.admin, canConfig: await canConfig(), canAuto: await can("auto"), canScan: await can("scan") } });

        // 對話列表：內容即時向 Shopline 讀，不存資料庫
        case "list": {
          const page = Math.min(Math.max(parseInt(body.page, 10) || 1, 1), 200);
          const [data, cfg] = await Promise.all([listConversations(page), loadConfig()]);
          const all = data.items || [];
          const state = await getStates(all.map((it) => it.id));
          let _rows = null; const lazyRows = async () => { if (!_rows) _rows = await sheetRows(cfg.sheetId); return _rows; };
          const items = await Promise.all(all.map(async (it) => {
            const lm = it.last_message || {};
            let fromCustomer = lm.sender_type === "User";
            const st0 = state[it.id] || null;
            const st = st0 && st0.lastMsgId === lm.id ? st0 : null;
            let text = lm.value || "", under = false, img = st && st.img ? st.img : 0;
            if (lm.type === "image") { if (/^https?:\/\/\S+$/.test(String(text).trim())) text = ""; if (!img && fromCustomer) img = 1; }
            if (!fromCustomer && st && st.under && st.act !== "sent" && st.act !== "handled" && st.act !== "merchant") {
              // 最後一則是內部備註，底下那則客人訊息還沒回 → 當成待處理
              try { const tr = trailingCustomer(await getThread(it.id, 12)); if (tr.text || tr.hasImage) { fromCustomer = true; under = true; text = tr.text; img = tr.imgs || 0; } } catch (e) {}
            }
            const o = { id: it.id, orderId: it.order_id || it.id, orderNumber: it.order_number || "", at: lm.created_at || "", msgId: lm.id || "", fromCustomer, under, img: fromCustomer ? img : 0, type: under ? "text" : (lm.type || "text"),
              text: fromCustomer ? maskDigits(text) : String(text), cat: "", label: "", mode: "", why: "", auto: false, reply: "", tpl: "", op: "", act: st ? st.act : "", rec: st ? (st.rec || "") : "", manual: !!(st && st.manual) };
            if (!fromCustomer) return o;
            const done = st && (st.act === "sent" || st.act === "handled");
            let base, full = false;
            if (st && st.cat) base = { cat: st.cat, bank: st.bank };
            else { // 排程還沒看過的：自己讀對話，連續留的幾則、客服上一句都算進去
              try { const tr = trailingCustomer(await getThread(it.id, 12)); base = baseOf(tr); if (tr.text) text = tr.text; o.img = tr.imgs || o.img; full = true; } catch (e) { base = classify({ type: lm.type, text: lm.value }); }
            }
            const sub = { ship_preorder: "ship_time", cancel_ok: "cancel", cancel_no: "cancel", cancel_done: "cancel", refund_wait: "refund_status", refund_done: "refund_status", bank_ask: "refund_method" };
            if (sub[base.cat]) base = { cat: sub[base.cat], bank: base.bank };
            const p = done ? plan(base.cat, cfg, null) : await decide(base, it, cfg, lazyRows, st0, text, { full, bankWhy: st ? st.bankWhy || "" : "", bankAsk: st ? st.bankAsk || "" : "", noMethod: !!(st && st.noMethod) });
            if (under) { p.auto = false; if (!p.why) p.why = "上面有內部備註"; }
            const an = done || !cfg.ai ? "" : aiNoteOf(st, cfg);
            if (an) { p.auto = false; if ((p.why || "").indexOf(an) < 0) p.why = p.why ? p.why + "；" + an : an; }
            const gk = done || !st ? "" : String(st.guard || ""); // 掃描時記下的「一律轉人工」原因；那一條後來被關掉就不顯示
            if (gk && C.GUARD_NOTE[gk] && C.guardOn(gk, cfg) && p.mode === "reply") { p.auto = false; addWhy(p, C.GUARD_NOTE[gk]); }
            // 急件：內容本身急（瑕疵、催促、指定日期、語氣不滿），或等超過 48 小時還沒處理
            o.urgent = !done && p.mode !== "skip" && (!!base.urgent || !!(st && st.urgent) || Date.now() - (Date.parse(lm.created_at || "") || Date.now()) > 48 * 3600000);
            return Object.assign(o, { cat: p.cat, label: p.label, mode: p.mode, why: p.why, auto: p.auto, flag: p.flag || "", reply: p.mode === "reply" ? p.text : "", tpl: p.mode === "reply" ? p.tpl : "", op: p.mode === "reply" ? p.op : "" });
          }));
          const meta = (await db().ref("/ordermsg/meta").get()).val() || {};
          return res.json({ ok: true, items, page, total: (data.pagination || {}).total_count || 0, live: cfg.live, record: cfg.record, shipDays: cfg.shipDays, hasSheet: !!cfg.sheetId, lastScanAt: meta.lastScanAt || 0, pendingNotice: (meta.lastScan || {}).pendingNotice || 0 });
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
          return res.json({ ok: true, order, thread: th.map((m) => ({ at: m.at, note: m.note, byMerchant: m.byMerchant, type: m.type, text: m.byMerchant ? m.text : maskDigits(m.text), img: m.img || "", att: !!m.att })) });
        }

        // 送出一則回覆（op=cancel：先取消訂單再回覆，取消前後端會再確認一次訂單狀態）
        case "send": {
          const orderId = String(body.orderId || "");
          const text = norm(body.text);
          if (!isId(orderId)) return res.status(400).json({ error: "訂單編號不對" });
          if (!text || text.length > 3000) return res.status(400).json({ error: "回覆內容是空的或太長" });
          if (/\{[^{}]+\}/.test(text) || C.hasTagLine(text)) return res.status(400).json({ error: "內容裡還有沒整理的範本欄位（大括號或方括號開頭的行）" });
          const op = body.op === "cancel" ? "cancel" : "";
          const tpl = TEMPLATES[body.tpl] || isCustomKey(body.tpl) || CATS[body.tpl] ? String(body.tpl) : "";
          const meta = { src: "manual", convId: orderId, orderNumber: String(body.orderNumber || ""), cat: String(body.cat || ""), op, tpl, edited: !!body.edited, msgAt: String(body.msgAt || ""), by: user.email };
          if (op) {
            const rc = C.resolveCancel(await getOrder(orderId));
            if (rc.cat !== "cancel_ok") return res.status(409).json({ error: "這張訂單現在不能直接取消" + (rc.why ? "：" + rc.why : "") });
            const c = await cancelOrder(orderId);
            if (!c.ok) { await addLog(Object.assign({}, meta, { act: "failed", status: c.status })); return res.status(502).json({ error: "Shopline 沒有取消成功（" + c.status + "）", detail: c.detail }); }
          }
          const r = await sendOrderMessage(orderId, text);
          await addLog(Object.assign({}, meta, { act: r.ok ? "sent" : "failed", status: r.status }));
          if (r.ok) await db().ref(`/ordermsg/state/${orderId}`).update(Object.assign({ act: "sent", at: Date.now() }, body.msgId ? { lastMsgId: String(body.msgId) } : {}, tpl ? { lastTpl: tpl, lastTplAt: Date.now() } : {}, tpl === "thanks" ? { thanked: true } : {}, tpl === "return_no" ? { noReturn: true } : {}));
          if (!r.ok) return res.status(502).json({ error: (op ? "訂單已取消，但回覆沒有送出（" : "Shopline 沒有收下這則回覆（") + r.status + "）", detail: r.detail });
          return res.json({ ok: true, id: r.id, cancelled: !!op });
        }

        // 改分類（客服覺得分錯時）
        case "recat": {
          const id = String(body.id || ""), to = String(body.to || "");
          if (!isId(id) || !body.msgId) return res.status(400).json({ error: "對話編號不對" });
          if (C.BASE_CATS.indexOf(to) < 0) { // 自訂情境也可以選，但要還在用
            const scn = isCustomKey(to) ? await loadScn() : null;
            if (!scn || !scn.custom[to] || scn.off[to]) return res.status(400).json({ error: "沒有這個類別" });
          }
          const from = String(body.from || "");
          await db().ref(`/ordermsg/state/${id}`).update({ lastMsgId: String(body.msgId), cat: to, manual: true, bankWhy: "", bankAsk: "", act: "recat", at: Date.now(), orderNumber: String(body.orderNumber || "") });
          await addLog({ src: "manual", convId: id, orderNumber: String(body.orderNumber || ""), cat: to, from, act: "recat", by: user.email, status: 0 });
          return res.json({ ok: true });
        }

        // 近 7 天統計（只回數字）
        case "stats": {
          const [s, scn] = await Promise.all([db().ref("/ordermsg/log").orderByKey().limitToLast(6000).get(), loadScn()]);
          const since = Date.now() - 7 * 86400000;
          const cats = {}, days = {}, blocks = {}; let autoSent = 0;
          const slot = (k) => cats[k] || (cats[k] = { n: 0, auto: 0, manual: 0, edited: 0, human: 0, skip: 0, dry: 0, wrong: 0, mins: 0, minsN: 0 });
          const dayKey = (t) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" }).slice(5).replace("-", "/");
          s.forEach((ch) => {
            const r = ch.val(); if (!r || !(r.at >= since)) return;
            if (r.act === "recat") { if (r.from) slot(r.from).wrong++; return; }
            if (!r.cat) return;
            const scan = r.src ? r.src === "scan" : (r.act === "dry" || r.act === "human" || r.act === "skip" || r.by === "排程");
            const c = slot(r.cat);
            if (scan && r.blk) blocks[r.blk] = (blocks[r.blk] || 0) + 1;
            if (scan && r.act === "sent") autoSent++;
            if (scan) { c.n++; days[dayKey(r.at)] = (days[dayKey(r.at)] || 0) + 1; if (r.act === "sent") c.auto++; else if (r.act === "human") c.human++; else if (r.act === "skip") c.skip++; else if (r.act === "dry") c.dry++; }
            else if (r.act === "sent" && r.src !== "notice") {
              c.manual++; if (r.edited) c.edited++;
              const t0 = Date.parse(r.msgAt || ""); if (t0 && r.at > t0) { c.mins += (r.at - t0) / 60000; c.minsN++; }
            } else if (r.act === "sent") c.auto++;
          });
          const rows = Object.keys(cats).map((k) => Object.assign({ cat: k, label: C.labelOf(k, { scn }) }, cats[k], { avgMin: cats[k].minsN ? Math.round(cats[k].mins / cats[k].minsN) : null })).sort((a, b) => b.n - a.n);
          const dlist = []; for (let i = 6; i >= 0; i--) { const k = dayKey(Date.now() - i * 86400000); dlist.push({ d: k, n: days[k] || 0 }); }
          const gl = {}; C.GUARDS.forEach((g) => { gl[g.key] = g.label; }); gl.rec = "報表沒登記成功"; gl.other = "其他";
          const blk = Object.keys(blocks).map((k) => ({ key: k, label: gl[k] || k, n: blocks[k] })).sort((a, b) => b.n - a.n);
          return res.json({ ok: true, rows, days: dlist, blocks: blk, autoSent });
        }

        // 標成已處理（不用回、或已在別處處理）
        case "handled": {
          const id = String(body.id || "");
          if (!isId(id) || !body.msgId) return res.status(400).json({ error: "對話編號不對" });
          await db().ref(`/ordermsg/state/${id}`).update({ lastMsgId: String(body.msgId), cat: String(body.cat || "other"), act: "handled", at: Date.now(), orderNumber: String(body.orderNumber || "") });
          await addLog({ src: "manual", convId: id, orderNumber: String(body.orderNumber || ""), cat: String(body.cat || ""), act: "handled", by: user.email, status: 0 });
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
          const base = baseOf(tr);
          const cat = base.cat === "refund_info" || base.cat === "sent_bank" || base.cat === "refund_method" ? base.cat : "return_form";
          const rows = await sheetRows(cfg.sheetId);
          const st1 = (await db().ref(`/ordermsg/state/${id}`).get()).val() || {};
          const labels = st1.aiLines && st1.custMsgId === tr.lastId ? { lines: st1.aiLines, method: st1.aiMethod || "" } : null;
          const bankText = cat === "return_form" ? parseForm(tr.text, labels).bank : tr.text;
          const bc = (cat === "refund_info" || cat === "sent_bank" || base.bank || labels) && bankText ? C.bankCheck(bankText) : { ok: true };
          const result = await recordToSheet(cfg, rows, { orderNumber: String(body.orderNumber || ""), orderId: isId(body.orderId) ? String(body.orderId) : id, msgId: tr.lastId }, tr.text, cat, bc.ok ? "" : "匯款資料請先確認：" + bc.why, labels);
          await db().ref(`/ordermsg/state/${id}`).update({ rec: result, custMsgId: tr.lastId || "" });
          await addLog({ src: "manual", convId: id, orderNumber: String(body.orderNumber || ""), cat, act: "recorded", rec: result, by: user.email, status: 0 });
          return res.json({ ok: true, result });
        }

        // 主動通知清單（只有訂單編號、物流方式、日期，不含姓名電話）
        case "notices": {
          const cfg = await loadConfig();
          const list = await noticeCandidates(cfg);
          return res.json({ ok: true, remindDay: cfg.remindDay, live: cfg.live, auto: { pickup_remind: !!cfg.auto.pickup_remind, overdue_notice: !!cfg.auto.overdue_notice },
            rows: list.map((c) => Object.assign({}, c, { ready: C.noticeText(c, cfg).ok, why: C.noticeText(c, cfg).why || "" })) });
        }
        // 手動發一則通知（訂單要在目前的清單裡才發，不接受任意訂單編號）
        case "sendNotice": {
          const cfg = await loadConfig();
          const kind = String(body.kind || ""), orderId = String(body.orderId || "");
          if (!isId(orderId) || !C.NOTICE_LABEL[kind]) return res.status(400).json({ error: "參數不對" });
          const c = (await noticeCandidates(cfg)).find((x) => x.orderId === orderId && x.kind === kind);
          if (!c) return res.status(409).json({ error: "這張訂單現在不在通知清單裡" });
          const r = await sendNotice(c, cfg, user.email);
          if (!r.ok) return res.status(502).json({ error: r.why });
          return res.json({ ok: true, result: r.result });
        }

        // 批次發通知：一次最多 10 張（前端會分批），每張都要在目前的清單裡；回報每一張的結果
        case "sendNotices": {
          const cfg = await loadConfig();
          const seen = {};
          const items = (Array.isArray(body.items) ? body.items : []).slice(0, 10).map((x) => ({ orderId: String((x || {}).orderId || ""), kind: String((x || {}).kind || "") }))
            .filter((x) => { const k = x.orderId + "|" + x.kind; if (seen[k]) return false; seen[k] = 1; return true; });
          if (!items.length) return res.status(400).json({ error: "沒有選訂單" });
          const cands = await noticeCandidates(cfg);
          const results = [];
          for (const it of items) {
            const c = isId(it.orderId) && C.NOTICE_LABEL[it.kind] ? cands.find((x) => x.orderId === it.orderId && x.kind === it.kind) : null;
            if (!c) { results.push({ orderId: it.orderId, kind: it.kind, ok: false, why: "現在不在通知清單裡" }); continue; }
            try { const r = await sendNotice(c, cfg, user.email); results.push({ orderId: it.orderId, kind: it.kind, ok: !!r.ok, result: r.result || "", why: r.why || "" }); }
            catch (e) { console.error("sendNotices", e.message); results.push({ orderId: it.orderId, kind: it.kind, ok: false, why: "發送失敗" }); }
          }
          return res.json({ ok: true, results });
        }

        // AI 判讀試跑：自己打一段字，看規則和 AI 各怎麼判（管理者；不讀客人資料、不送任何訊息）
        case "aiTest": {
          adminOnly();
          const text = norm(body.text).slice(0, 2000), prev = norm(body.prev).slice(0, 1000);
          if (!text) return res.status(400).json({ error: "沒有內容" });
          const rule = C.classifyTurn({ parts: [{ type: "text", text }], prev });
          const key = aiKey();
          if (!key) return res.json({ ok: true, rule: rule.cat, err: "沒有設定 AI 金鑰" });
          try {
            const a = await AI.judge(key, { text, prev, extra: customForAI({ scn: await loadScn() }), history: Array.isArray(body.history) ? body.history.slice(0, 6).map((m) => ({ who: m && m.who === "客服" ? "客服" : "客人", text: norm(m && m.text).slice(0, 400) })) : [] });
            const pa = AI.parseWithLabels(text, a.lines, a.method), pr = C.parseReturn(text);
            const mk = (x) => x ? { items: maskDigits(x.items), reason: x.reason, method: x.method, bank: maskDigits(x.bank), bankOk: x.bank ? C.bankCheck(x.bank).ok : null } : null;
            return res.json({ ok: true, model: AI.MODEL, rule: rule.cat, ai: a.cat, same: AI.agree(rule.cat, a.cat), lines: a.lines, n: a.n, raw: a.raw, sent: AI.buildUser(text, prev).content, parseRule: mk(pr), parseAI: mk(pa), usage: a.usage });
          } catch (e) { return res.json({ ok: true, rule: rule.cat, err: String(e.message || e).slice(0, 300) }); }
        }

        // AI 判讀比對：拿最近的對話，每張訂單取最近一次客人發話，規則和 AI 各判一次（管理者；只讀，不送訊息、不寫報表）
        case "aiCompare": {
          adminOnly();
          const page = Math.max(1, Math.min(40, parseInt(body.page, 10) || 1)), offset = Math.max(0, parseInt(body.offset, 10) || 0), limit = Math.max(1, Math.min(8, parseInt(body.limit, 10) || 6));
          const data = await listConversations(page);
          const convs = (data.items || []).filter((it) => it.last_message).slice(offset, offset + limit);
          const rows = await Promise.all(convs.map(async (it) => {
            const no = String(it.order_number || "").slice(-6);
            try {
              const t = lastCustomerTurn(await getThread(it.id, 30));
              if (!t || (!t.text && !t.hasImage)) return { no, skip: 1 };
              const rule = C.classifyTurn({ parts: t.parts, prev: t.prev });
              const a0 = t.text ? await aiJudge(t, t.text) : { err: "只有圖片，不問 AI" };
              const a = a0.err ? a0 : { cat: a0.cat, same: AI.agree(rule.cat, a0.cat), usage: a0.usage, form: null, more: a0.more, upset: a0.upset };
              return Object.assign({ no, at: t.at, rule: rule.cat, text: maskDigits(t.text).replace(/\s+/g, " ").slice(0, 90), img: t.hasImage ? 1 : 0, prev: maskDigits(t.prev).replace(/\s+/g, " ").slice(-50), after: maskDigits(t.after).replace(/\s+/g, " ").slice(0, 50) }, a.err ? { err: a.err } : { ai: a.cat, same: a.same, form: a.form || null, usage: a.usage, more: a.more ? 1 : 0, upset: a.upset ? 1 : 0, tone: C.isUrgent("", t.text) ? 1 : 0 });
            } catch (e) { return { no, err: String(e.message || e).slice(0, 120) }; }
          }));
          return res.json({ ok: true, model: AI.MODEL, total: (data.items || []).length, rows });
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
          return res.json(configView(await loadConfig()));
        }

        // 回覆規則圖：新增或修改情境。自訂情境（key 空白＝新增）存名稱、分類、觸發條件、範本；內建的只能改名稱和範本
        case "scnSave": {
          const cfg = await loadConfig(); const scn = cfg.scn; const key = String(body.key || "");
          const bad = (t) => res.status(400).json({ error: t });
          const name = norm(body.name).replace(/\s+/g, " ").slice(0, 30);
          if (!name) return bad("情境名稱要填");
          const others = Object.keys(CATS).concat(Object.keys(C.NOTICE_LABEL), Object.keys(scn.custom)).filter((k) => k !== key && !scn.off[k]);
          if (others.some((k) => C.labelOf(k, cfg) === name)) return bad("已經有同名的情境");
          let id = key;
          // 客服自己寫的範本（自訂情境、或補在原本轉客服的類別上）：只能帶出貨天數，不能用條件行
          const ownTpl = (v) => { const t = norm(v).slice(0, 3000); const field = (t.match(/\{[^{}]+\}/g) || []).find((x) => x !== "{出貨天數}");
            if (field) return { err: "這裡的範本只能帶 {出貨天數}，請拿掉 " + field }; if (C.hasTagLine(t)) return { err: "這裡的範本不能用方括號開頭的條件行" }; return { t }; };
          if (!key || isCustomKey(key)) {
            const prev = key ? scn.custom[key] : null;
            if (key && !prev) return bad("找不到這個情境");
            const trig = norm(body.trig).replace(/\s+/g, " ").slice(0, 200);
            if (!trig) return bad("觸發條件要填");
            const ot = ownTpl(body.tpl); if (ot.err) return bad(ot.err);
            const tpl = ot.t;
            const group = prev ? prev.group : String(body.group || "");
            if (SCN_GROUPS.indexOf(group) < 0) return bad("分類不對");
            if (!key) {
              if (Object.keys(scn.custom).length >= 80) return bad("自訂情境太多了，請先整理");
              do { id = "c_" + crypto.randomBytes(4).toString("hex"); } while (scn.custom[id]);
            }
            const aiChange = !prev || prev.name !== name || prev.trig !== trig;
            await db().ref("/ordermsg/scn/custom/" + id).set({ name, group, trig, tpl, by: user.email, at: Date.now(), createdBy: (prev && prev.createdBy) || user.email, createdAt: (prev && (prev.createdAt || prev.at)) || Date.now() });
            await db().ref("/ordermsg/scn").update({ v: scn.v + 1, av: scn.av + (aiChange ? 1 : 0) });
          } else {
            if (!CATS[key] && !C.NOTICE_LABEL[key]) return bad("沒有這個情境");
            const def = C.NOTICE_LABEL[key] || CATS[key].label;
            const allow = C.catTpls(key), tp = (body.tpls && typeof body.tpls === "object") ? body.tpls : {};
            let ot = null; // 原本轉客服的類別：可以補一則固定回覆（留空＝拿掉，照舊轉客服）
            if (body.tpl != null && CATS[key] && CATS[key].mode === "human" && key !== "other") { ot = ownTpl(body.tpl); if (ot.err) return bad(ot.err); }
            await db().ref("/ordermsg/scn/names/" + key).set(name === def ? null : name);
            for (const k of allow) if (tp[k] != null) await db().ref("/ordermsg/config/templates/" + k).set(norm(tp[k]).slice(0, 3000));
            if (ot) { await db().ref("/ordermsg/scn/tpl/" + key).set(ot.t || null); await db().ref("/ordermsg/scn").update({ v: scn.v + 1 }); }
          }
          await addLog({ convId: "", orderNumber: "", cat: "", key: id, act: key ? "scn-save" : "scn-add", by: user.email, status: 0 });
          return res.json(Object.assign(configView(await loadConfig()), { key: id }));
        }

        // 回覆規則圖：刪除（其實是停用，可以還原）或還原一個情境
        case "scnOff": {
          const scn = await loadScn(); const key = String(body.key || ""), off = body.off !== false;
          if (!((CATS[key] && key !== "other") || C.NOTICE_LABEL[key] || (isCustomKey(key) && scn.custom[key]))) return res.status(400).json({ error: "這個情境不能刪除" });
          await db().ref("/ordermsg/scn/off/" + key).set(off ? { by: user.email, at: Date.now() } : null);
          await db().ref("/ordermsg/scn").update({ v: scn.v + 1, av: scn.av + (scn.custom[key] ? 1 : 0) });
          await addLog({ convId: "", orderNumber: "", cat: "", key, act: off ? "scn-off" : "scn-on", by: user.email, status: 0 });
          return res.json(configView(await loadConfig()));
        }

        // 回覆規則圖：客服確認這個情境的邏輯（沒問題／要調整＋備註）
        case "scnReview": {
          const scn = await loadScn(); const key = String(body.key || "");
          if (!(CATS[key] || C.NOTICE_LABEL[key] || (isCustomKey(key) && scn.custom[key]) || C.GUARDS.some((g) => g.key === key))) return res.status(400).json({ error: "沒有這個情境" });
          const st = ["ok", "fix"].indexOf(body.s) >= 0 ? String(body.s) : "";
          const v = st ? { s: st, note: st === "fix" ? norm(body.note).slice(0, 300) : "", by: user.email, at: Date.now() } : null;
          await db().ref("/ordermsg/scn/review/" + key).set(v);
          return res.json({ ok: true, key, review: v });
        }

        // 回覆規則圖：情境的處理方式。auto 自動回覆（管理者才能開）｜ready 帶好範本給客服確認｜hand 轉人工
        case "scnMode": {
          const scn = await loadScn(); const key = String(body.key || ""), mode = String(body.mode || "");
          const c = C.catOf(key, { scn });
          if (!c || c.mode !== "reply" || ["auto", "ready", "hand"].indexOf(mode) < 0) return res.status(400).json({ error: "這個情境不能改處理方式" });
          const canAuto = AUTO_KEYS().indexOf(key) >= 0 && !c.own;
          if (mode === "auto") { await permOnly("auto", "這個帳號不能開自動回覆"); if (!canAuto) return res.status(400).json({ error: "這個情境不能設定自動回覆" }); }
          await db().ref("/ordermsg/scn/hand/" + key).set(mode === "hand" ? { by: user.email, at: Date.now() } : null);
          if (canAuto) await db().ref("/ordermsg/config/auto/" + key).set(mode === "auto"); // 改成待確認或轉人工，自動回覆一起關掉
          await addLog({ convId: "", orderNumber: "", cat: "", key, act: "scn-mode", to: mode, by: user.email, status: 0 });
          return res.json(configView(await loadConfig()));
        }

        // 回覆規則圖：「一律轉人工」裡可以關的那幾條（管理者）
        case "scnGuard": {
          adminOnly();
          const key = String(body.key || "");
          if (!C.isGuardSw(key)) return res.status(400).json({ error: "這一條是固定的，不能關" });
          await db().ref("/ordermsg/scn/guard/" + key).set(body.on === false ? false : null);
          await addLog({ convId: "", orderNumber: "", cat: "", key, act: body.on === false ? "guard-off" : "guard-on", by: user.email, status: 0 });
          return res.json(configView(await loadConfig()));
        }

        // 回覆規則圖：單一類別的自動回覆開關（管理者，或開了 auto 權限的帳號）
        case "scnAuto": {
          await permOnly("auto", "這個帳號不能改自動回覆");
          const key = String(body.key || "");
          if (AUTO_KEYS().indexOf(key) < 0) return res.status(400).json({ error: "這個情境不能設定自動回覆" });
          await db().ref("/ordermsg/config/auto/" + key).set(body.on === true);
          if (body.on === true) await db().ref("/ordermsg/scn/hand/" + key).set(null);
          await addLog({ convId: "", orderNumber: "", cat: "", key, act: body.on === true ? "scn-auto-on" : "scn-auto-off", by: user.email, status: 0 });
          return res.json(configView(await loadConfig()));
        }

        // 現貨出貨天數：客服也可以改（倉庫塞車時切換），會記在紀錄裡
        case "setShipDays": {
          const v = String(body.value || "");
          if (SHIP_DAYS.indexOf(v) < 0) return res.status(400).json({ error: "沒有這個選項" });
          await db().ref("/ordermsg/config").update({ shipDays: v });
          await addLog({ convId: "", orderNumber: "", cat: "", act: "shipdays", to: v, by: user.email, status: 0 });
          return res.json({ ok: true, shipDays: v });
        }

        case "saveConfig": {
          await configOnly();
          // 舊版頁面會把範本和自動回覆整包送回來，可能蓋掉別人剛在規則圖上改的內容，所以只收新版頁面的存檔
          if (body.v !== 2) return res.status(409).json({ error: "這個頁面是舊版，請重新整理後再存" });
          const before = await loadConfig();
          let inCfg = body.config || {};
          // 不是管理者：只收這一頁上的六個欄位，其他（各情境的自動回覆、範本、AI 把關、出貨天數）照原本的不動
          if (!user.admin) { const only = {}; ["live", "record", "remindDay", "sheetId", "openers", "closers"].forEach((k) => { if (inCfg[k] !== undefined) only[k] = inCfg[k]; }); inCfg = only; }
          const c = cleanConfig(inCfg, before);
          await db().ref("/ordermsg/config").set(Object.assign(c, { updatedAt: Date.now(), updatedBy: user.email }));
          await addLog({ convId: "", orderNumber: "", cat: "", act: c.live && !before.live ? "config-live" : "config", by: user.email, status: 0 });
          return res.json(configView(await loadConfig()));
        }

        // 「開關與報表」的權限：列出可以用這個工具的帳號、誰開了權限（管理者）
        case "permList": {
          adminOnly();
          const us = await toolUsers(); const pm = (await db().ref("/ordermsg/perm").get()).val() || {};
          return res.json({ ok: true, users: us.map((u) => { const m = pm[u.uid] || {}; return Object.assign(u, { config: m.config === true, auto: m.auto === true, scan: m.scan === true }); }) });
        }
        // 一次開關一項：what = config｜auto｜scan（舊版頁面只送 config，照舊收）
        case "permSet": {
          adminOnly();
          const us = await toolUsers(); const u = us.find((x) => x.uid === String(body.uid || ""));
          if (!u) return res.status(400).json({ error: "找不到這個帳號" });
          const what = body.what === undefined ? "config" : String(body.what), on = body.what === undefined ? body.config === true : body.on === true;
          if (PERMS.indexOf(what) < 0) return res.status(400).json({ error: "沒有這個權限項目" });
          const ref = db().ref("/ordermsg/perm/" + u.uid); const cur = (await ref.get()).val() || {};
          const next = {}; PERMS.forEach((k) => { if (k === what ? on : cur[k] === true) next[k] = true; });
          await ref.set(Object.keys(next).length ? Object.assign(next, { email: u.email, by: user.email, at: Date.now() }) : null);
          await addLog({ convId: "", orderNumber: "", cat: "", key: u.email, act: on ? "perm-on" : "perm-off", to: what, by: user.email, status: 0 });
          return res.json({ ok: true, uid: u.uid, what, on, config: next.config === true, auto: next.auto === true, scan: next.scan === true });
        }

        // 檢查報表連不連得上（管理者）
        case "sheetCheck": {
          await configOnly();
          const cfg = await loadConfig();
          const email = await serviceEmail();
          if (!cfg.sheetId) return res.json({ ok: true, email, connected: false, why: "還沒設定報表" });
          try { const rows = await sheetRows(cfg.sheetId); return res.json({ ok: true, email, connected: true, rows: rows.length }); }
          catch (e) { return res.json({ ok: true, email, connected: false, why: String(e.message || e).slice(0, 160) }); }
        }

        case "scan": {
          await permOnly("scan", "這個帳號不能按立即掃描");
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
  { schedule: "every 10 minutes", region: "asia-east1", timeZone: "Asia/Taipei", memory: "512MiB", timeoutSeconds: 240, secrets: [SHOPLINE_TOKEN, ANTHROPIC_KEY] },
  async () => { try { console.log("scan", JSON.stringify(await runScan("排程"))); } catch (e) { console.error("scan failed", e); } }
);
