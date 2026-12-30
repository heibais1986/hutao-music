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
- **单曲电台**：以任意一首歌为种子，拉取相似歌曲接管播放队列，播完自动续拉下一批连续播放（详见下文）
- **歌词**
  - LRC 歌词面板跟随播放高亮
  - 桌面歌词（可拖动，支持小 / 中 / 大字号档位）
  - B站视频自动取 CC 字幕 / AI 字幕转歌词，无字幕时回退弹幕
- **收藏**：本地收藏（localStorage）+ 收藏爱心动画（收藏 3 倍放大、取消裂开心碎）
- **本地音乐库**（Android）：扫描手机系统媒体库，手机里已有的歌直接在 App 内播放，离线不耗流量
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
npm test        # 单元 + 安全回归 + 服务端冒烟测试（node --test，零额外依赖）
npm run lint    # ESLint：拦未定义变量等运行时错误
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
- 扫描手机本地音乐需要读音频权限：Android 13+ 用 `READ_MEDIA_AUDIO`，13 以下用 `READ_EXTERNAL_STORAGE`；「我的 → 本地音乐 → 扫描手机音乐」首次点击时申请，拒绝后只能去系统设置里手动开启
- 修改前端代码后重新打包：重跑第 3、4 步即可

### 发布新版本

1. **递增版本号（四处同步）**：
   - `android\app\build.gradle` 的 `versionName`（`versionCode` 也随之 +1）
   - `src\version.js` 的 `APP_VERSION`
   - 服务器 `server\downloads\version.json` 的 `version`
   - iOS：`ios\App\App.xcodeproj\project.pbxproj` 里的 `MARKETING_VERSION`（版本号）与 `CURRENT_PROJECT_VERSION`（构建号）
2. 重新打包后，把 `android\app\build\outputs\apk\debug\胡桃音悦.apk` 复制到服务器 `server\downloads\`（该目录已挂载进容器，替换即生效，无需重建镜像），并更新 `version.json` 中的版本号与更新说明 `notes`。
3. 用户手机上的 APK 启动时会请求 `/api/version`，检测到更高版本后弹窗提示「下载更新」，跳转系统浏览器下载安装包，下载完成后到通知栏点击安装。

> 安装包下载地址形如 `http://<服务器>:3001/downloads/胡桃音悦.apk`（仓库 `.gitignore` 已忽略 APK 文件，`version.json` 正常提交）。

## iOS App 打包（Capacitor）

iOS 版与 Android 版共用同一套前端代码与 `capacitor.config.ts`。**必须在 macOS + Xcode 上打包**：Windows 编译不了 iOS 工程，也没有苹果的签名证书与描述文件。

```bash
# 1. 安装依赖（Capacitor 8 要求 Node.js ≥ 22）
npm install

# 2. 生成 iOS 工程（仓库已提交 ios\ 目录，换机器时再跑一次）
npx cap add ios

# 3. 构建前端并同步到 iOS 工程（VITE_API_BASE 指向服务器根地址，不含 /api）
export VITE_API_BASE='https://music.docman.qzz.io'
npm run build
npx cap sync ios

# 4. 用 Xcode 打开工程（Capacitor 8 的 iOS 模板走 SPM，没有 .xcworkspace，直接开工程）
open ios/App/App.xcodeproj
```

在 Xcode 里完成签名与出包：选中 `App` target → **Signing & Capabilities** → 勾选 Automatically manage signing 并选择自己的 Apple Developer 团队（Bundle ID `com.hutao.music` 需先在开发者后台注册）→ Product → Destination 选真机 → Run 装到手机；或 Product → Archive → Distribute App 导出 ipa。

### 装到自己 iPhone 上测试

iOS 装到真机必须有 Apple 签发的 **provisioning profile**（里面含你的设备 UDID），所以「命令行自签名」（自己造证书 + ad-hoc 签名）出来的包**装不进手机**——CI 能编出 `.app`，但装不上。可行的三条路：

| 方式 | 需要什么 | 有效期 | 备注 |
|---|---|---|---|
| **Xcode + 免费 Apple ID** | 一台 Mac + Xcode | **7 天** | 最快：Xcode 里 Signing 选 Personal Team，直接 Run 到数据线连的 iPhone；过期后重跑一次即可，无需付费开发者账号、无需注册 Bundle ID |
| **Xcode + 付费开发者账号** | Mac + $99/年的账号 | 1 年（可续） | 能出 ipa、能用 TestFlight，也能给自己和同事装多台设备 |
| **CI 出包** | 付费账号 + 仓库 Secrets | 同上 | 把证书/描述文件放进 Secrets，`.github/workflows/build-ios.yml` 直接出可装机 ipa；描述文件要含你的设备 UDID（Xcode 里勾选设备会自动注册） |

没有 Mac 时只能先看模拟器：流水线里的 `smoke-test` 任务会在 macOS runner 的 iOS 模拟器里真跑一次 App 并截图（手动触发流水线时跑）。另外 iPhone 上可以先用 Safari 打开线上站点「分享 → 添加到主屏幕」当 PWA 用，UI 和播放逻辑都能验，只是后台播放与锁屏控制要装 App 才行。

手动触发（Actions → **Build iOS App** → Run workflow）时：

- 默认**只跑 `smoke-test`**：编译模拟器版 → 启动 iPhone 模拟器 → 安装启动 App → 等接口返回 → 截图。
  产物 `hutao-music-ios-screenshot`（截图）与 `hutao-music-ios-simlog`（模拟器日志）可在该次运行的 Artifacts 里下载。
  macOS runner 池子小，同时排两个 macOS 作业容易长时间拿不到 runner 被平台取消，所以默认不跑编译作业。
- 需要同时验证 Release 归档（出未签名 `.app`）时，把运行输入 `run_build` 勾上即可。

要点：

- `ios\` 工程已提交到仓库；`ios\App\App\public`（前端资源）、`capacitor.config.json`、`config.xml` 由 `npx cap sync ios` 生成，已被 `ios\.gitignore` 忽略
- **后台播放**：`Info.plist` 里 `UIBackgroundModes = audio` + `AppDelegate` 里把 `AVAudioSession` 设为 `.playback`，两者缺一不可，否则切后台音乐会立刻停
- **锁屏/控制中心的「正在播放」面板**：由网页的 `navigator.mediaSession` 提供（歌名、歌手、封面 artwork、播放/暂停/上一首/下一首），iOS 的 WebKit 会自动接管，无需再写一套原生播控；Android 那套通知栏插件是 Android 专属，iOS 不需要
- **麦克风权限**：听歌识曲要用麦克风，`Info.plist` 已写 `NSMicrophoneUsageDescription`，首次识曲时系统弹窗授权
- **安全区**：iOS 里网页是铺满全屏的，状态栏会盖住顶栏、Home 指示条会盖住 TabBar。已在 `index.html` 的 viewport 加 `viewport-fit=cover`，并在手机端用 `env(safe-area-inset-*)` 让出安全区（`--nav-height`、`--tabbar-height`）
- **明文 HTTP**：`Info.plist` 开了 `NSAllowsArbitraryLoads`（对应 Android 的 `usesCleartextTraffic`），因为部分音源/封面图床给的是 http 直链；上架前若想收紧，可改成 `NSExceptionDomains` 只放行这些域名
- **下载的歌曲**：写在 App 自己的「文稿」目录（已开 `UIFileSharingEnabled`），可在「文件」App → 我的 iPhone → 胡桃音悦 中看到
- **iOS 没有的功能**：vivo 原子岛、通知栏 MediaStyle 卡片是 Android 厂商能力，iOS 用锁屏/控制中心代替；其余功能（播放、搜索、收藏、歌词、听歌识曲、后台播放）与 Android 一致
- 前端直连平台接口 / lx 音源在 iOS 同样可用（走 `CapacitorHttp` 原生 HTTP，不受 CORS 限制）；判定用的是「是否在原生容器内」，不是「有没有 Android 插件」

### iOS 出包（命令行，可选）

需要先准备苹果签名材料：`.p12` 证书 + `.mobileprovision` 描述文件（或用 Xcode 自动签名）。

```bash
# 归档
xcodebuild -project ios/App/App.xcodeproj -scheme App \
  -configuration Release -archivePath build/App.xcarchive \
  -destination 'generic/platform=iOS' archive

# 导出 ipa（需要 ExportOptions.plist 指定 teamID 与签名方式）
xcodebuild -exportArchive -archivePath build/App.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath build/ipa
```

> 仓库里还有一条 iOS 流水线 `.github/workflows/build-ios.yml`：推送 `v*` 标签时用 GitHub 的 macOS runner 出包。
> 在仓库 Secrets 里配好 `IOS_CERTIFICATE_BASE64`、`IOS_CERTIFICATE_PASSWORD`、`IOS_PROVISIONING_PROFILE`、`IOS_TEAM_ID` 就能直接拿到可安装的 ipa；
> 没配齐时流水线仍会跑，产出未签名归档（只能验证编译是否通过，装不进手机）。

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

## 单曲电台

以任意一首歌为种子，拉取一批相似歌曲**接管播放队列**，播完自动续拉下一批，像一个停不下来的电台。

**入口**（三处，任选其一发起）：

- 歌曲卡上的**广播图标**按钮
- 排行榜每一行右侧的广播图标
- 底部播放条控制区的广播图标（以当前正在播放的歌为种子）

点击后：种子歌立即起播，播放列表被替换为「种子 + 相似歌曲」；播放列表面板顶部会显示「单曲电台 · 基于《XXX》」，并提供「退出」按钮。

**续播机制（种子漂移）**

网易云的相似推荐接口（`simiSong`）实测**一次最多返回 5 首**，`limit` 给再大也只有 5 首，且 **`offset` 参数无效**（offset 取 0/5/10/20/25 返回的都是同一批），所以无法靠翻页拿更多。于是采用「种子漂移」：把这一批新歌里的任意一首当成下一轮的种子，再往下挖一批，队列因此能持续增长。

前端在**队列剩余电台歌曲 ≤ 3 首**时后台预拉下一批，所以实际听感上基本不会断。

**兜底策略**

部分老歌 / VIP 歌曲拿不到相似推荐（接口返回空数组），此时改用「**同歌手的其他歌曲**」顶上（最多 10 首），保证电台不会因为一颗种子就整条断掉。接口返回的 `source` 字段标明来源：`simi`（相似推荐）/ `artist`（歌手兜底）/ `none`（都没有）。

**接口说明**

```
GET /api/similar?platform=网易云音乐&songId=1824045033&title=起风了&artist=买辣椒也用券
```

返回：

```json
{
  "code": 200,
  "data": {
    "songs": [ { "platformId": "...", "title": "...", "artist": "...", "reason": "与《起风了》相似" } ],
    "seed": { "id": "1824045033", "title": "起风了", "artist": "买辣椒也用券" },
    "source": "simi"
  }
}
```

几点说明：

- 接口放在**服务端**（`server/routes/similar.js` 与 `worker/src/index.js` 两份实现共用 `server/services/netease.js`），因为网易云接口不带 CORS 头，网页版浏览器直连会被拦；App 内虽可直连，但统一走服务端保证两端数据一致。
- 电台歌曲**均来自网易云**（`simiSong` 目前只有网易云的免登录实现）。抖音 / QQ 等其它平台的种子，服务端会用「歌名 + 歌手」在网易云搜出同名那版作为种子（`resolveSeedSong`），搜不到才回退到歌手兜底。
- 接口在 Node 版与 Worker 版都提供，网页版与 App 共用同一份逻辑。

## API 概览

| 路径 | 说明 |
|---|---|
| `GET /api/search?keyword=&type=&platform=` | 搜索（type 分歌曲 / 歌手，platform 可选指定平台） |
| `GET /api/charts?platform=` | 各平台排行榜 |
| `GET /api/song/...` | 播放地址 / 歌词 / 音质探测 |
| `GET /api/similar?platform=&songId=&title=&artist=` | 单曲电台：按种子歌返回一批相似歌曲（详见下文） |
| `POST /api/recognize` | 听歌识曲（请求体为 16k 单声道 WAV，返回听到的歌词与候选歌曲） |
| `GET /api/proxy/image?url=` | 图片防盗链代理（仅已知平台 CDN 域名白名单，见 `shared/proxy-core.js`） |
| `GET /api/proxy/audio?url=` | 音频防盗链代理（流式转发，支持 Range；域名白名单同上） |
| `GET /api/health` | 健康检查 |

## 隐私说明

- 账号数据（用户名、密码哈希、收藏记录）与收藏歌曲的云端音频副本仅保存在部署者自己的服务器 / Cloudflare 账户中；音频副本读取需登录态签发的短时链接（2 小时有效），取消收藏后副本同步删除
- 访问统计只记录打码后的 IP 网段（IPv4 保留前三段）、粗粒度地区、设备/浏览器类型与接口访问计数，保留 90 天后自动清理；访客 IP 不会发送给任何第三方归属地接口
- 搜索、播放等请求会按功能需要转发到各音乐平台与第三方解析接口，其数据处理以对方政策为准

## 免责声明

- 本项目仅用于技术学习与个人使用，音源版权归各平台所有，请勿用于商业用途
- 现状依赖各平台公开接口，接口变动可能导致部分功能失效