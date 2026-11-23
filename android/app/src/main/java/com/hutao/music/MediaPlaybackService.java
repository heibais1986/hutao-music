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
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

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

    // ---- vivo 原子通知 / 原子岛（OriginOS「superx」协议，文档 dev.vivo.com.cn doc/896）----
    // 协议要求：把 notification.superx.* 系列字段作为 Bundle extras 挂在「普通通知」上，
    // 再用 NotificationManager.notify 发出即可，不需要额外的系统库或依赖。
    // 系统若识别就渲染成原子岛/胶囊/大卡，不识别则只当普通通知显示 —— 因此零风险回退。
    // 关键实现选择（参考 MeloX / AMI 社区实践）：扩展字段挂在已有的 MediaStyle 通知上，
    // 不另开一个通知 ID，避免用户看到两条播放通知。
    private static final String SUPERX_TAG = "VIVO_SUPERX_TAG"; // 官方约定的固定 tag，用于精确取消
    private static final String K_OP        = "notification.superx.operation"; // 0创建 1更新 2结束
    private static final String K_SHOW      = "notification.superx.showNotify"; // 失败时是否回退普通通知
    private static final String K_TEMPLATE  = "notification.superx.template"; // 大卡/小卡模板类型
    private static final String K_BASE      = "notification.superx.baseInfos";
    // infos 是「强调模板(template=1)」专用的扩展区；我们用基础模板(4)，
    // 只填 baseInfos，故这里保留常量作为协议说明，不再下发该字段
    private static final String K_INFOS     = "notification.superx.infos";
    private static final String K_SHORT     = "notification.superx.shortInfos";
    private static final String K_CAPSULE   = "notification.superx.capsule";
    private static final String K_ISLAND    = "notification.superx.island";
    private static final String K_CLICK     = "notification.superx.clickResp";
    private static final String K_SCENE     = "notification.superx.scene";
    private static final String K_DISPLAYS  = "notification.superx.displays";
    private static final String K_SOUND     = "notification.superx.sound"; // 官方默认 true 会响铃，必须显式关掉
    private static final String K_KEEP      = "notification.superx.keepDuration";
    private static final String K_SEQ       = "notification.superx.changedRecord"; // 更新序号，旧序号会被系统丢弃

    // 子 Bundle 内部字段名：文档 2.4/2.2/2.3 章节里这些键是「带完整前缀的点号名」，
    // 必须原样使用（baseInfos/shortInfos/capsule 前缀为 notification.superx.，
    // 而原子岛字段前缀是 island.superx.，文档原文如此，照抄最安全）
    private static final String KI_BASE_ICON    = "notification.superx.baseInfos.icon";
    private static final String KI_BASE_TITLE   = "notification.superx.baseInfos.title";
    private static final String KI_BASE_CONTENT = "notification.superx.baseInfos.content";
    private static final String KI_BASE_SUBINFO = "notification.superx.baseInfos.subInfo"; // 1=文本
    private static final String KI_BASE_SUBTEXT = "notification.superx.baseInfos.subText";
    private static final String KI_CAP_STATE    = "notification.superx.capsule.state"; // 1=展示
    private static final String KI_CAP_ICON     = "notification.superx.capsule.icon";
    private static final String KI_CAP_CONTENT  = "notification.superx.capsule.content";
    private static final String KI_SHORT_IMAGE  = "notification.superx.shortInfos.image";
    private static final String KI_SHORT_CLICK  = "notification.superx.shortInfos.imageClickResp";
    private static final String KI_SHORT_DESC   = "notification.superx.shortInfos.describeShort";
    private static final String KI_SHORT_CORE   = "notification.superx.shortInfos.coreInfoShort";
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

    // 触点位掩码：0x001 通知 + 0x100 状态栏（原子岛/胶囊所在触点）。
    // 不开锁屏：锁屏已有系统 MediaStyle 播放控件，再叠一张原子卡会重复；
    // 也不开桌面组件/熄屏/魔盒/小v建议，避免越界展示被系统判定异常
    private static final int SUPERX_DISPLAYS = 0x001 | 0x100;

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
    private String superxSignature = ""; // 上一次发出的内容签名（不含进度）
    private long superxChangedRecord = 0; // 递增序号，配合 changedRecord 丢弃乱序更新
    private long superxLastPushAt = 0;
    // 是否已向系统注册过原子通知：决定本次该发 operation=0 还是 1
    private boolean superxActive = false;

    // 封面：JS 只给 URL，图片在原生下载并缓存到内存（单线程串行拉取，避免切歌时并发堆积）
    private final ExecutorService coverExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Bitmap coverBitmap;
    private String coverLoadedUrl; // 已完成（成功或失败）的封面地址，避免同一地址反复重试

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
            public void onPlay() { MusicControlPlugin.dispatchToWeb("play"); }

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
        // startForegroundService 之后必须调用 startForeground，重复调用幂等：
        // 既避免系统 5 秒超时崩溃，也顺带把通知内容更新到最新
        startForegroundCompat(buildNotification());
        return START_STICKY;
    }

    /** 按 SDK 版本选择带/不带前台服务类型的 startForeground（mediaPlayback 类型要求 API 29+） */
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
     * 构建 MediaStyle 通知：歌曲信息 + 封面 + 上一首/播放暂停/下一首，
     * 并在 vivo 机型上附带原子通知/原子岛扩展字段（同一个通知、同一个 ID，不会变成两条）。
     */
    private Notification buildNotification() {
        // 先算一次原子通知状态：vivo 协议要求扩展字段随普通通知一起 notify，
        // 因此这里在 build 之前决定本次是「创建 / 更新 / 结束」
        Bundle superx = null;
        try {
            superx = superxExtrasForCurrentState();
        } catch (Exception ignored) {
            // 协议字段异常时宁可不显示岛，也绝不影响通知栏播控
            superx = null;
        }

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = newBaseBuilder()
                .setSmallIcon(R.drawable.ic_media_play)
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

        // 原子通知扩展字段挂在同一个通知上：非 vivo / 关闭开关时为 null，完全不改动 1.0.9 的行为
        if (superx != null) {
            builder.setExtras(superx);
        }

        return builder.build();
    }

    /** Notification.Builder 的版本兼容入口（API 26+ 必须带 channel） */
    @SuppressWarnings("deprecation")
    private Notification.Builder newBaseBuilder() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return new Notification.Builder(this, CHANNEL_ID);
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
        return isVivoRom() && sSuperxEnabled && !sTitle.isEmpty();
    }

    /**
     * 构造原子通知 Bundle（官方 3.1 本地创建示例的形态）：
     * 核心字段 + baseInfos（大卡基础区）+ shortInfos（小卡）+ capsule（状态栏胶囊）+ island（原子岛）。
     * 采用「基础模板 4」：文档要求 template=4 时 baseInfos.subInfo 必选，这里用 subInfo=1 展示文本。
     * 原子岛右侧用「律动动画」（rightTemplate=1，不需要传资源），播放/暂停由 waveState 控制，
     * 正好对应灵动岛式的音频可视化；左侧为应用图标 + 歌名。
     */
    private Bundle buildSuperxExtras(int operation) {
        Bundle b = new Bundle();
        b.putInt(K_OP, operation);
        // 失败回退成普通通知：必须 true，本通知本身就是前台服务通知，不能被系统吞掉
        b.putBoolean(K_SHOW, true);
        b.putInt(K_TEMPLATE, 4); // 基础模板
        b.putString(K_SCENE, SUPERX_SCENE);
        b.putInt(K_DISPLAYS, SUPERX_DISPLAYS);
        // sound 默认 true，会在每次创建时响铃 —— 播放音乐时绝不能再响一次通知音
        b.putBoolean(K_SOUND, false);
        // changedRecord 递增：系统按它丢弃乱序的旧更新
        b.putInt(K_SEQ, (int) (superxChangedRecord & 0x7fffffff));
        b.putParcelable(K_CLICK, contentPendingIntent());
        if (operation == 2) {
            b.putInt(K_KEEP, SUPERX_KEEP_SECONDS); // 结束即收起，不留存档卡
        }

        // 大卡基础区
        Bundle base = new Bundle();
        base.putParcelable(KI_BASE_ICON, appIcon());
        base.putCharSequence(KI_BASE_TITLE, sTitle);
        base.putCharSequence(KI_BASE_CONTENT, sArtist.isEmpty() ? "胡桃音悦" : sArtist);
        base.putInt(KI_BASE_SUBINFO, 1); // 文本辅助区
        base.putCharSequence(KI_BASE_SUBTEXT, superxSubText());
        b.putBundle(K_BASE, base);

        // 小卡 / OriginB 锁屏：image 与 imageClickResp 是必选项，用封面（无封面回退应用图标）
        Bundle shortB = new Bundle();
        shortB.putParcelable(KI_SHORT_IMAGE, coverIcon());
        shortB.putParcelable(KI_SHORT_CLICK, contentPendingIntent());
        shortB.putCharSequence(KI_SHORT_DESC, sArtist.isEmpty() ? "胡桃音悦" : sArtist);
        shortB.putCharSequence(KI_SHORT_CORE, sTitle);
        b.putBundle(K_SHORT, shortB);

        // 状态栏胶囊（不支持岛的设备取这里作为触点）
        Bundle cap = new Bundle();
        cap.putInt(KI_CAP_STATE, 1);
        cap.putParcelable(KI_CAP_ICON, appIcon());
        cap.putCharSequence(KI_CAP_CONTENT, sTitle);
        b.putBundle(K_CAPSULE, cap);

        // 原子岛（支持岛的设备取这里作为触点）
        Bundle left = new Bundle();
        left.putParcelable(KI_LEFT_ICON, appIcon());
        left.putCharSequence(KI_LEFT_CONTENT, sTitle);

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

    /** 大卡辅助文本：暂停状态 + 时长/进度提示，岛收起后小卡也能看出当前状态 */
    private String superxSubText() {
        if (!sPlaying) return "已暂停";
        if (sDurationMs > 0 && sPositionMs > 0) {
            return fmtTime(sPositionMs) + " / " + fmtTime(sDurationMs);
        }
        return "正在播放";
    }

    /** 毫秒转 mm:ss（超过一小时显示 hh:mm:ss），与网页时间展示一致 */
    private static String fmtTime(long ms) {
        long total = ms / 1000;
        long h = total / 3600;
        long m = (total % 3600) / 60;
        long s = total % 60;
        if (h > 0) return String.format(Locale.ROOT, "%d:%02d:%02d", h, m, s);
        return String.format(Locale.ROOT, "%02d:%02d", m, s);
    }

    /** 应用图标：岛/胶囊/大卡都用它作为来源标识 */
    private Icon appIcon() {
        return Icon.createWithResource(this, R.mipmap.ic_launcher);
    }

    /** 原子岛小卡图：优先已下载的封面（与通知 largeIcon 同一份，不再额外请求网络），否则应用图标 */
    private Icon coverIcon() {
        Bitmap bmp = coverBitmap;
        if (bmp != null && !bmp.isRecycled()) {
            try {
                return Icon.createWithBitmap(bmp);
            } catch (Exception ignored) {
                // 极端情况（bitmap 已被系统回收）回退应用图标
            }
        }
        return appIcon();
    }

    /** 点击岛/卡/胶囊统一回主界面（与通知 contentIntent 同 requestCode，复用同一 PendingIntent） */
    private PendingIntent contentPendingIntent() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 15, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /**
     * 把原子通知生命周期推进到最新状态，返回应挂在通知上的 extras（不需要携带时返回 null）。
     *
     * 逻辑：
     * 1) 内容签名 = 歌名|歌手|播放状态（不含进度，避免每秒重建岛动画）；
     * 2) 签名未变且距上次推送不足 SUPERX_MIN_INTERVAL_MS → 返回上一次的 extras，operation 固定为 1（更新），
     *    让 MediaStyle 通知照常刷新，但不再打扰系统；
     * 3) 未注册过（superxActive=false）→ operation=0 创建；已注册 → operation=1 更新；
     * 4) 不需要展示（关开关/切到无歌曲/非 vivo）而此前注册过 → operation=2 结束一次。
     */
    private Bundle superxExtrasForCurrentState() {
        if (!superxWanted()) {
            if (!superxActive) return null;
            // 此前展示过：发一次「结束」把它收起，随后状态复位
            superxActive = false;
            superxOperation = 2;
            superxChangedRecord++;
            superxSignature = "";
            superxLastPushAt = 0;
            return buildSuperxExtras(2);
        }

        String signature = sTitle + "|" + sArtist + "|" + sPlaying;
        long now = System.currentTimeMillis();
        if (superxActive && signature.equals(superxSignature)
                && now - superxLastPushAt < SUPERX_MIN_INTERVAL_MS
                && superxOperation == 1) {
            // 10 秒内内容没变化：沿用「更新」标记即可，通知本身仍会重建（按钮/进度需要）
            return buildSuperxExtras(1);
        }

        int operation = superxActive ? 1 : 0;
        superxActive = true;
        superxOperation = operation;
        superxSignature = signature;
        superxLastPushAt = now;
        superxChangedRecord++;
        return buildSuperxExtras(operation);
    }

    /**
     * 服务销毁时收起原子岛/胶囊。
     * 官方文档给的结束路径有两条：operation=2 再 notify，或 cancel("VIVO_SUPERX_TAG", id)。
     * 这里两条都走但都不再新建通知：
     * - 我们的原子扩展一直挂在同一条前台通知上，通知被移除时岛随之消失（销毁阶段再发一条
     *   新通知会在通知栏留下「已停止播放」的残留，故不做）；
     * - 补一次带 SUPERX_TAG 的 cancel 覆盖「系统按 tag 记录原子通知」的情况，
     *   id 相同、tag 不匹配时该调用无副作用。
     */
    private void endSuperxQuietly() {
        superxActive = false;
        superxOperation = -1;
        superxSignature = "";
        superxLastPushAt = 0;
        if (notificationManager == null) return;
        try {
            notificationManager.cancel(SUPERX_TAG, NOTIFICATION_ID);
        } catch (Exception ignored) {
            // 收尾阶段任何异常都不该让进程崩溃
        }
    }

    /** 把 JS 推送的状态同步到媒体会话（决定锁屏/系统媒体面板的标题、封面与按钮可用性） */
    private void syncSessionState() {
        if (mediaSession == null) return;

        // 总时长：JS 在 loadedmetadata 后传来真实毫秒数；拿不到时才回退 -1（未知长度），
        // 之前恒为 -1 会让系统媒体面板/原子岛的进度环无法显示总时长
        long duration = sDurationMs > 0 ? sDurationMs : -1L;

        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, sTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, sArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, sAlbum)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (coverBitmap != null) {
            md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverBitmap);
        }
        mediaSession.setMetadata(md.build());

        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY
                        | PlaybackState.ACTION_PAUSE
                        | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT
                        | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_SEEK_TO)
                .setState(sPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        sPositionMs, 1.0f)
                .build());
    }

    /**
     * JS → 原生：更新通知内容。
     * 先写静态字段，再通过 startForegroundService 触发 onStartCommand 统一刷新，
     * 服务尚未启动时也会顺便把它拉起。
     *
     * durationMs / superxEnabled 为 1.1.0 新增参数：
     * 前者是歌曲总时长（毫秒，<=0 表示网页还没拿到 metadata），后者是原子岛开关。
     * 前端保持向后兼容：老参数含义不变，新参数缺省时取保守默认值。
     */
    public static void pushState(Context ctx, String title, String artist, String album,
                                 String cover, boolean playing, long positionMs,
                                 long durationMs, boolean superxEnabled) {
        sTitle = title == null ? "" : title;
        sArtist = artist == null ? "" : artist;
        sAlbum = album == null ? "" : album;
        sCover = cover == null ? "" : cover;
        sPlaying = playing;
        sPositionMs = positionMs;
        sDurationMs = durationMs;
        sSuperxEnabled = superxEnabled;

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

    /** 服务在运行时收到状态推送以外的刷新需求时，主动更新已显示的通知 */
    private void notifyNow() {
        if (!foregroundStarted || notificationManager == null) return;
        try {
            notificationManager.notify(NOTIFICATION_ID, buildNotification());
        } catch (Exception ignored) {
            // 通知渠道被用户关闭等情况：忽略，不影响播放
        }
    }

    /** 后台拉取封面；无论成功失败都记录地址，防止断网时对同一地址反复请求 */
    private void loadCoverAsync(final String coverUrl) {
        if (coverUrl == null || coverUrl.isEmpty() || coverUrl.equals(coverLoadedUrl)) return;
        coverExecutor.execute(() -> {
            Bitmap bmp = null;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(coverUrl).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(8000);
                conn.setInstanceFollowRedirects(true);
                // 与网页端 no-referrer 行为保持一致，避免部分封面 CDN 因 Referer 拒绝
                conn.setRequestProperty("Referer", "");
                conn.connect();
                try (InputStream in = conn.getInputStream()) {
                    Bitmap raw = BitmapFactory.decodeStream(in);
                    bmp = raw == null ? null : scaleDown(raw);
                }
            } catch (Exception ignored) {
                // 拉取失败：保持无封面显示，不影响播控
            } finally {
                if (conn != null) conn.disconnect();
            }
            final Bitmap result = bmp;
            mainHandler.post(() -> {
                coverLoadedUrl = coverUrl;
                coverBitmap = result; // 失败置 null，切歌时不残留上一首封面
                syncSessionState();
                notifyNow();
            });
        });
    }

    /** 封面缩到 512px 以内：通知 largeIcon 用不到更大尺寸，省内存也避开 OEM 限制 */
    private Bitmap scaleDown(Bitmap src) {
        int max = 512;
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

    @Override
    public void onDestroy() {
        // 先收起原子岛/胶囊：服务销毁后系统若继续保留岛，会显示过期歌曲且无法操作
        try {
            endSuperxQuietly();
        } catch (Exception ignored) {
            // 收尾失败不影响后续释放
        }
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
