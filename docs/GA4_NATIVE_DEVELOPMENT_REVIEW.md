# GA4 原生唯讀整合：開發與驗證紀錄

查核日期：2026-12-02，Asia/Taipei

## 版本與發布狀態

ECCAL 使用既有 codex/thinkwithblack-mcp-auth 分支，原始 GA4 實作基準為 83621e7fd212e95032b90cfa2f3a66fc6c1c6965；MCP 原始實作為 codex/ga4-native-read 的 a9f4ee6a80c85d59dff590d4bd5e33a459bc7d5e，已自 Replit 建立完整 Git bundle 並推送 GitHub 保全

本輪完成本機修訂與雙端驗證，正式發布版本、服務設定、資料表套用及真實 Google 讀取以部署收據與實際讀回為準。模擬 Google 測試、私人 PostgreSQL 交易與正式 Google 查詢分開記錄

## 接受的十一項功能

| MCP 工具 | ECCAL 內部 POST 路由尾段 | Google 能力 |
|---|---|---|
| ga4_begin_connection | begin-connection | 重用既有 grant；必要時回傳會員綁定授權入口 |
| ga4_connection_status | connection-status | 本人連線、connection ID 與版本 |
| ga4_list_properties | list-properties | Admin v1beta accountSummaries.list |
| ga4_get_property_details | get-property-details | Admin v1beta properties.get |
| ga4_list_google_ads_links | list-google-ads-links | Admin v1beta googleAdsLinks.list |
| ga4_list_annotations | list-annotations | Admin v1alpha reportingDataAnnotations.list |
| ga4_get_metadata | get-metadata | Data v1alpha metadata，包括 conversions |
| ga4_run_report | run-report | Data v1beta runReport |
| ga4_run_realtime_report | run-realtime-report | Data v1beta runRealtimeReport |
| ga4_run_funnel_report | run-funnel-report | Data v1alpha runFunnelReport |
| ga4_run_conversions_report | run-conversions-report | Data v1alpha runReport + conversionSpec |

內部路由統一位於 `/api/ga4/internal/`，使用 GA4 專屬 service bearer。
路由在一般請求記錄流程之前攔截，錯誤回應僅包含固定安全代碼。

## 身分、授權與資料語意

內部入口統一為 POST /api/ga4/internal/，使用 GA4 專用 service bearer。會員 ID 由 MCP 已驗證登入上下文取得，ECCAL 再核對會員與連線；Google access／refresh token 與 client secret 保存在 ECCAL

有效的既有 Analytics grant 可由本人持久化 OAuth 紀錄匯入，採認證解密，核對 Google client、實際 scope 與 subject。已指定獨立 GA 帳號時，固定使用該來源；該來源失效時回報重新授權狀態

原生 active binding 在回報連線成功前驗證 credential envelope；認證解密失敗時，保存 reauthorization_required、新 generation 與清空 envelope 的狀態。begin-connection 提供會員綁定的重新授權入口，保留所選 provider

GA4 來源憑證保存或刪除失敗時，恢復先前快取並傳回固定錯誤。google_analytics 的一般、狀態頁、OAuth callback 與 native 讀取路徑皆採持久層認證解密；損壞 access／refresh 密文時，狀態與 callback 沿失敗分支回應

Native 憑證獨立加密，AAD 綁定會員、connection ID、Google client 與 generation。來源變更先使舊 generation 失效，完成變更後才允許採用新來源；查詢釋出前核對當下 connection 與 generation，成功及失敗出口均執行此檢查

報表直接呼叫固定 Google 唯讀 API，沿用原始日期、篩選、排序、幣別與欄位語意。指標維持字串，rowCount 與本頁 rows 分開處理；headers 順序、metadata.timeZone、currencyCode、抽樣、門檻與 quota 隨資料保留。空資料與實際零值維持 Google 回應，會員業績資料由既有網站流程管理

三種管理列表保留 nextPageToken，後續頁沿用原條件；一般報表 offset／limit 使用十進位字串，即時報表使用 minuteRanges，漏斗保留 funnelTable 與 funnelVisualization

轉換報表使用 alpha runReport，支援 Google 轉換專用 metrics 或 conversionSpec，動作 ID 來自 alpha metadata 的 conversions；回應須為 metadata.section=SECTION_ADVERTISING。權限、資格或欄位問題依上游實際錯誤呈現。[Google 轉換報表指南](https://developers.google.com/analytics/devguides/reporting/data/v1/conversions-api-basics)

## 本輪本機驗證

ECCAL：172 項通過、0 失敗、0 跳過，包含九個測試檔與真正 MCP handlers 經 HTTP 呼叫 ECCAL router；TypeScript 與完整前後端 build exit 0

測試包含跨會員隔離、缺 scope、connection／generation 拒絕、舊授權匯入與 refresh、固定 subject、憑證故障、原生與既有狀態／callback HTTP 路徑、原生損壞 envelope 的重新授權、三種管理列表連續兩頁的完整集合／順序／無重複／條件一致、報表保真、即時／漏斗與 alpha 轉換資格拒絕

私人 PostgreSQL 測試使用 Unix socket 與合成會員，直接讀 migrations/0006_ga4_native_read.sql 建表，驗證實際約束、加密、隔離、舊結果拒絕、損壞 envelope 狀態保存與並行 refresh。測試結束停止 cluster 並清除目錄

MCP：53 個測試檔、2530 項 Vitest 與 46 項 Python 檢查通過；scope、sources、TypeScript、secret scan、Worker dry-run build 皆 exit 0

兩端原始輸出、命令、實際 source SHA-256 與獨立驗收收據保存於本次發布證據目錄，正式狀態與本機驗證分列

## 可重跑命令

先在 ECCAL 工作副本的 .local/checkouts/thinkwithblack-mcp 準備對應版本 companion checkout，並提供本機 PostgreSQL executables

```sh
DATABASE_URL='postgresql://ga4_synthetic:synthetic@127.0.0.1:1/ga4_tests' TOKEN_ENCRYPTION_KEY='synthetic-ga4-persistence-key-at-least-32-bytes' node --import tsx --test server/ga4Native.test.ts server/ga4SourcePersistence.test.ts server/ga4Pair.test.ts server/ga4Postgres.test.ts server/googleTokenCompatibility.test.ts server/gscCredentialService.test.ts server/gscOAuth.test.ts server/gscQueryService.test.ts server/gscRoutes.test.ts
./node_modules/.bin/tsc --noEmit --pretty false
npm run build
```

來源憑證測試使用明確合成 DATABASE_URL 與注入儲存層；私人 PostgreSQL 測試自行建立 cluster。缺少 companion 或 PostgreSQL executables 時，測試會標記跳過，完成驗收須讀回 0 skip

MCP：

```sh
npm ci
npm run verify:scope
npm run verify:sources
npm run typecheck
npm test
npm run security:scan
npm run build
```

## 安裝與部署前置

MCP 原 lockfile 的隔離 npm ci exit 0。ECCAL 原 lockfile 有一個指向 Replit 內部 package-firewall 的 Stripe tarball URL，在本機回傳 DNS ENOTFOUND；本輪將該下載位址改為官方 npm registry，所有 package version 與 integrity 維持原值，乾淨 npm ci exit 0。本輪 ECCAL 驗證沿用此乾淨安裝的依賴

正式部署前需核對：

1. ECCAL 的 THINKWITHBLACK_GA4_SERVICE_TOKEN 與 MCP 的 ECCAL_GA4_SERVICE_TOKEN 配對
2. ECCAL 既有 GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、TOKEN_ENCRYPTION_KEY 與 JWT_SECRET
3. 正式 ga4_connections 表與 migrations/0006_ga4_native_read.sql 的欄位及約束一致
4. MCP 使用者已授與 thinkwithblack.ga4.read；Google Analytics grant 的實際 scope 與 property 存取權另行核對
5. 使用已確認屬於本次使用者且已授權的帳戶完成 OAuth 往返、property 列表與各報表實測，轉換成功路徑依 Google 實際 alpha 資格記錄

正式 Google、caller 設定與 schema 套用仍待部署階段讀回；現有測試的 Google 回應為合成資料
