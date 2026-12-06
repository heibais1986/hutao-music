# 胡桃音悦 (Hutao Music)

一个多平台聚合的 Web 音乐播放器，支持一站搜索、播放来自网易云音乐、QQ音乐、B站、抖音、咪咕音乐的歌曲，并提供歌词、音质切换、收藏、下载等完整功能。

> 用于学习与个人使用，所有音源均来自各平台公开接口，请尊重各平台版权与条款，勿用于商业用途。

## 功能特性

- **多平台聚合**
  - 一键搜索网易云音乐 / QQ音乐 / B站 / 抖音 / 咪咕音乐的歌曲与歌手
  - 五大平台每日排行榜榜单（每日更新）
- **播放器**
  - 播放列表、播放全部、顺序 / 单曲循环 / 随机三种模式
  - 音质切换：标准 / 高音质 / 无损（按歌曲实际可用档位展示）
  - 进度条拖动、音量控制、静音
- **歌词**
  - LRC 歌词面板跟随播放高亮
  - 桌面歌词（可拖动，支持小 / 中 / 大字号档位）
  - B站视频自动取 CC 字幕 / AI 字幕转歌词，无字幕时回退弹幕
- **收藏**：本地收藏（localStorage）+ 收藏爱心动画（收藏 3 倍放大、取消裂开心碎）
- **下载**：一键下载当前播放歌曲
- **歌手详情**：查看歌手歌曲列表，支持翻页
- **听歌识曲**：搜索页点麦克风，听 15–45 秒外部歌声即可认出歌曲（原理是「Whisper 转歌词 → 歌词搜索」，只对有人声演唱的片段有效，详见下文）

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | Vue 3 + TypeScript + Vite + Pinia + Vue Router |
| 后端 | Node.js + Express + axios |
| 部署 | Docker（单容器托管前后端）或 Cloudflare Workers（worker/ 目录） |

## 目录结构

```
├── src/                  # 前端源码
│   ├── components/       # 播放条 / 歌曲卡片 / 播放列表等组件
│   ├── views/            # 首页、排行榜、搜索、歌手详情、歌词页
│   ├── stores/           # Pinia 播放器状态
│   ├── services/         # 前端 API 调用
│   ├── utils/            # localStorage 收藏 / 存储
│   └── data/             # 平台列表与品牌色
├── server/               # Node 后端
│   ├── index.js          # Express 入口（API + 静态托管 dist）
│   ├── routes/           # charts / search / song 路由
│   └── services/         # 各平台解析实现（netease / qqmusic / bilibili / douyin / migu）
├── Dockerfile            # 容器构建（安装依赖 + 构建前端）
├── docker-compose.yml    # 一键部署
├── worker/               # Cloudflare Workers 版后端 + SPA 托管（与 Node 版功能对等）
└── vite.config.ts        # Vite 配置（含 /api 开发代理）
```

## 本地开发

要求 Node.js ≥ 20.19（vite 8 / TypeScript 6）。

```bash
# 1. 安装前端依赖
npm install

# 2. 安装后端依赖
npm install --prefix server

# 3. 同时启动前端(5173) + 后端(3001)
npm run dev:all
# 单独启动：
#   npm run dev        # 前端，访问 http://localhost:5173，/api 自动代理到 3001
#   npm run server     # 后端，访问 http://localhost:3001
```

## 构建 & 运行

```bash
npm run build        # 构建前端到 dist/
npm run server       # 启动服务（自动托管 dist），默认端口 3001
```

## Android APK 打包（Capacitor）

用 Capacitor 将前端打包成 Android APK。要求本机已装 Node.js ≥ 20.19 与 JDK ≥ 21，并配置 `ANDROID_HOME` 指向 Android SDK。

```bash
# 1. 安装 Capacitor 依赖
npm install
npm install -D @capacitor/cli @capacitor/android

# 2. 生成 Android 工程（首次运行，之后可跳过）
npx cap add android

# 3. 构建前端并同步到 Android 工程（打包前必须执行，命令中替换为你的服务器地址）
$env:VITE_API_BASE='http://你的服务器地址:3001'
npm run build
npx cap sync android

# 4. 编译 APK（需临时切到 JDK 21）
$env:JAVA_HOME='<JDK 21 所在目录>'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
.\android\gradlew.bat -p android :app:assembleDebug --no-daemon
```

产物位于 `android\app\build\outputs\apk\debug\胡桃音悦.apk`，拷到手机安装即可。

要点：

- `VITE_API_BASE` 只在本终端会话注入，**不写死进代码**，指向服务器根地址（不含 `/api`）；若服务器走 HTTPS 改为 `https://域名` 即可
- `android\` 工程与 `capacitor.config.ts` 已提交到仓库；首次在新机器打包前需重跑 `npx cap add android`
- `capacitor.config.ts` 中 `androidScheme: 'http'` 用于让 WebView 能直接请求明文接口（避免 mixed content 拦截）；配套 `android\app\src\main\AndroidManifest.xml` 已开启 `usesCleartextTraffic`
- 应用图标：PWA 与 APK 均使用 `public/icons/hutao.png`（APK 侧已按各密度缩放进 `android\app\src\main\res\mipmap-*`）
- APK 内不会注册 Service Worker（本地 assets 无需缓存），避免旧 SW 缓存导致覆盖安装白屏；网页版仍正常使用 PWA
- 听歌识曲需要录音权限，`AndroidManifest.xml` 已声明 `RECORD_AUDIO`，首次识曲时自动弹出系统授权；旧版 APK 没有这个权限，需安装带本功能的新包才能在 App 内识曲
- 修改前端代码后重新打包：重跑第 3、4 步即可

### 发布新版本

1. **递增版本号（三处同步）**：
   - `android\app\build.gradle` 的 `versionName`
   - `src\version.js` 的 `APP_VERSION`
   - 服务器 `server\downloads\version.json` 的 `version`
2. 重新打包后，把 `android\app\build\outputs\apk\debug\胡桃音悦.apk` 复制到服务器 `server\downloads\`（该目录已挂载进容器，替换即生效，无需重建镜像），并更新 `version.json` 中的版本号与更新说明 `notes`。
3. 用户手机上的 APK 启动时会请求 `/api/version`，检测到更高版本后弹窗提示「下载更新」，跳转系统浏览器下载安装包，下载完成后到通知栏点击安装。

> 安装包下载地址形如 `http://<服务器>:3001/downloads/胡桃音悦.apk`（仓库 `.gitignore` 已忽略 APK 文件，`version.json` 正常提交）。

## Docker 部署

单容器同时托管前端构建产物与后端 API，一键部署：

```bash
docker compose up -d --build
curl http://localhost:3001/api/health   # 期望 {"status":"ok"}
```

- 端口：默认 `3001`，可通过环境变量 `PORT` 修改
- 前端以 `npm run build` 的产物（`dist/`）由 Express 静态托管 + SPA 回退

### 反向代理（Nginx 示例）

多个项目共用一台服务器时，用 Nginx 按域名分发到不同容器端口：

```nginx
server {
    listen 80;
    server_name your-domain.com;
    location / {
        proxy_pass http://hutao-music:3001;   # 同网络容器用容器名访问
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
    location /api/proxy/audio {               # 音频流不缓冲，边下边播
        proxy_pass http://hutao-music:3001;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

> 容器间需处于同一自定义 Docker 网络（如 `webnet`，通过 `docker network connect` 加入），否则容器名无法解析。

## Cloudflare Workers 部署

`worker/` 目录提供与 Node 版功能对等的 Workers 实现：单个 Worker 同时托管前端 SPA、`/api` 接口、R2 安装包下载与 D1 访问日志，一条命令部署。业务解析代码直接复用 `server/services/`（axios/https 经构建期 alias 指向 fetch 垫片），Node 版与 Workers 版互不影响。

首次部署（需先 `npx wrangler login` 登录 Cloudflare 账号）：

```bash
# 1. 创建 R2 桶（存 APK 安装包）与 D1 数据库（存访问日志）
npx wrangler r2 bucket create hutao-music-downloads --location=apac
npx wrangler d1 create hutao-music
# 2. 把上一步输出的 database_id 填入 worker/wrangler.jsonc 的 d1_databases 段
# 3. 初始化远端 D1 表结构
npx wrangler d1 execute hutao-music --remote --file=schema.sql
# 4. 构建前端并部署 Worker
npm run worker:deploy
```

日常发布新版本只需重跑第 4 步。APK 发布流程（对应 Node 版的 server/downloads 目录）：

```bash
# 注意：必须加 --remote，否则只写到本地模拟存储，线上不生效
cd worker
npx wrangler r2 object put hutao-music-downloads/version.json --file=../server/downloads/version.json --content-type=application/json --remote
npx wrangler r2 object put "hutao-music-downloads/胡桃音悦-1.0.6.apk" --file=../server/downloads/胡桃音悦-1.0.6.apk --content-type=application/vnd.android.package-archive --remote
```

本地调试：

```bash
npm run worker:dev   # 构建前端 + 启动本地 Worker（http://127.0.0.1:8787，D1/R2 自动本地模拟）
```

注意：Workers 出口 IP 在海外，各音乐平台/第三方解析接口的风控策略可能导致部分音源在 Node 版可用而 Workers 版不可用，上线前建议先在 `worker:dev` 里过一遍各平台的搜索与播放。

## 听歌识曲

入口在搜索页搜索框右端的麦克风按钮。点开后连续听最多 3 段（每段 15 秒）外部歌声，列出候选歌曲，点击即可播放。

实现原理：Cloudflare Workers AI 没有音频指纹 / 识曲模型，这里走的是免费的替代路线——麦克风录音 → Whisper 把歌声转成歌词 → 网易云歌词搜索 → 多段投票。**只对有人声演唱的片段有效**，纯音乐、前奏、环境嘈杂时认不出来；一次识别需要 15–45 秒，不是 Shazam 那种秒出结果。

| 部署形态 | 转写方式 | 需要的配置 |
|---|---|---|
| Cloudflare Workers | Workers AI 绑定（`wrangler.jsonc` 的 `ai` 段，代码里用 `env.AI`） | 部署即生效；若报 Workers AI 未启用，先到控制台 Workers AI 页面激活一次 |
| Node / Express | Workers AI 的 REST 接口 | 环境变量 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`（令牌需有 Workers AI 运行权限），可用 `node --env-file=.env server/index.js` 启动 |

用量与限制：

- 一次 15 秒录音约消耗 11.7 neurons（Workers AI 免费额度 10,000/天）
- 接口不要求登录，因此有每日总量上限（默认 500 次，可用环境变量 `RECOGNIZE_DAILY_LIMIT` 调整）和单 IP 频率限制（10 次/分钟），避免额度被刷光
- Worker 版的每日计数存在 D1 表 `recognize_usage`，表不存在时首次调用会自动建表；Node 版存在 `server/data/recognize-usage.json`
- Node 版未配置凭据时接口返回 503，面板提示「识曲服务未配置」，其它功能不受影响

核心规则（幻觉过滤、候选计分、何时下结论）都在 `shared/recognize-core.js`，Worker、Node、前端共用同一份实现。

## API 概览

| 路径 | 说明 |
|---|---|
| `GET /api/search?keyword=&type=&platform=` | 搜索（type 分歌曲 / 歌手，platform 可选指定平台） |
| `GET /api/charts?platform=` | 各平台排行榜 |
| `GET /api/song/...` | 播放地址 / 歌词 / 音质探测 |
| `POST /api/recognize` | 听歌识曲（请求体为 16k 单声道 WAV，返回听到的歌词与候选歌曲） |
| `GET /api/proxy/image?url=` | 图片防盗链代理 |
| `GET /api/proxy/audio?url=` | 音频防盗链代理（流式转发，支持 Range） |
| `GET /api/health` | 健康检查 |

## 免责声明

- 本项目仅用于技术学习与个人使用，音源版权归各平台所有，请勿用于商业用途
- 现状依赖各平台公开接口，接口变动可能导致部分功能失效