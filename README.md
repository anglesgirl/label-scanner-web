# 标签采集网页版（label-scanner-web）

标签采集 App 的网页在线版，部署在 Vercel。逻辑与 App / 旧版 ledger.anglesya.win
一致，识别与扫码逻辑逐字沿用 ledger-view 的 JS 移植版；鉴权改为注册登录
（账号制），不再用共用口令 COUNT_PASSWORD。

## 功能

- **注册 / 登录**：账号制，口令 scrypt 哈希存 Turso `users` 表，会话走 HttpOnly
  Cookie（HMAC 签名，30 天）。开放注册，以后想收紧再改。所有数据页都要登录。
- **首页**（`/`）：App 式卡片入口（单条入库 / 单箱入库 / 批量清单入库 /
  台账管理 / 清点 / 导出 Excel 可点，其余卡片灰化“待迁移”）。
- **台账查看**（`/ledger`）：只读，库存 / 流水 / 清点三个标签页，支持搜索过滤。
- **清点录入**（`/count`）：行粒度（托盘号，物料编码，标签日期）→ 数量，
  4 个字段，不动结存；支持扫码、拍照识别、扫标签识别、最近清点删除。
- **单条入库**（`/inbound`）：托盘必填整批沿用（localStorage，保存后不清空，
  未填前禁用扫码/保存）；物料 10 位补 01；每 SN 一行，数量 = 本次 SN 个数；
  SN 去重；69 码反查（`ean69_lookup`）；托盘已存 SN 数；扫码（原生
  BarcodeDetector 优先，ZXing 兜底；SN 连续扫，字段扫一个即关；手电筒）。
- **单箱入库**（`/box`）：一箱多 SN，与 App 单箱入库同一口径（`BoxParser` 逐字
  移植到 `public/box-parser.js`：SAP 10 位补 01、CA/PA 与 16 位箱号、69 码、
  集成码逗号拆分、单台机器箱号=SN、双中心编码、日期/型号提取、OCR 兜底 SN
  标 ⚠️OCR推定）。箱号必填；每 SN 一行，数量 = 本箱 SN 个数；新箱扫描替换
  SN 列表；与 `/inbound` 共用 `inbound_records` 表，另加 `box_code` /
  `second_material_code` 两列（不存在时自动 ALTER 补上，幂等）；托盘已存
  箱数（去重）+ SN 数；最近整箱按箱号分组（20 箱内）可整箱删除。
  扫外箱标签识别：条码全收下 + 印的字每 2 秒 OCR 累积，停下时整批交
  BoxParser 一次解析填表。托盘扫码按钮不参与托盘未填禁用（否则死锁）。
- **批量清单入库**（`/batch`）：与 App 双页清单录入同一口径
  （`BatchHeaderParser` 逐字移植到 `public/batch-parser.js`：物料只认
  终端料号——标签“终端物料编码/编号”或 Terminal Material Number/Code，
  10/12 位、11 位末尾 01；无标签时仅当全页唯一 12 位候选才回收；日期优先
  生产/制造日期，其次需求日期，最后首次出现的有效日期，含美国格式
  09/19/2026；`isLikelyHeaderCode` 预选疑似辅助码默认不勾选）。
  三段式：托盘扫码 → 表头识别物料+日期（可手动改，条码分类兜底）→
  集成码清单逐页收集（扫码/手动加码、逐条勾选、全选、保存已勾选）。
  每集成码一条记录，数量 = 1，共用同一组物料+生产日期；与 `/inbound`、
  `/box` 共用 `inbound_records` 表，提交批次用 `batch_code` 列标识
  （不存在时自动 ALTER 补上，幂等）；最近批次按 batch_code 分组
  （20 批内）可整批删除；托盘已存箱数（去重）+ SN 数。集成码拆分
  （多 SN 拆成多行）是下一步，见「集成码拆分」。
- **扫标签识别**：一次扫标签填物料 / 序列号 / 日期 / 69 码 / 型号。
  条码分类填字段（10/12 位→物料，8 位合法日期→日期，69 码→ean69 并反查物料，
  字母数字混排条码→序列号；16 位箱号不进 SN；托盘不从标签填）；
  印的字走直播 OCR（每 2 秒一帧，同一值 3 次确认；首次先弹下载遮罩+进度条，
  下完再开摄像头；失败可重试或跳过只扫条码）。物料填上且至少 1 个 SN 即自动停扫码器。
- **导出 Excel**（`/export.xlsx` 或 `/api/export`）：库存 / 流水 / 清点三个 sheet。

## 技术

- 零依赖：纯 Node.js Serverless Functions（`api/`）+ 静态页面（`public/`），
  无构建步骤（`vercel build` 无事可做，部署只做静态 + 函数打包）。
- 数据库：与 App 同一个 Turso 库（`ledger_stock` / `ledger_movements` /
  `count_records` / `inbound_records` / `ean69_lookup`，另加 `users` 表，
  首次注册/登录时自动建表）。
- 区域：东京 hnd1（`vercel.json` 的 `regions`，与 2btv 同一惯例）。
- 兼容旧地址：`/ledger`、`/count`、`/inbound`、`/box`、`/export.xlsx` 经
  `vercel.json` rewrites 指向新页面/接口。

## 环境变量（只列名字，值去 Vercel 后台填）

| 变量 | 说明 |
|---|---|
| `TURSO_URL` | Turso libsql 地址（与 App 的 `DEFAULT_URL` 相同） |
| `TURSO_TOKEN` | Turso 访问令牌（与 App 的 `DEFAULT_TOKEN` 相同） |
| `SESSION_SECRET` | 会话签名密钥，任意随机长串（生产与本地不要共用） |

本地开发：把上面三项写进项目根目录 `.env.local`（已在 `.gitignore` 里，
绝不提交）。`.env.example` 只有名字。

## 本地验证（不部署、不耗 Vercel 构建时长）

```bash
node test/server.cjs 4173   # 本地 harness：模拟 Vercel 路由 + 静态托管
```

然后用浏览器打开 http://127.0.0.1:4173/，或 curl 测接口：

```bash
# 注册、登录、查当前用户
curl -X POST localhost:4173/api/auth/register -H 'content-type: application/json' -d '{"username":"u1","password":"123456"}'
curl -c cj.txt -X POST localhost:4173/api/auth/login -H 'content-type: application/json' -d '{"username":"u1","password":"123456"}'
curl -b cj.txt localhost:4173/api/auth/me
# 数据接口（都要带登录 Cookie）
curl -b cj.txt localhost:4173/api/ledger
curl -b cj.txt -X POST localhost:4173/api/count/submit -H 'content-type: application/json' -d '{"tray":"TP1","material":"1234567890","date":"2026-12-01","quantity":5}'
curl -b cj.txt localhost:4173/api/export -o ledger.xlsx
```

2026-12-03 本地已全测通过：注册/登录/重复注册 409/错口令 401/未登录 401、
清点提交（含 10 位补 01、非法物料 400）/列表/删除、入库提交（含 SN 去重覆盖）/
托盘计数/69 码双向反查/列表/删除、导出 xlsx（三 sheet 校验通过）、
`/count`、`/inbound`、`/export.xlsx` rewrites。测试数据已全部清理，
测试账号已删除。

批量清单入库另有专用测试（parser 单元测试 + 提交校验 + harness 静态 200）：

```bash
node test/batch.test.cjs
```

## 部署（一次到位）

```bash
cd ~/workspace/label-scanner-web
vercel --prod
```

首次部署前，在 Vercel 项目设置里填好上面三个环境变量（`TURSO_URL` /
`TURSO_TOKEN` / `SESSION_SECRET`），目标 Production + Preview。
新项目默认会开 SSO 保护挡住公开访问：部署后把 `ssoProtection` 置 null
（或在后台关掉部署保护），再验首页。

## 已知问题（修掉的）

- 旧版 ledger-view 的 `/inbound` 最近入库表取列名用的是
  `result.columns`，而 Turso pipeline 实际返回的字段叫 `cols`，
  导致最近入库表一直显示空行。本项目改用按 SELECT 顺序取位置，
  已修好（旧版 ledger-view 本身未动）。
