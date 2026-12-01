# GA4 原生唯讀整合：開發審閱紀錄

## 狀態與邊界

這是 ECCAL 與 backtrue/thinkwithblack-mcp 的待審閱開發版本，**不是已上線功能**。
沒有合併主分支、推送遠端、發布、部署、套用 ECCAL schema，或異動任何正式會員資料。
沒有執行完整網站啟動流程，避免在開發／正式資料庫隔離尚未確認時觸發既有背景工作。
沒有存取真實會員 Google Analytics 資料；下列 Google 回應均為合成資料。

實作開始時 ECCAL 為 `codex/thinkwithblack-mcp-auth`，
HEAD `11f11ef6b884af6d994679f4ed14f704d3dc1dc1`，工作樹乾淨。
MCP 由既有合法連線取得，基底為 main
`6ae2e1d709971bf0018ac1e1afa4c4a9762ce863`，
本機開發分支為 `codex/ga4-native-read`，
工作副本在 `.local/checkouts/thinkwithblack-mcp`。
MCP 本機審閱提交：`a9f4ee6a80c85d59dff590d4bd5e33a459bc7d5e`（未推送）。
ECCAL 保留原工作分支的未提交變更，供工作區差異審閱；未強制修改 Replit 管理的 Git 分支或索引。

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

## 兩端契約與身份

MCP 使用既有已驗證請求的 ECCAL 會員身分；每次檢查
`thinkwithblack.use`、`thinkwithblack.ga4.read` 及既有會員狀態。
公開輸入不接受 userId、generation、deadline、Google token、base URL 或自訂 Authorization。
新的一般連線授權包含 GA4 scope；既有 MCP token 若未授與此 scope，需由會員確認新的 MCP scope。
這與 Google Analytics 是否必須重新授權是兩件事。

狀態請求包含 `userId` 與共用 45 秒 `deadline`。
查詢另外包含 `connectionId`、`generation`；依操作傳入
`propertyId`、`pageSize`、`pageToken`、`filter` 或官方 camelCase `report`。
ECCAL 回傳可供 MCP 比對的會員、連線、版本、操作及資源識別。
MCP 對外結果不公開會員 ID、generation 或憑證。

資料回應保留 Google 的 `data`、`pagination`、擷取時間；
`property_context` 另標示 Admin 回傳的資源預設時區／幣別，
不取代報表自身 metadata（例如請求指定不同幣別）。
分頁不自動追蹤；一般報表的 offset/limit 使用十進位字串。
指標值保留字串，指標型態、抽樣、門檻與 property quota 不被重算或省略。
資料缺少時不補零；報表指標不符原請求或 conversion section 不符時拒絕結果。

## 授權重用與安全

- 從本人持久化、經驗證解密的既有 Analytics OAuth 記錄匯入。
  指定過獨立 GA 帳號時，不因缺 token、查詢失敗或解除連線而改用主 Google 帳號。
- 首次採用／refresh 均核對 Google OAuth client、實際 scope 與 Google subject。
  Data API 依官方 discovery 接受 analytics.readonly 或既有 analytics scope；
  不把僅有 analytics.edit 誤判為 Data API 讀取權限。各 Admin endpoint 權限仍由 Google 實際檢查。
  沒有儲存 expiry 但實際仍有效的 grant，不強迫重新 consent。
  access token 已失效但 refresh grant 仍有效時，先更新同一帳號；查詢遇 401 最多恢復一次。
- Native 憑證獨立加密，AAD 綁定會員、connection ID、OAuth client 與 generation。
  所有 Google access/refresh token 與 client secret 均留在 ECCAL。
- 授權入口包含五分鐘的加密會員 handoff，不包含 Google 憑證，也不能用來登入。
  既有 GA 入口必須已有登入，且該會員必須符合 handoff。
  callback 沿用原有簽章 state 與登入會員比對。
- 既有來源更新／解除連線，先使 native binding 失效並阻擋匯入，
  完成來源變更後才允許重新讀取；指定來源不默默變更。
- Google 查詢前驗證當前 property 存取權，結果釋出前重新檢查資料庫 connection/generation。
  成功、HTTP 失敗、transport 錯誤、解析／schema 錯誤等出口皆以最後的 eligibility 為準。
  MCP 收到結果後再次比對當前連線版本。
- 新的讀取服務直接呼叫固定 Google 唯讀 API；
  不呼叫會更新會員業績的既有電商報表處理，也不改會員等級、計費或 GSC 路由行為。

轉換動作來自 alpha metadata 的 conversions，不是 key events。
轉換報表必須有 conversionSpec，且回應 metadata.section 必須是 SECTION_ADVERTISING。
漏斗使用真正的 alpha funnel；即時使用 minuteRanges，不接受歷史 dateRanges/offset。
Google 拒絕權限、配額、API 開啟或 alpha 資格時回報安全錯誤，不改跑一般事件報表。

## 實際驗證紀錄

### 合成 Google 資料與雙端契約

**ECCAL：151 項通過、0 失敗、0 跳過；TypeScript 檢查通過。**
另完成 server/index.ts 的 esbuild backend bundle 檢查；僅編譯，沒有執行產物或啟動網站。

範圍包含 GA4 新測試、真正 MCP 處理器經 HTTP 呼叫 ECCAL 路由的雙端測試，
以及既有 GSC credential／OAuth／query／route 回歸。
核對十一個處理器、scope、舊 grant 重用、會員綁定 handoff、帳號固定、
跨會員拒絕、舊 generation 在成功及失敗路徑被拒、分頁、alpha 轉換、
即時／漏斗語意、原始型態／時區／幣別／抽樣／門檻／配額，
以及憑證欄位／回應中回音／錯誤內容不外洩。

**MCP：510 項通過、0 失敗；TypeScript 與 registry/context contract 檢查通過。**

範圍為 GA4、GSC client/tools、OAuth state/flow、ECCAL client，
以及 marketing dependency、entry runtime、runtime 指引。
GA4 routing、連線指引與需要分析資料的方法已改用本次 native tools；
其他外部來源保持原設定。

### 本機真實 PostgreSQL、合成會員／Google 資料

使用新建、私人 Unix socket、**沒有 TCP listener** 的 PostgreSQL 16 暫存 cluster。
連線參數全部明確指定，不使用 DATABASE_URL 或既有 PG 憑證。
測試結束已停止 cluster 並刪除資料目錄。

六項子測試通過：資料庫約束與加密、跨會員 connection 拒絕、
連線變更後拒收 in-flight 成功／transport 錯誤／不合法回應，
以及並行過期 token 查詢只 refresh 一次、固定原 Google subject。
這是真實資料庫交易驗證，**不是 Google 真實資料驗證**。

### 真實 Google 資料：未執行

沒有可確認屬於本次使用者、且已授權用於本次驗證的 Google 帳戶／GA4 property。
因此未代查任何會員資料，也未聲稱確認實際 alpha 資格、API 啟用狀態、真實報表數值或 live quota。
登入後的網站 UI、完整網站啟動與實際 OAuth 瀏覽器往返未驗證。

## 可重跑指令

ECCAL：

```sh
node --import tsx --test server/ga4Native.test.ts server/ga4Pair.test.ts server/ga4Postgres.test.ts server/gscCredentialService.test.ts server/gscOAuth.test.ts server/gscQueryService.test.ts server/gscRoutes.test.ts
npx tsc --noEmit --pretty false
```

ga4Pair.test.ts 需要 companion 本機工作副本；缺少時會明確跳過。
ga4Postgres.test.ts 需要本機 PostgreSQL executables；缺少時也會明確跳過。
本次兩者均實際執行，沒有跳過。
不要以現有 DATABASE_URL 代替本機私人測試 cluster。

MCP：

```sh
npm run typecheck
npx vitest run test/ga4-native.test.ts test/gsc-client.test.ts test/gsc-tools.test.ts test/oauth-state.test.ts test/oauth.test.ts test/eccal-client.test.ts test/marketing-mcp-dependencies.test.ts test/marketing-entry-runtime.test.ts test/marketing-runtime.test.ts
```

### 工具鏈限制

兩個 repo 原有 lockfile 的 Vite 版本遭套件安全防火牆拒絕，原始 npm ci 未成功。
驗證改用隔離工具鏈；MCP 保留 Vitest 4.1.10，搭配安全政策允許的 Vite 8.4.0／Node 22。
ECCAL 使用獨立安裝的相容套件完成測試與型別檢查，本機依賴也已恢復。
**沒有修改兩個 repo 的 package.json 或 package-lock.json；
上述結果不等於原 lockfile 已能乾淨重現安裝。**
測試工具及 companion checkout 留在忽略的 .local，不納入發布內容。

## 尚待設定／確認

1. ECCAL 開發環境：已透過 secret 存在性介面確認
   GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、TOKEN_ENCRYPTION_KEY 存在；
   THINKWITHBLACK_GA4_SERVICE_TOKEN 不存在。沒有讀取或輸出任何值。
   這不是 production deployment secret 的查核結論。
2. MCP Worker：需 ECCAL_GA4_SERVICE_TOKEN，與 ECCAL 專屬 GA4 caller secret 相符；
   未查核遠端 Worker 實際設定。
3. shared/schema.ts 已定義 ga4_connections；未在 ECCAL 開發／正式 DB 套用。
   套用前先確認目標確實是可異動的開發資料庫，不能盲目 db:push。
4. 有舊 MCP token 且 scope 不含 GA4 時，需要新的 MCP consent；
   不代表有效 Google Analytics grant 也必須重授權。
5. 真實驗證需先確認帳戶及 property 屬於本次使用者，並取得本次驗證授權。
   若 Google 未開放 alpha 資格，預期應驗證「如實拒絕」，而非尋找替代事件數字。

## 官方依據

- https://developers.google.com/analytics/devguides/MCP?hl=zh-tw
- https://developers.google.com/analytics/devguides/reporting/data/v1/conversions-api-basics?hl=zh-tw
- Analytics Data API v1alpha/v1beta 及 Analytics Admin API v1alpha/v1beta 公開 discovery 定義。

主要實作：server/ga4Contracts.ts、ga4Repository.ts、ga4Google.ts、
ga4ReadService.ts、ga4Runtime.ts、ga4Routes.ts、ga4ConnectionTicket.ts；
MCP 的 src/ga4、src/oauth、src/mcp 及 GA4 marketing 資料來源指引。
