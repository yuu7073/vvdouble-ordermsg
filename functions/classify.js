// VV DOUBLE · 訂單訊息助理 · 分類規則（純函式，方便單元測試）
// 只看文字做判斷，不呼叫任何外部服務。回覆範本一律存在資料庫，不寫在這裡。

// 類別：key → { label 顯示名稱, mode 預設處理方式, tpl 對應範本 }
//   mode: reply 用範本回覆｜human 轉人工｜skip 不用回
const CATS = {
  closing:       { label: "收尾", mode: "skip" },
  image:         { label: "圖片", mode: "human" },
  refund_info:   { label: "退款資料", mode: "human" },
  return_form:   { label: "退貨申請", mode: "reply", tpl: "return_guide" },
  return_ask:    { label: "詢問退貨", mode: "reply", tpl: "return_form" },
  return_other:  { label: "退貨後續", mode: "human" },
  refund_status: { label: "退款進度", mode: "human" },
  cancel:        { label: "取消訂單", mode: "human" },
  modify:        { label: "併單改單", mode: "reply", tpl: "modify" },
  ship_time:     { label: "出貨時間・現貨", mode: "reply", tpl: "ship_time" },
  ship_preorder: { label: "出貨時間・預購", mode: "reply", tpl: "ship_preorder" },
  ship_other:    { label: "出貨狀況", mode: "human" },
  product:       { label: "商品庫存", mode: "human" },
  other:         { label: "其他", mode: "human" },
};

// 範本清單：key → 顯示名稱（內容由管理者在工具裡設定）
const TEMPLATES = {
  return_form:  "退貨申請表（請客人提供品項、數量、原因、退款方式）",
  return_guide: "退貨寄回說明",
  modify:       "訂單無法修改",
  ship_time:    "出貨時間（現貨訂單）",
  ship_preorder: "出貨時間（含預購商品的訂單）可用 {預購品項} {預計出貨日}",
};

function norm(s) {
  return String(s || "").replace(/\r/g, "").trim();
}

// 一長串數字（帳號、電話）遮起來，只留末 3 碼
function maskDigits(s) {
  return String(s || "").replace(/\d(?:[ -]?\d){7,}/g, (m) => {
    const d = m.replace(/\D/g, "");
    return "●●●●" + d.slice(-3);
  });
}

function hasQuestion(t) {
  return /[?？]|嗎|呢|什麼時候|何時|多久|幾天|可以.*(?:嗎|麼)|能不能|怎麼|如何|是否/.test(t);
}

function classify(msg) {
  const type = (msg && msg.type) || "text";
  const t = norm(msg && msg.text);
  if (type === "image" || type === "media" || (!t && type !== "text")) return { cat: "image" };
  if (!t) return { cat: "other" };

  const longDigits = /\d(?:[ -]?\d){7,}/.test(t);
  const bank = longDigits && /銀行|郵局|戶名|代碼|匯入|匯款|轉帳/.test(t);
  const mentionsReturn = /退貨|想退|要退/.test(t) && !/退款了|退刷了|入帳/.test(t);

  // 1) 退貨申請：客人已經列出品項、數量、原因（可能同時附匯款資料）
  if (mentionsReturn && /款式名稱|品項|數量\s*[:：]|原因\s*[:：]|退貨原因/.test(t)) return { cat: "return_form", bank };

  // 2) 只給匯款資料
  if (bank) return { cat: "refund_info", bank: true };

  // 3) 收尾：很短、沒有問句
  const bare = t.replace(/[\s~～!！。.,，、…><3❤️💖🙏🥺😊👌^_]+/gu, "");
  if (bare.length <= 14 && !hasQuestion(t) &&
      /^(好|ok|OK|Ok|嗯|恩|謝謝|感謝|感恩|了解|瞭解|收到|知道了|沒問題|麻煩|辛苦)/.test(bare) &&
      !/取消|退貨|退款|換|改/.test(bare)) return { cat: "closing" };

  // 4) 問退貨／退款處理到哪了 → 退款進度
  if (/(?:退款|退刷|退貨).{0,10}(?:完成|好了|處理好|進度|了嗎|了沒|收到了)/.test(t) && hasQuestion(t)) return { cat: "refund_status" };

  // 4) 退貨：問怎麼退 → 給申請表；其餘（寄回時間、單據…）轉人工
  if (mentionsReturn) {
    const asking = /流程|怎麼|如何|可以退|能退|可退|想退|要退|申請|需要退/.test(t);
    const followUp = /包裹|寄回|寄出|寄件|單號|收據|已寄|寄了/.test(t);
    return { cat: asking && !followUp ? "return_ask" : "return_other" };
  }

  // 5) 退款進度
  if (/退款|退刷|入帳|刷退/.test(t)) return { cat: hasQuestion(t) ? "refund_status" : "other" };

  // 6) 取消訂單（「先不取消」「取消會員折扣是什麼」不算）
  const cancelNeg = /不取消|不用取消|取消.{0,4}(?:會員|折扣|優惠|活動)/.test(t);
  if (!cancelNeg && /取消/.test(t)) return { cat: "cancel" };

  // 7) 併單、改單
  if (/併單|合併訂單|訂單.*合併|合併.*訂單|修改訂單|更改訂單|改(?:成|為)?.{0,6}(?:地址|門市|尺寸|顏色|收件|超商|付款)|換.{0,4}(?:門市|地址|超商)/.test(t)) return { cat: "modify" };

  // 8) 出貨、到貨時間
  if (/出貨|寄出|到貨|配送|什麼時候.*(?:到|寄|收)|何時.*(?:到|寄|收)|幾天.*(?:到|寄|收)|多久.*(?:到|寄|收)/.test(t)) {
    // 單純問時間才套範本；提到訂單狀態、落差的要人看
    const simple = t.length <= 45 && !/顯示|已完成|狀態|但是|但在|可是|卻|還沒收到|沒收到|已經.*天|超過/.test(t);
    return { cat: simple ? "ship_time" : "ship_other" };
  }

  // 9) 商品、庫存
  if (/有貨|現貨|預購|補貨|追加|還有.*(?:嗎|可以買)|還會.*(?:出|進)|庫存/.test(t)) return { cat: "product" };

  return { cat: "other" };
}

// 用訂單內容判斷「問出貨時間」要回哪一種
//   訂單商品的預購數量 > 0 且預購提示寫「預購…預計 YYYY/MM/DD」→ 預購
//   其餘（沒有預購數量，或提示寫現貨）→ 現貨
//   已進入出貨流程、已取消、或預購卻讀不到日期 → 轉人工
function resolveShip(order) {
  const o = order || {};
  if (!o.status || o.status === "cancelled" || o.status === "removed") return { cat: "ship_other", why: "訂單已取消或讀不到" };
  const ds = (o.order_delivery || {}).status || "";
  if (ds !== "pending") return { cat: "ship_other", why: "已進入出貨流程" };
  const pre = []; let latest = "", latestKey = 0, unknown = false;
  (o.subtotal_items || []).forEach((it) => {
    if (!(Number(it.preorder_quantity) > 0)) return;
    const note = norm(((it.preorder_note_translations || {})["zh-hant"]) || "");
    if (/現貨/.test(note) && !/預購/.test(note)) return; // 開了預購功能但標示為現貨
    if (!/預購/.test(note)) { unknown = true; return; }
    const m = note.match(/(\d{4})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})/);
    if (!m) { unknown = true; return; }
    const key = Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
    if (key > latestKey) { latestKey = key; latest = `${m[1]}/${m[2]}/${m[3]}`; }
    const name = norm(((it.title_translations || {})["zh-hant"]) || "");
    if (name && pre.indexOf(name) < 0) pre.push(name);
  });
  if (unknown) return { cat: "ship_other", why: "預購商品讀不到出貨日" };
  if (pre.length) return { cat: "ship_preorder", vars: { "預購品項": pre.join("\n"), "預計出貨日": latest } };
  return { cat: "ship_time", vars: {} };
}

function fill(text, vars) {
  return String(text || "").replace(/\{([^{}]+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
}

// 依設定決定這一則要怎麼處理
//   cfg = { live, auto:{cat:bool}, templates:{key:text} }
function plan(cat, cfg, vars) {
  const c = CATS[cat] || CATS.other;
  const out = { cat, label: c.label, mode: c.mode, tpl: c.tpl || "", text: "", auto: false, why: "" };
  if (c.mode !== "reply") return out;
  const text = norm(((cfg || {}).templates || {})[c.tpl]);
  if (!text) { out.mode = "human"; out.why = "範本未設定"; return out; }
  out.text = fill(text, vars);
  if (/\{[^{}]+\}/.test(out.text)) { out.mode = "human"; out.why = "範本有沒填到的欄位"; out.text = ""; return out; }
  out.auto = !!((cfg || {}).live && ((cfg || {}).auto || {})[cat]);
  return out;
}

module.exports = { CATS, TEMPLATES, classify, plan, resolveShip, fill, maskDigits, norm };
