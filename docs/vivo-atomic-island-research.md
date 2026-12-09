# vivo 原子岛研究：为什么胡桃音悦在 X100 Pro 上出不了岛，以及 OriginOS 7 带来的新解法

> 调研日期：2026-12-09　　代码基线：胡桃音悦 1.7.2（提交 `7718f55`）
> 证据来源：vivo 开放平台官方文档（doc 894/895/896/927）、阿里云《vivo 原子岛推送指南》（vivo 官方内容转载）、OriginOS 7 内测阶段公开报道、SimpMusic / IslandKeeper 等社区项目的实测结论。

---

## 一、结论

vivo 的「原子岛」并不是一个靠协议就能点亮的能力，而是**两套彼此独立、准入门槛完全不同的系统**。本项目此前只实现了其中一套（且是准入门槛最高的那套），这直接解释了「X100 Pro 升级到 OriginOS 7 之后依然出不了岛」。

| | **路径 A：原子通知（superx 协议）** | **路径 B：原子随身听（媒体音源）** |
|---|---|---|
| 面向场景 | 外卖/打车/演出等**履约类事件卡片** | **音乐/音频播放** |
| 技术载体 | `Notification.extras` 里的 `notification.superx.*` Bundle | 标准 Android `MediaSession` + 媒体通知 |
| 准入门槛 | **邮件申请 + vivo 分配 scene + 双方评审 + 分机型放量** | OriginOS 7 起：**用户在系统设置里手动加入白名单**即可 |
| 前置条件 | **应用必须已上架 vivo 应用商店** | 无（无需上架、无需邮件） |
| 是否需要邮件 | 需要（`oosyztz@vivo.com`，7–10 工作日） | 不需要 |
| 本项目状态 | **未获受理**（包名不在名单，`scene` 也未注册） | **技术条件已具备**，缺的是用户在系统里开一下开关 |

**为什么升级 OriginOS 7 没用**：路径 A 的白名单是按「包名 + scene」做**准入制**管理的，不是系统版本功能。vivo 侧的推送回执码 `32008 = 当前应用或场景未开通原子通知权限`、本地校验失败码 `2208 NOTINLIST` 都明确指向这一点。系统升到 7，内核一样不认识 `com.hutao.music` 这个包。

**但 OriginOS 7 恰好带来了转机**：内测第二阶段起，vivo 开放了**「原子随身听音源白名单」**——不再局限于少数预装音乐应用，用户可以在系统设置里从「全部应用」中勾选任意第三方音乐/音频 App，勾选后该 App 的 MediaSession 就会在**原子岛、锁屏、控制中心**三处渲染音乐控件。这条路**不需要上架 vivo 商店、不需要邮件申请、不需要 superx 协议**。

---

## 二、路径 A：原子通知（superx）为何注定不通

### 2.1 vivo 官方的准入流程（doc 894）

1. **前置**：应用已在 vivo 应用商店上架
2. 发邮件至 `oosyztz@vivo.com` 申请接入权限（明面 7–10 个工作日），邮件须含：应用名称、包名、开发者联系方式/微信、**接入服务场景**、**接入需求定义文档（官方 xlsx 模板）**、服务示意图
3. 获准入后完成**需求定义**与 **UI 设计**，双方评审定稿
4. vivo 开通权限 → 开发者开发 → 双方联调测试
5. 上线（vivo 侧**机型逐步放量**）
6. 定期体验巡检

文档给出的「接入服务场景」官方示例是「外卖配送、打车进度、演出提醒等」，即**履约类事件**。产品规范（doc 895）还额外要求三个条件同时成立：用户对事件实时变化有明确预期、用户在特定时段内高度关注、事件有明确的开始和结束时间。音乐播放是持续态、没有明确结束时间，与该场景模型并不吻合。

### 2.2 scene 由 vivo 分配，不是自己写字符串

官方文档列出的 scene 取值为 `MOVIE` / `HEALTH_REGISTER` / `TAXI` / `TAKEOUT` / `DELIEVERY` / `NAVIGATION` / `CAR_STATE` / `METTING` / `TRAIN` / `FLIGHT`——**没有音乐**。反编译得到的系统侧场景注册表是 `HEALTH_REGISTER, TRAIN, DELIVERY, FLIGHT, NAVIGATION, MOVIE, TAXI, TAKEOUT, FOCUSMODE`（另有文档未列的 `FOCUSMODE`）。这些值**都需要在 vivo 侧为该包名注册生效**才有效。

vivo 提供了隐藏反射接口用于自查：

```java
// NotificationManager 隐藏方法
boolean open = (boolean) NotificationManager.class
    .getDeclaredMethod("getSceneStatus", String.class, String.class)
    .invoke(notificationManager, "<包名>", "<scene>");
boolean support = (boolean) NotificationManager.class
    .getDeclaredMethod("isSupportCustomFun", String.class, String.class)
    .invoke(notificationManager, "<包名>", "<scene>");
```

### 2.3 系统侧的失败原因码（联调排查用）

反编译 `VivoSuperXNotificationManager` 得到的校验失败码，是判断「为什么没出卡」的第一手依据：

| 码 | 含义 | 对应本项目 |
|---|---|---|
| 2207 | OVERSPEED 超频 | 系统级限流：每 userId+pkg+key 5 分钟 10 条、60 分钟 60 条 |
| **2208** | **NOTINLIST 不在白名单** | ← **本项目的实际状态** |
| 2211 | SCENE_CLOSE 用户关了场景开关 | 需用户手动开 |
| 2212 | NOT_HAVE_SCENE 场景未注册 | ← 自定义 `MUSIC_PLAYBACK` 必然命中 |
| 2213 | NOT_HAVE_TEMPLATE 模板未注册 | 系统模板注册表为 `{1,2,3,4,5,7}` |
| 2218 / 2249–2253 | 缺 island bundle / island 缺字段 | 字段构造问题 |
| 2220–2223 | baseInfos 缺 title/content/subInfo | 字段构造问题 |

### 2.4 对照本项目实现的四处硬伤

`MediaPlaybackService.buildSuperxExtras()` 当前实现：

```java
b.putInt(K_TEMPLATE, 2);                       // 模板 2（进度可视化）
b.putString(K_SCENE, SUPERX_SCENE);            // "MUSIC_PLAYBACK" ← 未注册的 scene
```

| # | 问题 | 位置 | 后果 |
|---|---|---|---|
| 1 | `scene` 用自造字符串 `"MUSIC_PLAYBACK"` | `MediaPlaybackService.java:124` | 系统查不到该 scene → 2212，整份 extras 不会被识别为原子通知 |
| 2 | 包名 `com.hutao.music` 未在 vivo 受理名单 | 准入层 | 2208 NOTINLIST |
| 3 | 模板 2 要求 `infos` 里的 `nodeIcon`（2–5 个）必填 | `buildSuperxExtras()` 未传 `notification.superx.infos` | 2230–2235 模板字段缺失 |
| 4 | 应用未上架 vivo 商店 | 准入前置 | 连申请资格都不具备 |

其中 1、3 是**即使拿到白名单也必须改**的协议层问题；2、4 属于商务准入，无法靠改代码解决。

### 2.5 生命周期限制（即便跑通也要遵守）

| 规则 | 数值 |
|---|---|
| 单个活动刷新频次 | **10 s/次**，超出部分被丢弃 |
| 无更新自动清除 | **2 小时** |
| 最长显示时长 | **8 小时** |
| 结束存档 keepDuration | ≤ 3600 s |
| 用户手动删除后 | 本活动不再显示（下一个关键节点才复现） |

本项目 `SUPERX_MIN_INTERVAL_MS = 10000` 恰好卡在 10 s 上限，节奏是对的。

---

## 三、路径 B：原子随身听（OriginOS 7 新开放）——这才是音乐 App 该走的路

### 3.1 机制

OriginOS 的「原子随身听」是**系统媒体会话的原生渲染**：任何 App 只要注册了活跃的 `MediaSession`，并在系统里被加入「音源应用管理」，其播放信息就会出现在原子岛、锁屏、控制中心。**不经过 superx 协议，不经过 vivo 审批**。

OriginOS 7 内测第二阶段的更新说明里明确写了这一点：「原子随身听音源白名单扩容。之前原子随身听支持的第三方音乐应用数量有限，新版本开放更多第三方播放器接入，在锁屏、控制中心、原子岛场景下，音乐控件的适配场景更加丰富。」

用户侧路径（多个来源一致）：

```
桌面/负一屏 → 原子随身听控件 → 右上角设置 → 个性化设置 → 更多设置
  → 音源应用管理 → 点击「全部应用」→ 选中「胡桃音悦」→ 开启需要显示的位置
```

### 3.2 社区实测对 MediaSession 的硬性要求

来自 SimpMusic 的 OriginOS 适配 issue（#2074，2026 年 5 月）与 IslandKeeper 项目（OriginOS 7 专用）：

- 必须有**处于 `STATE_PLAYING` 的活跃 MediaSession**
- 必须有**真实存在的音频输出**（IslandKeeper 靠一段全 0 的无声 PCM 撑住会话，因为只注册会话而不发声，系统不会把它当成活跃音源）
- Metadata 要带 title / artist / 封面
- 媒体通知要在播放期间持续存在并绑定 session token
- **暂停后 session 不能消失**（SimpMusic 曾因 session 在暂停后被回收，导致原子岛整块消失）
- 会话需要 `setActive(true)`
- 需要声明会话输出为「本地媒体播放」（`setPlaybackToLocal` + `USAGE_MEDIA` / `CONTENT_TYPE_MUSIC`），否则系统不会把它认成播放器

### 3.3 本项目的 MediaSession 现状评估

`MediaPlaybackService.setupMediaSession()` + `syncSessionState()` 逐条对照：

| 要求 | 本项目实现 | 结论 |
|---|---|---|
| `setActive(true)` | `mediaSession.setActive(true)`（第 246 行） | ✅ |
| 声明本地媒体输出 | `setPlaybackToLocal(USAGE_MEDIA / CONTENT_TYPE_MUSIC)`（第 250 行） | ✅ |
| Metadata（标题/歌手/专辑/时长/封面） | `MediaMetadata.Builder` 五项齐全，封面异步下载后注入 | ✅ |
| PlaybackState 正确迁移 | `PLAYING / PAUSED / STOPPED` 三态 + 7 个 action（第 686–696 行） | ✅ |
| 通知绑定 session token | `MediaStyle.setMediaSession(mediaSession.getSessionToken())` | ✅ |
| 真实音频输出 | Chromium 的 OpenSL ES 播放器，媒体流 USAGE_MEDIA | ✅ |
| 播放期间通知常驻 | 前台服务 + `setOngoing(sPlaying)` | ✅ |
| 暂停后 session 不消失 | 会话仅在 `onDestroy` 时 `setActive(false)`（第 852 行） | ✅ |
| 系统侧白名单 | **用户未手动添加** | ❌ **唯一的阻塞项** |

**结论：MediaSession 侧的技术条件已经全部满足，缺的只是用户在系统设置里把「胡桃音悦」加入「音源应用管理」。**

---

## 四、行动方案

### 4.1 用户侧（立刻可做，零代码改动）

在 X100 Pro（OriginOS 7）上按路径把胡桃音悦加入音源白名单，然后播放一首歌：

```
原子随身听控件 → 设置 → 个性化设置 → 更多设置 → 音源应用管理
  → 全部应用 → 找到「胡桃音悦」→ 打开「原子岛 / 锁屏 / 控制中心」开关
```

若列表里找不到胡桃音悦，通常是该机型/系统版本尚未开放该入口，或需要应用先被系统识别为音源应用（先完整播一首歌并保持通知栏出现媒体控制条，再去设置里找）。

### 4.2 代码侧（建议做）

1. **superx 路径明确标注为「未准入·实验性」**，默认关闭（1.1.2 已经是默认关）。当前若用户手动打开开关，只会在通知栏多出一条无用的普通通知——建议在开关旁写明「需 vivo 官方受理，当前不可用」，避免误导。
2. **补一个诊断接口**：用反射调用 `NotificationManager.getSceneStatus(pkg, scene)` 与 `isSupportCustomFun(pkg, scene)`，把「包名是否在名单 / scene 是否注册 / 场景开关是否被用户关闭 / 系统版本是否支持」四个结论直接显示在 App 的设置页里。这样无论用户问「为什么不出岛」，App 自己就能给出答案，不必每次靠反编译推。
3. **若未来真要走路径 A**，需要同时满足：上架 vivo 商店 → 邮件申请 → 让 vivo 为 `com.hutao.music` 注册一个真实 scene → 按该 scene 重写 `buildSuperxExtras()`（模板字段、`notification.superx.infos` 必填项、`displays` 掩码）→ 双方联调。
4. **顺手验证 MediaSession 的两个边界**：长时间后台播放（>10 分钟）后 session 是否仍活跃；暂停后原子岛是否按预期隐藏而非消失。SimpMusic 的 issue 表明这两个点最容易出问题。

### 4.3 不建议做的事

- **不要**用「改包名成 `com.apple.android.music` / `com.spotify.music`」这类 hack。SimpMusic 维护者明确指出这是「hardcoded 白名单」时代的绕过手段，OriginOS 7 已改为用户可勾选的开放白名单，没必要再冒包名冲突、无法上架、无法更新的风险。
- **不要**为迎合 superx 协议而把 scene 硬改成 `MOVIE` 或 `TRAIN` 之类的他人场景——scene 与包名是绑定的注册关系，改了也不会生效，反而会误导排查。

---

## 五、证据与不确定项

**已确认（A 级，官方文档原文）**

- superx 协议的完整字段、scene 枚举、准入流程、频控与生命周期限制
- 原子通知需要邮件申请准入，周期与评审环节
- 白名单/开通制的存在（回执码 32008、校验码 2208）
- 反射接口 `getSceneStatus` / `isSupportCustomFun` 的存在与用法
- 原子岛与胶囊需双发（兼容 Flip 外屏）

**社区/媒体级（B/C 级，需真机验证）**

- OriginOS 7 开放「原子随身听音源白名单」、用户可在「音源应用管理」中勾选任意音源应用
- 系统对 MediaSession 的上述六项硬性要求
- 白名单扩容处于内测阶段推送，最终形态与机型覆盖范围可能变化

**本次未能验证**

- 手边只有一台荣耀 FNE-AN00（MagicOS，Android 12）设备连着 adb，**无法在 vivo X100 Pro 上直接复现或抓取系统日志**；OriginOS 的相关行为只能依据官方文档与社区实测推断。
- OriginOS 7「音源应用管理」的完整官方文档未见公开发布，上述路径来自博主实测记录，可能因机型与版本而异。
- `getSceneStatus` 在 OriginOS 7 上是否仍保持同名同签名，未做实机反射验证（系统隐藏接口随版本变更是常见情况）。

**建议的验证顺序**：先按 4.1 在 X100 Pro 上做一次白名单勾选并播放——如果此时原子岛出现，即可确认问题定位正确，无需任何代码改动；随后再决定是否投入 4.2 的诊断改造与路径 A 的准入流程。

---

## 六、1.7.3 跟进：原子岛出现波形，但没有封面图标与歌名

### 6.1 现象

用户在 X100 Pro（OriginOS 7）完成「原子随身听 → 音源应用管理」白名单勾选后，**原子岛出现了律动波形**，但：

- 没有封面图标（对比喜马拉雅：有图标）
- 没有歌名（对比其它 App：有歌名）

波形属于 **PlaybackState**（播放态 + 律动动画），歌名与图标属于 **MediaMetadata**（元数据）。**「有波形、无歌名无图标」= 播放态送达了、元数据没送达或送达后读不出来。**

### 6.2 原实现的三处硬伤

`MediaPlaybackService.syncSessionState()`（1.7.2 及之前）：

```java
MediaMetadata.Builder md = new MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, sTitle)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, sArtist)
        .putString(MediaMetadata.METADATA_KEY_ALBUM, sAlbum)
        .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
if (coverBitmap != null) {
    md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverBitmap);   // ← 只写了 ALBUM_ART
}
mediaSession.setMetadata(md.build());
```

对照 AOSP `frameworks/base/media/java/android/media/MediaMetadata.java`（master 分支实测）：

| # | 问题 | AOSP 依据 |
|---|---|---|
| 1 | **只写 `METADATA_KEY_ALBUM_ART`** | `getDescription()` 的取图顺序是 `PREFERRED_BITMAP_ORDER = {DISPLAY_ICON, ART, ALBUM_ART}`，只给旧键则新 UI 读不到封面 |
| 2 | **封面直接用 512px 大图** | 网易云封面原图 980×1400，缩到 512 仍是 358×512×4 ≈ **716KB**。`MediaMetadata` 里的 Bitmap 随整个 Bundle 跨进程传输（app → system_server → SystemUI），**Binder 单次事务上限约 1MB**，元数据极易被整包丢掉——丢掉的正是歌名和图标，播放态（很小）不受影响，症状正好是「只剩波形」 |
| 3 | **没有 `DISPLAY_TITLE` 系列** | `getDescription()` 优先用 `DISPLAY_TITLE / DISPLAY_SUBTITLE / DISPLAY_DESCRIPTION` 组标题，没有这组才会回退到 `TITLE / ARTIST / ALBUM`；缺了它文字行可能空白 |

> 补充一个容易踩的坑：**框架 `MediaMetadata` 没有 `setMediaDescription` 方法**（`MediaDescription` 由 `getDescription()` 从 Bundle 自动推导，公开 API 里无法直接塞一个描述对象）。所以「给 MediaDescription 设封面」这条路在原生框架 API 下走不通，必须按上面那三个位图键来写。

### 6.3 1.7.3 的处理

- 标题写全两组：`TITLE/ARTIST/ALBUM` + `DISPLAY_TITLE/DISPLAY_SUBTITLE/DISPLAY_DESCRIPTION`；
- 封面写全三个键：`DISPLAY_ICON`（优先级最高）、`ART`、`ALBUM_ART`；
- 另外补 `DISPLAY_ICON_URI / ART_URI / ALBUM_ART_URI`（**http 自动升级为 https**：系统若自己按 URI 取图，走的是系统进程的明文流量策略，http 会被拦掉），给愿意自己拉高清图的系统留一条通道；
- 会话专用封面单独压到 **192px**（单份约 100KB，三份共约 300KB），通知用的大图同步压到 256px，两条通道加起来稳在 1MB 以内；Android 13+ 再叠加框架自带的 `setBitmapDimensionLimit()` 兜底；
- `setMetadata` 抛异常时**自动退化为「无封面」再设一次**，至少保住歌名；
- 封面下载改为可诊断实现（HTTP 状态码 / 异常 / 解码尺寸全部打 `HutaoMusic` 标签），真机 `adb logcat -s HutaoMusic` 可直接确认封面有没有下到、系统收到了什么。

### 6.4 真机验证（2026-12-09，X100 Pro / OriginOS 7 / Android 17 API 37）

设备通过 USB 连上 adb 后实测：

| 项目 | 结论 |
|---|---|
| 设备 | vivo V2324A（X100 Pro），`ro.build.display.id=CP2A.260605.016`，Android 17 / API 37 |
| 原子岛渲染进程 | **`com.vivo.systemuiplugin:island`**，窗口名 `SmartIsland`（window type=2009） |
| 岛的内容来源 | 确认为 **MediaSession 路径**：logcat 里只有 `NotificationManager: Ignoring discardCancel by SUPERX_TAG`，说明 App 内「原子岛」开关处于关闭态（默认关），superx 通知根本没发；岛上出现的一切都来自系统媒体会话 |
| 会话健康度 | `active=true`、`audioAttrs=USAGE_MEDIA / CONTENT_TYPE_MUSIC`、`state=PLAYING`、真实出声（`dumpsys audio` 中 uid=10553 state=started） |
| 元数据是否送达 | `dumpsys media_session` 打印 `metadata: size=14, description=我记得, 赵雷, 署前街少年` → **标题/歌手/专辑都在系统侧**；控制中心媒体卡片也正常显示歌名、歌手、封面与进度 |
| **1.7.3 效果** | 原子岛紧凑胶囊：**左封面图标 + 右侧律动波形**（3 倍放大截图确认，中间空白处即歌名位）；**展开态：封面 + 歌名 + 歌手**；点开再点能正确拉起 App |

> 复现/验证用的两个命令：
> ```powershell
> adb shell dumpsys media_session | Select-String 'hutao_media_session' -Context 0,12
> adb logcat -d -s HutaoMusic
> ```

**与喜马拉雅会话的逐项差异**（同机对照，`dumpsys media_session`）：

| 字段 | 胡桃音悦（1.7.2） | 喜马拉雅 | 1.7.3 处理 |
|---|---|---|---|
| `flags` | 0 | 3 | ✅ 补 `setFlags(FLAG_HANDLES_MEDIA_BUTTONS \| FLAG_HANDLES_TRANSPORT_CONTROLS)` |
| `launchIntent` | null | 有 | ✅ 补 `setSessionActivity()` |
| `mediaButtonReceiver` | null | 有 | 不补：本应用的 `MediaSession.Callback` 已接管媒体键事件（系统实测 `Media button session is com.hutao.music`） |
| `audioAttrs` | USAGE_MEDIA / **CONTENT_TYPE_MUSIC** | USAGE_MEDIA / CONTENT_TYPE_UNKNOWN | 保持（本就优于对照） |
| `metadata` | 只写 ALBUM_ART | 完整 | ✅ 三通道补齐（DISPLAY_ICON / ART / ALBUM_ART）+ DISPLAY_TITLE 系列 |

### 6.5 仍待确认

- 1.7.3 已在 X100 Pro 上实测通过（图标 + 歌名都出现），但**线上仍是 1.7.2**，待确认后再发版。
- 原子岛紧凑胶囊里不显示歌名、只在展开态显示，是 vivo 的胶囊布局（中间留白即歌名位）；若要紧凑态也带文字，需要 vivo 的 superx 协议（路径 A）才能控制，目前拿不到准入。



