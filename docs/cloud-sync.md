# 云同步部署与使用

`clockin-app` 的云同步是可选的。未配置时它仍然是一个完全离线可用的本地 PWA；配置后，每次本地数据变化都会在去抖后自动把**完整备份 JSON**加密并同步到私有 GitHub 仓库。

## 架构

| 部分 | 位置 | 职责 |
| --- | --- | --- |
| 浏览器端 | `src/sync.js`、`src/app.js` | 用口令经 PBKDF2-SHA256 派生密钥，AES-GCM 加密完整备份；调用 Worker；处理冲突 |
| 代理服务 | `workers/sync-proxy.js` | 用 Worker Secret 中的 fine-grained PAT 读写 GitHub Contents API；只转发密文 |
| 数据仓库 | `Astesios/clockin-data`（私有） | 保存 `clockin.enc.json` 加密信封；Git 历史中也只有密文 |

数据仓库已经建立：<https://github.com/Astesios/clockin-data>。第一次成功同步时会创建 `clockin.enc.json`。

> 端到端加密：浏览器用用户口令派生 AES-256-GCM 密钥，口令和明文都不发送给 Worker 或 GitHub。**口令只保存在当前浏览器；忘记口令后云端密文无法解密。**

## 1. 创建 fine-grained PAT

Worker 需要一个能读写数据仓库的 GitHub Token。不要把这个 Token 填进网页或提交进仓库，只放到 Cloudflare Worker 的 Secret 中。

1. 打开 GitHub 的 **Settings → Developer settings → Personal access tokens → Fine-grained tokens**。
2. **Resource owner** 选择 `Astesios`。
3. **Repository access** 选择 **Only select repositories**，只勾选 `Astesios/clockin-data`。
4. **Repository permissions** 中把 **Contents** 设为 **Read and write**。Metadata 会自动带只读权限。
5. 设置合理的过期时间，生成后先复制保存，再填入 Worker Secret。

## 2. 部署 Cloudflare Worker

1. 登录 Cloudflare，进入 **Workers & Pages → Create application → Create Worker**，命名为 `clockin-sync`。
2. 打开编辑器的代码文件，将本仓库的 [`workers/sync-proxy.js`](../workers/sync-proxy.js) 全部内容粘贴进去并部署。
3. 在 Worker 的 **Settings → Variables and Secrets** 中配置：

   **Secrets**

   | 名称 | 值 |
   | --- | --- |
   | `SYNC_KEY` | 自己生成的随机长字符串，例如 `openssl rand -hex 32` 的输出。这是网页访问 Worker 的 Bearer Token |
   | `GITHUB_TOKEN` | 上一步创建的 fine-grained PAT |

   **Plain text variables**（也可以省略，Worker 有默认值）

   | 名称 | 默认值 | 说明 |
   | --- | --- | --- |
   | `GITHUB_REPO` | `Astesios/clockin-data` | 私有数据仓库 |
   | `GITHUB_PATH` | `clockin.enc.json` | 加密数据文件路径 |
   | `GITHUB_BRANCH` | `main` | 数据仓库分支 |
   | `ALLOWED_ORIGIN` | `https://astesios.github.io` | 允许调用 Worker 的页面来源，可写逗号分隔的多个来源 |

4. 部署完成后记下 Worker 地址，形如 `https://clockin-sync.<your-subdomain>.workers.dev`。应用会自动在末尾请求 `/sync`，所以在应用里填 Worker 根地址即可（带 `/sync` 也会自动规范化）。

### 命令行部署（可选）

仓库已经带有 [`workers/wrangler.toml`](../workers/wrangler.toml)。也可以在 `workers/` 目录用 Wrangler 部署：

```sh
cd workers
npx wrangler login
npx wrangler secret put SYNC_KEY
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

`wrangler.toml` 里的 `GITHUB_REPO`、`GITHUB_PATH`、`GITHUB_BRANCH`、`ALLOWED_ORIGIN` 已是本项目的默认值。若使用 Cloudflare API Token 而不是登录会话，请复制 [`workers/.deploy.env.example`](../workers/.deploy.env.example) 为 `.deploy.env` 并填写，再运行部署命令。`.dev.vars` 和 `.deploy.env` 都已加入 `.gitignore`，不要提交到仓库。

Worker 只接受带 `Authorization: Bearer <SYNC_KEY>` 的请求，并只允许 `ALLOWED_ORIGIN` 中的网页来源。数据文件体积上限约 512 KiB，正常多年考勤记录足够。

## 3. 在应用里启用

打开 <https://astesios.github.io/clockin-app/>，在右下角 **数据与备份 → 云同步 → 配置**：

- **Worker 地址**：填写 Worker 的根地址。
- **同步访问密钥**：填写 Worker 的 `SYNC_KEY`。
- **加密口令**：设置至少 8 位的口令。它只留在当前浏览器，绝不会发送给 Worker。

点击 **启用云同步** 后，应用会立即检查云端：

- 云端没有文件：把本机数据加密后推送。
- 本机为空：拉取并解密云端数据。
- 本机与云端都是同一份数据：标记为已同步。
- 本机与云端在各自上次同步后都有修改：弹出冲突选择，不会静默覆盖。

## 4. 多设备

在新设备上打开同一个应用，输入**相同的 Worker 地址、SYNC_KEY 和加密口令**。如果新设备本机为空，会直接恢复云端数据；如果两边都有改动，会先让你选择保留本机还是云端。

打开应用、页面重新可见、恢复联网和每次本地数据变更后，都会触发检查/同步。同步失败时数据卡会显示「同步失败」，打开同步设置可看到具体原因。

## 冲突与清空

- **使用云端**：用云端密文解出的数据替换本机数据，本机未同步的修改会被丢弃。
- **使用本机**：把本机当前数据加密后覆盖云端。
- **稍后**：保留当前本机与云端，同步状态停在「需要处理冲突」。
- 同步启用时，数据卡的「清空本机与云端数据」会先清空本机，再把空数据推到云端；请先导出 JSON 备份。

## 安全与恢复边界

- Worker Secret 中的 `GITHUB_TOKEN` 只有 `Astesios/clockin-data` 的 Contents 读写权限；Token 不在网页端出现。
- 同步配置（Worker 地址、SYNC_KEY、加密口令）保存在当前浏览器的 `localStorage`。清理站点数据会同时清除配置，但云端密文仍在；重新输入三项配置即可恢复。
- 口令只在本机；**忘记口令无法恢复云端数据**。当前界面不支持更换口令，请在首次启用前确定并妥善保存。
- 端到端加密保护的是传输链路、Worker 和 GitHub 中的远程数据；能读取本机浏览器数据或设备被攻破时，本机明文与配置仍可能被读取。
- `WorkLog.csv` 的导入/导出仍然是显式文件操作；云同步同步的是完整 JSON 备份，不会自动写回本地 `WorkLog.csv`。

## 本地测试

```sh
npm test
```

测试覆盖客户端加解密、配置持久化、Worker URL 校验、Worker 请求错误映射、同步决策（推送 / 采用云端 / 标记已同步 / 冲突），以及 Worker 代理对 GitHub Contents API 的读写、冲突映射、鉴权与 CORS 校验。
