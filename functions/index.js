// VV DOUBLE · 訂單訊息助理 · Cloud Function
// 網頁 → 這裡（Shopline token 在 Secret Manager，前端讀不到）→ Shopline Open API
// 資料庫 /ordermsg 只有這支程式讀寫（規則預設全鎖）；客人訊息內容不存資料庫，只存分類與處理狀態。
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { CATS, TEMPLATES, classify, plan, resolveShip, maskDigits, norm } = require("./classify");

const SHOPLINE_TOKEN = defineSecret("SHOPLINE_TOKEN"); // 與官網批次中心共用
admin.initializeApp();

const VERSION = "2026-12-16c";
const SL = "https://open.shopline.io/v1";
const TOOL = "ordermsg";
const MAX_AUTO_PER_SCAN = 20;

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
async function loadConfig() {
  const s = await db().ref("/ordermsg/config").get();
  const c = s.exists() ? s.val() : {};
  return { live: c.live === true, auto: c.auto || {}, templates: c.templates || {} };
}
function cleanConfig(b) {
  const out = { live: b.live === true, auto: {}, templates: {} };
  Object.keys(CATS).forEach((k) => { if (CATS[k].mode === "reply") out.auto[k] = !!((b.auto || {})[k]); });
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
async function getStates(ids) {
  const out = {};
  const snaps = await Promise.all(ids.map((id) => db().ref(`/ordermsg/state/${id}`).get()));
  snaps.forEach((s, i) => { if (s.exists()) out[ids[i]] = s.val(); });
  return out;
}
// 客人最後連續傳的幾則（中間沒有店家回覆）合起來判斷
function trailingCustomer(thread) {
  const texts = []; let hasImage = false;
  for (const m of thread) { // 由新到舊
    if (m.note) continue;
    if (m.byMerchant) break;
    if (m.type === "image") hasImage = true;
    if (m.text) texts.unshift(m.text);
  }
  return { text: texts.join("\n"), hasImage };
}
// 問出貨時間的，讀訂單內容分成現貨／預購／轉人工
async function shipOf(orderId) {
  try {
    const r = await slFetch(`/orders/${encodeURIComponent(orderId)}`);
    if (r.status !== 200) return { cat: "ship_other", why: "訂單讀取失敗" };
    return resolveShip(r.body);
  } catch (e) { return { cat: "ship_other", why: "訂單讀取失敗" }; }
}
async function sendOrderMessage(orderId, text, extra) {
  const body = Object.assign({ text, is_private: false, trackable_type: "Order", trackable_id: orderId }, extra || {});
  const r = await slFetch(`/orders/${encodeURIComponent(orderId)}/messages`, { method: "POST", json: body });
  const ok = r.status >= 200 && r.status < 300;
  return { ok, status: r.status, detail: ok ? "" : (typeof r.body === "string" ? r.body : JSON.stringify(r.body)).slice(0, 300), id: ok && r.body ? (r.body.id || "") : "" };
}

async function addLog(e) {
  await db().ref("/ordermsg/log").push(Object.assign({ at: Date.now() }, e));
}

// ---------- 掃描：判斷新進的客人訊息，該自動回的就回 ----------
async function runScan(by) {
  const cfg = await loadConfig();
  const data = await listConversations(1);
  const items = (data.items || []).filter((it) => it.last_message && it.last_message.sender_type === "User");
  const state = await getStates(items.map((it) => it.id));
  const out = { checked: 0, sent: 0, dry: 0, human: 0, skip: 0, failed: 0 };
  for (const it of items) {
    const lm = it.last_message;
    const st = state[it.id];
    if (st && st.lastMsgId === lm.id) continue; // 這一則已經處理過
    out.checked++;
    let cat = "other", bank = false;
    try {
      const tr = trailingCustomer(await getThread(it.id, 12));
      const c = tr.hasImage && !tr.text ? { cat: "image" } : classify({ type: "text", text: tr.text || lm.value || "" });
      cat = tr.hasImage && c.cat === "other" ? "image" : c.cat; bank = !!c.bank;
    } catch (e) {
      const c = classify({ type: lm.type, text: lm.value }); cat = c.cat; bank = !!c.bank;
    }
    let vars = null;
    if (cat === "ship_time") { const sh = await shipOf(it.order_id || it.id); cat = sh.cat; vars = sh.vars || null; }
    const p = plan(cat, cfg, vars);
    let act = p.mode === "skip" ? "skip" : p.mode === "human" ? "human" : "dry";
    let status = 0;
    if (p.mode === "reply" && p.auto && out.sent < MAX_AUTO_PER_SCAN) {
      const r = await sendOrderMessage(it.order_id || it.id, p.text);
      status = r.status; act = r.ok ? "sent" : "failed";
    }
    out[act]++;
    await db().ref(`/ordermsg/state/${it.id}`).set({ lastMsgId: lm.id, msgAt: lm.created_at || "", cat, bank, act, at: Date.now(), orderNumber: it.order_number || "" });
    await addLog({ convId: it.id, orderNumber: it.order_number || "", cat, act, by: by || "排程", status });
  }
  await db().ref("/ordermsg/meta").update({ lastScanAt: Date.now(), lastScan: out });
  return out;
}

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
          const items = await Promise.all((data.items || []).map(async (it) => {
            const lm = it.last_message || {};
            const fromCustomer = lm.sender_type === "User";
            const st = state[it.id] && state[it.id].lastMsgId === lm.id ? state[it.id] : null;
            const c = fromCustomer ? (st ? { cat: st.cat, bank: st.bank } : classify({ type: lm.type, text: lm.value })) : { cat: "" };
            let vars = null, shipWhy = "";
            if (fromCustomer && (c.cat === "ship_time" || c.cat === "ship_preorder") && !(st && st.act === "sent")) {
              const sh = await shipOf(it.order_id || it.id); c.cat = sh.cat; vars = sh.vars || null; shipWhy = sh.why || "";
            }
            const p = fromCustomer ? plan(c.cat, cfg, vars) : null;
            if (p && shipWhy && !p.why) p.why = shipWhy;
            return {
              id: it.id, orderId: it.order_id || it.id, orderNumber: it.order_number || "",
              at: lm.created_at || "", msgId: lm.id || "", fromCustomer, type: lm.type || "text",
              text: fromCustomer ? maskDigits(lm.value || "") : String(lm.value || ""),
              cat: c.cat, label: p ? p.label : "", mode: p ? p.mode : "", why: p ? p.why : "", auto: p ? p.auto : false,
              reply: p && p.mode === "reply" ? p.text : "", act: st ? st.act : "",
            };
          }));
          return res.json({ ok: true, items, page, total: (data.pagination || {}).total_count || 0, live: cfg.live });
        }

        // 單一對話最近幾則
        case "thread": {
          const id = String(body.id || "");
          if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).json({ error: "對話編號不對" });
          const th = await getThread(id, 20);
          return res.json({ ok: true, items: th.map((m) => ({ at: m.at, note: m.note, byMerchant: m.byMerchant, type: m.type, text: m.byMerchant ? m.text : maskDigits(m.text) })) });
        }

        // 手動送出一則回覆（管理者）
        case "send": {
          adminOnly();
          const orderId = String(body.orderId || "");
          const text = norm(body.text);
          if (!/^[a-f0-9]{24}$/.test(orderId)) return res.status(400).json({ error: "訂單編號不對" });
          if (!text || text.length > 3000) return res.status(400).json({ error: "回覆內容是空的或太長" });
          const extra = body.extra && typeof body.extra === "object" ? body.extra : null;
          const r = await sendOrderMessage(orderId, text, extra);
          await addLog({ convId: orderId, orderNumber: String(body.orderNumber || ""), cat: String(body.cat || ""), act: r.ok ? "sent" : "failed", by: user.email, status: r.status });
          if (r.ok && body.msgId) await db().ref(`/ordermsg/state/${orderId}`).update({ lastMsgId: String(body.msgId), act: "sent", at: Date.now() });
          return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, id: r.id } : { error: "Shopline 沒有收下這則回覆（" + r.status + "）", detail: r.detail });
        }

        // 查一張訂單會被判成現貨還是預購（管理者檢查用）
        case "shipInfo": {
          adminOnly();
          const oid = String(body.orderId || "");
          if (!/^[a-f0-9]{24}$/.test(oid)) return res.status(400).json({ error: "訂單編號不對" });
          const sh = await shipOf(oid);
          return res.json({ ok: true, ship: sh, plan: plan(sh.cat, await loadConfig(), sh.vars || null) });
        }

        case "config":
          return res.json({ ok: true, config: await loadConfig(), cats: CATS, templates: TEMPLATES });

        case "saveConfig": {
          adminOnly();
          const c = cleanConfig(body.config || {});
          await db().ref("/ordermsg/config").set(Object.assign(c, { updatedAt: Date.now(), updatedBy: user.email }));
          await addLog({ convId: "", orderNumber: "", cat: "", act: c.live ? "config-live" : "config", by: user.email, status: 0 });
          return res.json({ ok: true, config: c });
        }

        case "scan": {
          adminOnly();
          return res.json({ ok: true, result: await runScan(user.email) });
        }

        case "log": {
          const s = await db().ref("/ordermsg/log").orderByKey().limitToLast(200).get();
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

// 每 10 分鐘掃一次。自動發送預設關閉：沒打開之前只記錄「會怎麼處理」，不會送出任何訊息。
exports.ordermsgScan = onSchedule(
  { schedule: "every 10 minutes", region: "asia-east1", timeZone: "Asia/Taipei", memory: "512MiB", timeoutSeconds: 240, secrets: [SHOPLINE_TOKEN] },
  async () => { try { console.log("scan", JSON.stringify(await runScan("排程"))); } catch (e) { console.error("scan failed", e); } }
);
