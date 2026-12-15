// 分類規則的單元測試（範例都是自己寫的句子，不放真實客人訊息）
const assert = require("assert");
const { classify, plan, maskDigits } = require("./classify");
const cases = [
  ["先不取消好了，可以幫我併單嗎", "modify"],
  ["幫我取消，我重下單", "cancel"],
  ["想退貨，流程怎麼走？", "return_ask"],
  ["請問什麼時候會出貨", "ship_time"],
  ["我想合併兩個會員帳號可以嗎，另一個信箱是 test12345678@example.com", "other"],
  ["退款選匯款\n匯入：郵局700\n帳號：00012345678901\n戶名：測試", "refund_info"],
  ["請問退款了嗎？", "refund_status"],
  ["方便幫我取消訂單嗎？我想修改訂單內容", "cancel"],
  ["這件還可以預購嗎", "product"],
  ["退貨款式名稱：測試上衣-黑色\n數量：1\n原因：尺寸太大\n退款方式：信用卡刷退", "return_form"],
  ["想詢問取消會員折扣是什麼意思", "other"],
  ["謝謝您", "closing"],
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
console.log("ok", cases.length + 10, "checks");
