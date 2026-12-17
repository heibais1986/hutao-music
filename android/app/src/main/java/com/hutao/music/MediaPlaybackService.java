package com.hutao.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
// 原子岛/原子通知（vivo superx）只用 Bundle + Icon + PendingIntent，
// AudioAttributes 用于把媒体会话声明为本地媒体播放，便于 OriginOS 识别为播放器
import android.media.AudioAttributes;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 前台服务：音乐播放期间保持后台运行，并渲染 MediaStyle 播放控制通知。
 *
 * 为什么需要它：
 * 1) 纯 WebView 播放器在 App 切后台/锁屏时，渲染线程与进程可能被冻结或回收，
 *    该服务常驻前台（mediaPlayback 类型）+ 唤醒锁保证连续播放（原有能力，保留）。
 * 2) Capacitor 的 WebView 没有把 navigator.mediaSession 桥接到 Android 平台 MediaSession，
 *    所以网页里设置的锁屏信息不会变成系统通知。改为由 JS 通过 MusicControlPlugin 把
 *    「歌名/歌手/专辑/封面/播放状态」推进来，在这里用平台 MediaSession + MediaStyle
 *    通知呈现：显示正在播放哪首歌、封面，并提供 上一首 / 播放暂停 / 下一首 按钮。
 * 3) 按钮与线控事件不直接控制音频（音频只在 WebView 里），而是经
 *    MusicControlPlugin.dispatchToWeb 回传给网页，由前端 store 执行真正的播控，
 *    保证界面状态与声音始终一致。
 *
 * 实现选择：只用 android.* 框架 API（MediaSession / Notification.MediaStyle / Icon），
 * 不引入 androidx.media —— minSdk 24 已全部可用，避免新增依赖带来的构建风险。
 */
public class MediaPlaybackService extends Service {
    public static final String CHANNEL_ID = "music_playback";
    private static final int NOTIFICATION_ID = 1001;

    // 通知按钮动作：用 PendingIntent.getService 回传本服务，再派发给 WebView
    public static final String ACTION_PLAY_PAUSE = "com.hutao.music.action.PLAY_PAUSE";
    public static final String ACTION_PREV = "com.hutao.music.action.PREV";
    public static final String ACTION_NEXT = "com.hutao.music.action.NEXT";
    // 侧滑清除通知时只暂停，不能用 playPause（暂停态下会把音乐又放出来）
    public static final String ACTION_PAUSE = "com.hutao.music.action.PAUSE";
    // JS 推送播放状态的内部动作（不对外暴露）
    private static final String ACTION_STATE = "com.hutao.music.action.STATE";

    // 通知高亮色：与网页粉色主色一致
    private static final int ACCENT_COLOR = 0xFFEC4899;

    // ---- 封面尺寸与跨进程传输限制 ----
    // 通知与会话里的封面都要以 Bitmap 形式跨进程传给系统（app → system_server → SystemUI），
    // Binder 单次事务上限约 1MB。封面原图并不小（网易云的 980×1400 就有 5MB 解码像素），
    // 一旦超限，通知发不出、metadata 整包被丢，原子岛就只剩律动波形而没有歌名和图标。
    // 通知栏封面尺寸上限（像素）：256 最坏约 262KB，给通知本身留足余量
    private static final int NOTIF_ART_MAX_PX = 256;
    // 会话封面尺寸上限（像素）：会话里同一张图要写进 DISPLAY_ICON / ART / ALBUM_ART 三个键，
    // 192 单份约 100KB，三份共约 300KB，加上其它字段也远在 1MB 之内
    private static final int SESSION_ART_MAX_PX = 192;

    // 诊断日志标签：与 MusicControlPlugin 共用，真机抓日志用 `adb logcat -s HutaoMusic`
    private static final String TAG = "HutaoMusic";

    // 下载封面时用的 UA：HttpURLConnection 默认的 Dalvik UA 会被部分图床直接拒绝
    private static final String COVER_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";

    // Capacitor 本地服务器里 content:// 的代理前缀：设备媒体库的封面/音频都被网页侧转成了
    // http://localhost/_capacitor_content_/... 这种形式，原生侧要用 ContentResolver 读时先还原回去
    private static final String CAPACITOR_CONTENT_PREFIX = "/_capacitor_content_";

    // Capacitor 本地服务器里的文件代理前缀：内嵌封面缓存到本地文件后走这种地址，原生侧直接读文件
    private static final String CAPACITOR_FILE_PREFIX = "/_capacitor_file_";

    // ---- vivo 原子通知 / 原子岛（OriginOS「superx」协议，文档 dev.vivo.com.cn doc/896）----
    // 协议要求：把 notification.superx.* 系列字段作为 Bundle extras 挂在「普通通知」上，
    // 再用 NotificationManager.notify 发出即可，不需要额外的系统库或依赖。
    // 系统若识别就渲染成原子岛/胶囊/大卡，不识别则只当普通通知显示 —— 因此零风险回退。
    // 【1.1.1 修正】1.1.0 把扩展字段挂在已有的 MediaStyle 通知上，用户 X100 Pro 上没出岛；
    // 现改为独立通知（专用 ID + 专用渠道），与社区实测可用的 MeloX 实现同形态，见下面的常量。
    private static final String SUPERX_TAG = "VIVO_SUPERX_TAG"; // 官方约定的固定 tag，用于精确取消

    // 原子通知的专用渠道与专用 ID：
    // MeloX 的 VivoAtomicIslandBridge 用的就是「专用 ID + IMPORTANCE_HIGH 渠道 + 普通 notify」；
    // 而 CATEGORY_TRANSPORT 的媒体通知 extras 会被系统媒体 UI 接管，superx 字段很可能被忽略，
    // 这正好解释了 1.1.0 在用户 X100 Pro 上「原子岛没显示」。
    // 独立 ID 只在 vivo 且开关打开时才会发出，非 vivo 用户完全看不到第二条通知。
    private static final String SUPERX_CHANNEL_ID = "vivo_superx";
    private static final int SUPERX_NOTIFICATION_ID = 1002;
    // 结束态通知的自动消失时间：官方 op=2 后仍会短暂驻留，5 秒兜底清掉
    private static final long SUPERX_END_TIMEOUT_MS = 5000L;
    // 存活上限 8 小时（vivo 侧超时自动收起），与 MeloX 实现一致
    private static final long SUPERX_MAX_DURATION_MS = 8 * 60 * 60 * 1000L;
    private static final String K_OP        = "notification.superx.operation"; // 0创建 1更新 2结束
    private static final String K_SHOW      = "notification.superx.showNotify"; // 失败时是否回退普通通知
    private static final String K_TEMPLATE  = "notification.superx.template"; // 大卡/小卡模板类型
    private static final String K_BASE      = "notification.superx.baseInfos";
    private static final String K_CAPSULE   = "notification.superx.capsule";
    private static final String K_ISLAND    = "notification.superx.island";
    private static final String K_CLICK     = "notification.superx.clickResp";
    private static final String K_SCENE     = "notification.superx.scene";
    private static final String K_SOUND     = "notification.superx.sound"; // 官方默认 true 会响铃，必须显式关掉
    private static final String K_KEEP      = "notification.superx.keepDuration";
    private static final String K_SEQ       = "notification.superx.changedRecord"; // 更新序号，旧序号会被系统丢弃

    // 子 Bundle 内部字段名：文档 2.4/2.2/2.3 章节里这些键是「带完整前缀的点号名」，
    // 必须原样使用（baseInfos/capsule 前缀为 notification.superx.，
    // 而原子岛字段前缀是 island.superx.，文档原文如此，照抄最安全）
    private static final String KI_BASE_ICON    = "notification.superx.baseInfos.icon";
    private static final String KI_BASE_TITLE   = "notification.superx.baseInfos.title";
    private static final String KI_BASE_CONTENT = "notification.superx.baseInfos.content";
    private static final String KI_CAP_STATE    = "notification.superx.capsule.state"; // 1=展示
    private static final String KI_CAP_ICON     = "notification.superx.capsule.icon";
    private static final String KI_CAP_CONTENT  = "notification.superx.capsule.content";
    private static final String KI_ISL_LEFT_TPL = "island.superx.leftTemplate"; // 1=图片+文本
    private static final String KI_ISL_LEFT_INF = "island.superx.leftInfo";
    private static final String KI_ISL_RIGHT_TPL = "island.superx.rightTemplate"; // 1=律动动画
    private static final String KI_ISL_RIGHT_INF = "island.superx.rightInfo";
    private static final String KI_ISL_CLICK    = "island.superx.islandClick"; // 0=出卡
    private static final String KI_LEFT_ICON    = "island.superx.leftInfo.icon";
    private static final String KI_LEFT_CONTENT = "island.superx.leftInfo.content";
    private static final String KI_RIGHT_WAVE_C = "island.superx.rightInfo.waveColor";
    private static final String KI_RIGHT_WAVE_S = "island.superx.rightInfo.waveState"; // 0暂停/1播放

    // 结束通知的保留展示时长：0 表示立即收起（文档上限 3600s）
    private static final int SUPERX_KEEP_SECONDS = 0;

    // 文档给出的 scene 枚举（电影/挂号/打车…）里没有「音乐」，但社区实现（MeloX 的
    // VivoAtomicIslandBridge）实测用自定义字符串 "MUSIC_PLAYBACK" 也能走通：
    // 系统不认识的 scene 只是不渲染岛，普通通知不受影响，因此这里保留音乐语义。
    private static final String SUPERX_SCENE = "MUSIC_PLAYBACK";

    // 【1.1.1】不再下发 displays（触点位掩码）：1.1.0 限定 0x001 通知 + 0x100 状态栏，
    // 若该机型对岛/胶囊的触点定义与假设不同，反而会把它屏蔽掉；省略该字段由系统按默认全触点渲染更稳

    // 律动动画配色：主色用品牌粉，辅色用近白，与网页播放器一致
    private static final int WAVE_MAIN_COLOR = 0xFFEC4899;
    private static final int WAVE_SUB_COLOR = 0xFFF9A8D4;

    // 原子通知刷新节流：播放中进度每秒变化，superx 只需展示「歌名+歌手+律动状态」，
    // 内容签名不变时最多每 10 秒推一次更新，减少跨进程 IPC 与动画重绘
    private static final long SUPERX_MIN_INTERVAL_MS = 10000L;

    // ---- JS 推送的播放状态（静态缓存：服务被 START_STICKY 重建后仍保留最近一次状态）----
    private static volatile String sTitle = "";
    private static volatile String sArtist = "";
    private static volatile String sAlbum = "";
    private static volatile String sCover = "";
    private static volatile boolean sPlaying = false;
    // 自然播完与主动暂停分开：系统媒体会话在结束态应使用 STATE_STOPPED，通知也才能正确回到播放图标
    private static volatile boolean sEnded = false;
    // 被系统打断、正在等待自动续播：此时没有声音，但「用户还想听歌」的意图仍在。
    // 必须与 sPlaying 分开：sPlaying=false 有两种完全不同的含义——
    //   1) 用户主动暂停 / 歌曲播完 → 意图结束，不该再出声；
    //   2) 被别的 app 打断、正等着续播 → 意图仍在，需要继续保持进程存活，
    //      否则国产 ROM 会在 App 静默后冻结进程，WebView 还没派发 pause 事件就被冻住，
    //      续播链路根本没机会建立（这正是「打断后没法恢复」在国产 ROM 上的成因）。
    private static volatile boolean sInterrupted = false;
    // 网页侧媒体元素此刻是否真的在出声（1.7.5 新增）：
    // 与 sPlaying 分开——后台久置时渲染进程被冻结，界面标志是「播放中」但实际没有声音。
    private static volatile boolean sAudible = false;
    private static volatile long sPositionMs = 0;
    // 歌曲总时长（毫秒）：JS 传来，<=0 表示网页还没拿到 metadata。
    // 之前固定写 -1，系统媒体面板/原子岛进度环无法显示总时长，这里改为真实值。
    private static volatile long sDurationMs = 0;
    // 用户是否允许原子岛展示（前端设置面板的开关键盘值，默认开）
    private static volatile boolean sSuperxEnabled = true;

    private PowerManager.WakeLock wakeLock;
    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private boolean foregroundStarted = false;

    // 原子通知生命周期状态：superxOperation 为 2 表示已发出「结束」，下次内容变化重新算创建
    private int superxOperation = -1; // -1 = 本进程尚未发过原子通知
    private String superxSignature = ""; // 上一次发出的歌曲标识（歌名|歌手，不含进度）
    private long superxChangedRecord = 0; // 递增序号，配合 changedRecord 丢弃乱序更新
    private long superxLastPushAt = 0;
    // 上一次下发时的播放/暂停态：节流期内只要这个值变了就必须立刻重发（岛上的律动动画要跟着停/动）
    private boolean superxLastPlaying = false;
    // 是否已向系统注册过原子通知：决定本次该发 operation=0 还是 1
    private boolean superxActive = false;

    // 封面：JS 只给 URL，图片在原生下载并缓存到内存（单线程串行拉取，避免切歌时并发堆积）
    private final ExecutorService coverExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Bitmap coverBitmap;
    // 会话专用的小封面：从 coverBitmap 再缩一次、单独存一份。
    // 原因：MediaMetadata 里的 Bitmap 会随整个 Bundle 跨进程传输，
    // 与通知共用大图容易超出 Binder 事务上限，导致整份 metadata 被系统丢掉
    // （原子岛表现成只剩律动波形，歌名和封面图标都没有）。
    private Bitmap coverSmallBitmap;
    // 由当前歌曲封面生成的动态小图标（状态栏、通知左侧那个图标位）。
    // Android 5.0 起系统只按 alpha 通道给小图标染色并统一着色，彩色原图会被渲染成一块实心方块，
    // 所以这里把封面转成单色剪影：图标随歌曲变化，一眼能看出在放哪张封面。
    // 封面还没下载好时为 null，小图标回退成播放/暂停字形。
    private Icon coverSmallIcon;
    // 上次记过诊断日志的元数据签名（歌名|歌手|有无封面）：只在内容变化时打日志，避免刷屏
    private String lastMetaLogKey = "";
    // 初值给空串而不是 null：loadCoverAsync 里会直接读它判断「当前是否已是无封面状态」，
    // 为 null 时切到无封面歌曲会空指针
    private String coverLoadedUrl = "";

    @Override
    public void onCreate() {
        super.onCreate();

        // 屏幕熄灭后保持 CPU 运行，WebView 与音频线程不冻结；是否持有取决于当前播放状态
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hutao:music_playback");
        updateWakeLock();

        notificationManager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "音乐播放", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("显示正在播放与播控按钮");
            channel.setShowBadge(false);
            notificationManager.createNotificationChannel(channel);

            // 【1.1.1 新增】原子通知专用渠道。
            // MeloX 实测能出岛的实现用的是「独立 ID + IMPORTANCE_HIGH 渠道」，
            // 而不是挂在低优先级的 MediaStyle 前台通知上：vivo 的 superx 解析只在
            // 「系统真正把它当原子通知处理」的那条通知上生效，IMPORTANCE_MIN/LOW 的通知
            // 会被静默收纳进通知栏而不走原子流程。
            // 只在 vivo/iQOO 上创建：非 vivo 用户永远不会调用 postSuperx，
            // 少建一条渠道就不会在他们的「通知管理」里留下一条用不上的入口。
            if (isVivoRom()) {
                NotificationChannel superxChannel = new NotificationChannel(
                        SUPERX_CHANNEL_ID, "正在播放（原子岛）", NotificationManager.IMPORTANCE_HIGH);
                superxChannel.setDescription("vivo 原子岛 / 状态栏胶囊展示，不响铃、不震动");
                superxChannel.setSound(null, null); // 不响铃：音乐本身正在播放
                superxChannel.enableVibration(false);
                superxChannel.enableLights(false);
                superxChannel.setShowBadge(false);
                superxChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                notificationManager.createNotificationChannel(superxChannel);
            }
        }

        setupMediaSession();
        startForegroundCompat(buildNotification());
    }

    /**
     * 系统媒体会话：让锁屏 / 通知栏 / Android Auto / 耳机线控都识别本应用为当前播放器。
     * 会话只承载状态与命令，真正发声仍在 WebView。
     */
    private void setupMediaSession() {
        mediaSession = new MediaSession(this, "hutao_media_session");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                // 用户从系统媒体面板/耳机线控点了播放：先确保后台保活起来，
                // 否则刚恢复播放就被 ROM 冻结，网页随即收不到状态变化
                MusicControlPlugin.onUserPlayRequested();
                MusicControlPlugin.dispatchToWeb("play");
            }

            @Override
            public void onPause() { MusicControlPlugin.dispatchToWeb("pause"); }

            @Override
            public void onSkipToNext() { MusicControlPlugin.dispatchToWeb("next"); }

            @Override
            public void onSkipToPrevious() { MusicControlPlugin.dispatchToWeb("prev"); }

            @Override
            public void onSeekTo(long pos) { MusicControlPlugin.dispatchToWeb("seek", pos); }
        });
        // setActive 后系统才会把本应用作为当前媒体会话展示控制 UI
        mediaSession.setActive(true);
        // 声明本会话提供完整的播控能力（两位同时置上，flags=3）：
        // 系统媒体 UI 据此判断「这是一个真正的播放器会话」，才会把它纳入统一媒体管理
        // （锁屏/控制中心/原子随身听/耳机/车机/语音助手都能拿到播控按钮）。
        // 正式音乐 App 的会话都是这个形态——喜马拉雅的会话实测就是 flags=3。
        try {
            mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                    | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        } catch (Exception ignored) {
            // 个别 ROM 对 setFlags 有限制：失败不影响播控
        }
        // 会话点击入口：系统媒体卡片/原子岛上的歌曲信息被点击时，用这个 PendingIntent 打开 App。
        // 不设的话，部分系统 UI（车机、助手、手表）点歌曲信息没有反应。
        try {
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            mediaSession.setSessionActivity(PendingIntent.getActivity(this, 0, openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        } catch (Exception ignored) {
            // 打开入口失败不影响播放与播控
        }
        // 声明会话输出为「本地媒体播放」：OriginOS 等系统据此判断这是播放器，
        // 才会把 MediaStyle 通知渲染进锁屏播放控件/系统媒体面板（默认会话不带属性）
        try {
            mediaSession.setPlaybackToLocal(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
        } catch (Exception ignored) {
            // 个别 ROM 对 setPlaybackToLocal 有限制：失败不影响播控
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_PLAY_PAUSE.equals(action)) {
            // 播/停由网页决定：这里只发指令，不擅自改 sPlaying，避免与 JS 状态错位
            MusicControlPlugin.onUserPlayRequested();
            MusicControlPlugin.dispatchToWeb("playPause");
            return START_STICKY;
        }
        if (ACTION_PREV.equals(action)) {
            MusicControlPlugin.dispatchToWeb("prev");
            return START_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            MusicControlPlugin.dispatchToWeb("next");
            return START_STICKY;
        }
        if (ACTION_PAUSE.equals(action)) {
            MusicControlPlugin.dispatchToWeb("pause");
            return START_STICKY;
        }
        // 其余（含 ACTION_STATE 与系统重启时的空 intent）：用最新静态状态刷新
        updateWakeLock();
        syncSessionState();
        loadCoverAsync(sCover);
        // MediaStyle 通知构建一次即可，下面的 notifyNow 直接复用同一对象（避免二次构建）
        final Notification notification = buildNotification();
        // startForegroundService 之后必须调用 startForeground，重复调用幂等：
        // 既避免系统 5 秒超时崩溃，也顺带把通知内容更新到最新
        startForegroundCompat(notification);
        // 【修复切歌后状态栏/通知仍显示上一首歌名】
        // 原因：Android 14+（用户 vivo X100 Pro 实测）重复 startForeground 传同 ID 的新通知时，
        // 系统不保证刷新已显示通知的正文，只保证服务处于前台；真正更新内容的唯一可靠路径
        // 是 NotificationManager.notify(同 ID)。而原先唯一调用 notifyNow() 的地方在
        // loadCoverAsync 的成功回调里，封面地址未变（同一歌手多首、或 CDN 图相同）时它直接
        // return，文字就永远停在上一首。这里对每次 ACTION_STATE 都无条件补发一次。
        notifyNow(notification);
        // 【1.1.1】原子通知改由独立通知（ID 1002）承载，必须在 startForeground 之后单独下发；
        // 它内部有 10 秒节流 + 播放态变化判断，JS 每秒推状态也不会高频重建岛动画。
        publishSuperx();
        return START_STICKY;
    }

    /**
     * 按 SDK 版本选择带/不带前台服务类型的 startForeground（mediaPlayback 类型要求 API 29+）
     */
    private void startForegroundCompat(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foregroundStarted = true;
        } catch (Exception ignored) {
            // Android 12+ 后台启动前台服务受限等极端情况：忽略，等下次 JS 推送状态时重试
            foregroundStarted = false;
        }
    }

    /**
     * 唤醒锁跟随播放状态：播放中持有（灭屏后音频线程不冻结），暂停时释放省电。
     * 暂停期间服务仍常驻前台，随时可继续播放。
     */
    private void updateWakeLock() {
        if (wakeLock == null) return;
        if (sPlaying && !wakeLock.isHeld()) {
            wakeLock.acquire();
        } else if (!sPlaying && wakeLock.isHeld()) {
            wakeLock.release();
        }
    }

    /**
     * 构建 MediaStyle 通知：歌曲信息 + 封面 + 上一首/播放暂停/下一首。
     *
     * 【1.1.1 改动】这里不再携带 vivo 原子通知扩展字段。
     * 原因：CATEGORY_TRANSPORT + MediaStyle 的通知会被系统的媒体 UI 接管 extras
     * （供锁屏/系统媒体面板读取媒体信息），superx 字段很可能在这一步被忽略，
     * 这是 1.1.0 在用户 X100 Pro 上「原子岛没显示」的最可能原因。
     * 原子通知改由 publishSuperx() 用独立 ID / 独立渠道单独下发（见 MeloX 实测实现）。
     */
    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = newBaseBuilder()
                // 状态栏/通知左侧的小图标：优先用当前歌曲封面生成的动态剪影，
                // 没有封面时回退成播放/暂停字形（同时兼作播放状态提示）
                .setSmallIcon(currentSmallIcon())
                // 无歌曲信息时回退为应用名，避免通知内容空白
                .setContentTitle(sTitle.isEmpty() ? "胡桃音悦" : sTitle)
                .setContentText(sArtist.isEmpty()
                        ? (sTitle.isEmpty() ? "音乐正在后台播放" : "胡桃音悦")
                        : sArtist)
                .setSubText(sAlbum.isEmpty() ? null : sAlbum)
                .setContentIntent(contentIntent)
                .setDeleteIntent(actionIntent(ACTION_PAUSE, 14)) // 侧滑清除通知时只暂停，不中断服务
                // 播放中锁定通知（媒体通知惯例，防止误滑）；暂停时允许清除，用户可随时收起
                .setOngoing(sPlaying)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setColor(ACCENT_COLOR)
                .setCategory(Notification.CATEGORY_TRANSPORT);

        if (coverBitmap != null) {
            builder.setLargeIcon(coverBitmap);
        }

        // 顺序固定：0 上一首、1 播放/暂停、2 下一首 —— 与紧凑视图索引对应
        builder.addAction(button(R.drawable.ic_media_prev, "上一首", ACTION_PREV, 11));
        builder.addAction(button(sPlaying ? R.drawable.ic_media_pause : R.drawable.ic_media_play_btn,
                sPlaying ? "暂停" : "播放", ACTION_PLAY_PAUSE, 12));
        builder.addAction(button(R.drawable.ic_media_next, "下一首", ACTION_NEXT, 13));

        builder.setStyle(new Notification.MediaStyle()
                .setMediaSession(mediaSession == null ? null : mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2)); // 折叠状态下也显示三颗按钮

        // 【1.1.1】此处原先会 setExtras(superx) 把原子通知字段挂在本通知上，现已移除，
        // 本通知保持 1.0.9 的纯媒体播控形态，不会因新增字段被系统媒体 UI 拒绝解析

        return builder.build();
    }

    /** Notification.Builder 的版本兼容入口（API 26+ 必须带 channel） */
    @SuppressWarnings("deprecation")
    private Notification.Builder newBaseBuilder() {
        return newBaseBuilder(CHANNEL_ID);
    }

    /**
     * 【1.1.1 新增】指定渠道的兼容入口：原子通知要走自己的高优先级渠道（1.1.1 改动原因见类顶部）。
     * 低于 API 26 没有渠道概念，用无 channel 的构造器，行为与原先一致。
     */
    @SuppressWarnings("deprecation")
    private Notification.Builder newBaseBuilder(String channelId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return new Notification.Builder(this, channelId);
        }
        return new Notification.Builder(this);
    }

    /** 回传本服务的 PendingIntent（不同 requestCode 保证三个按钮的 Intent 互不覆盖） */
    private PendingIntent actionIntent(String svcAction, int requestCode) {
        Intent intent = new Intent(this, MediaPlaybackService.class).setAction(svcAction);
        return PendingIntent.getService(this, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 生成一个通知按钮：图标 + 标题 + 点击回传本服务 */
    private Notification.Action button(int icon, String title, String svcAction, int requestCode) {
        return new Notification.Action.Builder(
                Icon.createWithResource(this, icon), title, actionIntent(svcAction, requestCode)).build();
    }

    // ---- vivo 原子通知 / 原子岛 ----

    /**
     * 是否尝试走原子通知协议。
     * 判断依据用厂商/品牌字段包含 vivo（不区分大小写）：vivo X100 Pro 与 iQOO 都属 vivo 系，
     * 非 vivo 设备返回 false 后完全不挂扩展字段，通知行为与 1.0.9 完全一致。
     */
    private static boolean isVivoRom() {
        String m = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase(Locale.ROOT);
        String b = Build.BRAND == null ? "" : Build.BRAND.toLowerCase(Locale.ROOT);
        return m.contains("vivo") || b.contains("vivo") || m.contains("iqoo") || b.contains("iqoo");
    }

    /**
     * 本次是否应当携带原子通知扩展字段：需要 vivo ROM、用户在设置面板开启、且有歌曲在播/暂停。
     * 无歌曲时不展示岛，避免桌面出现一条没有意义的「胡桃音悦」胶囊。
     */
    private boolean superxWanted() {
        // 播完即收起原子岛/胶囊；暂停仍保留控制入口，不能把暂停误当成结束
        return isVivoRom() && sSuperxEnabled && !sTitle.isEmpty() && !sEnded;
    }

    /**
     * 构造原子通知 Bundle（官方 3.1 本地创建示例的形态）：
     * 核心字段 + baseInfos（大卡基础区）为「必需集」，capsule（状态栏胶囊）/island（原子岛）
     * 是加分项：岛区用「律动动画」（rightTemplate=1，不需传资源），waveState 跟随播放/暂停。
     *
     * 【1.1.1 相对 1.1.0 的三处调整，依据社区唯一实测能出岛的音乐类实现 MeloX
     * （VivoAtomicIslandBridge.kt）】
     * 1) template 由 4（基础模板）改为 2：MeloX 用 2 并配合通知自身的 setProgress 显示进度；
     *    且不再传 subInfo/subText —— 那两个是模板 4 的必选项，传错模板的字段有整份被拒收的风险；
     * 2) 不再下发 displays（触点位掩码），让系统按默认全触点渲染；
     * 3) 承载通知改为独立 ID + 独立高优先级渠道（见 publishSuperx），
     *    MediaStyle 媒体通知的 extras 会被系统媒体 UI 接管，这是 X100 Pro 上没出岛的最可能原因。
     */
    private Bundle buildSuperxExtras(int operation) {
        Bundle b = new Bundle();
        b.putInt(K_OP, operation);
        // 系统不支持时是否回退成普通通知：true 保证字段被忽略时通知栏仍显示「正在播放」，
        // 用户至少能看到内容而不是凭空多出一条看不见的通知（与 MeloX 实现一致）
        b.putBoolean(K_SHOW, true);
        b.putInt(K_TEMPLATE, 2); // 音乐/进度模板
        b.putString(K_SCENE, SUPERX_SCENE);
        // sound 默认 true，会在每次创建时响铃 —— 播放音乐时绝不能再响一次通知音
        b.putBoolean(K_SOUND, false);
        // changedRecord 递增：系统按它丢弃乱序的旧更新
        b.putInt(K_SEQ, (int) (superxChangedRecord & 0x7fffffff));
        b.putParcelable(K_CLICK, contentPendingIntent());
        if (operation == 2) {
            b.putInt(K_KEEP, SUPERX_KEEP_SECONDS); // 结束即收起，不留存档卡
        }

        // 大卡基础区：icon/title/content 三个必选项。
        // icon 用「播放」图标而不是应用图标：这是 MeloX 实测出岛的写法，
        // 应用图标在部分 OriginOS 版本会被判为「非合法来源图标」而整份拒收
        // title/content 用兜底文案（与通知本体一致）：结束态可能已切到无歌曲，
        // 必选项为空会被系统判为非法数据、整份 extras 被丢弃
        String baseTitle = sTitle.isEmpty() ? "胡桃音悦" : sTitle;
        String baseContent = sArtist.isEmpty() ? "正在播放" : sArtist;
        Bundle base = new Bundle();
        base.putParcelable(KI_BASE_ICON, playStateIcon());
        base.putCharSequence(KI_BASE_TITLE, baseTitle);
        base.putCharSequence(KI_BASE_CONTENT, baseContent);
        b.putBundle(K_BASE, base);

        // 状态栏胶囊（不支持岛的设备取这里作为触点）
        Bundle cap = new Bundle();
        cap.putInt(KI_CAP_STATE, 1);
        cap.putParcelable(KI_CAP_ICON, appIcon());
        cap.putCharSequence(KI_CAP_CONTENT, baseTitle);
        b.putBundle(K_CAPSULE, cap);

        // 原子岛（支持岛的设备取这里作为触点）
        Bundle left = new Bundle();
        left.putParcelable(KI_LEFT_ICON, appIcon());
        left.putCharSequence(KI_LEFT_CONTENT, baseTitle);

        Bundle right = new Bundle();
        // 律动颜色：ArrayList<Integer>，第一个主色、第二个辅色
        ArrayList<Integer> wave = new ArrayList<>();
        wave.add(WAVE_MAIN_COLOR);
        wave.add(WAVE_SUB_COLOR);
        right.putIntegerArrayList(KI_RIGHT_WAVE_C, wave);
        right.putInt(KI_RIGHT_WAVE_S, sPlaying ? 1 : 0);

        Bundle island = new Bundle();
        island.putInt(KI_ISL_LEFT_TPL, 1);
        island.putBundle(KI_ISL_LEFT_INF, left);
        island.putInt(KI_ISL_RIGHT_TPL, 1); // 律动动画（动画类不支持点击，符合预期）
        island.putBundle(KI_ISL_RIGHT_INF, right);
        island.putInt(KI_ISL_CLICK, 0); // 点击岛出大卡
        island.putParcelable("island.superx.clickResp", contentPendingIntent());
        b.putBundle(K_ISLAND, island);
        return b;
    }

    /**
     * 【1.1.1 新增】把原子通知作为独立的一条通知下发（ID 1002，渠道 vivo_superx）。
     *
     * 逻辑（与 MeloX 的 VivoAtomicIslandBridge 一致）：
     * 1) 不需要展示（非 vivo / 开关关闭 / 无歌曲）而此前展示过 → 补发一次 operation=2 结束并取消；
     * 2) 内容签名 = 歌名|歌手|封面是否到位。秒级进度不进签名：岛与卡片只表达
     *    「在放哪首 + 律动状态」，把进度算进去会让系统每秒重建原子通知、动画反复从头开始；
     *    进度改由通知自身 setProgress 在每次实际下发时带上（节流到 10 秒一次）；
     * 3) 同一首歌第一次下发用 operation=0（创建），之后用 operation=1（更新）；
     *    vivo 侧只在「同 ID + 0/1」的组合下把岛平滑更新，连续 0 会被判重复创建而丢弃；
     * 4) 播放/暂停变化必须立刻突破节流重发 —— 岛上的律动动画停/动是用户判断播放态的依据。
     */
    private void publishSuperx() {
        // 非 vivo/iQOO 直接返回：这条路径在播放期间每秒都会被调用一次，
        // 提前短路可避免无意义的通知 cancel/构建 IPC；渠道本身也只在该厂商下创建
        if (!isVivoRom()) return;
        // 只在 vivo 且前台通知已建立后执行：服务尚未进入前台时提前发通知没有意义
        if (notificationManager == null || !foregroundStarted) return;
        try {
            if (!superxWanted()) {
                // 【1.1.2 改动】用户关闭开关时传 false：只 cancel，不补发 operation=2。
                // 因为本应用未获系统受理，那条「结束通知」同样只会以普通通知形式出现在通知栏，
                // 达不到清岛效果却污染通知栏；服务真正销毁时（onDestroy）才需要补发结束通知兜底。
                endSuperxQuietly(false);
                return;
            }

            String songKey = sTitle + "|" + sArtist;
            // 封面参与签名：封面是异步下载的，到位前后各下发一次，
            // 否则卡片上永远停留在应用图标（首帧出岛时封面常常还没下载好）
            String contentKey = songKey + "|" + (coverBitmap != null ? "art" : "noart");
            long now = System.currentTimeMillis();
            boolean sameContent = contentKey.equals(superxSignature) && superxActive;
            boolean sameWave = sPlaying == superxLastPlaying;
            if (sameContent && sameWave && now - superxLastPushAt < SUPERX_MIN_INTERVAL_MS) {
                return; // 节流窗口内内容无变化，不打扰系统
            }

            int operation = sameContent ? 1 : 0;
            superxSignature = contentKey;
            superxOperation = operation;
            superxLastPlaying = sPlaying;
            superxLastPushAt = now;
            superxChangedRecord++;
            superxActive = true;
            postSuperxNotification(operation);
        } catch (Exception ignored) {
            // 协议字段或通知构建异常都不该影响播放与播控通知
        }
    }

    /**
     * 真正下发原子通知。operation=2 时通知 5 秒后自动消失（兜底），创建/更新时最长存活 8 小时。
     * 静默策略：渠道本身无声音 + 无震动（见 onCreate）负责 API 26+；
     * API 24/25 没有渠道概念，再补一次 setSound(null)。
     * Builder.setSound 自 API 26 起被标记废弃（声音改由渠道控制），所以只在低版本调用，
     * 高版本上这条通知彻底由渠道决定，不会再响铃。
     */
    @SuppressWarnings("deprecation")
    private void postSuperxNotification(int operation) {
        // 结束态可能没有歌曲信息（服务销毁 / 切到无歌曲），给兜底文案，
        // 否则原子通知的必选 title 为空会被 vivo 侧直接判为非法数据而丢弃整份 extras
        String title = sTitle.isEmpty() ? "胡桃音悦" : sTitle;
        String artist = sArtist.isEmpty() ? "正在播放" : sArtist;

        Notification.Builder builder = newBaseBuilder(SUPERX_CHANNEL_ID)
                // 与 MediaStyle 通知保持一致：小图标同样是当前歌曲封面的动态剪影，
                // 没有封面时才回退成播放/暂停字形，避免暂停/结束时状态栏残留播放态图标
                .setSmallIcon(currentSmallIcon())
                .setContentTitle(title)
                .setContentText(artist)
                .setContentIntent(contentPendingIntent())
                // 播放中固定住（防止误滑导致岛消失），暂停/结束时允许清除
                .setOngoing(operation != 2 && sPlaying)
                .setLocalOnly(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setColor(ACCENT_COLOR);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setSound((android.net.Uri) null); // 老系统：显式去掉提示音
        }

        // 【兼容】setTimeoutAfter 是 API 26 才有的方法（javap 已确认），本项目 minSdk 24，
        // 低于 26 时不调用即可：vivo 上能出原子通知的机型都是 Android 10+，
        // 老设备上这条通知靠正常清除流程收尾，不会长期残留
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setTimeoutAfter(operation == 2 ? SUPERX_END_TIMEOUT_MS : SUPERX_MAX_DURATION_MS);
        }

        // 进度：模板 2 从通知自身读取，100 分制便于系统按比例绘制
        int percent = 0;
        if (sDurationMs > 0 && sPositionMs >= 0) {
            percent = (int) Math.min(100, Math.max(0, sPositionMs * 100 / sDurationMs));
        }
        builder.setProgress(100, percent, false);

        if (coverBitmap != null) {
            builder.setLargeIcon(coverBitmap);
        }

        builder.setExtras(buildSuperxExtras(operation));
        notificationManager.notify(SUPERX_TAG, SUPERX_NOTIFICATION_ID, builder.build());
    }

    /** 大卡/岛来源图标：播放态与非播放态用不同图标，与 MeloX 实测出岛的写法保持一致 */
    private Icon playStateIcon() {
        return Icon.createWithResource(this,
                sPlaying ? R.drawable.ic_media_pause : R.drawable.ic_media_play);
    }

    /** 应用图标：岛/胶囊都用它作为来源标识 */
    private Icon appIcon() {
        return Icon.createWithResource(this, R.mipmap.ic_launcher);
    }

    /** 点击岛/卡/胶囊统一回主界面（与通知 contentIntent 不同 requestCode，避免互相覆盖） */
    private PendingIntent contentPendingIntent() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 15, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /**
     * 【1.1.2 改动】收起原子通知（服务销毁、关闭开关、切到无歌曲时调用）。
     *
     * @param sendEnd 是否补发 operation=2 结束通知。
     *                服务销毁时传 true：进程被杀/重启后系统侧可能仍记录旧岛，先 cancel 再补发结束通知兜底；
     *                用户主动关开关时传 false：本应用未获 vivo 受理，结束通知同样只会是普通通知，
     *                补发它达不到清岛效果，反而会在通知栏再冒出一条，所以只 cancel。
     * 整个方法都在 try/catch 内，收尾失败不影响进程退出。
     */
    private void endSuperxQuietly(boolean sendEnd) {
        boolean wasActive = superxActive;
        superxActive = false;
        superxOperation = -1;
        superxSignature = "";
        superxLastPushAt = 0;
        superxLastPlaying = false; // 1.1.2：复位播放态，下次启用时必定重新评估律动动画
        if (notificationManager == null) return;
        try {
            notificationManager.cancel(SUPERX_TAG, SUPERX_NOTIFICATION_ID);
            // 只有确实出过岛、且调用方明确要求兜底时才补发结束通知；
            // 结束通知自身有 5 秒 timeoutAfter，不会在通知栏长期残留
            if (sendEnd && wasActive) {
                superxChangedRecord++;
                postSuperxNotification(2);
            }
        } catch (Exception ignored) {
            // 收尾阶段任何异常都不该让进程崩溃
        }
    }

    /**
     * 把 JS 推送的状态同步到媒体会话（决定锁屏/系统媒体面板/OriginOS 原子随身听的标题、封面与按钮可用性）。
     *
     * 【1.7.3 改动】按 AOSP MediaMetadata 的真实取值规则补齐字段（框架 MediaMetadata 没有
     * setMediaDescription，MediaDescription 是 getDescription() 从 Bundle 自动推导的）：
     * 1) 标题：getDescription() 优先用 DISPLAY_TITLE / DISPLAY_SUBTITLE / DISPLAY_DESCRIPTION；
     *    没有 DISPLAY_TITLE 时才回退到 TITLE / ARTIST / ALBUM。两组都写，任何一种取值方式都拿得到。
     * 2) 图标：getDescription() 按 DISPLAY_ICON → ART → ALBUM_ART 的顺序取第一张非空位图，
     *    三个键都写，兼容只认其中一个的定制系统 UI（含 vivo 原子随身听）。
     * 3) 封面尺寸：会话里同一张图要塞三个键，体积必须压到最小，否则整份 metadata
     *    超出 Binder 事务上限被系统丢掉 —— 原子岛表现就是只剩律动波形，歌名和图标全都没有。
     * 4) setMetadata 失败时退化为「无封面」再设一次，至少保住歌名。
     */
    private void syncSessionState() {
        if (mediaSession == null) return;

        // 总时长：JS 在 loadedmetadata 后传来真实毫秒数；拿不到时才回退 -1（未知长度），
        // 之前恒为 -1 会让系统媒体面板/原子岛的进度环无法显示总时长
        long duration = sDurationMs > 0 ? sDurationMs : -1L;

        // 标题/歌手/专辑统一给占位值：空串会让部分系统 UI 干脆不显示这一行文字
        String title = sTitle.isEmpty() ? "胡桃音悦" : sTitle;
        String artist = sArtist.isEmpty() ? "未知歌手" : sArtist;
        String album = sAlbum.isEmpty() ? "胡桃音悦" : sAlbum;
        // mediaId：部分系统 UI 拿它做缓存键，给稳定值，避免每次推状态都被当成新曲目
        String mediaId = (title + "|" + artist).hashCode() + "";
        // 封面地址：系统媒体 UI 若改用 *_URI 自己取图，走的是系统进程的明文流量策略，
        // http 会被拦，因此统一换成 https（网易云等图床都支持 https）
        String artUri = coverUriForSystem();

        try {
            MediaMetadata.Builder md = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                    .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                    .putString(MediaMetadata.METADATA_KEY_MEDIA_ID, mediaId)
                    .putLong(MediaMetadata.METADATA_KEY_DURATION, duration)
                    // DISPLAY_*：系统媒体 UI 的展示字段（getDescription() 优先读这组）
                    .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, artist)
                    .putString(MediaMetadata.METADATA_KEY_DISPLAY_DESCRIPTION, album);
            if (!artUri.isEmpty()) {
                // *_URI：给愿意自己去取图的系统留一条高清通道
                md.putString(MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI, artUri);
                md.putString(MediaMetadata.METADATA_KEY_ART_URI, artUri);
                md.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI, artUri);
            }
            if (coverSmallBitmap != null) {
                // 三个位图键都写：DISPLAY_ICON 优先级最高，其次 ART，最后 ALBUM_ART
                md.putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, coverSmallBitmap);
                md.putBitmap(MediaMetadata.METADATA_KEY_ART, coverSmallBitmap);
                md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverSmallBitmap);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                // Android 13+ 框架自带兜底：超限的位图会在 build() 时被系统缩到上限，
                // 相当于给跨进程传输再加一道保险
                md.setBitmapDimensionLimit(SESSION_ART_MAX_PX);
            }
            try {
                mediaSession.setMetadata(md.build());
                // 记一条诊断日志：真机 `adb logcat -s HutaoMusic` 可确认系统到底收到了什么
                // （标题是什么、有没有封面、封面多大）。歌名/封面都变时才记，避免 15 秒一次刷屏。
                String logKey = title + "|" + artist + "|" + (coverSmallBitmap != null);
                if (!logKey.equals(lastMetaLogKey)) {
                    lastMetaLogKey = logKey;
                    Log.i(TAG, "媒体会话元数据已更新: 歌名=" + title + " 歌手=" + artist
                            + (coverSmallBitmap != null
                               ? " 封面=" + coverSmallBitmap.getWidth() + "x" + coverSmallBitmap.getHeight()
                               : " 封面=无"));
                }
            } catch (Throwable t) {
                // 整包 metadata 传不过去（多半是封面把 Binder 事务撑爆）：
                // 去掉封面再设一次，至少让歌名能显示出来
                Log.w(TAG, "setMetadata 带封面失败，改为无封面重试: " + t);
                mediaSession.setMetadata(new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                        .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                        .putString(MediaMetadata.METADATA_KEY_MEDIA_ID, mediaId)
                        .putLong(MediaMetadata.METADATA_KEY_DURATION, duration)
                        .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, title)
                        .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, artist)
                        .putString(MediaMetadata.METADATA_KEY_DISPLAY_DESCRIPTION, album)
                        .build());
            }
        } catch (Throwable t) {
            // 会话同步失败绝不能把服务带崩：崩了会连带杀掉前台服务，播放直接停
            Log.e(TAG, "同步媒体会话元数据失败", t);
        }

        // 结束与暂停是两种系统状态：前者速度必须为 0，且 ACTION_PLAY 可重新开始当前曲目
        int state = sPlaying ? PlaybackState.STATE_PLAYING
                : (sEnded ? PlaybackState.STATE_STOPPED : PlaybackState.STATE_PAUSED);
        try {
            mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PLAY
                            | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_PLAY_PAUSE
                            | PlaybackState.ACTION_SKIP_TO_NEXT
                            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                            | PlaybackState.ACTION_SEEK_TO)
                    .setState(state, sPositionMs, sPlaying ? 1.0f : 0.0f)
                    .build());
        } catch (Throwable t) {
            Log.e(TAG, "同步媒体会话播放状态失败", t);
        }
    }

    /**
     * JS → 原生：更新通知内容。
     * 先写静态字段，再通过 startForegroundService 触发 onStartCommand 统一刷新，
     * 服务尚未启动时也会顺便把它拉起。
     *
     * durationMs / superxEnabled 为 1.1.0 新增参数：
     * 前者是歌曲总时长（毫秒，<=0 表示网页还没拿到 metadata），后者是原子岛开关。
     * ended 为 1.2.1 新增参数：自然播完时传 true，用于区分系统 STOPPED 与用户 PAUSED。
     * audible 为 1.7.5 新增参数：网页侧媒体元素「此刻是否真的在出声」。
     * 与 playing（界面播放标志）分开：后台久置时 WebView 渲染进程可能被冻结，
     * 界面显示播放中但实际没有声音，原生靠它判断要不要唤醒渲染进程。
     * 前端保持向后兼容：老参数含义不变，新参数缺省时取保守默认值。
     */
    public static void pushState(Context ctx, String title, String artist, String album,
                                 String cover, boolean playing, long positionMs,
                                 long durationMs, boolean superxEnabled, boolean ended,
                                 boolean interrupted, boolean audible) {
        sTitle = title == null ? "" : title;
        sArtist = artist == null ? "" : artist;
        sAlbum = album == null ? "" : album;
        sCover = cover == null ? "" : cover;
        sPlaying = playing;
        sEnded = ended && !playing;
        // 被打断且当前没在出声才算「等待续播」；正在出声时以 sPlaying 为准
        sInterrupted = interrupted && !playing;
        // 真实出声状态：网页自报的值原样记录（不与 playing 取或——
        // 渲染进程被冻结时网页会自报「在播」而实际没有声音，取或会把这个假信号当真）
        sAudible = audible;
        sPositionMs = positionMs;
        sDurationMs = durationMs;
        sSuperxEnabled = superxEnabled;

        // 播放意图变了：保活音轨与后台监督器都要跟着调整（否则 App 一旦被打断就静默下去，
        // 会被国产 ROM 冻结进程，网页侧再也收不到中断信号）
        MusicControlPlugin.onPlaybackIntentChanged();

        Intent intent = new Intent(ctx, MediaPlaybackService.class).setAction(ACTION_STATE);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {
            // Android 12+ 从后台启动前台服务可能受限（服务未运行且无豁免条件）：
            // 此时没有音频在播放，通知不更新即可，回前台/继续播放时会再次推送
        }
    }

    /**
     * 用户当前是否仍想听歌（播放意图）。
     * 正在出声（sPlaying）或被系统打断、正等着续播（sInterrupted）都算。
     * 原生侧据此决定：后台时要不要保持出声（保活），以及要不要启动后台监督器。
     */
    public static boolean isPlaybackIntended() {
        return sPlaying || sInterrupted;
    }

    /**
     * 网页最近一次上报的「是否正在出声」。
     *
     * 用途：原生侧确认「用户点了播放但网页还没出声」时用它判断要不要继续重发指令
     * （见 MusicControlPlugin 的播放确认看门狗）。这里只反映网页的确认状态，
     * 不做推断，避免把「网页还没来得及上报」误判成「已经出声」。
     */
    public static boolean isPlayingState() {
        return sPlaying;
    }

    /**
     * 网页最近一次上报的「媒体元素是否真的在出声」。
     *
     * 用途：原生侧确认「用户点了播放但没听到声音」时用它判断要不要唤醒渲染进程
     * （见 MusicControlPlugin 的播放确认看门狗）。sPlaying 只反映界面标志，
     * 渲染进程被冻结时它是「播放中」而实际没有声音，不能用来判断是否真的响了。
     */
    public static boolean isAudibleState() {
        return sAudible;
    }

    /**
     * 当前是否还有「可播放的歌曲」。
     *
     * 【1.7.4 新增】用于后台暂停态的保活判定：用户暂停后 App 完全静默，
     * 国产 ROM（OriginOS）会在几十秒到几分钟内用 cgroup 冻结整个进程，
     * 连 WebView 渲染进程一起冻住 —— 此时通知栏/任务栏的播放键命令送不进
     * 冻结中的 WebView，表现为「按播放键没反应，必须切回 App 才能继续播」。
     * 只要还有歌可播，后台就要保持静默输出，避免被冻结（详见 MusicControlPlugin 的保活说明）。
     *
     * @return 已有歌曲信息（歌名非空）时为 true；没有歌曲时为 false
     */
    public static boolean hasLoadedSong() {
        return !sTitle.isEmpty();
    }

    /** 服务在运行时收到状态推送以外的刷新需求时，主动更新已显示的通知 */
    private void notifyNow() {
        notifyNow(null);
    }

    /**
     * 主动更新已显示的通知。
     * @param notification 已构建好的通知；传 null 表示此刻重新构建一次。
     *                     调用方若刚为同一份状态构建过通知，应把结果传进来：
     *                     一来省一次构建，二来避免原子通知的 changedRecord 序号被重复递增。
     */
    private void notifyNow(Notification notification) {
        if (!foregroundStarted || notificationManager == null) return;
        try {
            notificationManager.notify(NOTIFICATION_ID,
                    notification != null ? notification : buildNotification());
        } catch (Exception ignored) {
            // 通知渠道被用户关闭等情况：忽略，不影响播放
        }
    }

    /** 后台拉取封面；无论成功失败都记录地址，防止断网时对同一地址反复请求 */
    private void loadCoverAsync(final String coverUrl) {
        final String url = coverUrl == null ? "" : coverUrl;
        if (url.isEmpty()) {
            // 新歌没有封面地址：把上一首的封面清掉，否则通知和锁屏会残留旧专辑图。
            // 原先这里和「地址未变」共用一个 return，导致无封面歌曲跟在带封面歌曲后面时图片不更新。
            if (coverLoadedUrl.isEmpty() && coverBitmap == null) return;
            coverLoadedUrl = "";
            coverBitmap = null;
            // 会话用的小图也要一起清：否则原子岛会残留上一首的封面图标
            coverSmallBitmap = null;
            // 动态小图标同样要清：否则状态栏图标还留着上一首歌的封面剪影
            coverSmallIcon = null;
            syncSessionState();
            notifyNow();
            // 【1.1.1】封面变化也要刷一次原子通知（卡片上的专辑图来自 largeIcon）。
            // publishSuperx 内部有节流，同歌曲 10 秒内不会重复出卡。
            publishSuperx();
            return;
        }
        if (url.equals(coverLoadedUrl)) return;
        coverExecutor.execute(() -> {
            Bitmap bmp = downloadCover(url);
            final Bitmap result = bmp;
            mainHandler.post(() -> {
                // 只有地址仍是请求时那一个才应用结果：切歌很快时，旧请求的回包不能盖掉新歌封面
                if (!url.equals(sCover)) return;
                coverLoadedUrl = url;
                coverBitmap = result; // 失败置 null，切歌时不残留上一首封面
                // 会话用的小图：从通知用的封面再缩一次、单独存一份。
                // 原因见 SESSION_ART_MAX_PX 注释：大图放进 MediaMetadata 容易撑爆 Binder 事务上限，
                // 整份 metadata 被丢掉时原子岛就只剩律动波形，没有歌名也没有图标。
                coverSmallBitmap = result == null ? null : scaleForSession(result);
                // 同时生成动态小图标：通知左侧/状态栏的那个图标改成当前歌曲封面的剪影，
                // 换歌后图标跟着换，不再是一成不变的播放/暂停字形
                coverSmallIcon = result == null ? null : buildCoverSmallIcon(result);
                syncSessionState();
                notifyNow();
                // 【1.1.1】封面下载完成后再刷一次原子通知，让卡片/岛显示正确的专辑图；
                // 首帧出岛时封面常常还没下载好，没有这一步卡图上会一直是应用图标
                publishSuperx();
            });
        });
    }

    /**
     * 下载封面图，返回缩放到通知尺寸上限以内的位图；失败返回 null。
     *
     * 单独抽出来的原因：要能打诊断日志（真机 `adb logcat -s HutaoMusic` 可确认封面到底下没下到），
     * 并对有防盗链的图床做一次带 Referer 的重试。
     *
     * @param url 封面绝对地址（http/https）
     */
    private Bitmap downloadCover(String url) {
        // 第一次不带 Referer：与网页端 no-referrer 行为一致（发空 Referer 头并不等价于不发）
        Bitmap raw = fetchImage(url, null);
        if (raw == null) {
            // 有些图床有防盗链：带上本站 Referer 再试一次
            raw = fetchImage(url, "https://music.docman.qzz.io/");
        }
        if (raw == null) {
            Log.w(TAG, "封面下载失败: " + url);
            return null;
        }
        Bitmap scaled = scaleDown(raw);
        Log.i(TAG, "封面下载成功: " + url + " -> " + scaled.getWidth() + "x" + scaled.getHeight());
        return scaled;
    }

    /**
     * 真正发起图片请求并解码。
     *
     * @param url     图片地址
     * @param referer Referer 头内容；传 null 表示不发这个头
     * @return 解码后的原图，失败返回 null
     */
    private Bitmap fetchImage(String url, String referer) {
        // 设备媒体库的封面是 content:// URI，网页侧转成了 Capacitor 本地服务器地址
        // （http://localhost/_capacitor_content_/...）。这个地址只在 WebView 里能取到，
        // 原生进程用 HttpURLConnection 连不上，所以这里还原成 content:// 直接用 ContentResolver 读。
        String contentUri = toContentUri(url);
        if (contentUri != null) return fetchContentImage(contentUri);
        // 内嵌封面缓存到本地文件后，网页侧会转成 /_capacitor_file_/data/... 这种地址，同样要还原成文件路径直接读
        String localPath = toLocalFilePath(url);
        if (localPath != null) return fetchLocalImage(localPath);
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(8000);
            conn.setInstanceFollowRedirects(true);
            // 带一个常见浏览器 UA：部分图床会拒绝没有 UA 的请求，
            // 封面下载失败时通知里就只剩固定图标，看不出当前是哪首歌
            conn.setRequestProperty("User-Agent", COVER_USER_AGENT);
            if (referer != null) conn.setRequestProperty("Referer", referer);
            int code = conn.getResponseCode();
            if (code / 100 != 2) {
                Log.w(TAG, "封面 HTTP " + code + ": " + url);
                return null;
            }
            try (InputStream in = conn.getInputStream()) {
                Bitmap raw = BitmapFactory.decodeStream(in);
                if (raw == null) Log.w(TAG, "封面解码失败: " + url);
                return raw;
            }
        } catch (Exception e) {
            Log.w(TAG, "封面请求异常: " + url + " -> " + e);
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /**
     * 把 Capacitor 本地服务器的 content 代理地址还原成 content:// URI。
     *
     * 形如 http://localhost/_capacitor_content_/media/external/audio/albumart/123，
     * 还原后是 content://media/external/audio/albumart/123（"content:/" + 以 / 开头的剩余路径）。
     * 不是这个形式返回 null，交给原来的 HTTP 分支处理。
     */
    private String toContentUri(String url) {
        if (url == null) return null;
        int idx = url.indexOf(CAPACITOR_CONTENT_PREFIX);
        if (idx < 0) return null;
        // 前缀后面紧跟的是 "/media/..."，原样接在 "content:/" 后面就是 content://media/...
        String rest = url.substring(idx + CAPACITOR_CONTENT_PREFIX.length());
        if (!rest.startsWith("/")) return null;
        return "content:/" + rest;
    }

    /** 用 ContentResolver 读取 content:// 图片（设备媒体库的专辑封面走这条路） */
    private Bitmap fetchContentImage(String contentUri) {
        try (InputStream in = getContentResolver().openInputStream(Uri.parse(contentUri))) {
            Bitmap raw = BitmapFactory.decodeStream(in);
            if (raw == null) Log.w(TAG, "content 封面解码失败: " + contentUri);
            return raw;
        } catch (Exception e) {
            Log.w(TAG, "content 封面读取异常: " + contentUri + " -> " + e);
            return null;
        }
    }

    /**
     * 把 Capacitor 本地服务器的文件代理地址还原成本地文件路径。
     * 形如 http://localhost/_capacitor_file_/data/data/com.hutao.music/cache/hutao-art/5524.jpg
     * → /data/data/com.hutao.music/cache/hutao-art/5524.jpg。不是这个形式返回 null。
     */
    private String toLocalFilePath(String url) {
        if (url == null) return null;
        int idx = url.indexOf(CAPACITOR_FILE_PREFIX);
        if (idx < 0) return null;
        String path = url.substring(idx + CAPACITOR_FILE_PREFIX.length());
        if (!path.startsWith("/")) return null;
        return path;
    }

    /** 直接读本地文件里的图片（内嵌封面缓存走这条路） */
    private Bitmap fetchLocalImage(String path) {
        try {
            Bitmap raw = BitmapFactory.decodeFile(path);
            if (raw == null) Log.w(TAG, "本地封面解码失败: " + path);
            return raw;
        } catch (Exception e) {
            Log.w(TAG, "本地封面读取异常: " + path + " -> " + e);
            return null;
        }
    }

    /** 封面缩到通知尺寸上限以内：通知 largeIcon 用不到更大尺寸，省内存也避开 Binder 事务上限 */
    private Bitmap scaleDown(Bitmap src) {
        int max = NOTIF_ART_MAX_PX;
        int w = src.getWidth();
        int h = src.getHeight();
        if (w <= 0 || h <= 0 || (w <= max && h <= max)) {
            return src;
        }
        float ratio = (float) max / Math.max(w, h);
        Bitmap out = Bitmap.createScaledBitmap(src,
                Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)), true);
        if (out != src) src.recycle();
        return out;
    }

    /**
     * 供系统媒体 UI 自行取图的封面地址：把 http 升级成 https。
     *
     * 原因：系统若按 ART_URI / DISPLAY_ICON_URI 自己去拉图，走的是系统进程的明文流量策略，
     * http:// 会被直接拦掉，图标就取不到；换成 https 后各图床都能正常访问。
     *
     * @return https 形式的封面地址；没有封面时返回空串
     */
    private String coverUriForSystem() {
        String url = sCover == null ? "" : sCover;
        if (url.startsWith("http://")) return "https://" + url.substring("http://".length());
        return url;
    }

    /**
     * 生成会话专用的小封面（最长边 ≤ SESSION_ART_MAX_PX）。
     * 同一张图要塞进 MediaMetadata 的三个键（DISPLAY_ICON / ART / ALBUM_ART），
     * 必须压到足够小，否则整包 metadata 超出 Binder 事务上限会被系统丢掉。
     * 源图不会被回收（调用方还持有它）。
     *
     * @param src 通知用的大封面
     * @return 会话用的小封面；源图非法时返回 null
     */
    private Bitmap scaleForSession(Bitmap src) {
        int max = SESSION_ART_MAX_PX;
        int w = src.getWidth();
        int h = src.getHeight();
        if (w <= 0 || h <= 0) return null;
        if (w <= max && h <= max) {
            // 本来就够小，直接复用同一对象（coverBitmap 不会被回收，复用是安全的）
            return src;
        }
        float ratio = (float) max / Math.max(w, h);
        return Bitmap.createScaledBitmap(src,
                Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)), true);
    }

    /**
     * 由当前歌曲封面生成通知小图标（动态剪影图标）。
     *
     * 为什么不能直接把彩色封面塞进 setSmallIcon：
     * Android 5.0(Lollipop) 起，系统渲染通知小图标时只取图标的 alpha 通道当形状遮罩，
     * 再统一染成通知色；直接把彩色封面当小图标，用户看到的是一块纯色方块，完全认不出是哪首歌。
     * 所以这里自己把封面转成「亮度 → alpha」的单色剪影：暗部实心、亮部镂空，再裁成圆角，
     * 系统染色后就是这张封面的轮廓。配合通知右侧的彩色大图（setLargeIcon），
     * 大图看封面、小图标随歌曲变化。
     *
     * @param cover 当前歌曲封面位图
     * @return 生成的单色小图标；封面非法时返回 null（调用方回退到播放/暂停字形）
     */
    private Icon buildCoverSmallIcon(Bitmap cover) {
        if (cover == null) return null;
        int w = cover.getWidth();
        int h = cover.getHeight();
        if (w <= 0 || h <= 0) return null;
        // 中心裁成正方形：通知小图标是方的，直接缩放会把封面压扁
        int side = Math.min(w, h);
        Bitmap square = Bitmap.createBitmap(cover, (w - side) / 2, (h - side) / 2, side, side);
        // 尺寸取 96px：系统最终会缩到 24dp，起点大一点缩放后边缘才干净
        int size = 96;
        Bitmap scaled = Bitmap.createScaledBitmap(square, size, size, true);

        int[] px = new int[size * size];
        scaled.getPixels(px, 0, size, 0, 0, size, size);
        float radius = size * 0.22f;
        float half = size / 2f;
        for (int row = 0; row < size; row++) {
            for (int col = 0; col < size; col++) {
                int p = px[row * size + col];
                int r = (p >> 16) & 0xFF;
                int g = (p >> 8) & 0xFF;
                int b = p & 0xFF;
                // 亮度：0=纯黑 1=纯白
                float lum = (0.299f * r + 0.587f * g + 0.114f * b) / 255f;
                // 暗部实心、亮部镂空；下限 0.3 保证纯色封面也能看出是一张「图」而不是空图标
                float shape = 0.3f + 0.7f * (float) Math.pow(1f - lum, 1.5f);
                // 圆角：把方块裁圆，避免生硬的直角
                float dx = Math.max(Math.abs(col + 0.5f - half) - (half - radius), 0f);
                float dy = Math.max(Math.abs(row + 0.5f - half) - (half - radius), 0f);
                float dist = (float) Math.sqrt(dx * dx + dy * dy);
                float corner = dist <= 0f ? 1f : Math.max(0f, Math.min(1f, radius - dist));
                int alpha = (int) (shape * corner * 255f);
                // 保留原 RGB：系统染色时会被覆盖；个别不做染色的 ROM 上仍能看出封面原色
                px[row * size + col] = (alpha << 24) | (p & 0x00FFFFFF);
            }
        }
        Bitmap iconBmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        iconBmp.setPixels(px, 0, size, 0, 0, size, size);
        return Icon.createWithBitmap(iconBmp);
    }

    /**
     * 当前该用的小图标：有封面用封面剪影（每首歌都不同），没封面用播放/暂停字形。
     *
     * @return 通知小图标
     */
    private Icon currentSmallIcon() {
        if (coverSmallIcon != null) return coverSmallIcon;
        return Icon.createWithResource(this, sPlaying ? R.drawable.ic_media_pause : R.drawable.ic_media_play);
    }

    @Override
    public void onDestroy() {
        // 先收起原子岛/胶囊：服务销毁后系统若继续保留岛，会显示过期歌曲且无法操作。
        // 1.1.2：这里传 true，销毁时用 operation=2 兜底清掉系统侧可能残留的旧岛；
        // 用户主动关开关走的是 publishSuperx 里的 false 分支，只 cancel 不补发。
        try {
            endSuperxQuietly(true);
        } catch (Exception ignored) {
            // 收尾失败不影响后续释放
        }
        // 【1.7.4 新增】清空静态播放状态：服务没了就没有「可播放的歌」了，
        // 原生侧据此把后台保活音轨收掉，避免服务已死却还占着音频通道耗电。
        sTitle = "";
        sArtist = "";
        sAlbum = "";
        sPlaying = false;
        sInterrupted = false;
        sAudible = false;
        sEnded = false;
        MusicControlPlugin.onPlaybackIntentChanged();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        coverExecutor.shutdownNow();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
