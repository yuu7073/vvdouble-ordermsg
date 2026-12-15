// VV DOUBLE · 訂單訊息助理 · 分類規則（純函式，方便單元測試）
// 只看文字做判斷，不呼叫任何外部服務。回覆範本一律存在資料庫，不寫在這裡。

// 類別：key → { label 顯示名稱, mode 預設處理方式, tpl 對應範本 }
//   mode: reply 用範本回覆｜human 轉人工｜skip 不用回
const CATS = {
  closing:       { label: "收尾", mode: "skip" },
  image:         { label: "圖片", mode: "human" },
  refund_info:   { label: "退款資料", mode: "reply", tpl: "refund_ack" },
  return_form:   { label: "退貨申請", mode: "reply", tpl: "return_guide" },
  return_ask:    { label: "詢問退貨", mode: "reply", tpl: "return_form" },
  return_other:  { label: "退貨後續", mode: "human" },
  return_sent:   { label: "已寄回", mode: "reply", tpl: "return_sent" },
  return_progress: { label: "問退貨包裹進度", mode: "human" },
  refund_method: { label: "回覆退款方式", mode: "reply", tpl: "refund_method" },
  bank_ask:      { label: "選匯款・還沒給帳戶", mode: "reply", tpl: "bank_ask" },
  multi:         { label: "一次問好幾件事", mode: "human" },
  answer:        { label: "回覆客服的提問", mode: "human" },
  after_notice:  { label: "通知後的回覆", mode: "human" },
  urge:          { label: "催促追問", mode: "human" },
  english:       { label: "英文訊息", mode: "human" },
  member:        { label: "會員帳號", mode: "human" },
  price:         { label: "金額優惠", mode: "human" },
  invoice:       { label: "發票", mode: "human" },
  deadline:      { label: "指定日期・加急", mode: "human" },
  address:       { label: "收件資料", mode: "human" },
  size_q:        { label: "商品諮詢", mode: "human" },
  exchange:      { label: "換貨・選錯", mode: "human" },
  refund_status: { label: "退款進度", mode: "human" },
  refund_wait:   { label: "退款進度・未退款", mode: "reply", tpl: "refund_wait" },
  refund_done:   { label: "退款進度・已退款", mode: "reply", tpl: "refund_done" },
  cancel:        { label: "取消訂單", mode: "human" },
  cancel_ok:     { label: "取消訂單・可取消", mode: "reply", tpl: "cancel_ok", op: "cancel" },
  cancel_no:     { label: "取消訂單・已出貨", mode: "reply", tpl: "cancel_no" },
  cancel_done:   { label: "取消訂單・已取消", mode: "reply", tpl: "cancel_done" },
  modify:        { label: "併單改單", mode: "reply", tpl: "modify" },
  ship_time:     { label: "出貨時間・現貨", mode: "reply", tpl: "ship_time" },
  ship_preorder: { label: "出貨時間・預購", mode: "reply", tpl: "ship_preorder" },
  ship_other:    { label: "出貨狀況", mode: "human" },
  product:       { label: "商品庫存", mode: "human" },
  defect:        { label: "商品瑕疵", mode: "reply", tpl: "defect" },
  other:         { label: "其他", mode: "human" },
};

// 範本清單：key → 顯示名稱（內容由管理者在工具裡設定）
const TEMPLATES = {
  return_form:  "退貨申請表（請客人提供品項、數量、原因、退款方式）",
  return_guide: "退貨寄回說明",
  modify:       "訂單無法修改",
  ship_time:    "出貨時間（現貨訂單）",
  ship_preorder: "出貨時間（含預購商品的訂單）可用 {預購品項} {預計出貨日}",
  cancel_ok:    "取消訂單：還沒出貨、未付款，工具會先取消訂單再回這則",
  cancel_no:    "取消訂單：已出貨無法取消　可用 {訂單編號}",
  cancel_done:  "取消訂單：訂單本來就已經取消",
  refund_ack:   "收到匯款資料：已登記到報表",
  return_sent:  "客人說已寄回、給寄件單據",
  refund_method: "客人回覆退款方式（購物金／退刷），已登記　可用 {退款方式}",
  bank_ask:     "客人選匯款但還沒給帳戶",
  defect:       "商品瑕疵：先請客人提供照片",
  refund_wait:  "問退款進度：報表上還沒退款",
  refund_done:  "問退款進度：報表上已退款　可用 {退款日期} {退款方式} {退款金額}",
  refund_card:  "退款完成通知：退刷　可用 {退款金額} {退款日期}",
  refund_credit: "退款完成通知：購物金　可用 {退款金額} {退款日期}",
  refund_bank:  "退款完成通知：匯款　可用 {退款金額} {退款日期}",
  pickup_remind: "取件提醒：超商到店後還沒取　可用 {到店日}",
  overdue_notice: "逾期未取：包裹已退回",
};

// 範本短名（回覆區的快速切換用）
const TPL_SHORT = { pickup_remind: "取件提醒", overdue_notice: "逾期未取退回", return_sent: "已寄回收到", refund_method: "退款方式已登記", bank_ask: "請提供匯款帳戶", cancel_done: "訂單已取消", refund_ack: "已收到匯款資料", defect: "瑕疵請提供照片", cancel_ok: "已幫您取消", cancel_no: "已出貨無法取消", return_form: "退貨申請表", return_guide: "寄回說明", modify: "無法修改訂單", ship_time: "現貨出貨", ship_preorder: "預購出貨", refund_wait: "退款處理中", refund_done: "已退款", refund_card: "退刷通知", refund_credit: "購物金通知", refund_bank: "匯款通知" };

// 分類群組（畫面左側用）
const GROUPS = [
  { key: "ship", label: "出貨", cats: ["ship_time", "ship_preorder", "ship_other"] },
  { key: "return", label: "退貨退款", cats: ["return_ask", "return_form", "return_sent", "return_progress", "return_other", "refund_method", "bank_ask", "refund_info", "refund_status", "refund_wait", "refund_done"] },
  { key: "order", label: "訂單異動", cats: ["cancel", "cancel_ok", "cancel_no", "cancel_done", "modify", "address", "deadline", "price", "invoice"] },
  { key: "product", label: "商品", cats: ["product", "size_q", "defect", "exchange"] },
  { key: "misc", label: "其他", cats: ["multi", "answer", "after_notice", "urge", "member", "english", "image", "other", "closing"] },
];
const METHOD_TPL = { "退刷": "refund_card", "購物金": "refund_credit", "匯款": "refund_bank" };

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
  // 客人照申請表回填時常常沒寫「退貨」兩個字
  if (/款式名稱/.test(t) && /數量|原因/.test(t)) return { cat: "return_form", bank };

  // 2) 只給匯款資料
  if (bank) return { cat: "refund_info", bank: true };

  // 2.5) 瑕疵、寄錯、少寄：一律給人看（放在「收尾」前面，免得「收到商品有瑕疵」被當成客套話）
  if (/瑕疵|破洞|破損|破掉|壞掉|壞的|壞了|損壞|髒污|汙漬|污漬|脫線|勾紗|掉扣|少寄|漏寄|寄錯|缺件|少了一|少一件|只有寄|只寄來|只寄了|只收到.{0,4}一件|裡面沒有|色差|發霉|有洞|裂開|拉鍊.{0,6}(?:卡|不順|拉不)/.test(t)) return { cat: "defect" };

  // 3) 收尾：很短、沒有問句
  const bare = t.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]/gu, "").replace(/[\s~～!！。.,，、…><3^_]+/gu, "");
  if (bare.length <= 14 && !hasQuestion(t) &&
      /^(好|ok|OK|Ok|嗯|恩|謝謝|感謝|感恩|了解|瞭解|收到|知道了|沒問題|麻煩|辛苦|有的|有收到|已收到|是的)/.test(bare) &&
      !/取消|退貨|退款|換|改|錯|少|沒收到|沒有收到|還沒|不是|不對/.test(bare)) return { cat: "closing" };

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
  if (/併單|合併訂單|訂單.*合併|合併.*訂單|修改訂單|更改訂單|改(?:成|為)?.{0,6}(?:地址|門市|尺寸|顏色|收件|超商|付款|宅配|店到店|取貨|鞋號|號碼)|顏色.{0,4}(?:可以|能).{0,2}改|(?:地址|門市|尺寸|顏色|收件|超商|付款).{0,6}(?:改成|改為|更改|換成|改一下)|換.{0,4}(?:門市|地址|超商|尺寸|顏色|大一號|小一號)/.test(t)) return { cat: "modify" };

  // 8) 出貨、到貨時間
  if (/出貨|寄出|到貨|配送|什麼時候.*(?:到|寄|收)|何時.*(?:到|寄|收)|幾天.*(?:到|寄|收)|多久.*(?:到|寄|收)/.test(t)) {
    // 單純問時間才套範本；提到訂單狀態、落差的要人看
    const simple = t.length <= 45 && !/顯示|已完成|狀態|但是|但在|可是|卻|還沒收到|沒收到|已經.*天|超過/.test(t);
    return { cat: simple ? "ship_time" : "ship_other" };
  }

  // 9) 商品、庫存
  if (/有貨|現貨|預購|補貨|追加|還有.*(?:嗎|可以買)|還會.*(?:出|進)|庫存/.test(t)) return { cat: "product" };

  // 10) 其餘再分細一點：都還是給人回，但分類清楚、統計看得出來
  if (/[A-Za-z]{3,}/.test(t) && !/[\u4e00-\u9fff]/.test(t)) return { cat: "english" };
  if (/發票|統編|載具/.test(t)) return { cat: "invoice" };
  if (/換貨|換尺寸|換大|換小|換一件|選錯|按錯|下錯|買錯|訂錯|可以換/.test(t)) return { cat: "exchange" };
  if (/金額|折扣|優惠|購物金|點數|多扣|少退|差額|價差|價格|折價|滿額|免運|運費|贈品|贈送|\d+\s*折/.test(t)) return { cat: "price" };
  if (/加急|急需|急著|趕著|來得及|(?:\d+\s*[\/月]\s*\d+|幾號|[週周]\S|星期\S|禮拜\S).{0,4}(?:前|之前|以前).{0,8}(?:到|收到|抵達|寄|出)/.test(t)) return { cat: "deadline" };
  if (/尺寸|尺碼|版型|偏大|偏小|會透|材質|彈性|身高|體重|腰圍|胸圍|臀圍|幾號|下水|洗滌|縮水|掉色|怎麼穿|怎麼洗/.test(t)) return { cat: "size_q" };
  if (/會員|帳號|登入|VIP|等級|生日禮/.test(t)) return { cat: "member" };
  if (/門市|地址|電話|手機|收件人|店號|店名/.test(t)) return { cat: "address" };
  if (/包裹|物流|貨態|黑貓|新竹貨運|順豐|DHL|海關|關稅|簡訊/.test(t)) return { cat: "ship_other" };
  if (/進度|還沒回|沒回|不回|都沒|等很久|有人嗎|在嗎|[?？]{2,}/.test(t)) return { cat: "urge" };

  return { cat: "other" };
}

// 語氣急或不滿、或本身就是急件的類型
function isUrgent(cat, text) {
  if (cat === "defect" || cat === "urge" || cat === "deadline") return true;
  return /什麼意思|到底|太誇張|很扯|客訴|消保|投訴|都沒回|沒人回|等很久|一直沒|第[二三四五]次|已經.{0,4}(?:天|週|周|禮拜|星期).{0,6}(?:沒|還)/.test(norm(text));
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

// 客人要取消：看訂單狀態
//   備貨中＋未付款 → 可以直接取消；已發貨／到店／取貨 → 回無法取消；其餘（已付款要退款、物流已受理…）轉人工
function resolveCancel(order) {
  const o = order || {};
  if (!o.status) return { cat: "cancel", why: "訂單讀取失敗" };
  if (o.status === "cancelled" || o.status === "removed") return { cat: "cancel_done", done: true, vars: { "訂單編號": String(o.order_number || "") } };
  if (o.status === "completed") return { cat: "cancel", why: "訂單已完成" };
  const ds = (o.order_delivery || {}).status || "";
  const ps = (o.order_payment || {}).status || "";
  const vars = { "訂單編號": String(o.order_number || "") };
  if (ds === "shipped" || ds === "arrived" || ds === "collected") return { cat: "cancel_no", vars };
  if (ds !== "pending") return { cat: "cancel", why: "物流已受理，要人確認" };
  if (ps !== "pending") return { cat: "cancel", why: "已付款，取消後要退款" };
  return { cat: "cancel_ok", vars };
}

// 客人只講了退款方式（購物金／退刷／匯款）
function pickRefundMethod(text) {
  const t = norm(text);
  const hits = [/刷退|退刷|信用卡/.test(t) ? "退刷" : "", /購物金/.test(t) ? "購物金" : "", /匯款|轉帳|匯回|匯到/.test(t) ? "匯款" : ""].filter(Boolean);
  return hits.length === 1 ? hits[0] : "";
}

// 參考客服上一句（prev）再判一次：同一句話在不同階段意思不同
function withContext(base, text, prev, hasImage) {
  const c = base.cat;
  const t = norm(text), q = hasQuestion(t);
  const SENT = /已.{0,6}寄回|已寄出|寄件了|寄出了|已經寄|寄回了|寄回囉|寄出去了|已前往.{0,6}(?:退件|寄件|寄回)|已完成寄件|已寄.{0,3}交貨便|寄件(?:收據|單據|編號|代碼|明細)|繳款證明|交貨便(?:代碼|單號)/;
  const prevAsks = /[?？]|嗎|呢/.test(String(prev).slice(-40));
  // 客服上一句是在問客人問題，客人回「好」「可以」不是客套，是要接著處理的答覆
  if (c === "closing" && prevAsks) return { cat: "answer" };
  // 客人說「已寄出」會先被當成問出貨，其實是退貨寄回
  if ((c === "ship_time" || c === "ship_other") && !q && SENT.test(t)) return { cat: "return_sent" };
  const PROG = /(?:收到|處理到|處理好).{0,6}(?:包裹|退貨)|(?:包裹|退貨).{0,8}(?:收到|處理)/;
  if ((c === "ship_other" || c === "ship_time") && q && PROG.test(t)) return { cat: "return_progress" };
  // 「購物金」會先被當成金額問題；如果是在回答退款方式，就算退款方式
  if (c === "price" && !q && t.length <= 30 && pickRefundMethod(t) && (/購物金還是|退款款項|退款方式/.test(prev) || /退款|退費|退回|幫我退|我要退|想退/.test(t))) return { cat: "refund_method" };
  if (c !== "other" && c !== "closing" && c !== "return_other" && c !== "image") return base;
  const askedMethod = /購物金還是|退款款項|退款方式/.test(prev);
  const sentGuide = /交貨便|寄回|美禎/.test(prev);
  if (!q && t.length <= 30 && pickRefundMethod(t) && (askedMethod || /退款|退費|退回|幫我退|我要退|想退/.test(t))) return { cat: "refund_method" };
  if (!q && SENT.test(t)) return { cat: "return_sent" };
  if (sentGuide && hasImage && (!t || (!q && t.length <= 30))) return { cat: "return_sent" };
  if (q && PROG.test(t)) return { cat: "return_progress" };
  if (c === "other" && /斷貨|不再追加|逾期未取|退回來/.test(prev)) return { cat: "after_notice" };
  if (c === "other" && prevAsks && !q && t.length <= 20) return { cat: "answer" };
  return base;
}

const FAMILY = { ship_time: "ship", ship_other: "ship", return_ask: "return", return_form: "return", return_sent: "return", return_other: "return", return_progress: "return",
  refund_info: "return", refund_method: "return", refund_status: "refund", cancel: "cancel", modify: "modify", product: "product", defect: "defect", other: "other" };

// 一次客人發話（可能連續留了好幾則）→ 類別
//   turn = { parts: [{ type, text }]（由舊到新）, prev: 客服上一則公開回覆 }
function classifyTurn(turn) {
  const parts = ((turn && turn.parts) || []).filter((p) => p && (norm(p.text) || p.type === "image"));
  const prev = norm(turn && turn.prev);
  const hasImage = parts.some((p) => p.type === "image");
  const texts = parts.map((p) => norm(p.text)).filter(Boolean);
  const all = texts.join("\n");
  if (!all) return hasImage ? withContext({ cat: "image" }, "", prev, true) : { cat: "other" };
  let whole = withContext(classify({ type: "text", text: all }), all, prev, hasImage);
  if (hasImage && whole.cat === "other") whole = { cat: "image" };
  whole.urgent = isUrgent(whole.cat, all);
  if (texts.length < 2) return whole;
  // 每一則各判一次：講到兩件以上不同的事 → 給人看，免得只回其中一件
  const kinds = [];
  texts.forEach((t) => {
    const c = withContext(classify({ type: "text", text: t }), t, prev, false).cat;
    if (c === "closing" || c === "image") return;
    if (c === "other" && !(hasQuestion(t) || t.length >= 15)) return;
    const f = FAMILY[c] || c;
    if (kinds.indexOf(f) < 0) kinds.push(f);
  });
  const formLike = whole.cat === "return_form" || whole.cat === "refund_info";
  const real = formLike ? kinds.filter((k) => ["other", "return", "answer", "member", "address"].indexOf(k) < 0) : kinds;
  if ((formLike && real.length >= 1) || (!formLike && real.length >= 2)) return { cat: "multi", bank: !!whole.bank, kinds: kinds.length, urgent: whole.urgent || kinds.indexOf("defect") >= 0 };
  return whole;
}

// 主動通知：從訂單搜尋結果挑出要提醒取件、要通知逾期退回的訂單
//   只看超商取貨（delivery_type = pickup）；門市自取、宅配不算
const NOTICE_LABEL = { pickup_remind: "取件提醒", overdue_notice: "逾期未取退回", refund_notice: "退款完成通知" };
function mdTaipei(iso) { const t = Date.parse(iso || ""); if (!t) return ""; const d = new Date(t + 8 * 3600000); return (d.getUTCMonth() + 1) + "/" + d.getUTCDate(); }
function noticeOf(order, kind) {
  const o = order || {}, d = o.order_delivery || {};
  if (d.delivery_type !== "pickup" || d.collected_at || !d.arrived_at || !/^[a-f0-9]{24}$/.test(String(o.id || ""))) return null;
  if (kind === "pickup_remind") { if (d.status !== "arrived" || o.status === "cancelled" || o.status === "removed") return null; }
  else if (kind === "overdue_notice") { if ((d.status !== "returned" && d.status !== "returning") || d.return_order_id) return null; }
  else return null;
  return { kind, orderId: String(o.id), orderNumber: String(o.order_number || ""), via: norm((d.name_translations || {})["zh-hant"] || ""), arrived: mdTaipei(d.arrived_at), returned: mdTaipei(d.returned_at) };
}
function noticeText(c, cfg) {
  const text = norm(((cfg || {}).templates || {})[c.kind]);
  if (!text) return { ok: false, why: "範本未設定" };
  if (/\{到店日\}/.test(text) && !c.arrived) return { ok: false, why: "沒有到店日" };
  const out = fill(text, { "到店日": c.arrived, "訂單編號": c.orderNumber });
  if (/\{[^{}]+\}/.test(out)) return { ok: false, why: "範本有沒填到的欄位" };
  return { ok: true, text: out };
}

function fill(text, vars) {
  return String(text || "").replace(/\{([^{}]+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
}

// ---------- 退貨退款報表 ----------
// 把客人的退貨訊息拆成報表欄位（拆不準的留給客服修，原文都在品項欄）
function parseReturn(text) {
  const lines = norm(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const bank = [], reasons = [], items = []; let method = "";
  const pickMethod = (l) => {
    const hits = [/刷退|退刷|信用卡/.test(l) ? "退刷" : "", /購物金/.test(l) ? "購物金" : "", /匯款|轉帳/.test(l) ? "匯款" : ""].filter(Boolean);
    return hits.length === 1 ? hits[0] : "";
  };
  lines.forEach((l) => {
    if (/請勿以圖片|如欲申請匯款|請協助提供以下資訊/.test(l)) return;
    if (/退款方式/.test(l)) { const m = pickMethod(l.replace(/退款方式(?:\(擇一\))?\s*[:：]?/, "")); if (m) method = m; return; }
    if (/銀行|郵局|戶名|代碼|帳戶|帳號|匯入/.test(l)) { bank.push(l); return; }
    const r = l.match(/原因\s*[:：]\s*(.+)/);
    if (r) { reasons.push(r[1].trim()); return; }
    if (/^(?:您好|你好|哈囉|謝謝|感謝|麻煩|我要退貨|想退貨|不好意思)[\s~～!！。，,]*$/.test(l)) return;
    items.push(l.replace(/^\d+\s*[.、)]\s*/, ""));
  });
  if (!method && bank.length) method = "匯款";
  return { items: items.join("\n"), reason: reasons.join("；"), method, bank: bank.join("\n") };
}

// 報表一列（A 到 M 欄）→ 物件
function sheetRow(arr, rowNumber) {
  const a = arr || [];
  const t = (i) => norm(a[i] == null ? "" : String(a[i]));
  // 助理在表上打「12/16」，試算表會存成日期序號（46372），這裡轉回月/日
  const day = (v) => { if (typeof v !== "number" || !(v > 20000 && v < 80000)) return t(8); const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000); return (d.getUTCMonth() + 1) + "/" + d.getUTCDate(); };
  return { row: rowNumber, at: t(0), orderNumber: t(1), items: t(2), reason: t(3), method: t(4), bank: t(5), amount: t(6),
    refunded: a[7] === true || /^true$/i.test(t(7)), refundDate: day(a[8]), notified: t(9), note: t(10), orderId: t(11), msgId: t(12) };
}

// 客人問退款進度：查報表
function refundLookup(rows, orderNumber) {
  const mine = (rows || []).filter((r) => r.orderNumber && r.orderNumber === String(orderNumber || ""));
  if (!mine.length) return { cat: "refund_status", why: "報表上沒有這張訂單" };
  const done = mine.filter((r) => r.refunded);
  if (done.length === mine.length) {
    const r = done[done.length - 1];
    return { cat: "refund_done", vars: { "退款日期": r.refundDate, "退款方式": r.method, "退款金額": r.amount } };
  }
  return { cat: "refund_wait", vars: {} };
}

// 助理勾了已退款、還沒通知客人的列
function pendingNotices(rows) {
  return (rows || []).filter((r) => r.refunded && !r.notified && r.orderNumber);
}
function noticePlan(r, cfg) {
  const tpl = METHOD_TPL[r.method];
  if (!tpl) return { ok: false, why: "退款方式沒填" };
  if (!/^[a-f0-9]{24}$/.test(r.orderId)) return { ok: false, why: "這列不是工具登記的，沒有訂單ID" };
  const text = norm(((cfg || {}).templates || {})[tpl]);
  if (!text) return { ok: false, why: "範本未設定" };
  const out = fill(text, { "退款金額": r.amount, "退款日期": r.refundDate });
  if (/\{[^{}]+\}/.test(out) || (/退款金額/.test(text) && !r.amount)) return { ok: false, why: "金額或日期沒填" };
  return { ok: true, text: out, tpl };
}

// 依設定決定這一則要怎麼處理
//   cfg = { live, auto:{cat:bool}, templates:{key:text} }
function plan(cat, cfg, vars) {
  const c = CATS[cat] || CATS.other;
  const out = { cat, label: c.label, mode: c.mode, tpl: c.tpl || "", op: c.op || "", text: "", auto: false, why: "" };
  if (c.mode !== "reply") return out;
  const text = norm(((cfg || {}).templates || {})[c.tpl]);
  if (!text) { out.mode = "human"; out.why = "範本未設定"; return out; }
  out.text = fill(text, vars);
  if (vars && Object.keys(vars).some((k) => text.indexOf("{" + k + "}") >= 0 && !vars[k])) { out.mode = "human"; out.why = "報表上這個欄位還沒填"; out.text = ""; return out; }
  if (/\{[^{}]+\}/.test(out.text)) { out.mode = "human"; out.why = "範本有沒填到的欄位"; out.text = ""; return out; }
  out.auto = !!((cfg || {}).live && ((cfg || {}).auto || {})[cat]);
  return out;
}

// 客服可以手動改成的類別（工具自己會再細分現貨／預購、可取消／已出貨…）
const BASE_CATS = ["ship_time", "ship_other", "return_ask", "return_form", "return_sent", "refund_method", "return_other", "refund_status", "refund_info", "cancel", "modify", "address", "deadline", "price", "invoice", "product", "size_q", "defect", "exchange", "answer", "after_notice", "urge", "member", "english", "image", "other", "closing"];

module.exports = { CATS, TEMPLATES, TPL_SHORT, GROUPS, METHOD_TPL, BASE_CATS, NOTICE_LABEL, isUrgent, noticeOf, noticeText, mdTaipei, classify, classifyTurn, withContext, pickRefundMethod, plan, resolveShip, resolveCancel, parseReturn, sheetRow, refundLookup, pendingNotices, noticePlan, fill, maskDigits, norm };
