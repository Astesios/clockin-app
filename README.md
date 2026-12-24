# 打卡 · 工时簿（clockin-app）

一个纯前端、离线可用、可安装到主屏幕的上班打卡 PWA：记录每天上下班时间，按 8.5h/天核算月度净工时，支持休息时段不计入工时、一键请假、月度达标提醒、日历补记、`WorkLog.csv` / JSON 导入导出，以及可选端到端加密云同步。

> 设计参考了 Visualize skill 的触感仪表语言：暖纸 / 石墨 / 象牙色键帽，橙色、钴蓝、青绿强调色，Studio Sans（Manrope）与 Studio Mono（IBM Plex Mono）字体（OFL 许可，许可证在 `fonts/`）。

**线上地址**：<https://astesios.github.io/clockin-app/>（iPhone 用 Safari 打开 → 分享 → 添加到主屏幕）

![深色桌面预览](shots/clockin-dark.png)

## 快速开始

不需要安装依赖，只需要 Node.js 20+。在仓库根目录运行：

```sh
node serve.mjs
```

打开 <http://127.0.0.1:4173/>。也可以用 `npm start`。

- 安装到主屏幕：桌面 Chrome/Edge 点顶栏的安装图标；iPhone 在 Safari 中「分享 → 添加到主屏幕」。
- 安装与离线缓存需要 HTTPS 或 `localhost`；直接双击 `index.html` 不能运行 ES 模块。
- 通过 GitHub Actions 部署到 <https://astesios.github.io/clockin-app/>；也可部署到任意静态站点（所有资源均使用相对路径）。


## 部署到 GitHub Pages

推送到 `main` 会自动运行 `.github/workflows/deploy.yml`：先执行 `npm test`，再把运行所需的文件（`index.html`、`styles.css`、`src/`、`icons/`、`fonts/`、`manifest.webmanifest`、`sw.js`）打包到 `site/`，通过 GitHub Pages Actions 发布到 <https://astesios.github.io/clockin-app/>。

仓库的 **Settings → Pages → Build and deployment → Source** 需要选择 **GitHub Actions**；本仓库创建时已配置。

## 功能

- **今日打卡**：页面实时显示当前时间；08:00–09:00 内显示「上班打卡」，超过窗口后只保留「手动补记」。打卡后实时计算净工时和预计下班时间。
- **一键请假**：今日请假直接计 8.5h，无需打卡；已有打卡时会先确认，并清除当日时间。
- **月度仪表**：环形进度 + 累计净工时 / 目标 / 日均 / 差额；每月还有「每日净工时」小柱图（虚线为 8.5h 基准）。
- **收工提醒**：当累计净工时达到「截至今日目标」时，今日卡片和月度卡片都会出现「今天可以收工了」，在刚好达标时触发一次彩带庆祝。
- **日历**：按周一至周五的日历展示每天状态（已完成 / 请假 / 未记录 / 缺下班 / 今天 / 休息 / 未纳入），点击任意非未来日期可补记、修改或删除。
- **本地存储**：默认离线使用，数据保存在浏览器 `localStorage`，主题、首次记录等信息一起保留；无需账号。开启云同步后，本地变更会在去抖后自动加密同步。
- **导入导出**：`WorkLog.csv` 固定导出为 9 列完整格式（含请假与计算结果），并可直接导入快捷指令追加的 3 列上下班打卡日志；JSON 是完整备份（含 `startedAt` 和所有记录）。
- **可选云同步**：Cloudflare Worker 代理 + 私有 GitHub 数据仓库；客户端用 AES-GCM 加密，Worker/GitHub 只保存密文，多设备自动拉取，冲突时手动选择本机或云端。详见 [docs/cloud-sync.md](docs/cloud-sync.md)。
- **PWA**：`manifest.webmanifest` + Service Worker 离线缓存；顶栏显示「离线可用 / 离线模式」。
- **动效**：主题切换圆形 View Transition、卡片聚光、按钮按压缩放、环形仪表与柱图过渡、日历错峰入场、Toast、涟漪、达标彩带；均尊重 `prefers-reduced-motion`。

## 核算口径

| 规则 | 实现 |
| --- | --- |
| 每日目标净工时 | 8.5h |
| 上班打卡窗口 | 08:00–09:00；窗口外只能「手动补记」 |
| 净工时 | `上班跨度 − 与 12:00–13:30、17:30–18:00 实际重叠的时长`（完整覆盖两段休息时等价于 `−2h`） |
| 休息时段 | 12:00–13:30（1.5h）与 17:30–18:00（0.5h）不计入；实时只扣已经实际重叠的部分，完整一天合计 2h |
| 请假 | 每个请假日记 8.5h，不要求上下班打卡 |
| 月度目标 | `8.5h × 从核算起始日到当天的周一至周五天数` |
| 日均 | 当月累计净工时 ÷ 已计工作日数 |
| 收工提醒 | 当月累计（含今天进行中的实时净工时）≥ 截至今日目标时提醒今天可以收工 |
| 加班 | 周末/非工作日的打卡记录计入月累计，但不计入目标工作日 |
| 未来日期 | 不可打卡、不可编辑 |

**核算起始日**：`max(当月 1 日, 首次启用日)`；如果当月有更早的导入/补记记录，会自动前移到最早记录日。这样中途开始使用时不会被追溯扣分。数据里的 `startedAt` 在首次打开时写入，也可通过导入 JSON 调整。首次启用日期之后、当月未记录的周一至周五会按「未记录」处理，相应计入目标。

**时区**：所有时间按浏览器本地时区记录与展示。目前不支持跨午夜班次，下班时间必须晚于上班时间。

## WorkLog.csv 导出格式

导出统一使用下面这套 9 列格式（UTF-8 带 BOM、CRLF）；导出文件名固定为 `WorkLog.csv`：

```csv
日期,星期,类型,上班时间,下班时间,时间跨度(小时),固定休息(小时),净工时(小时),状态
2026-12-01,周二,上班,08:00,19:30,11.50,2.00,9.50,完成
2026-12-02,周三,请假,,,,0.00,8.50,请假
```

- 导出包含所有记录，按日期升序；`时间跨度`、`固定休息`、`净工时`、`状态` 为派生列。`固定休息(小时)` 表示该班次与 12:00–13:30、17:30–18:00 实际重叠的时长；完整覆盖两段休息时为 2.00。
- 示例文件：[docs/WorkLog.example.csv](docs/WorkLog.example.csv)
- **导入**支持 CSV 与 JSON，导入时可选择「合并（同日期覆盖）」或「覆盖全部」。
- 带表头的 CSV 导入只要求 `日期` 列，以及 `上班时间` / `下班时间` 或 `是否请假`（或 `类型`/状态中的「请假」）之一。支持常见别名：`Date`、`Start`/`End`、`Clock In`/`Clock Out`、`Check In`/`Check Out`、`Leave`、`日期`、`上班时间`、`下班时间`、`是否请假`、`类型` 等；计算列会被忽略。
- 支持 `YYYY-MM-DD`、`YYYY/M/D`、`YYYY.M.D` 日期与 `HH:mm` / `H:mm` / `HH:mm:ss` 时间。
- 日期重复时，合并导入会用 CSV 中同一日期的记录覆盖当前记录。

### 兼容导入：3 列班次打卡日志

除了上面的完整表头，应用也能导入旧快捷指令追加的 `WorkLog.csv`。这种文件没有表头，只有 3 列：

```csv
上班,2026-01-05 08:30:15,0
下班,2026-01-05 18:00:45,
上班,2026-01-06 08:45:00,0
上班,2026-01-06 16:07:37,0
下班,2026-01-06 18:12:30,
上班,2026-01-07 08:50:00,0
```

- 第 1 列只能是 `上班` 或 `下班`；第 2 列是 `YYYY-MM-DD HH:mm:ss`；第 3 列是净工时（导入时忽略）。
- 开头的空行及可选的 `班次,打卡时间,净工时（小时）` 表头会被识别并忽略。
- 秒会被解析，但按应用原来的分钟精度保存（例如 `08:45:15` → `08:45`），这样导入后再导出仍是原来的格式。
- 同一天出现多次打卡时，取最早上班与最晚下班，其余记录忽略；只有上班、没有下班的当天保留为进行中/缺下班。
- 这种 3 列文件只包含上下班打卡，不支持请假事件；请假请使用应用内「今日请假」或导入 9 列完整格式。
- 示例文件：[docs/WorkLog.punch.example.csv](docs/WorkLog.punch.example.csv)

> 浏览器安全模型不允许网页静默写本地 `WorkLog.csv`。目前是显式的「导出 WorkLog.csv → 放到目标位置」与「导入 WorkLog.csv」。若要在桌面 Chrome/Edge 直接绑定该文件并读写，可以追加 File System Access API 的文件授权同步；本地 `serve.mjs` 也可以扩展一个受控的写入接口。

JSON 备份格式：

```json
{
  "app": "clockin-app",
  "version": 1,
  "exportedAt": "2026-12-18T09:22:00.000Z",
  "startedAt": "2026-12-01",
  "records": {
    "2026-12-18": { "date": "2026-12-18", "leave": false, "checkIn": "08:30", "checkOut": "19:00" }
  }
}
```

- 请假的记录为 `leave: true`，时间字段为 `null`。
- 存储键：`clockin.data.v1`；主题：`clockin.theme`；云同步配置：`clockin.sync.v1`。

## 云同步

云同步是可选的，未配置时应用仍然完全离线可用。

- 客户端把完整打卡备份用 PBKDF2-SHA256 派生的密钥做 AES-GCM 加密，再把密文交给 Cloudflare Worker。
- Worker 使用仅限 `Astesios/clockin-data` 的 fine-grained PAT 写入 `clockin.enc.json`；Worker 与 GitHub 看不到明文和口令。
- 多设备使用相同的 Worker 地址、`SYNC_KEY` 和加密口令。打开应用会自动检查云端；本机与云端同时有改动时弹出冲突选择，不会静默覆盖。
- 部署 Worker、创建 fine-grained PAT、填写环境变量和配置多设备的完整步骤见 [docs/cloud-sync.md](docs/cloud-sync.md)。

> 当前版本不支持在界面内更换加密口令；请在首次启用前确定并妥善保存。忘记口令后云端密文无法恢复。

## 测试

```sh
npm test
```

目前 40 项单元测试，覆盖时间窗口、净工时扣除、请假、月度目标、核算起始日、周末加班、收工判断、日历状态、导入校验、CSV 导出与 CSV 解析，以及同步加解密、配置、URL 校验、请求错误映射、同步决策和 Worker 代理。

开发时还用 headless Chrome 跑了端到端检查（手动补记、请假确认、取消请假、月份切换、主题切换、离线刷新、导入导出、移动端 360/390px 无横向溢出、受控时钟下 08:30 上班 / 19:00 下班、Service Worker 缓存，以及模拟 Worker 下的双设备同步、错误口令和冲突选择等）。

## 目录

```text
clockin-app/
├── .github/workflows/deploy.yml  GitHub Pages 部署
├── index.html              页面骨架与 SVG 图标
├── styles.css              主题变量、布局、动效
├── src/
│   ├── core.js             纯函数：净工时、月度统计、日历状态、导入校验
│   ├── store.js            localStorage 读写
│   ├── backup.js           WorkLog.csv 导出 / 两种导入解析、JSON 兼容
│   ├── sync.js             端到端加密、云同步配置与请求、同步决策
│   └── app.js              界面渲染、交互、云同步控制器、PWA、动效
├── sw.js                   Service Worker（离线缓存）
├── manifest.webmanifest    PWA 清单
├── serve.mjs               零依赖本地静态服务器
├── icons/                  PWA 图标（由 tools/make-icons.py 生成）
├── fonts/                  字体与 OFL 许可证
├── workers/sync-proxy.js   Cloudflare Worker 同步代理（GitHub Contents API）
├── tests/                  node:test 单元测试
├── shots/                  浏览器截图
├── docs/                   WorkLog.csv 示例与云同步部署说明
└── tools/make-icons.py     图标生成脚本
```

## 更新离线版本

修改 `index.html` / `styles.css` / `src/*` 等应用壳文件后，请把 `sw.js` 里的 `CACHE` 版本号（当前 `clockin-v5`）递增一次，否则旧 Service Worker 可能继续返回缓存版本。

## 已知边界

- 只按周一至周五计算目标工作日，不包含法定节假日日历。
- 不支持跨午夜班次。
- 月度目标从核算起始日算起，不会把首次启用之前的日期追溯为缺勤；需要完整月度时请把历史记录补记或导入 CSV。
- `WorkLog.csv` 是显式导出/导入；云同步使用完整 JSON 备份，不会自动写回本地 CSV。
- 同步配置和加密口令只保存在当前浏览器；清理站点数据会清除同步配置，需要重新输入 Worker 地址、`SYNC_KEY` 和口令才能从云端恢复。
- 加密口令丢失后云端密文无法解密；请先导出 JSON 备份并妥善保存口令。
