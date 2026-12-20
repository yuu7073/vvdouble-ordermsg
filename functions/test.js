// 分類規則的單元測試（範例都是自己寫的句子，不放真實客人訊息）
const assert = require("assert");
const { classify, plan, resolveShip, resolveCancel, CATS, BASE_CATS, GROUPS, TEMPLATES, TPL_SHORT, parseReturn, sheetRow, refundLookup, pendingNotices, noticePlan, fill, maskDigits } = require("./classify");
const C2 = require("./classify");
const cases = [
  ["先不取消好了，可以幫我併單嗎", "modify"],
  ["幫我取消，我重下單", "cancel"],
  ["想退貨，流程怎麼走？", "return_ask"],
  ["請問什麼時候會出貨", "ship_time"],
  ["我想合併兩個會員帳號可以嗎，另一個信箱是 test12345678@example.com", "member"],
  ["退款選匯款\n匯入：郵局700\n帳號：00012345678901\n戶名：測試", "refund_info"],
  ["請問退款了嗎？", "refund_status"],
  ["方便幫我取消訂單嗎？我想修改訂單內容", "cancel"],
  ["這件還可以預購嗎", "product"],
  ["退貨款式名稱：測試上衣-黑色\n數量：1\n原因：尺寸太大\n退款方式：信用卡刷退", "return_form"],
  ["想詢問取消會員折扣是什麼意思", "price"],
  ["謝謝您", "thanks"],
  ["好的 謝謝", "thanks"],
  ["收到", "closing"],
  ["好", "closing"],
  ["好的好的 再麻煩您了", "closing"],
  ["退貨包裹放在公司，可以明天再去超商寄回嗎", "return_other"],
  ["白色還有貨嗎？", "product"],
  ["因為尺寸太大，可退貨嗎？", "return_ask"],
  ["宅配週五前能到貨嗎？", "ship_time"],
  ["請問退貨退款流程已經完成了嗎？", "refund_status"],
  ["訂單說某天才出貨，但在系統上看顯示已完成，這樣沒問題嗎", "ship_other"],
];
cases.forEach(([t, exp]) => assert.strictEqual(classify({ type: "text", text: t }).cat, exp, t));
assert.strictEqual(classify({ type: "image", text: "" }).cat, "image");
assert.strictEqual(classify({ type: "text", text: "我要退貨\n款式名稱:測試\n數量:1\n退貨原因:不適合\n銀行代碼:700\n銀行帳戶:0001234 5678901" }).bank, true);
// 遮罩：長數字只留末 3 碼
assert.strictEqual(maskDigits("帳號：00012345678901"), "帳號：●●●●901");
assert.strictEqual(maskDigits("數量：1"), "數量：1");
// 處理方式：沒範本 → 轉人工；有範本但沒開 → 不自動；全開才自動
assert.strictEqual(plan("ship_time", { live: true, auto: { ship_time: true }, templates: {} }).mode, "human");
assert.strictEqual(plan("ship_time", { live: false, auto: { ship_time: true }, templates: { ship_time: "x" } }).auto, false);
assert.strictEqual(plan("ship_time", { live: true, auto: {}, templates: { ship_time: "x" } }).auto, false);
assert.strictEqual(plan("ship_time", { live: true, auto: { ship_time: true }, templates: { ship_time: "x" } }).auto, true);
assert.strictEqual(plan("cancel", { live: true, auto: { cancel: true }, templates: {} }).auto, false);
assert.strictEqual(plan("closing", {}).mode, "skip");
// 出貨時間：用訂單內容分現貨／預購
const it = (q, note, name) => ({ preorder_quantity: q, preorder_note_translations: note == null ? {} : { "zh-hant": note }, title_translations: { "zh-hant": name || "測試商品" } });
const ord = (items, ds, status) => ({ status: status || "pending", order_delivery: { status: ds || "pending" }, subtotal_items: items });
const PRE = "下單注意:此商品為預購商品 預計2027/01/13開始出貨";
assert.strictEqual(resolveShip(ord([it(0, null)])).cat, "ship_time");
assert.strictEqual(resolveShip(ord([it(0, PRE)])).cat, "ship_time"); // 有預購提示但這件是現貨數量
assert.strictEqual(resolveShip(ord([it(1, "此為現貨商品,將於5-7個工作天完成出貨")])).cat, "ship_time");
const r1 = resolveShip(ord([it(0, null, "A"), it(1, PRE, "外套-紫色"), it(1, "下單注意:此商品為預購商品 預計2027/02/03開始出貨", "毛衣-咖色")]));
assert.strictEqual(r1.cat, "ship_preorder"); assert.strictEqual(r1.vars["預計出貨日"], "2027/02/03"); assert.strictEqual(r1.vars["預購品項"], "外套-紫色\n毛衣-咖色");
assert.strictEqual(resolveShip(ord([it(1, null)])).cat, "ship_other");
assert.strictEqual(resolveShip(ord([it(1, "預購商品 近期出貨")])).cat, "ship_other");
assert.strictEqual(resolveShip(ord([it(0, null)], "shipping")).cat, "ship_other");
assert.strictEqual(resolveShip(ord([it(0, null)], "pending", "cancelled")).cat, "ship_other");
assert.strictEqual(resolveShip(null).cat, "ship_other");
assert.strictEqual(fill("預計{預計出貨日}出貨 {其他}", { "預計出貨日": "2027/01/13" }), "預計2027/01/13出貨 {其他}");
const cfgP = { live: true, auto: { ship_preorder: true }, templates: { ship_preorder: "{預購品項}\n預計{預計出貨日}開始出貨" } };
assert.strictEqual(plan("ship_preorder", cfgP, r1.vars).text, "外套-紫色\n毛衣-咖色\n預計2027/02/03開始出貨");
assert.strictEqual(plan("ship_preorder", cfgP, null).mode, "human"); // 欄位沒填到不送
// 退貨訊息 → 報表欄位
const pr = parseReturn("我要退貨\n1.正確的款式名稱:\n測試上衣-白色\n\n2.數量:1\n\n3.退貨原因:不適合\n\n4.退款方式(擇一)：匯款\n\n如欲申請匯款請協助提供以下資訊 ：\n\n#請勿以圖片回傳以利資料快速核對\n\n銀行名稱:測試銀行\n\n銀行代碼:700\n\n銀行帳戶:0001234 5678901");
assert.strictEqual(pr.method, "匯款"); assert.strictEqual(pr.reason, "不適合");
assert.strictEqual(pr.items, "正確的款式名稱:\n測試上衣-白色\n數量:1");
assert.strictEqual(pr.bank, "銀行名稱:測試銀行\n銀行代碼:700\n銀行帳戶:0001234 5678901");
const pr2 = parseReturn("退貨款式名稱：長裙-黑色\n數量：1\n原因：尺寸太大\n退貨款式名稱：背心-杏色\n數量：1\n原因：材質不適合\n退款方式：信用卡刷退\n謝謝！");
assert.strictEqual(pr2.method, "退刷"); assert.strictEqual(pr2.reason, "尺寸太大；材質不適合"); assert.strictEqual(pr2.bank, "");
assert.strictEqual(pr2.items, "退貨款式名稱：長裙-黑色\n數量：1\n退貨款式名稱：背心-杏色\n數量：1");
assert.strictEqual(parseReturn("退款方式選擇匯款\n以下提供匯入帳戶資訊：\n匯入：郵局700\n帳號：00012345678901\n戶名：測試\n謝謝").method, "匯款");
assert.strictEqual(parseReturn("退款方式：購物金/退刷/匯款").method, "");
// 報表查詢
const R = (o) => Object.assign({ row: 2, orderNumber: "N1", method: "退刷", amount: "990", refunded: false, refundDate: "", notified: "", orderId: "a".repeat(24) }, o);
assert.strictEqual(sheetRow(["t", "N1", "x", "", "退刷", "", "990", "TRUE", "12/5", "", "", "a".repeat(24), "m"], 5).refunded, true);
assert.strictEqual(sheetRow(["t", "N1", "x", "", "", "", "", false], 5).refunded, false);
assert.strictEqual(refundLookup([], "N1").cat, "refund_status");
assert.strictEqual(refundLookup([R({})], "N1").cat, "refund_wait");
assert.strictEqual(refundLookup([R({ refunded: true, refundDate: "12/5" })], "N1").vars["退款日期"], "12/5");
assert.strictEqual(refundLookup([R({ refunded: true }), R({ row: 3 })], "N1").cat, "refund_wait"); // 同訂單還有一筆沒退
assert.strictEqual(refundLookup([R({ orderNumber: "N2", refunded: true })], "N1").cat, "refund_status");
const cfgR = { live: true, auto: { refund_done: true }, templates: { refund_done: "已於{退款日期}完成{退款方式}", refund_card: "已退刷 金額為${退款金額}", refund_wait: "還需要幾天" } };
assert.strictEqual(plan("refund_done", cfgR, { "退款日期": "12/5", "退款方式": "退刷", "退款金額": "990" }).text, "已於12/5完成退刷");
assert.strictEqual(plan("refund_done", cfgR, { "退款日期": "", "退款方式": "退刷", "退款金額": "990" }).mode, "human"); // 日期沒填不送
assert.strictEqual(pendingNotices([R({}), R({ refunded: true }), R({ refunded: true, notified: "x" })]).length, 1);
assert.strictEqual(noticePlan(R({ refunded: true }), cfgR).text, "已退刷 金額為$990");
assert.strictEqual(noticePlan(R({ refunded: true, amount: "" }), cfgR).ok, false);
assert.strictEqual(noticePlan(R({ refunded: true, method: "" }), cfgR).ok, false);
assert.strictEqual(noticePlan(R({ refunded: true, method: "匯款" }), cfgR).ok, false); // 範本未設定
assert.strictEqual(noticePlan(R({ refunded: true, orderId: "" }), cfgR).ok, false);
// 取消訂單
const co = (ds, ps, status) => ({ status: status || "pending", order_number: "N9", order_delivery: { status: ds }, order_payment: { status: ps } });
assert.strictEqual(resolveCancel(co("pending", "pending")).cat, "cancel_ok");
assert.strictEqual(resolveCancel(co("pending", "completed")).cat, "cancel"); // 已付款要退款 → 人
assert.strictEqual(resolveCancel(co("shipping", "pending")).cat, "cancel");
assert.strictEqual(resolveCancel(co("shipped", "pending")).cat, "cancel_no");
assert.strictEqual(resolveCancel(co("collected", "completed")).vars["訂單編號"], "N9");
assert.strictEqual(resolveCancel(co("pending", "pending", "cancelled")).cat, "cancel_done");
assert.strictEqual(plan("cancel_done", { templates: { cancel_done: "已取消囉" } }, {}).op, "");
assert.strictEqual(plan("refund_info", { live: true, auto: { refund_info: true }, templates: { refund_ack: "已收到" } }, null).auto, true);
assert.strictEqual(plan("defect", { templates: {} }, null).mode, "human");
assert.strictEqual(resolveCancel(co("pending", "pending", "cancelled")).done, true);
assert.strictEqual(!!resolveCancel(co("pending", "completed")).done, false);
assert.strictEqual(resolveCancel(null).cat, "cancel");
assert.strictEqual(plan("cancel_ok", { live: true, auto: { cancel_ok: true }, templates: { cancel_ok: "好的幫您取消" } }, {}).op, "cancel");
assert.strictEqual(plan("cancel_no", { templates: { cancel_no: "訂單{訂單編號}已出貨" } }, { "訂單編號": "N9" }).text, "訂單N9已出貨");
// 實測發現的問題
assert.strictEqual(sheetRow(["t", "N", "x", "y", "退刷", "", 294, true, 46372], 2).refundDate, "12/16");
assert.strictEqual(sheetRow(["t", "N", "x", "y", "退刷", "", 294, true, "12/16"], 2).refundDate, "12/16");
assert.strictEqual(sheetRow(["t", "N", "x", "y", "退刷", "", 294, true, ""], 2).refundDate, "");
[["收到商品有瑕疵", "defect"], ["收到的外套拉鍊是壞的 可以換一件新的嗎", "defect"], ["衣服有破洞", "defect"], ["少寄一件上衣", "defect"], ["有瑕疵想退貨 流程怎麼走", "defect"],
 ["可以幫我把尺寸改成XL嗎", "modify"], ["想換尺寸可以嗎", "exchange"], ["收到 謝謝", "thanks"], ["好的 謝謝", "thanks"], ["收到了 但少一件", "defect"],
 ["請問這款外套白色還有貨嗎", "product"], ["請問什麼時候會出貨呢", "ship_time"]].forEach(([t, want]) => assert.strictEqual(classify({ type: "text", text: t }).cat, want, t));
// 11/10–12/16 訊息研究抓到的漏判
[["正確的款式名稱: 測試上衣-白色\n數量:1\n原因:太大\n退款方式:購物金", "return_form"], ["你好 我訂購兩件商品 可是只有寄來一件", "defect"], ["我收到包裹裡面沒有背心", "defect"], ["請問我可以改宅配嗎？", "modify"]]
  .forEach(([t, want]) => assert.strictEqual(classify({ type: "text", text: t }).cat, want, t));
// 一次發話：連續好幾則、參考客服上一句
const CT = require("./classify").classifyTurn; const tp = (...t) => t.map((x) => (x === "[圖]" ? { type: "image", text: "" } : { type: "text", text: x }));
const GUIDE = "需退貨的商品請用袋子包裝好 並於7日內使用《7-11交貨便》寄回 店名 : 美禎門市", ASKM = "想請問您的退款款項 是要選擇購物金還是匯款呢?";
[[tp("收到的外套拉鍊是壞的 可以換一件新的嗎", "不好意思 想取消這張訂單", "退款方式想改成匯款\n銀行代碼:000\n銀行帳戶:000011112222"), "", "multi"],
 [tp(".....", "請問什麼時候會出貨呢"), "", "ship_time"],
 [tp("請問什麼時候會出貨", "謝謝"), "", "ship_time"],
 [tp("請問什麼時候會出貨", "另外想問這件會不會透呢"), "", "multi"],
 [tp("我要退貨", "款式名稱: 測試上衣-白色", "數量:1 原因:太大", "退款方式:購物金"), "", "return_form"],
 [tp("銀行名稱:測試銀行", "銀行代碼:000", "銀行帳戶:000011112222"), ASKM, "refund_info"],
 [tp("銀行代碼:000 銀行帳戶:000011112222", "另外請問什麼時候會退款呢"), "", "multi"],
 [tp("購物金 謝謝"), ASKM, "refund_method"], [tp("匯款"), ASKM, "refund_method"], [tp("幫我退購物金就好"), "", "refund_method"],
 [tp("購物金可以折抵嗎？"), ASKM, "price"], [tp("購物金 謝謝"), "", "price"],
 [tp("[圖]"), GUIDE, "return_sent"], [tp("[圖]"), "", "image"], [tp("已寄出 再麻煩了", "[圖]"), GUIDE, "return_sent"],
 [tp("不好意思晚提供了，已寄回，後續再麻煩了，謝謝。"), "", "return_sent"], [tp("請問已寄回的包裹收到了嗎"), GUIDE, "return_progress"],
 [tp("您好 請問有收到包裹了嗎"), "", "return_progress"], [tp("好的 謝謝"), GUIDE, "thanks"]]
  .forEach(([parts, prev, want]) => assert.strictEqual(CT({ parts, prev }).cat, want, JSON.stringify(parts.map((x) => x.text || "[圖]"))));
assert.strictEqual(require("./classify").pickRefundMethod("購物金或匯款都可以"), "");
// 主動通知：只挑超商取貨、還沒取的
const NO = require("./classify").noticeOf, NT = require("./classify").noticeText;
const od = (over) => Object.assign({ id: "a".repeat(24), order_number: "N1", status: "pending", order_delivery: Object.assign({ status: "arrived", delivery_type: "pickup", arrived_at: "2026-12-11T00:00:00.000+00:00", collected_at: null, returned_at: null, return_order_id: null, name_translations: { "zh-hant": "7-11 取貨付款" } }, over || {}) });
assert.deepStrictEqual(NO(od(), "pickup_remind"), { kind: "pickup_remind", orderId: "a".repeat(24), orderNumber: "N1", via: "7-11 取貨付款", paid: false, arrived: "12/11", returned: "" });
assert.strictEqual(NO(od({ delivery_type: null }), "pickup_remind"), null);              // 門市自取不提醒
assert.strictEqual(NO(od({ collected_at: "2026-12-12T00:00:00Z" }), "pickup_remind"), null); // 已取
assert.strictEqual(NO(Object.assign(od(), { status: "cancelled" }), "pickup_remind"), null);
assert.strictEqual(NO(od({ status: "returned", returned_at: "2026-12-19T00:00:00.000+00:00" }), "overdue_notice").returned, "12/19");
assert.strictEqual(NO(od({ status: "returned", return_order_id: "x" }), "overdue_notice"), null); // 客人退貨不算逾期未取
assert.strictEqual(NO(od({ status: "arrived" }), "overdue_notice"), null);
assert.strictEqual(NT({ kind: "pickup_remind", arrived: "12/11", orderNumber: "N1" }, { templates: { pickup_remind: "已於{到店日}到店" } }).text, "已於12/11到店");
assert.strictEqual(NT({ kind: "pickup_remind", arrived: "", orderNumber: "N1" }, { templates: { pickup_remind: "已於{到店日}到店" } }).ok, false);
assert.strictEqual(NT({ kind: "overdue_notice" }, { templates: {} }).why, "範本未設定");
// 三個月資料拆細「其他」
[["請問這件有發票嗎 需要打統編", "invoice"], ["請問這款沒有85折嗎? 謝謝", "price"], ["不好意思 請問外套會在12/18前抵達嗎？", "deadline"], ["請問這件會透嗎 身高160適合嗎", "size_q"],
 ["不好意思，我鞋子按錯號碼了", "exchange"], ["When will it be delivered?", "english"], ["我想合併帳號可以嗎？", "member"], ["???", "urge"], ["請問可以更改鞋號嗎 想改45碼", "modify"],
 ["有的，已收到非常感謝!!!!!", "thanks"], ["好的謝謝🙇🏻‍♀️🙇🏻‍♀️", "thanks"], ["您好，今天已經將商品寄回，款項的部分再麻煩幫我刷退，謝謝", "other"]]
  .forEach(([t, want]) => assert.strictEqual(classify({ type: "text", text: t }).cat, want, t));
const ASKQ = "請問需要協助您取消訂單 您再重新下單嗎?";
[[tp("好的 謝謝"), ASKQ, "answer"], [tp("可以"), ASKQ, "answer"], [tp("好的 謝謝"), "DEAR 已為您處理", "thanks"], [tp("好難過 但只能接受"), "因直播商品追加期間廠商通知此商品已斷貨", "closing"], [tp("太可惜了 這雙真的是一眼就愛上"), "因直播商品追加期間廠商通知此商品已斷貨", "after_notice"],
 [tp("您好，今天已經將商品寄回，款項的部分再麻煩幫我刷退，謝謝"), GUIDE, "return_sent"], [tp("11/24已前往超商退件，再麻煩了"), GUIDE, "return_sent"], [tp("你好，已完成寄件，明細如圖～ 謝謝"), GUIDE, "return_sent"]]
  .forEach(([parts, prev, want]) => assert.strictEqual(CT({ parts, prev }).cat, want, JSON.stringify(parts.map((x) => x.text || "[圖]"))));
assert.strictEqual(CT({ parts: tp("什麼意思，所以沒有要回覆關於衣服質量有問題的部分嗎？"), prev: "" }).urgent, true);
assert.strictEqual(CT({ parts: tp("請問什麼時候會出貨"), prev: "" }).urgent, false);
assert.strictEqual(CT({ parts: tp("收到商品有瑕疵"), prev: "" }).urgent, true);
// 設定一致性：每個類別都有群組、每個範本都有短名
Object.keys(CATS).forEach((k) => { assert(GROUPS.some((g) => g.cats.indexOf(k) >= 0), "no group: " + k); if (CATS[k].tpl) assert(TEMPLATES[CATS[k].tpl], "no template: " + k); });
Object.keys(TEMPLATES).forEach((k) => assert(TPL_SHORT[k], "no short name: " + k));
BASE_CATS.forEach((k) => assert(CATS[k], "bad base cat: " + k));

// ---- 12/16 第二批：出貨天數、道謝、條件行、開頭結尾輪替、匯款資料檢查 ----
{
  const cfg = { live: true, auto: { thanks: true, ship_time: true }, shipDays: "5-7", openers: ["DEAR", "DEAR 您好"], closers: ["謝謝您❤️", "感謝您的回覆"],
    templates: { ship_time: "DEAR 目前現貨{出貨天數}工作天(不含假日)出貨完畢呦><", thanks: "不會❤", return_sent: "DEAR 好的~! 小幫手處理到退貨包裹後會再告知您 感謝您❤",
      refund_done: "DEAR 此訂單已於{退款日期}完成退款了呦~!\n金額為${退款金額}\n[匯款]<末五碼27405>\n[退刷]3-5工作天後入帳\n再請您確認，謝謝您!", bank_ask: "DEAR 好的~!\n銀行名稱:\n銀行帳戶:", cancel_ok: "DEAR 您好\n好的這邊幫您取消訂單嘍~" } };
  // 出貨天數帶設定值；沒設定就轉人工
  assert.ok(/現貨5-7工作天/.test(plan("ship_time", cfg, {}, "s1").text));
  assert.strictEqual(plan("ship_time", Object.assign({}, cfg, { shipDays: "" }), {}, "s1").mode, "human");
  // 道謝：固定回一句，不加開頭結尾
  assert.strictEqual(plan("thanks", cfg, null, "s1").text, "不會❤");
  assert.strictEqual(plan("thanks", cfg, null, "s1").auto, true);
  // 條件行：只有匯款才出現末五碼；方括號不會送給客人
  const bank = plan("refund_done", cfg, { "退款日期": "12/16", "退款方式": "匯款", "退款金額": "294" }, "s").text;
  const credit = plan("refund_done", cfg, { "退款日期": "12/16", "退款方式": "購物金", "退款金額": "294" }, "s").text;
  const card = plan("refund_done", cfg, { "退款日期": "12/16", "退款方式": "退刷", "退款金額": "294" }, "s").text;
  assert.ok(/末五碼27405/.test(bank) && !/入帳/.test(bank));
  assert.ok(!/末五碼/.test(credit) && !/入帳/.test(credit) && /金額為\$294/.test(credit));
  assert.ok(/3-5工作天後入帳/.test(card) && !/末五碼/.test(card));
  [bank, credit, card].forEach((t) => assert.ok(!/\[|\]|\{|\}/.test(t), t));
  assert.strictEqual(plan("refund_done", cfg, { "退款日期": "12/16", "退款方式": "匯款", "退款金額": "" }, "s").mode, "human");
  assert.strictEqual(C2.hasTagLine("DEAR\n[匯款]<末五碼27405>"), true);
  assert.strictEqual(C2.hasTagLine("DEAR\n再麻煩您回覆【整筆訂單】"), false);
  assert.strictEqual(fill("a\n[已付款]帶證件\nb", { "付款": "貨到付款" }), "a\nb");
  assert.strictEqual(fill("a\n[已付款]帶證件\nb", { "付款": "已付款" }), "a\n帶證件\nb");
  // 退貨申請有沒有寫退款方式：只留符合的那一行
  assert.strictEqual(fill("[已填退款方式]登記好囉\n[未填退款方式]請回覆退款方式\n寄回門市", { "退款方式狀態": "未填退款方式" }), "請回覆退款方式\n寄回門市");
  assert.strictEqual(fill("[已填退款方式]登記好囉\n[未填退款方式]請回覆退款方式\n寄回門市", { "退款方式狀態": "已填退款方式" }), "登記好囉\n寄回門市");
  // 輪替：同一則訊息結果固定；不同訊息會出現兩種開頭；正文不變
  const seen = {}; for (let i = 0; i < 40; i++) { const t = plan("ship_time", cfg, {}, "conv" + i).text; assert.strictEqual(t, plan("ship_time", cfg, {}, "conv" + i).text); assert.ok(/目前現貨5-7工作天\(不含假日\)出貨完畢呦></.test(t)); seen[t] = 1; assert.ok(!/感謝您的回覆/.test(t), "問出貨不該出現感謝您的回覆"); }
  assert.ok(Object.keys(seen).some((t) => /^DEAR 您好 /.test(t)) && Object.keys(seen).some((t) => /^DEAR 目前/.test(t)));
  assert.ok(Object.keys(seen).length >= 3);
  for (let i = 0; i < 40; i++) { const t = plan("return_sent", cfg, null, "c" + i).text; assert.ok(/感謝您❤$/.test(t), t); } // 結尾已經有道謝的不再加
  for (let i = 0; i < 40; i++) { const t = plan("bank_ask", cfg, null, "c" + i).text; assert.ok(/銀行帳戶:$/.test(t), t); } // 表單結尾不加
  assert.strictEqual(C2.vary("DEAR 好的", {}, "x", "s"), "DEAR 好的"); // 沒設定就不動
  // 匯款資料檢查
  const bc = (t) => C2.bankCheck(t).ok;
  assert.strictEqual(bc("台新銀行\n銀行代碼:822\n帳號:20881000123456"), false);
  assert.strictEqual(bc("銀行名稱:中國信託\n銀行代碼:812\n銀行帳戶:123456789012"), false);
  assert.strictEqual(bc("台新銀行\n銀行代碼:812\n帳號:20881000123456"), true);
  assert.strictEqual(bc("中信 822 123456789012"), true);
  assert.strictEqual(bc("郵局700\n帳號：00012345678901\n戶名：測試"), true);
  assert.strictEqual(bc("郵局 局號0001234 帳號5678901"), true);
  assert.strictEqual(bc("玉山銀行 808-1234567890123"), true);
  assert.strictEqual(bc("台新銀行 2088-10-0012345-6"), true);
  assert.strictEqual(bc("板橋農會 代碼 600 帳號 12345678901234"), true);
  assert.strictEqual(bc("帳號 123456789012"), false);
  assert.strictEqual(bc("國泰世華(013) 帳號 12345678"), false);
  assert.strictEqual(bc("訂單 20261215192059415 玉山 808 帳號 1234567890123"), true);
  const ba = C2.bankCheck("台新銀行\n銀行代碼:822\n帳號:20881000123456");
  assert.ok(/台新/.test(ba.ask) && /822/.test(ba.ask) && /中國信託/.test(ba.ask) && !/2088/.test(ba.ask)); // 回覆不重複客人的帳號
  assert.ok(/8 碼/.test(C2.bankCheck("國泰世華(013) 帳號 12345678").ask) && !/12345678/.test(C2.bankCheck("國泰世華(013) 帳號 12345678").ask));
  const rc = plan("bank_check", { live: true, auto: { bank_check: true }, templates: { bank_recheck: "DEAR 您好\n{問題}\n再麻煩您重新提供" } }, { "問題": ba.ask }, "s");
  assert.ok(rc.mode === "reply" && rc.auto && /銀行代碼 822 是「中國信託」/.test(rc.text) && !/\{/.test(rc.text));
  assert.strictEqual(plan("bank_check", { templates: { bank_recheck: "DEAR\n{問題}" } }, { "問題": "" }, "s").mode, "human");
  // 12/17 檢查：部分取消不能整筆取消、全形數字、道歉類不加結尾
  [["我想取消其中一件", "cancel_part"], ["請幫我取消黑色那件", "cancel_part"], ["可以取消一件就好嗎", "cancel_part"], ["幫我取消訂單", "cancel"], ["全部取消 謝謝", "cancel"],
   ["2件都不要了 麻煩取消", "cancel"], ["麻煩取消這筆訂單", "cancel"]].forEach(([t, c]) => assert.strictEqual(classify({ type: "text", text: t }).cat, c, t));
  assert.ok(C2.bankCheck("台新銀行 代碼８１２\n帳號２０８８１０００１２３４５６").ok);
  assert.strictEqual(C2.bankCheck("台新銀行（８２２）２０８８１０００１２３４５６").ok, false);
  assert.ok(!/２０８８/.test(maskDigits("帳號２０８８１０００１２３４５６")) && /●●●●456/.test(maskDigits("帳號２０８８１０００１２３４５６")));
  for (let i = 0; i < 30; i++) { const t = plan("defect", { openers: ["DEAR", "DEAR 您好"], closers: ["謝謝您❤️"], templates: { defect: "DEAR 您好 很抱歉\n不好意思造成您困擾" } }, null, "d" + i).text; assert.ok(/困擾$/.test(t), t); }
  // 不提供退貨的商品：39 折以下（限時促銷價）、貼身衣物
  const li = (t, price, paid, type) => ({ title_translations: { "zh-hant": t }, price: { dollars: price }, item_price: { dollars: paid }, item_type: type || "Product", quantity: 1 });
  let nr = C2.nonReturnable({ subtotal_items: [li("拼接袖雪紡長洋裝-黑色", 990, 99), li("渲光上衣-粉色", 799, 99)] });
  assert.ok(nr.all && nr.list.length === 2 && nr.list[0].why === "39折以下");
  nr = C2.nonReturnable({ subtotal_items: [li("梨花霧短褲", 890, 560), li("大尺碼心形小桃領牛奶絲內著(可調肩)-白色", 390, 390)] });
  assert.ok(!nr.all && nr.list.length === 1 && nr.list[0].why === "貼身衣物");
  nr = C2.nonReturnable({ subtotal_items: [li("心事繞了一圈胸前蝴蝶結彈力長袖上衣", 490, 490), li("溫暖輪廓蓄熱親膚絨感平口背心", 590, 590), li("長裙", 1000, 390)] });
  assert.ok(nr.list.length === 1 && nr.list[0].title === "長裙"); // 「胸前」「背心」不算；剛好 39 折算
  assert.strictEqual(C2.nonReturnable({ subtotal_items: [li("長裙", 1000, 400), li("26AU 門市單", 600, 100, "CustomProduct")] }).list.length, 0);
  ["《獨家自訂》大辣加辣後頸綁帶動感舒適BRA TOP-綠色", "超彈透氣耐磨防捲邊安全褲-黑色", "藏進日常裡無痕包覆彈力平口內衣-黑色"].forEach((t) => assert.strictEqual(C2.nonReturnable({ subtotal_items: [li(t, 290, 290)] }).list.length, 1, t));
  // 取件提醒：已付款才出現帶證件
  const ncfg = { templates: { pickup_remind: "DEAR 您好\n訂單包裹已於{到店日}到店嘍\n[已付款]取件時請記得攜帶身分證件呦\n感謝您❤" } };
  const od = (ps) => ({ id: "a".repeat(24), order_number: "1", status: "confirmed", order_payment: { status: ps }, order_delivery: { delivery_type: "pickup", status: "arrived", arrived_at: "2026-12-13T02:00:00Z", name_translations: { "zh-hant": "7-11" } } });
  const paid = C2.noticeText(C2.noticeOf(od("completed"), "pickup_remind"), ncfg), cod = C2.noticeText(C2.noticeOf(od("pending"), "pickup_remind"), ncfg);
  assert.ok(paid.ok && /身分證件/.test(paid.text) && !/\[/.test(paid.text));
  assert.ok(cod.ok && !/身分證件/.test(cod.text) && /12\/13/.test(cod.text));
  // 新類別都排得進畫面
  ["thanks", "bank_check"].forEach((k) => { assert.ok(CATS[k]); assert.ok(GROUPS.some((g) => g.cats.indexOf(k) >= 0), k); assert.ok(TEMPLATES[CATS[k].tpl]); assert.ok(TPL_SHORT[CATS[k].tpl]); });
}
// 12/18：退款方式那一行直接寫銀行、帳號和戶名各自一行，都要進匯款資料欄
{ const pr = C2.parseReturn("小幫手這邊要做退貨申請的紀錄\n要先和您確認\n正確的款式名稱:針織外套-深灰\n數量:1\n原因:不適合針織\n退款方式:中國信託代號822\n123456789012\n王小明");
  assert.strictEqual(pr.method, "匯款"); assert.strictEqual(pr.bank, "中國信託代號822\n123456789012\n王小明"); assert.strictEqual(pr.items, "正確的款式名稱:針織外套-深灰\n數量:1"); assert.strictEqual(C2.bankCheck(pr.bank).ok, true);
  const p2 = C2.parseReturn("款式名稱:鞋\n數量:1\n原因:太大\n退款方式:\n匯款-\n銀行代碼：連線商業銀行（824）\n帳號：111001656380"); assert.strictEqual(p2.method, "匯款"); assert(!/匯款/.test(p2.items)); assert(/824/.test(p2.bank));
  const p3 = C2.parseReturn("款式名稱：測試\n數量：1\n原因:(尺寸不合)\n退款方式:(購物金/退刷/匯款-銀行代碼+銀行帳號)"); assert.strictEqual(p3.method, ""); assert.strictEqual(p3.bank, "");
  const p4 = C2.parseReturn("1.款式名稱:牛仔褲\n2.數量: 1\n3.退貨原因: 不合適\n4.退款方式(擇一)：匯款 中國信託（822）1234-5678-9012 戶名王小明"); assert.strictEqual(p4.method, "匯款"); assert.strictEqual(p4.bank, "中國信託（822）1234-5678-9012 戶名王小明"); assert.strictEqual(C2.bankCheck(p4.bank).ok, true);
  const p5 = C2.parseReturn("款式名稱:外套\n數量:1\n原因:太大\n退款方式:購物金\n0912345678"); assert.strictEqual(p5.method, "購物金"); assert.strictEqual(p5.bank, "");
  const p6 = C2.parseReturn("款式名稱:外套\n原因:太大\n退款方式：退刷"); assert.strictEqual(p6.method, "退刷"); assert.strictEqual(p6.bank, ""); }
// 12/18：客人回答客服的提問（提到出貨但不是在問時間）不可以套出貨時間範本
for (const t of ["那就原定單出貨吧⋯⋯辛苦您了，感謝您", "不用改了照原訂單寄出", "好 那就維持原訂單出貨"]) assert.notStrictEqual(C2.classify({ type: "text", text: t }).cat, "ship_time", t);
for (const t of ["請問什麼時候出貨", "甚麼時候出貨", "想問出貨時間", "何時會寄出", "出貨了嗎", "預計哪天出貨"]) assert.strictEqual(C2.classify({ type: "text", text: t }).cat, "ship_time", t);
// 12/18：客服問維持原訂單還是取消，客人回維持 → keep_order（建議回「好的 謝謝您」，不套出貨時間）
{ const PV = "DEAR 訂單是無法更改內容的 僅能整筆訂單取消\n目前活動已結束 重新下單亦無法提供優惠價格\n再請您告知是否維持原訂單 或是需要取消 謝謝您><";
  const k = (t, prev) => CT({ parts: tp(t), prev: prev === undefined ? PV : prev }).cat;
  for (const t of ["那就原定單出貨吧⋯⋯辛苦您了，感謝您", "維持原訂單 謝謝", "好 那就維持原訂單出貨", "不用取消了 照原訂單寄出", "那直接出貨就好"]) assert.strictEqual(k(t), "keep_order", t);
  for (const t of ["那就取消吧", "幫我取消訂單 謝謝", "那什麼時候出貨？", "維持原訂單的話什麼時候會到呢"]) assert.notStrictEqual(k(t), "keep_order", t);
  assert.notStrictEqual(k("那就原定單出貨吧", "DEAR 目前現貨3-5工作天出貨完畢呦"), "keep_order"); assert.notStrictEqual(k("那就原定單出貨吧", "DEAR 目前現貨3-5工作天出貨完畢呦"), "ship_time");
  const cfgK = { live: true, auto: {}, templates: { keep_order: "好的 謝謝您" }, openers: ["DEAR"], closers: ["謝謝您"] };
  const pk = C2.plan("keep_order", cfgK, {}, "x"); assert.strictEqual(pk.mode, "reply"); assert.strictEqual(pk.text, "好的 謝謝您"); assert.strictEqual(pk.auto, false);
  assert.strictEqual(C2.plan("keep_order", { templates: {} }, {}, "x").mode, "human"); }

// ---- 回覆規則圖：分類表、自訂情境、刪除 ----
{
  const C = require("./classify"), AIx = require("./ai");
  const eq = (got, want, msg) => assert.deepStrictEqual(got, want, msg);
  const inMap = [].concat(...C.MAP.map((g) => g.cats));
  eq(Object.keys(C.CATS).filter((k) => inMap.indexOf(k) < 0).length, 0, "每個類別都在規則圖上");
  eq(inMap.filter((k, i) => inMap.indexOf(k) !== i).length, 0, "規則圖上沒有重複的類別");
  eq(inMap.filter((k) => !C.DESC[k]).length, 0, "每個類別都有說明");
  eq(inMap.filter((k) => !C.CATS[k] && !C.NOTICE_LABEL[k]).length, 0, "規則圖上沒有不存在的類別");
  eq(C.catTpls("refund_notice").join(), "refund_bank,refund_card,refund_credit", "退款通知用三個範本");
  eq(C.catTpls("return_ask").join(), "return_form", "詢問退貨用退貨申請表");
  eq(C.catTpls("pickup_remind").join(), "pickup_remind", "取件提醒的範本");
  eq(C.catTpls("other").length, 0, "轉人工的類別沒有範本");
  const cfgS = { live: true, auto: { ship_time: true, c_0000abcd: true }, templates: { ship_time: "DEAR 現貨{出貨天數}" }, shipDays: "3-5",
    scn: { custom: { c_0000abcd: { name: "禮物包裝", group: "order", trig: "想要禮物包裝", tpl: "DEAR 您好\n沒有禮物包裝 {出貨天數}" }, c_0000ffff: { name: "問門市", group: "product", trig: "問門市", tpl: "" } }, off: { ship_other: { at: 1 } }, names: { ship_time: "現貨出貨時間" } } };
  let p9 = C.plan("c_0000abcd", cfgS, null, "s");
  eq(p9.mode, "reply", "自訂情境有範本就帶入"); eq(p9.label, "禮物包裝", "自訂情境的名稱"); eq(p9.tpl, "c_0000abcd", "自訂情境的範本代號"); eq(p9.auto, false, "自訂情境不自動送");
  eq(/沒有禮物包裝 3-5/.test(p9.text), true, "自訂範本可以帶出貨天數");
  p9 = C.plan("c_0000ffff", cfgS, null, "s"); eq(p9.mode, "human", "自訂情境沒範本就轉客服"); eq(p9.text, "", "沒範本就沒有回覆內容");
  p9 = C.plan("ship_time", cfgS, null, "s"); eq(p9.label, "現貨出貨時間", "內建類別套用改過的名稱"); eq(p9.auto, true, "內建類別照原本的自動設定");
  p9 = C.plan("c_nothere", cfgS, null, "s"); eq(p9.mode, "human", "不存在的自訂情境當成其他"); eq(p9.label, "其他", "不存在的類別顯示其他");
  eq(C.plan("ship_time", { templates: { ship_time: "A" }, live: true, auto: { ship_time: true } }, null, "s").label, "出貨時間・現貨", "沒有規則圖資料時照舊");
  eq(C.isOff("ship_other", cfgS), true, "刪除的類別"); eq(C.isOff("ship_time", cfgS), false, "沒刪除的類別"); eq(C.isOff("ship_time", {}), false, "沒有資料時都沒刪除");
  eq(C.labelOf("pickup_remind", cfgS), "取件提醒", "通知的名稱"); eq(C.labelOf("c_0000abcd", cfgS), "禮物包裝", "自訂的名稱"); eq(C.labelOf("nope", cfgS), "nope", "不認得就原樣");
  eq(AIx.extraOf([["c_0000abcd", "A\nB"], ["ship_time", "x"], ["c_zz", "y"], null]).length, 1, "只收自訂情境的代號");
  eq(AIx.extraOf([["c_0000abcd", "A\nB"]])[0][1], "A B", "說明壓成一行");
  eq(AIx.buildSystem([["c_0000abcd", "禮物包裝"]]).indexOf("- c_0000abcd：禮物包裝") > 0, true, "自訂類別寫進說明");
  eq(AIx.buildSystem([]), AIx.SYSTEM, "沒有自訂類別時說明不變");
  eq(AIx.parseReply('{"cat":"c_0000abcd","lines":{"1":"other"},"method":""}', 1, ["c_0000abcd"]).cat, "c_0000abcd", "AI 可以回自訂類別");
  let threw = false; try { AIx.parseReply('{"cat":"c_0000abcd","lines":{},"method":""}', 0); } catch (e) { threw = true; }
  eq(threw, true, "沒給的自訂類別不接受");
}

// ---- 2026-12-20c 補三條規則 ----
{
  const C = require("./classify");
  const one = (t) => C.classifyTurn({ parts: [{ type: "text", text: t }], prev: "" });
  let n = 0; const eq = (got, want, msg) => { n++; assert.deepStrictEqual(got, want, msg); };
  // 1) 直接說要退、又給了帳戶或品項 → 退貨申請（loose）
  let r = one("抱歉，我重複訂單了 要退 牛仔裙+兩件式（咖） 謝謝 中國信託 822 123456789012");
  eq([r.cat, r.bank, r.loose], ["return_form", true, true], "要退＋帳戶");
  r = one("我重複訂單了 要退 牛仔裙+兩件式（咖）"); eq([r.cat, r.bank, r.loose], ["return_form", false, true], "要退＋品項＋原因");
  r = one("想退貨 黑色長褲1件 尺寸不合 退刷"); eq([r.cat, r.loose], ["return_form", true], "要退＋品項數量＋退款方式");
  [["我想退貨 要怎麼退", "return_ask"], ["想退這件洋裝可以嗎", "return_ask"], ["我要退貨", "return_ask"], ["想退貨 洋裝太大了", "return_ask"], ["想退貨 洋裝一件 有破洞", "defect"],
   ["要退款到這個帳戶 玉山銀行 808 1234567890123", "refund_info"], ["退貨的匯款資料 台新銀行 812 12345678901234", "refund_info"], ["已寄回 要退 中信 822 123456789012", "sent_bank"],
   ["中國信託 822 123456789012", "refund_info"], ["中信 123456789012", "refund_info"], ["國泰 0912345678", "other"], ["我在新光三越買的 電話0912345678", "address"]]
    .forEach(([t, want]) => eq(one(t).cat, want, t));
  eq(one("款式名稱: 牛仔裙 數量: 1 原因: 太大 退款方式: 退刷").loose, undefined, "照表格填的不是 loose");
  eq(one("樂天市場也有賣嗎 訂單 20261215192059415").cat === "refund_info", false, "銀行名稱加訂單編號不是匯款資料");
  eq(one("我的帳號是 中國信託 822-1234-5678-9012").cat, "refund_info", "帳號有分隔線");
  // 2) 換尺寸：先當換貨並標記，改門市、改尺寸照舊是併單改單
  r = one("你好請問靴子可以換小一號的嗎？"); eq([r.cat, r.swap], ["exchange", true], "換小一號");
  r = one("想換大一號"); eq([r.cat, r.swap], ["exchange", true], "換大一號");
  [["尺寸可以改成L嗎", "modify"], ["可以換門市嗎", "modify"], ["可以改取貨門市嗎", "modify"], ["想併單", "modify"]].forEach(([t, want]) => eq(one(t).cat, want, t));
  eq(one("可以換貨嗎").swap, undefined, "一般換貨沒有標記");
  // 3) 在門市買的東西有狀況：不是收件資料
  eq(one("您好！ 12/19下午有去門市購買2件商品 但是回家後發現深灰鬆緊褲的吊牌 好像被店員剪掉了").cat, "other", "門市購買");
  eq(one("門市店員說可以來這邊問").cat, "other", "提到店員");
  eq(one("門市電話是多少").cat, "address", "問門市電話照舊");
  eq(one("收件人電話要改").cat === "other", false, "改收件資料照舊不是其他");
  globalThis.__c20 = n;
}
// ---- 2026-12-20e 情境轉人工、一律轉人工的條件、AI 多回的兩題 ----
{
  const assert = require("assert"); const C = require("./classify.js"); const AI = require("./ai.js"); let n = 0;
  const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
  const base = { live: true, auto: { ship_time: true }, templates: { ship_time: "DEAR 現貨{出貨天數}工作天" }, shipDays: "3-5" };
  let p = C.plan("ship_time", base, {}, "s");
  eq([p.mode, p.auto, /3-5/.test(p.text)], ["reply", true, true], "一般：自動回覆");
  p = C.plan("ship_time", Object.assign({}, base, { scn: { hand: { ship_time: { at: 1 } } } }), {}, "s");
  eq([p.mode, p.auto, p.text, p.why], ["human", false, "", "這個情境設成轉人工"], "設成轉人工：不帶範本、不自動回");
  p = C.plan("invoice", Object.assign({}, base, { scn: { hand: { invoice: { at: 1 } } } }), {}, "s");
  eq([p.mode, p.why], ["human", ""], "本來就人工的類別不受影響");
  eq(C.isHand("ship_time", { scn: { hand: { ship_time: null } } }), false, "清掉的轉人工");
  eq(C.GUARDS.length, 9, "九條");
  eq(C.GUARDS.filter((g) => g.sw).map((g) => g.key).sort(), ["g_again", "g_fit", "g_image", "g_tone"], "可以關的四條");
  eq(["g_fit", "g_again", "g_image", "g_tone"].every((k) => C.guardOn(k, {}) && C.guardOn(k, { scn: {} }) && C.GUARD_NOTE[k]), true, "預設都開、都有說明");
  eq(C.guardOn("g_image", { scn: { guard: { g_image: false } } }), false, "關掉一條");
  eq(C.guardOn("g_ai", { scn: { guard: { g_ai: false } } }), true, "固定的關不掉");
  eq([C.isUrgent("", "請問什麼時候會出貨"), C.isUrgent("", "都沒回是怎樣"), C.isUrgent("", "等很久了")], [false, true, true], "語氣只看用詞");
  const pr = (o) => AI.parseReply(JSON.stringify(o), 0, []);
  eq([pr({ cat: "ship_time" }).more, pr({ cat: "ship_time" }).upset], [false, false], "AI 沒回這兩題：當成沒有");
  eq([pr({ cat: "ship_time", more: true, upset: true }).more, pr({ cat: "ship_time", more: true, upset: true }).upset], [true, true], "AI 回 true");
  eq([pr({ cat: "ship_time", more: "true", upset: 1 }).more, pr({ cat: "ship_time", more: "true", upset: 1 }).upset], [false, false], "不是布林值不算");
  eq(/"more":false,"upset":false\}$/.test(AI.buildSystem()), true, "提示有要求這兩題");
  globalThis.__c20e = n;
}
console.log("ok", cases.length + 58 + 32 + globalThis.__c20 + globalThis.__c20e, "checks");
