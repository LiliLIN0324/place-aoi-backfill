# place-aoi-backfill

给一个地点或地址，取百度地图的真实 AOI 边界（GCJ-02），写进 Supabase `place_shapes`，并逐条回读核对。

![页面预览](./preview.png)

写库策略是 **insert-only**：库里已有同名（`name_norm`）或同 id 的记录就跳过，不覆盖、不删除、不 upsert。没有合格边界时不会用中心点、矩形或手绘范围代替。

## 安装

需要 Node.js ≥ 20.11，无第三方依赖。

```bash
git clone <this repo>
cd place-aoi-backfill
node scripts/place-aoi.mjs check
```

在仓库根目录新建 `.env.local`（已在 `.gitignore` 中）：

```ini
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

`check` 只读探活，输出 URL、是否具备写权限、表是否可读；密钥不会打印。

URL 的长期配置（不必改 `.env.local`）：

```json
// ~/.config/place-aoi/config.json
{ "supabaseUrl": "https://<project>.supabase.co" }
```

优先级：`--url` > `PLACE_AOI_SUPABASE_URL` > `SUPABASE_URL` > `NEXT_PUBLIC_SUPABASE_URL` > 机器配置。密钥仍只从环境变量读。

## 用法

```bash
# 一个地点：抓边界 → 校验 → 入库 → 回读
node scripts/place-aoi.mjs add "杭州西湖风景区" --city 杭州

# 先看结果，不写库
node scripts/place-aoi.mjs lookup "上海东方明珠"

# 同城批量（默认预演，--apply 才写）
node scripts/place-aoi.mjs batch places.txt --city 杭州 --apply --out result.json

# 指定百度 POI，跳过同名歧义
node scripts/place-aoi.mjs add "断桥残雪" --uid 69750ad0eca032122fb96d67

# 导出边界检查形状
node scripts/place-aoi.mjs lookup "广州塔" --geojson tower.geojson
```

常用选项：

| 选项 | 作用 |
|---|---|
| `--city 杭州` | 要求百度结果的所在城市匹配，挡掉同名异地 |
| `--exact` | 要求百度规范名与输入去标点后完全一致 |
| `--name 名称` | 入库名与查重名改为指定值（默认用百度规范名） |
| `--uid <uid>` | 直接指定 POI，跳过建议词 |
| `--dry-run` | 只预演，不写库 |
| `--json` | 每个地点输出一行 JSON |
| `--geojson <文件>` | 导出可用边界 |
| `--limit n` / `--delay ms` | 批量上限与请求间隔（默认 500 ms） |
| `--url <url>` | Supabase 项目 URL，覆盖 `SUPABASE_URL` |

## 可视化页面

```bash
node web/server.mjs          # 或 npm run web
# http://127.0.0.1:8787
```

- 顶部查询条输入地点、城市与可选入库名；下方数据条给出百度名称、城市、面积、顶点、范围与记录 ID。
- 地图占满剩余屏幕高度，在高德底图上显示真实 AOI；核对形状后点「写入」。
- 顶部「复制 SKILL.md」复制完整技能说明，可直接粘给其他 agent。
- 「GitHub」与「Star」和复制按钮并排；Star 数从 `web/config.json` 的 `githubRepo` 读取，仓库存在时显示。
- 查询参数可分享：`/?q=广州塔&city=广州`。

默认只监听 `127.0.0.1`。公网托管时设置 `HOST=0.0.0.0` 和平台注入的 `PORT`，并必须设置 `PLACE_AOI_ACCESS_KEY`；页面右上角会出现「访问口令」输入框，口令只存当前标签页的 sessionStorage。完整的输入/输出清单见 [DEPLOY.txt](./DEPLOY.txt)。

```bash
HOST=0.0.0.0 PORT=10000 PLACE_AOI_ACCESS_KEY=<随机口令> node web/server.mjs
```

service_role key 不出服务端；没有口令时服务端拒绝绑定公网地址。

Render 可用仓库里的 `render.yaml` 建 Blueprint，或手动建 Web Service：Build Command `npm install`，Start Command `node web/server.mjs`，Health Check `/api/health`。Supabase 两个变量填在 Environment，`PLACE_AOI_ACCESS_KEY` 由 Render 生成后复制到页面右上角。

[Deploy to Render](https://render.com/deploy?repo=https://github.com/LiliLIN0324/place-aoi-backfill)

## 状态

| status | 含义 |
|---|---|
| `inserted` | 新增成功，且名称、点数、边界回读一致 |
| `existing` | 库里已有同名或同 id，未写入 |
| `ready` | 预演通过，可入库 |
| `no-match` | 百度建议为空 |
| `city-mismatch` | 百度结果不在指定城市 |
| `name-mismatch` | 规范名与输入不一致（`--exact`） |
| `no-aoi` | 只有点位，没有面 |
| `too-small` / `too-large` | 面积 < 200 ㎡ 或 > 5 km² |
| `self-intersect` | 边界自交 |
| `bad-response` | 百度返回的不是可解析 JSON |
| `verify-failed` | 已写入但回读不一致，需人工核对 |
| `error` | 网络、凭据或数据库错误 |

退出码：`0` 成功/已有/可入库，`2` 百度侧不匹配或无面，`3` 写入或回读失败，`4` 配置缺失。

## 数据契约

写入 `public.place_shapes` 的字段：

| 字段 | 值 |
|---|---|
| `id` | `baidu:<uid>` |
| `name` / `name_norm` | 入库名及归一化名（与线上 `normalizeShapeName` 同口径） |
| `kind` | `area` |
| `center_lng` / `center_lat` | 边界外接框中心 |
| `polygon` | `[[lng, lat], ...]`，GCJ-02，不闭合环 |
| `bounds` | `[west, south, east, north]` |
| `pts` | 顶点数 |

## 边界与已知限制

- 百度 `qt=ext` 是 Web 端非公开接口，无配额与 SLA，随时可能加强风控；批量时请保留 `--delay`，不要并发轰炸。
- 边界是百度认定的 POI 范围（景区/园区整体），不是活动作业面，入库后仍建议人工收边。
- 坐标换算用百度官方 MC2LL 分段常量 + BD09→GCJ-02，实测东方明珠/天安门/广州塔误差 20–45 m。
- 大型景区与内部子 POI（飞来峰 ↔ 灵隐寺/韬光寺）、同一综合体的多个场馆（奥体中心）、商场别名，地理上会重叠。这个工具不做包含关系判断：先用 `lookup` 看边界，必要时用 `--name` 或人工决定只保留一个。
- 没有 AOI 的小场地不会被补成矩形，这是刻意设计。
- 不做鉴权、不做多用户隔离；service_role key 只应放在可信机器上。

## 测试

```bash
npm test
```

覆盖坐标换算、geo 解析、名称归一、自交检测，以及「新增→回读→重复跳过」「城市不匹配不写」「坏 JSON 不写」「写入超时但已落库」「回读不一致」五条主路径。测试全部离线，不访问百度或 Supabase。

## 发布到 GitHub

这个目录本身就是完整仓库。发布后把 `web/config.json` 的 `githubRepo` 改成真实地址，页面上的 Star 数和跳转就会生效：

```json
{ "githubRepo": "https://github.com/<you>/place-aoi-backfill" }
```

```bash
cd place-aoi-backfill
git init -b main
git add .gitignore package.json README.md SKILL.md preview.png scripts tests web
git commit -m "feat: place AOI to Supabase backfill skill"
git remote add origin git@github.com:<you>/place-aoi-backfill.git
git push -u origin main
```

`.env.local`、`.temp/`、`*.geojson` 已在 `.gitignore` 中，不会被提交。
