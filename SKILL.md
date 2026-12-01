---
name: place-aoi-backfill
description: Store one place or address as a real Baidu AOI boundary in Supabase place_shapes, insert-only and verified by read-back. Use when the user gives a venue, landmark, park, campus or address and wants its boundary added to the place/场地 database (把一个地点或地址补进 Supabase 场地库、抓百度 AOI 边界、补 place_shapes、补库).
---

# 地点 AOI 补库

输入一个地点或地址，抓百度地图的真实 AOI 面，换算成 GCJ-02，写进 Supabase `place_shapes`，再逐条回读核对。脚本在本 skill 的 `scripts/place-aoi.mjs`，路径相对本文件所在目录。

## 先检查

第一次在本机使用时先跑：

```bash
node scripts/place-aoi.mjs check
```

- 输出 `ok: true`：继续。
- `缺少 SUPABASE_URL 或读库 key`：让用户在 `.env.local` 里补 `SUPABASE_URL` 与 `SUPABASE_SERVICE_ROLE_KEY`，或在 `~/.config/place-aoi/config.json` 写入 `{"supabaseUrl": "https://<project>.supabase.co"}`，或用 `--url` 临时指定。不要读取、回显或转存密钥值。
- `canWrite: false`：只能预演，不能写库，直接告诉用户缺写权限。

## 单点流程

1. 先预演，确认百度命中的是同一个地方：

```bash
node scripts/place-aoi.mjs lookup "杭州西湖风景区" --city 杭州
```

2. 名称、城市、面积、点数都对得上，再写库：

```bash
node scripts/place-aoi.mjs add "杭州西湖风景区" --city 杭州
```

3. `add` 返回 `inserted` 才算完成；`existing` 表示库里已有且未改动；其余状态照实汇报。

判定口径：

- 用户给的是**地址**（含门牌、路口）时，先用地址里的地标名试；命中的规范名与地址不一致属正常，以百度规范名为准入库，必要时用 `--name` 指定业务想要的名称。
- 同名异地风险高（“人民公园”“万达广场”）时必须加 `--city`；用户明确说“就那个 XX”时才用 `--exact` 或 `--uid`。
- 检索结果第一条明显不是目标（比如搜“西湖”命中“西湖区”），换更完整的名称重试，不要用 `--uid` 猜。

## 可视化页面

用户要看形状、逐条确认时，启动本地页面：

```bash
node web/server.mjs          # 或 npm run web
```

打开输出的 `http://127.0.0.1:<port>`，输入地点 → 看边界 → 点「写入」。页面只监听本机，密钥不进入浏览器。页面顶部的「一键复制 Skill」复制本文件，Star 按钮读取 `web/config.json` 的 `githubRepo`。

## 批量

用户按城市/名单补库时：

```bash
node scripts/place-aoi.mjs batch cities/hangzhou.txt --city 杭州 --apply --out .temp/hangzhou-result.json
```

- 名单一行一个名称，`#` 开头为注释；默认预演，`--apply` 才写。
- 保持默认 `--delay 500`，不要并发。
- 结束按状态分组汇报：新增、已有、无面、未匹配、面积不合格、失败。**不能把名单条数说成新增数。**

## 重复与包含关系

这个工具不判断“景区 vs 内部子景点”“综合体 vs 子场馆”“商场别名”。遇到这类候选：

- 先 `lookup` 看两者边界是否重叠；
- 只保留业务真正要的那一个，或标记待人工复核；
- 不删除已写入的数据，不为了凑数强行补边。

## 失败处理

- `bad-response`：百度返回坏 JSON，重试一次仍失败就停，不猜候选、不写库。
- 写入响应超时或 5xx：脚本会先按 `id` 回读，落库了记 `inserted`，没落库才报错；不要手工重复插入。
- `verify-failed`：已写入但回读不一致，报告差异，等用户决定是否人工处理，不擅自改数据。

## 汇报

每条只报事实：状态、入库名、城市、面积、点数、id。不要把预演说成已入库，不要把“名称匹配”说成“边界正确”。批量结束后给一张状态统计，并说明哪些需要人工复核。

## 不做的事

- 不覆盖、不删除、不改库里的既有记录；脚本没有 DELETE，也没有 upsert。
- 不用中心点、矩形、手绘框代替真实 AOI。
- 不把 service_role key 写进日志、提交或对话。
- 不自动提交、部署或改写产品代码。
