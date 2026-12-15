# VV DOUBLE · 訂單訊息

內部工具：整理 Shopline 訂單訊息、依類型套範本回覆。

- 網頁：`index.html`（GitHub Pages）
- 後端：`functions/`（Firebase 專案 vvdouble-shopline，codebase `ordermsg`）
- 部署：由 yuu7073/vvdouble-shopline 的 Actions「Deploy ordermsg」代為執行
- 登入：共用批次中心的帳號名單，後端逐次驗證
- 金鑰都在後端 Secret Manager；客人訊息內容不存資料庫

## 2026-12-16f 新增

- 內部備註蓋住的客人訊息會被掃描撈出來列為待處理（不自動回）
- 同一張訂單三天內不重複回同一個範本，第二次轉人工
- 取消訂單：未付款＋備貨中可取消（先取消再回覆）、已出貨回無法取消、其餘轉人工；範本沒設定前不會動作
- 改分類、近 7 天統計、紀錄保留 120 天
