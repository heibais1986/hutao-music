# 项目约定

## 代码注释
- 每次修改代码都必须添加中文注释，说明改动的原因和逻辑。
- 新增函数：在函数上方用 `//` 注释说明用途、参数含义。
- 重要/易错逻辑：在代码行旁加注释说明为什么这样做。
- 注释保持简洁，不写无关内容。

## 响应式（必须遵守）
- 项目需同时适配桌面、平板、手机，三端都要能正常显示。
- 手机端断点统一用 `@media (max-width: 767px)`（避开 iPad 的 768px）；≤640px / ≤480px 用于更窄的细分场景。
- 每次新增页面或组件，必须加上手机端适配样式，且改动只在媒体查询内生效，不得影响桌面/平板默认样式。
- 常见做法：手机上隐藏次要列/按钮、网格改用 auto-fill/minmax、固定宽度面板用 `width: min(固定值, calc(100vw - 边距))` 兜底。

## 部署（Cloudflare Workers）
- 生产环境跑的是 **Worker 版**（`worker/`），不是 Node 版；改后端接口时记得 Node 版与 Worker 版都要改。
- 本机 Node 内置 fetch 直连 `api.cloudflare.com` 会 **TCP 连接超时**（`UND_ERR_CONNECT_TIMEOUT`，curl 直连却正常），
  所以 `npx wrangler deploy` 必须带代理环境变量才能成功：
  `HTTP_PROXY` / `HTTPS_PROXY` = `http://127.0.0.1:7890`，并打开 `NODE_USE_ENV_PROXY=1`
  （Node 22.12+ 的官方开关，用 `EnvHttpProxyAgent` 接管全局 dispatcher；wrangler 内部用的就是它）。
  可直接用 `.workbuddy/tools/deploy-worker.ps1`（自带重试 + Node 22 路径）。
- 部署后 `wrangler` 会打印 `https://hutao-music.hebeiliulibo.workers.dev`；**国内直连该域名会超时**，
  验证线上接口要带 `--proxy http://127.0.0.1:7890`。
- `git push` 同样必须走代理（直连 github.com:443 会被拒），且该代理 TLS 频繁失败，需循环重试。

## 单曲电台（radio）
- 后端有**两份**实现，生产跑的是 Worker 版：`server/routes/similar.js`（Node 版）与 `worker/src/index.js`（Worker 版），
  业务逻辑都复用 `server/services/netease.js`；改电台接口时**两边都要改**，否则网页版（Node）与线上（Worker）行为会不一致。
- 网易云相似推荐 `simiSong` 的**实测限制**：一次最多返回 5 首（`limit` 给再大也只有 5 首），且 **`offset` 参数完全无效**
  （offset 取 0/5/10/20/25 返回的都是同一批）。**不要再尝试用分页/翻页拿更多**，续播靠「种子漂移」：
  把这一批新歌里挑一首当下一轮的种子继续往下挖（`src/stores/player.js` 的 `maybeExtendRadio` / `pickNextSeed`）。
- 电台**接管播放队列**：点电台后播放列表被替换为「种子 + 相似歌曲」，种子歌立即起播；
  队列剩余电台歌曲 ≤ `RADIO_KEEP`（3）时后台预拉下一批，所以用户基本听不到断档。
- `radio.origin` 是用户点电台时的原始种子（用于界面显示「基于《XXX》」），`radio.seed` 是漂移后的当前种子，**两者别混用**。
- 电台按钮统一用 `src/components/RadioButton.vue`，歌曲卡 / 排行榜行 / 播放条三处复用同一套状态，不要各写一份。
  首页热门榜单速览卡不加按钮（3 列网格太挤），播放条仍可发起电台。
- 种子来自抖音 / QQ 等其它平台时没有网易云歌曲 id，服务端用「歌名 + 歌手」搜网易云同名版本（`resolveSeedSong`）；
  搜不到且该歌在网易云也拿不到相似推荐时，回退到「同歌手的其他歌曲」兜底（≤10 首），避免电台整条断掉。
- 弱网兜底：服务端歌手兜底超时压到 4s，前端 `fetchSimilarSongs` 用 AbortController 15s 超时，
  免得按钮长时间空转（网易云偶发 8s+ 甚至十几秒才响应）。

## 多端（Android / iOS）
- 平台判定别混用两个概念：
  - `src/utils/nativeMedia.js` 的 `isNativeApp()` = 有 Android 通知栏插件，**只有 Android 为真**，用于 Android 那套通知栏/前台服务/音频焦点逻辑。
  - `isNativePlatform()` = 运行在 Capacitor 原生容器内（Android 与 iOS 都为真），直连平台接口、lx 音源、猜你想听等走 `CapacitorHttp`（原生 HTTP，不受 CORS 限制）的能力一律用它。
- 媒体元素在原生容器内一律不设 `crossOrigin`（否则咪咕等不带 CORS 头的 CDN 会整源播不了）。
- 新增原生能力：Android 放 `android/app/src/main/java/com/hutao/music/`，iOS 放 `ios/App/App/`；
  iOS 的锁屏/控制中心播控优先复用网页的 `navigator.mediaSession`，别再写一套原生播控（会和它抢控制权导致按一次切两下）。
- iOS 只能在 macOS + Xcode 上编译；`.github/workflows/build-ios.yml` 用 macOS runner 出包，
  `runs-on` 的镜像标签必须选当前可用的（macos-14 已被下线，运行会被直接取消；macos-26 与 macos-latest 同为 macOS 26.7.3 / Xcode 26.6）。
  macOS runner 池子小，**一条流水线别同时排两个 macOS 作业**：曾整 15 分钟拿不到 runner 被平台取消，
  所以手动触发默认只跑 smoke-test，编译作业用 `run_build` 输入按需开启。
- iOS 原生容器里的网页是**铺满全屏**的（Capacitor 默认 `contentInsetAdjustmentBehavior = never`）：
  顶部/底部固定元素必须用 `env(safe-area-inset-*)` 让出安全区，否则 iOS 状态栏会压住顶栏标题、Home 指示条会压住 TabBar。
  `index.html` 的 viewport 必须带 `viewport-fit=cover`，否则 `env()` 恒为 0（已有代码里的安全区写法会静默失效）。
  平台无刘海/无状态栏重叠时 `env()` 为 0，取值与未适配时一致。

## 安全（必须遵守）
- lx 音源脚本在 Worker / Node / App WebView 里以 `new Function` 执行，能触及 `globalThis`、`fetch` 与含登录 token 的 `localStorage`。版本固定在 `shared/lx-source-pin.js`（commit + SHA-256），**禁止改回自动跟随上游 main 或使用 gh-proxy 等镜像**；升级走该文件注释里的人工审查流程，部署后用带 `LX_UPDATE_TOKEN` 的 `POST /api/lx-source/update` 刷新 D1。
- `/api/proxy/image|audio` 只允许 `shared/proxy-core.js` 白名单内的平台 CDN 域名（Node 与 Worker 共用同一份校验）；新增平台时把其 CDN 后缀加进白名单，不要放开为任意 URL。临时放行用环境变量 `PROXY_EXTRA_HOSTS`。
- 云端音频副本读取必须带短时签名（`shared/audio-signing.js`，密钥环境变量 `AUDIO_SIGNING_SECRET`，未配置时 fail closed）；收藏记录只存 key 不存签名地址。每用户配额默认 2 GiB（`AUDIO_QUOTA_BYTES` 可调），取消收藏在收藏同步时删除副本。**禁止恢复「凭 key 直接下载」或 `public, immutable` 缓存。**
- 登录/注册限流在 `shared/rate-limit.js`（登录按 IP+用户名计失败，注册按 IP）；Worker 多 isolate 下计数不精确，生产需再叠加 Cloudflare Rate Limiting 规则。Node 反代部署需设 `TRUST_PROXY=1` 才会采信转发头取真实 IP。
- 访问日志必须脱敏（`shared/access-log-core.js`）：IP 打码到网段、路径动态段归一化、保留 90 天；**禁止把访客 IP 发给第三方归属地接口**（Worker 用 `request.cf` 粗粒度地区，Node 不解析归属地）。

## 测试与 CI（必须遵守）
- 改 `shared/` 核心、安全相关逻辑（代理/签名/限流/日志脱敏/lx 固定版）或账号/音频路由时，同步补/改 `tests/` 下的用例；安全约定有对应回归断言在 `tests/security.test.js`，不要为了过测试而放宽断言。
- 提交前本地跑 `npm run lint && npm test && npm run build`；CI（`.github/workflows/ci.yml`）在 push/PR 时自动跑 lint、测试、前端构建与 Worker dry-run 打包，红了先修再合并。
- lint 只把运行时错误类规则设为 error，未使用变量等存量风格问题为 warn；新代码不要新增 warn。
