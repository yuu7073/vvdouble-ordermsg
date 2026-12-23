// VV DOUBLE · 訂單訊息助理 · 分類規則（純函式，方便單元測試）
// 只看文字做判斷，不呼叫任何外部服務。回覆範本一律存在資料庫，不寫在這裡。

// 類別：key → { label 顯示名稱, mode 預設處理方式, tpl 對應範本 }
//   mode: reply 用範本回覆｜human 轉人工｜skip 不用回
const CATS = {
  closing:       { label: "收尾", mode: "skip" },
  thanks:        { label: "道謝", mode: "reply", tpl: "thanks" },
  keep_order:    { label: "維持原訂單", mode: "reply", tpl: "keep_order" },
  image:         { label: "圖片", mode: "human" },
  refund_info:   { label: "退款資料", mode: "reply", tpl: "refund_ack" },
  return_form:   { label: "退貨申請", mode: "reply", tpl: "return_guide" },
  return_ask:    { label: "詢問退貨", mode: "reply", tpl: "return_form" },
  return_no:     { label: "不提供退貨的商品", mode: "reply", tpl: "return_no" },
  return_store:  { label: "退貨・門市訂單", mode: "reply", tpl: "return_store" },
  return_late:   { label: "退貨・超過鑑賞期", mode: "reply", tpl: "return_late" },
  return_other:  { label: "退貨後續", mode: "human" },
  return_sent:   { label: "已寄回", mode: "reply", tpl: "return_sent" },
  sent_bank:     { label: "已寄回＋退款資料", mode: "reply", tpl: "return_sent" },
  return_progress: { label: "問退貨包裹進度", mode: "human" },
  refund_method: { label: "回覆退款方式", mode: "reply", tpl: "refund_method" },
  bank_ask:      { label: "選匯款・還沒給帳戶", mode: "reply", tpl: "bank_ask" },
  bank_check:    { label: "匯款資料要確認", mode: "reply", tpl: "bank_recheck" },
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
  cancel_part:   { label: "取消部分商品", mode: "human" },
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
  return_guide: "退貨寄回說明　可用 [已填退款方式] [未填退款方式]",
  return_no:    "訂單商品都是 39 折以下或貼身衣物：第一次說明不提供退貨（客人再要求就照一般退貨）　可用 {不可退品項}",
  return_store: "門市買的訂單來問退貨：說明門市售出不提供退換貨　可用 {訂單編號}",
  return_late:  "取貨超過 7 天才來問退貨：說明已超過鑑賞期　可用 {取件日} {鑑賞期到}",
  modify:       "訂單無法修改",
  ship_time:    "出貨時間（現貨訂單）　可用 {出貨天數}",
  ship_preorder: "出貨時間（含預購商品的訂單）可用 {預購品項} {預計出貨日}",
  cancel_ok:    "取消訂單：還沒出貨、未付款，工具會先取消訂單再回這則",
  cancel_no:    "取消訂單：已出貨無法取消　可用 {訂單編號}",
  cancel_done:  "取消訂單：訂單本來就已經取消",
  refund_ack:   "收到匯款資料：已登記到報表",
  return_sent:  "客人說已寄回、給寄件單據",
  refund_method: "客人回覆退款方式（購物金／退刷），已登記　可用 {退款方式}",
  bank_ask:     "客人選匯款但還沒給帳戶",
  bank_recheck: "匯款資料對不上（銀行名稱和代碼不同家、帳號位數不對）：請客人再確認　可用 {問題}",
  defect:       "商品瑕疵：先請客人提供照片",
  refund_wait:  "問退款進度：報表上還沒退款",
  refund_done:  "問退款進度：報表上已退款　可用 {退款日期} {退款金額} [匯款] [退刷] [購物金]",
  refund_card:  "退款完成通知：退刷　可用 {退款金額} {退款日期}",
  refund_credit: "退款完成通知：購物金　可用 {退款金額} {退款日期}",
  refund_bank:  "退款完成通知：匯款　可用 {退款金額} {退款日期}",
  pickup_remind: "取件提醒：超商到店後還沒取　可用 {到店日} [已付款] [貨到付款]",
  overdue_notice: "逾期未取：包裹已退回",
  thanks:       "客人道謝（同一張訂單只回一次）",
  keep_order:   "客服問要維持原訂單還是取消，客人回覆維持原訂單出貨",
};

// 範本短名（回覆區的快速切換用）
// 新增的範本第一次上線時資料庫裡還沒有內容：用這裡的預設（照客服實際回覆的寫法），之後在畫面上改過就用改過的
const TPL_DEFAULT = {
  return_store: "DEAR 非常抱歉，這邊與您說明\n此訂單{訂單編號}\n是您在門市購買的商品\n門市售出是無提供退換貨的 > <\n謝謝您",
  return_late: "DEAR 非常抱歉，小編這邊查詢 您已於{取件日}取件完成\n七日鑑賞期是至{鑑賞期到} 目前已超過七日鑑賞期\n是無法申請退貨的 😢😢",
};
const TPL_SHORT = { return_store: "門市不提供退換", return_late: "已超過鑑賞期", return_no: "不提供退貨", thanks: "不會", keep_order: "好的謝謝", bank_recheck: "請確認匯款資料", pickup_remind: "取件提醒", overdue_notice: "逾期未取退回", return_sent: "已寄回收到", refund_method: "退款方式已登記", bank_ask: "請提供匯款帳戶", cancel_done: "訂單已取消", refund_ack: "已收到匯款資料", defect: "瑕疵請提供照片", cancel_ok: "已幫您取消", cancel_no: "已出貨無法取消", return_form: "退貨申請表", return_guide: "寄回說明", modify: "無法修改訂單", ship_time: "現貨出貨", ship_preorder: "預購出貨", refund_wait: "退款處理中", refund_done: "已退款", refund_card: "退刷通知", refund_credit: "購物金通知", refund_bank: "匯款通知" };

// 分類群組（畫面左側用）
const GROUPS = [
  { key: "ship", label: "出貨", cats: ["ship_time", "ship_preorder", "ship_other"] },
  { key: "return", label: "退貨退款", cats: ["return_ask", "return_no", "return_store", "return_late", "return_form", "return_sent", "sent_bank", "return_progress", "return_other", "refund_method", "bank_ask", "refund_info", "bank_check", "refund_status", "refund_wait", "refund_done"] },
  { key: "order", label: "訂單異動", cats: ["cancel", "cancel_part", "cancel_ok", "cancel_no", "cancel_done", "keep_order", "modify", "address", "deadline", "price", "invoice"] },
  { key: "product", label: "商品", cats: ["product", "size_q", "defect", "exchange"] },
  { key: "misc", label: "其他", cats: ["multi", "answer", "after_notice", "urge", "member", "english", "image", "other", "thanks", "closing"] },
];
const METHOD_TPL = { "退刷": "refund_card", "購物金": "refund_credit", "匯款": "refund_bank" };

// 回覆規則圖（設定頁）：分類的左右位置、順序，以及每一類「看什麼」的說明
const MAP = [
  { key: "return", label: "退貨退款", side: "R", cats: ["return_ask", "return_no", "return_store", "return_late", "return_form", "return_sent", "sent_bank", "refund_method", "bank_ask", "refund_info", "bank_check", "refund_wait", "refund_done", "refund_status", "return_progress", "return_other"] },
  { key: "order", label: "訂單異動", side: "R", cats: ["cancel_ok", "cancel_no", "cancel_done", "keep_order", "modify", "cancel", "cancel_part", "address", "deadline", "price", "invoice"] },
  { key: "ship", label: "出貨", side: "L", cats: ["ship_time", "ship_preorder", "ship_other"] },
  { key: "product", label: "商品", side: "L", cats: ["defect", "product", "size_q", "exchange"] },
  { key: "misc", label: "其他", side: "L", cats: ["thanks", "closing", "multi", "answer", "after_notice", "urge", "member", "english", "image", "other"] },
  { key: "notice", label: "工具主動發", side: "L", fixed: true, cats: ["pickup_remind", "overdue_notice", "refund_notice"] },
];
const DESC = {
  return_ask: "客人問怎麼退、說想退貨", return_no: "訂單全是特價品或貼身衣物，第一次問退貨",
  return_store: "門市買的訂單（實體商店取貨）來問退貨或給退貨資料", return_late: "取貨超過 7 天才來問退貨或給退貨資料", return_form: "客人給了退貨資料，登記報表；沒寫退款方式先提醒",
  return_sent: "客人說寄出了或傳收據", sent_bank: "已寄出又給退款資料，登記報表", refund_method: "客人選購物金或退刷，登記報表", bank_ask: "客人選匯款但沒給帳戶",
  refund_info: "客人給匯款帳戶，檢查後登記報表", bank_check: "銀行和代碼對不上、帳號位數不對，不登記", refund_wait: "問退款進度，報表上還沒退款", refund_done: "問退款進度，報表上已退款",
  refund_status: "問退款進度，報表查不到這張訂單", return_progress: "問退貨包裹收到了沒", return_other: "其他退貨之後的事",
  cancel_ok: "要取消，訂單未付款、還在備貨", cancel_no: "要取消，訂單已進出貨流程", cancel_done: "要取消，訂單本來就已取消", keep_order: "客服問過，客人說照原訂單出貨",
  modify: "要併單、改品項、尺寸或取貨方式", cancel: "要取消，訂單狀態不屬於上面三種", cancel_part: "只想取消部分商品", address: "要改收件人、地址、電話或取貨門市",
  deadline: "指定哪天前要收到、要加急", price: "金額、折扣、購物金", invoice: "發票、統編",
  ship_time: "問出貨時間，訂單都是現貨", ship_preorder: "問出貨時間，訂單有預購品", ship_other: "顯示已出貨沒收到、物流異常",
  defect: "收到瑕疵、破損、寄錯、少寄", product: "問有沒有貨、會不會補貨", size_q: "問尺寸、材質、版型", exchange: "想換貨、選錯尺寸",
  thanks: "只是道謝，同一張訂單只回一次", closing: "「好」「收到」這類收尾", multi: "一次講了兩件以上的事", answer: "在回答客服上一句的提問", after_notice: "收到通知後的回覆",
  urge: "催促、追問怎麼還沒回", member: "會員帳號、登入問題", english: "英文訊息", image: "只傳了圖片", other: "以上都不是",
  pickup_remind: "超商到店後還沒取", overdue_notice: "包裹逾期未取被退回", refund_notice: "助理在報表勾了已退款",
};

// 規則圖「一律轉人工」那一支：符合就不自動回覆，交給客服確認。sw＝管理者可以關；其餘是固定的
const GUARDS = [
  { key: "g_fit", label: "還有別的問題沒回答到", desc: "除了這個情境，客人還問了別的事，範本回不完整", note: "還有別的問題沒回答到", sw: true },
  { key: "g_again", label: "自動回覆後又來訊", desc: "上一則是工具自動回的，客人接著又回話", note: "上一則是自動回覆，客人又來訊", sw: true },
  { key: "g_image", label: "有附圖片", desc: "工具看不到圖片內容；「已寄回」附收據除外", note: "有附圖片，工具看不到內容", sw: true },
  { key: "g_tone", label: "語氣不滿或很急", desc: "抱怨、催促、等很久沒人回", note: "語氣不滿或很急", sw: true },
  { key: "g_ai", label: "規則和 AI 判讀不同", desc: "兩邊判的情境不一樣，或 AI 沒回應" },
  { key: "g_multi", label: "一次問好幾件事", desc: "一則留言講了兩件以上的事" },
  { key: "g_noreturn", label: "有不提供退貨的商品", desc: "訂單裡部分商品是 39 折以下或貼身衣物" },
  { key: "g_dup", label: "剛回過同一個範本", desc: "同一張訂單三天內不重複回一樣的內容" },
  { key: "g_note", label: "客服留了內部備註", desc: "代表客服看過了，不再自動回" },
];
const GUARD_NOTE = {}; GUARDS.forEach((g) => { if (g.note) GUARD_NOTE[g.key] = g.note; });
const isGuardSw = (k) => GUARDS.some((g) => g.key === k && g.sw);
const guardOn = (k, cfg) => !isGuardSw(k) || (scnOf(cfg).guard || {})[k] !== false; // 預設都開
// 情境被設成「轉人工」：有範本也不帶、不自動回，一律由客服回
const isHand = (cat, cfg) => !!(scnOf(cfg).hand || {})[cat];

function norm(s) {
  return String(s || "").replace(/\r/g, "").trim();
}

// 一長串數字（帳號、電話）遮起來，只留末 3 碼
const half = (s) => String(s || "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
function maskDigits(s) {
  return half(s).replace(/\d(?:[ -]?\d){7,}/g, (m) => {
    const d = m.replace(/\D/g, "");
    return "●●●●" + d.slice(-3);
  });
}

function hasQuestion(t) {
  return /[?？]|嗎|呢|什麼時候|何時|多久|幾天|可以.*(?:嗎|麼)|能不能|怎麼|如何|是否/.test(t);
}

// 只寫銀行名稱（含簡稱）、沒有「銀行」兩個字的匯款資料，例：「中國信託 822 帳號」。
// 名稱後面要緊接著帳號（前面可以有三碼銀行代碼）；電話、訂單編號那種數字不算，免得「新光三越 0912…」「樂天…訂單 2026…」被當成帳戶
let bankNameRe_ = null;
function bankByName(t) {
  if (!bankNameRe_) bankNameRe_ = new RegExp("(?:" + [].concat(...Object.keys(BANKS).map((k) => BANKS[k])).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")[^\\d]{0,8}(?:(\\d{3})\\D{1,3})?(\\d(?:[ -]?\\d){7,15})(?!\\d)", "i");
  const m = bankNameRe_.exec(t); if (!m) return false;
  const d = m[2].replace(/\D/g, "");
  if (m[1] && BANKS[m[1]]) return d.length >= 8 && d.length <= 16;
  return d.length <= 16 && (d.length >= 11 || (d.length === 10 && d[0] !== "0"));
}
const RETURN_ITEM = /裙|褲|洋裝|上衣|外套|襯衫|背心|T恤|衛衣|帽T|大學T|針織|毛衣|內衣|內褲|靴|鞋|包包|帽子|襪|套裝|兩件式|連身|罩衫|西裝|大衣|羽絨|牛仔/i;
const RETURN_QTY = /\d\s*件|[一二兩三四五]\s*件|[xX*＊]\s*\d|[+＋、,，\/].{0,12}(?:裙|褲|洋裝|上衣|外套|襯衫|背心|靴|鞋|兩件式)/;
const RETURN_WHY = /尺寸不合|太大|太小|太長|太短|不合身|不合適|不適合|重複|買錯|訂錯|下錯|不喜歡|色差|購物金|退刷|匯款/;

function classify(msg) {
  const type = (msg && msg.type) || "text";
  const t = norm(msg && msg.text);
  if (type === "image" || type === "media" || (!t && type !== "text")) return { cat: "image" };
  if (!t) return { cat: "other" };

  const longDigits = /\d(?:[ -]?\d){7,}/.test(t);
  const bank = longDigits && (/銀行|郵局|戶名|代碼|匯入|匯款|轉帳/.test(t) || bankByName(t));
  const mentionsReturn = /退貨|想退|要退/.test(t) && !/退款了|退刷了|入帳/.test(t);

  // 1) 退貨申請：客人已經列出品項、數量、原因（可能同時附匯款資料）
  if (mentionsReturn && /款式名稱|品項|數量\s*[:：]|原因\s*[:：]|退貨原因/.test(t)) return { cat: "return_form", bank };
  // 客人照申請表回填時常常沒寫「退貨」兩個字
  if (/款式名稱/.test(t) && /數量|原因/.test(t)) return { cat: "return_form", bank };

  // 1b) 沒照申請表寫，但直接說要退、又給了匯款帳戶 → 也是退貨申請
  //     loose：不是照表格填的，要 AI 也判成退貨申請才自動登記報表
  const wantReturn = /(?:想|要|需要|幫我|申請|辦理)退(?!款|刷|費|回|到|至|給|還)/.test(t);
  const sentBack = /包裹|寄回|寄出|寄件|單號|收據|已寄|寄了/.test(t);
  if (wantReturn && bank && !sentBack) return { cat: "return_form", bank: true, loose: true };
  // 1c) 直接說要退哪幾件，也講了原因或退款方式（不是在問能不能退、怎麼退）
  if (wantReturn && !sentBack && !hasQuestion(t) && RETURN_ITEM.test(t) && RETURN_QTY.test(t) && RETURN_WHY.test(t)) return { cat: "return_form", bank, loose: true };

  // 2) 只給匯款資料
  if (bank) return { cat: "refund_info", bank: true };

  // 2.5) 瑕疵、寄錯、少寄：一律給人看（放在「收尾」前面，免得「收到商品有瑕疵」被當成客套話）
  if (/瑕疵|破洞|破損|破掉|壞掉|壞的|壞了|損壞|髒污|汙漬|污漬|脫線|勾紗|掉扣|少寄|漏寄|寄錯|缺件|少了一|少一件|只有寄|只寄來|只寄了|只收到.{0,4}一件|裡面沒有|色差|發霉|有洞|裂開|拉鍊.{0,6}(?:卡|不順|拉不)/.test(t)) return { cat: "defect" };

  // 3) 收尾：很短、沒有問句
  const bare = t.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]/gu, "").replace(/[\s~～!！。.,，、…><3^_]+/gu, "");
  if (bare.length <= 14 && !hasQuestion(t) &&
      /^(好|ok|OK|Ok|嗯|恩|謝謝|感謝|感恩|了解|瞭解|收到|知道了|沒問題|麻煩|辛苦|有的|有收到|已收到|是的)/.test(bare) &&
      !/取消|退貨|退款|換|改|錯|少|沒收到|沒有收到|還沒|不是|不對/.test(bare)) return { cat: /謝|感恩|thank/i.test(bare) ? "thanks" : "closing" };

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
  // 只取消其中幾件 → 不能整筆取消，交給客服
  const cancelPart = /其中|部分|部份|單件|單品|品項|某(?:件|個|款)|[這那一二兩三1-9]\s*(?:件|款|條|個商品)|(?:黑|白|灰|藍|紅|粉|綠|咖|米|杏|紫|黃)色/.test(t) && !/整筆|全部|整張|全取消|都取消|都不要/.test(t);
  if (!cancelNeg && /取消/.test(t)) return { cat: cancelPart ? "cancel_part" : "cancel" };

  // 7) 併單、改單
  if (/併單|合併訂單|訂單.*合併|合併.*訂單|修改訂單|更改訂單|改(?:成|為)?.{0,6}(?:地址|門市|尺寸|顏色|收件|超商|付款|宅配|店到店|取貨|鞋號|號碼)|顏色.{0,4}(?:可以|能).{0,2}改|(?:地址|門市|尺寸|顏色|收件|超商|付款).{0,6}(?:改成|改為|更改|換成|改一下)|換.{0,4}(?:門市|地址|超商)/.test(t)) return { cat: "modify" };
  // 「可以換小一號嗎」：收到貨之後是換貨，還沒出貨才是改單 → 先當換貨，後面讀到訂單還沒出貨再改回併單改單（swap）
  if (/換.{0,4}(?:尺寸|顏色|大一號|小一號|[大小]\s*[一1]?\s*[號碼])/.test(t)) return { cat: "exchange", swap: true };

  // 8) 出貨、到貨時間
  if (/出貨|寄出|到貨|配送|什麼時候.*(?:到|寄|收)|何時.*(?:到|寄|收)|幾天.*(?:到|寄|收)|多久.*(?:到|寄|收)/.test(t)) {
    // 單純問時間才套範本；提到訂單狀態、落差的要人看
    const simple = t.length <= 45 && !/顯示|已完成|狀態|但是|但在|可是|卻|還沒收到|沒收到|已經.*天|超過/.test(t);
    // 要真的在問時間才套範本：「那就原訂單出貨吧」「麻煩盡快出貨」這種是答覆或交代，交給客服
    const asking = hasQuestion(t) || /請問|想問|詢問|想知道|甚麼時候|啥時|幾時|哪時|幾號|哪天|時間|日期|預計|大概|會出貨|會寄|會到/.test(t);
    const deciding = /(?:原訂單|原定單|原本|照原|維持|照舊|不取消|不用取消|不改|不用改).{0,10}(?:出貨|寄出)|(?:出貨|寄出)(?:吧|就好|即可|就可以)/.test(t);
    return { cat: simple && asking && !deciding ? "ship_time" : "ship_other" };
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
  // 在門市買東西、店員怎麼了：不是要改收件資料
  if (/(?:去|到|在|於).{0,6}門市.{0,10}(?:買|購|消費|試穿|逛)|門市.{0,6}(?:購買|買的|買了|消費|店員|人員|小姐)|店員|實體店/.test(t)) return { cat: "other" };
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
  // 同一則裡說「已寄出」又給了匯款資料：登記匯款資料，回覆用已寄回的範本
  if (c === "refund_info" && !q && new RegExp(SENT.source + "|已寄件|已.{0,12}寄出").test(t)) return { cat: "sent_bank", bank: true };
  // 客服問「維持原訂單還是取消」，客人回維持原訂單（常會帶到「出貨」，不是在問出貨時間）
  const prevKeep = /維持原(?:訂|定)單|是否維持|或是需要取消|僅能整筆.{0,6}取消/.test(String(prev).slice(-120));
  const keepSay = /原(?:訂|定)單|原本的?訂單|維持|照原|照舊|不取消|不用取消|不改了|不用改|直接出貨|(?:出貨|寄出)(?:吧|就好|即可|就可以)/.test(t);
  const cancelSay = /取消/.test(t.replace(/不用?取消|不要取消|先不取消/g, ""));
  if (prevKeep && keepSay && !cancelSay && !q && t.length <= 45) return { cat: "keep_order" };
  // 客服上一句是在問客人問題，客人回「好」「可以」不是客套，是要接著處理的答覆
  if ((c === "closing" || c === "thanks") && prevAsks) return { cat: "answer" };
  // 客人說「已寄出」會先被當成問出貨，其實是退貨寄回
  if ((c === "ship_time" || c === "ship_other") && !q && SENT.test(t)) return { cat: "return_sent" };
  const PROG = /(?:收到|處理到|處理好).{0,6}(?:包裹|退貨)|(?:包裹|退貨).{0,8}(?:收到|處理)/;
  if ((c === "ship_other" || c === "ship_time") && q && PROG.test(t)) return { cat: "return_progress" };
  // 「購物金」會先被當成金額問題；如果是在回答退款方式，就算退款方式
  if (c === "price" && !q && t.length <= 30 && pickRefundMethod(t) && (/購物金還是|退款款項|退款方式/.test(prev) || /退款|退費|退回|幫我退|我要退|想退/.test(t))) return { cat: "refund_method" };
  if (c !== "other" && c !== "closing" && c !== "thanks" && c !== "return_other" && c !== "image") return base;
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

const FAMILY = { keep_order: "modify", sent_bank: "return", ship_time: "ship", ship_other: "ship", return_ask: "return", return_no: "return", return_store: "return", return_late: "return", return_form: "return", return_sent: "return", return_other: "return", return_progress: "return",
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
    if (c === "closing" || c === "thanks" || c === "image") return;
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
// 客服自訂的情境（回覆規則圖新增的）：key 是 c_ 開頭，內容存在設定裡，不寫在程式
const scnOf = (cfg) => (cfg && cfg.scn) || {};
//   own：範本內容存在規則圖的資料裡（不在範本清單），一律給客服確認、不自動送
function catOf(cat, cfg) {
  if (CATS[cat]) { // 原本轉客服的類別，客服可以在規則圖上補一則固定回覆
    const t = CATS[cat].mode === "human" && cat !== "other" ? norm((scnOf(cfg).tpl || {})[cat]) : "";
    return t ? Object.assign({}, CATS[cat], { mode: "reply", tpl: cat, own: true, text: t }) : CATS[cat];
  }
  const cu = (scnOf(cfg).custom || {})[cat];
  return cu ? { label: cu.name, mode: norm(cu.tpl) ? "reply" : "human", tpl: cat, custom: true, own: true, text: cu.tpl || "" } : null;
}
function labelOf(cat, cfg) { const c = catOf(cat, cfg); return (scnOf(cfg).names || {})[cat] || NOTICE_LABEL[cat] || (c ? c.label : cat); }
const isOff = (cat, cfg) => !!(scnOf(cfg).off || {})[cat];
// 這一類用到哪幾個範本
function catTpls(cat) { return cat === "refund_notice" ? ["refund_bank", "refund_card", "refund_credit"] : NOTICE_LABEL[cat] ? [cat] : CATS[cat] && CATS[cat].tpl ? [CATS[cat].tpl] : []; }
function mdTaipei(iso) { const t = Date.parse(iso || ""); if (!t) return ""; const d = new Date(t + 8 * 3600000); return (d.getUTCMonth() + 1) + "/" + d.getUTCDate(); }
function noticeOf(order, kind) {
  const o = order || {}, d = o.order_delivery || {};
  if (d.delivery_type !== "pickup" || d.collected_at || !d.arrived_at || !/^[a-f0-9]{24}$/.test(String(o.id || ""))) return null;
  if (kind === "pickup_remind") { if (d.status !== "arrived" || o.status === "cancelled" || o.status === "removed") return null; }
  else if (kind === "overdue_notice") { if ((d.status !== "returned" && d.status !== "returning") || d.return_order_id) return null; }
  else return null;
  return { kind, orderId: String(o.id), orderNumber: String(o.order_number || ""), via: norm((d.name_translations || {})["zh-hant"] || ""), paid: (o.order_payment || {}).status === "completed", arrived: mdTaipei(d.arrived_at), returned: mdTaipei(d.returned_at) };
}
function noticeText(c, cfg) {
  const text = norm(((cfg || {}).templates || {})[c.kind]);
  if (!text) return { ok: false, why: "範本未設定" };
  if (/\{到店日\}/.test(text) && !c.arrived) return { ok: false, why: "沒有到店日" };
  const out = fill(text, { "到店日": c.arrived, "訂單編號": c.orderNumber, "付款": c.paid ? "已付款" : "貨到付款" });
  if (/\{[^{}]+\}/.test(out)) return { ok: false, why: "範本有沒填到的欄位" };
  return { ok: true, text: vary(out, cfg, c.kind, c.orderId) };
}

// 範本裡「[匯款]」「[已付款]」這種開頭的行：符合才留下（方括號拿掉），不符合整行不出現
const LINE_TAGS = ["匯款", "退刷", "購物金", "已付款", "貨到付款", "已填退款方式", "未填退款方式"];
const tagOf = (line) => { const m = String(line).match(/^\s*\[([^\[\]]+)\]\s?(.*)$/); return m && LINE_TAGS.indexOf(m[1]) >= 0 ? m : null; };
const hasTagLine = (text) => norm(text).split("\n").some((l) => !!tagOf(l));
function fill(text, vars) {
  const v = vars || {};
  const on = [v["退款方式"], v["付款"], v["退款方式狀態"]].filter(Boolean);
  return String(text || "").split("\n").map((l) => { const m = tagOf(l); return !m ? l : on.indexOf(m[1]) >= 0 ? m[2] : null; }).filter((l) => l !== null).join("\n")
    .replace(/\{([^{}]+)\}/g, (m, k) => (v[k] != null ? String(v[k]) : m));
}

// 開頭、結尾輪替：同一個範本每次稍微不一樣。同一則訊息（seed 相同）結果固定，畫面看到的就是會送出的
const INFO_TPL = ["return_guide", "refund_ack", "refund_method", "return_sent"]; // 客人剛提供資料的回覆，才會用「感謝您的回覆」這類結尾
const NO_VARY = ["thanks", "keep_order", "return_store", "return_late"]; // 說明不能退的，照範本原樣，不換開頭、不加結尾
const NO_CLOSER = ["defect", "cancel_no"]; // 道歉、無法取消這種，結尾不加「謝謝您」
const listOf = (v) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => norm(x)).filter(Boolean).slice(0, 8);
function hash(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function vary(text, cfg, tpl, seed) {
  let out = norm(text);
  if (!out || NO_VARY.indexOf(tpl) >= 0) return out;
  const ops = listOf((cfg || {}).openers), cls = listOf((cfg || {}).closers);
  const h = hash(String(seed || "") + "|" + String(tpl || ""));
  if (ops.length >= 2) {
    const cur = ops.slice().sort((a, b) => b.length - a.length).find((o) => out.indexOf(o) === 0 && (out.length === o.length || /\s/.test(out.charAt(o.length))));
    if (cur) out = ops[h % ops.length] + out.slice(cur.length);
  }
  const pool = NO_CLOSER.indexOf(tpl) >= 0 ? [] : cls.filter((c) => !/回覆/.test(c) || INFO_TPL.indexOf(tpl) >= 0);
  if (pool.length) {
    const lines = out.split("\n"), last = lines[lines.length - 1].trim(), k = h >>> 8;
    if (cls.indexOf(last) >= 0) { lines[lines.length - 1] = pool[k % pool.length]; out = lines.join("\n"); }
    else if (!/謝|感恩|麻煩了|[:：]$/.test(last)) { const i = k % (pool.length + 1); if (i) out += "\n" + pool[i - 1]; }
  }
  return out;
}

// 匯款資料檢查：銀行名稱和代碼是不是同一家、帳號位數像不像
const BANKS = { "004": ["臺灣銀行", "台灣銀行", "臺銀", "台銀"], "005": ["土地銀行", "土銀"], "006": ["合作金庫", "合庫"], "007": ["第一銀行", "第一商銀", "一銀"], "008": ["華南"], "009": ["彰化銀行", "彰化商銀", "彰銀"],
  "011": ["上海商", "上海銀行"], "012": ["富邦", "北富銀"], "013": ["國泰", "世華"], "016": ["高雄銀行"], "017": ["兆豐"], "048": ["王道"], "050": ["臺灣企銀", "台灣企銀", "中小企業銀行", "中小企銀", "臺企銀", "台企銀"],
  "052": ["渣打"], "053": ["台中銀行", "臺中銀行", "台中商銀", "臺中商銀"], "054": ["京城"], "081": ["滙豐", "匯豐", "HSBC"], "101": ["瑞興"], "102": ["華泰"], "103": ["新光"], "108": ["陽信"], "118": ["板信"], "147": ["三信"],
  "700": ["郵局", "郵政"], "803": ["聯邦"], "805": ["遠東"], "806": ["元大"], "807": ["永豐"], "808": ["玉山"], "809": ["凱基"], "810": ["星展"], "812": ["台新", "臺新", "Richart"], "816": ["安泰"],
  "822": ["中國信託", "中國信托", "中信"], "823": ["將來銀行"], "824": ["連線銀行", "連線商銀", "LINE Bank", "LINEBank"], "826": ["樂天"] };
function bankCheck(text) {
  const t = half(norm(text)).replace(/[（]/g, "(").replace(/[）]/g, ")").replace(/[－—–]/g, "-"), low = t.toLowerCase();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = [], codes = [];
  const add = (arr, c) => { if (BANKS[c] && arr.indexOf(c) < 0) arr.push(c); };
  Object.keys(BANKS).forEach((code) => BANKS[code].forEach((a) => {
    if (low.indexOf(a.toLowerCase()) < 0) return;
    add(names, code);
    const near = new RegExp("(?:" + esc(a) + "[^\\d\\n]{0,6}(?<!\\d)(\\d{3})(?![\\d-])|(?<![\\d-])(\\d{3})(?!\\d)\\s*" + esc(a) + ")", "gi");
    let m; while ((m = near.exec(t))) add(codes, m[1] || m[2]);
  }));
  let m; const r1 = /(?:代碼|代號)\s*[:：]?\s*[（(]?\s*(\d{3})(?!\d)/g; while ((m = r1.exec(t))) add(codes, m[1]);
  const r2 = /[（(]\s*(\d{3})\s*[)）]/g; while ((m = r2.exec(t))) add(codes, m[1]);
  if (names.length && codes.length && !codes.some((c) => names.indexOf(c) >= 0))
    return { ok: false, why: "銀行名稱和代碼對不上（寫" + BANKS[names[0]][0] + "，代碼是 " + codes[0] + " " + BANKS[codes[0]][0] + "）",
      ask: "您提供的銀行名稱是「" + BANKS[names[0]][0] + "」，但銀行代碼 " + codes[0] + " 是「" + BANKS[codes[0]][0] + "」" };
  if (!names.length && !codes.length && !/銀行|農會|漁會|合作社|信合社|信用部/.test(t)) return { ok: false, why: "沒寫銀行名稱或代碼", ask: "沒有看到銀行名稱或銀行代碼" };
  let body = t; codes.forEach((c) => { body = body.replace(new RegExp("(?<![\\d-])" + c + "(?![\\d-])", "g"), " / "); }); // 代碼不要跟帳號黏在一起算
  const runs = (body.match(/\d(?:[ -]?\d){5,}/g) || []).map((x) => x.replace(/\D/g, "")).filter((d) => !/^20\d{15}$/.test(d));
  const post = (names.indexOf("700") >= 0 || codes.indexOf("700") >= 0) && runs.filter((d) => d.length === 7).length >= 2;
  const longest = runs.reduce((a, d) => Math.max(a, d.length), 0);
  if (!post && longest < 10) return longest ? { ok: false, why: "帳號只有 " + longest + " 碼，不像完整的帳號", ask: "銀行帳號只有 " + longest + " 碼，可能不完整" } : { ok: false, why: "沒看到帳號", ask: "沒有看到銀行帳號" };
  if (longest > 16) return { ok: false, why: "帳號有 " + longest + " 碼，太長", ask: "銀行帳號有 " + longest + " 碼，可能多打了" };
  return { ok: true, why: "", ask: "" };
}

// ---------- 退貨退款報表 ----------
// 把客人的退貨訊息拆成報表欄位（拆不準的留給客服修，原文都在品項欄）
function parseReturn(text) {
  const lines = norm(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const bank = [], reasons = [], items = []; let method = "", lastBank = false;
  const methodHits = (l) => [/刷退|退刷|信用卡/.test(l) ? "退刷" : "", /購物金/.test(l) ? "購物金" : "", /匯款|轉帳/.test(l) ? "匯款" : ""].filter(Boolean);
  const BANKWORD = /銀行|郵局|戶名|代碼|代號|帳戶|帳號|匯入|農會|漁會|信合社|信用合作社/;
  const hasBankName = (l) => { const low = l.toLowerCase(); return Object.keys(BANKS).some((c) => BANKS[c].some((x) => low.indexOf(x.toLowerCase()) >= 0)); };
  // 整行只有一串帳號（10 到 16 碼；手機號碼、訂單編號不算）
  const acctLike = (l) => { const d = half(l).replace(/[\s\-－—–]/g, ""); return /^\d{10,16}$/.test(d) && !/^09\d{8}$/.test(d); };
  lines.forEach((l) => {
    const wasBank = lastBank; lastBank = false;
    if (/請勿以圖片|如欲申請匯款|請協助提供以下資訊/.test(l)) return;
    // 客人把客服的問句整段貼回來再填：問句本身不是品項
    if (/小幫手這邊要做退貨申請|要先和您確認|再麻煩回[覆復]以便|謝謝配合/.test(l)) return;
    if (/退款方式/.test(l)) {
      const rest = l.replace(/^\d+\s*[.、)]\s*/, "").replace(/退款方式(?:\s*[（(]擇一[）)])?\s*[:：]?\s*/, "");
      const hits = methodHits(rest);
      if (hits.length > 1) return;                       // 沒填，還是客服問句裡的「購物金/退刷/匯款」
      if (hits.length === 1) method = hits[0];
      if (hits[0] === "退刷" || hits[0] === "購物金") return;
      // 同一行接著寫銀行資料（退款方式:中國信託代號822、退款方式:匯款-玉山808 0123…）
      const tail = rest.replace(/^(?:銀行)?(?:匯款|轉帳)\s*[-－—–:：,，、]*\s*/, "").trim();
      if (tail && (BANKWORD.test(tail) || hasBankName(tail) || /\d{3,}/.test(half(tail)))) { bank.push(tail); lastBank = true; }
      return;
    }
    const itemLine = /款式|名稱|數量|原因/.test(l);
    if (BANKWORD.test(l) || (!itemLine && hasBankName(l)) || acctLike(l)) { bank.push(l); lastBank = true; return; }
    // 帳號下一行單獨寫的戶名
    if (wasBank && /^[\u4e00-\u9fff]{2,4}$/.test(l) && !/謝謝|感謝|麻煩|您好|你好/.test(l)) { bank.push(l); return; }
    // 整行只寫退款方式（「匯款-」「購物金」）
    if (/^(?:匯款|轉帳|購物金|退刷|刷退)\s*[-－—–:：]?$/.test(l)) { if (!method) method = methodHits(l)[0] || ""; lastBank = /匯款|轉帳/.test(l); return; }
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

// 不提供退貨的商品：限時促銷價 39 折以下（含），或品名看得出是貼身衣物
//   訂單上「price」是原價、「item_price」是實際售價；門市手動單（CustomProduct）和加購品看不出原價，不判斷折數
const INTIMATE = /內衣|內著|內褲|胸罩|bra\b|bra\s*top|bratop|安全褲/i;
const dollars = (m) => (m && typeof m === "object" ? Number(m.dollars != null ? m.dollars : (m.cents || 0) / 100) : Number(m) || 0);
// 這張訂單能不能走線上退貨：門市買的不行；取貨超過 7 天（鑑賞期）不行。回傳 null＝沒有這兩種狀況
// 鑑賞期：取貨日＋7 天當天還算（12/21 取貨 → 到 12/28）。只認 Shopline 上的取貨時間，沒有取貨時間的（宅配等）不判斷
// inFlowAt：這張訂單之前送出退貨申請表／寄回說明的時間；那時候還在鑑賞期內，就當作客人是在期限內申請的
const DAY_MS = 86400000, dayNo = (ms) => Math.floor((ms + 8 * 3600000) / DAY_MS);
function returnBlock(order, msgAt, inFlowAt) {
  const o = order || {}, d = o.order_delivery || {};
  const name = norm((d.name_translations || {})["zh-hant"] || "");
  if (d.platform === "shop_crm" || /實體(?:商店|店面)取貨/.test(name) || /^線下門市/.test(norm(o.order_remarks))) return { kind: "store", vars: { "訂單編號": String(o.order_number || "") } };
  const got = Date.parse(d.collected_at || "");
  if (!got) return null;
  const until = dayNo(got) + 7, at = Number(msgAt) || Date.now();
  if (dayNo(at) <= until) return null;
  if (inFlowAt && dayNo(Number(inFlowAt)) <= until) return null;
  return { kind: "late", vars: { "取件日": mdTaipei(d.collected_at), "鑑賞期到": mdTaipei(new Date(got + 7 * DAY_MS).toISOString()) } };
}
function nonReturnable(order) {
  const items = ((order || {}).subtotal_items || []).filter((it) => it && Number(it.quantity || 1) > 0);
  const list = [];
  items.forEach((it) => {
    const title = norm(((it.title_translations || {})["zh-hant"]) || it.title || "");
    const price = dollars(it.price), paid = dollars(it.item_price);
    const cheap = it.item_type === "Product" && price > 0 && paid > 0 && paid <= price * 0.39 + 0.5;
    const intimate = INTIMATE.test(title);
    if (cheap || intimate) list.push({ title, why: cheap ? "39折以下" : "貼身衣物", flag: cheap ? "有特價品" : "有貼身衣物" });
  });
  return { list, all: items.length > 0 && list.length === items.length };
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
  const out = fill(text, { "退款金額": r.amount, "退款日期": r.refundDate, "退款方式": r.method });
  if (/\{[^{}]+\}/.test(out) || (/退款金額/.test(text) && !r.amount)) return { ok: false, why: "金額或日期沒填" };
  return { ok: true, text: vary(out, cfg, tpl, r.orderId + "|" + r.row), tpl };
}

const k2why = (gv, text) => (text.indexOf("{出貨天數}") >= 0 && !gv["出貨天數"] ? "還沒設定出貨天數" : "報表上這個欄位還沒填");
// 依設定決定這一則要怎麼處理
//   cfg = { live, auto:{cat:bool}, templates:{key:text} }
function plan(cat, cfg, vars, seed) {
  const c = catOf(cat, cfg) || CATS.other;
  const out = { cat, label: catOf(cat, cfg) ? labelOf(cat, cfg) : c.label, mode: c.mode, tpl: c.tpl || "", op: c.op || "", text: "", auto: false, why: "" };
  if (c.mode !== "reply") return out;
  if (isHand(cat, cfg)) { out.mode = "human"; out.op = ""; out.why = "這個情境設成轉人工"; return out; }
  const text = norm(c.own ? c.text : ((cfg || {}).templates || {})[c.tpl]);
  if (!text) { out.mode = "human"; out.why = "範本未設定"; return out; }
  const gv = Object.assign({ "出貨天數": (cfg || {}).shipDays || "" }, vars || {});
  out.text = fill(text, gv);
  if (Object.keys(gv).some((k) => text.indexOf("{" + k + "}") >= 0 && !gv[k])) { out.mode = "human"; out.why = k2why(gv, text); out.text = ""; return out; }
  if (/\{[^{}]+\}/.test(out.text)) { out.mode = "human"; out.why = "範本有沒填到的欄位"; out.text = ""; return out; }
  out.text = vary(out.text, cfg, c.tpl, seed);
  out.auto = !c.own && !!((cfg || {}).live && ((cfg || {}).auto || {})[cat]); // 客服自己加的範本不自動送，一律給客服確認
  return out;
}

// 客服可以手動改成的類別（工具自己會再細分現貨／預購、可取消／已出貨…）
const BASE_CATS = ["ship_time", "ship_other", "return_ask", "return_form", "return_sent", "refund_method", "return_other", "refund_status", "refund_info", "cancel", "cancel_part", "modify", "address", "deadline", "price", "invoice", "product", "size_q", "defect", "exchange", "answer", "after_notice", "urge", "member", "english", "image", "other", "thanks", "closing"];

module.exports = { CATS, TEMPLATES, TPL_SHORT, TPL_DEFAULT, returnBlock, GROUPS, MAP, DESC, GUARDS, GUARD_NOTE, isGuardSw, guardOn, isHand, catOf, labelOf, isOff, catTpls, METHOD_TPL, BASE_CATS, NOTICE_LABEL, isUrgent, noticeOf, noticeText, mdTaipei, classify, classifyTurn, withContext, pickRefundMethod, plan, resolveShip, resolveCancel, parseReturn, sheetRow, refundLookup, nonReturnable, pendingNotices, noticePlan, fill, vary, listOf, bankCheck, half, hasTagLine, LINE_TAGS, maskDigits, norm };
