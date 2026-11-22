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
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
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

    // ---- JS 推送的播放状态（静态缓存：服务被 START_STICKY 重建后仍保留最近一次状态）----
    private static volatile String sTitle = "";
    private static volatile String sArtist = "";
    private static volatile String sAlbum = "";
    private static volatile String sCover = "";
    private static volatile boolean sPlaying = false;
    private static volatile long sPositionMs = 0;

    private PowerManager.WakeLock wakeLock;
    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private boolean foregroundStarted = false;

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

    /** 构建 MediaStyle 通知：歌曲信息 + 封面 + 上一首/播放暂停/下一首 */
    private Notification buildNotification() {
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

    /** 把 JS 推送的状态同步到媒体会话（决定锁屏/系统媒体面板的标题、封面与按钮可用性） */
    private void syncSessionState() {
        if (mediaSession == null) return;

        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, sTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, sArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, sAlbum)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, -1L); // 长度由网页掌握，不猜测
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
     */
    public static void pushState(Context ctx, String title, String artist, String album,
                                 String cover, boolean playing, long positionMs) {
        sTitle = title == null ? "" : title;
        sArtist = artist == null ? "" : artist;
        sAlbum = album == null ? "" : album;
        sCover = cover == null ? "" : cover;
        sPlaying = playing;
        sPositionMs = positionMs;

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
