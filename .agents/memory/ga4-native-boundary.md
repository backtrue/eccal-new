---
name: GA4 原生授權邊界
description: GA4 會員體驗與資料隔離的產品要求，供後續擴充維持一致。
---

會員只連接 ThinkWithBlack MCP，就應能透過 ECCAL 已有的 Google Analytics 授權取得自己的 GA4 資料，不必另外安裝 Google 官方 MCP。
Google 憑證留在 ECCAL；固定帳號後查詢失敗不能偷偷切換帳號。
GA4 分析查詢不應觸發既有電商報表對會員業績的更新。

**Why:** 使用者明確表示 ECCAL 原本就有取得 GA 權限的能力，要求比照原生 GSC，而不是增加另一套授權與安裝流程。

**How to apply:** 後續 GA4 方法先使用原生工具及會員既有 grant。復用程式前確認不會附帶更新業績；真實資料驗證只能使用已確認屬於當次使用者且獲授權的帳戶，不能拿其他會員代測。

## 不要從 scope 名稱推論跨 API 權限

Data API 的讀取 scope 是 analytics.readonly 或 analytics；僅有 analytics.edit 不代表能讀 Data API。

**Why:** Google Admin 與 Data API 的官方授權清單不一致，edit 並非跨 API 通用的 read 權限上位集合。

**How to apply:** 匯入 grant 時按對應 API 的官方 discovery 驗證 scope；仍讓每個 Google endpoint 執行資源／alpha 資格檢查，不能用替代事件報表掩蓋拒絕。
