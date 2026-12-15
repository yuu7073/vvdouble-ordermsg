# VV DOUBLE · 訂單訊息

內部工具：整理 Shopline 訂單訊息、依類型套範本回覆。

- 網頁：`index.html`（GitHub Pages）
- 後端：`functions/`（Firebase 專案 vvdouble-shopline，codebase `ordermsg`）
- 部署：由 yuu7073/vvdouble-shopline 的 Actions「Deploy ordermsg」代為執行
- 登入：共用批次中心的帳號名單，後端逐次驗證
- 金鑰都在後端 Secret Manager；客人訊息內容不存資料庫
