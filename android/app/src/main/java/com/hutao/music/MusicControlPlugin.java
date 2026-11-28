package com.hutao.music;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

/**
 * 播放控制桥接插件：网页 <-> Android 系统播控（通知栏/锁屏）的唯一通道。
 *
 * 为什么需要它：
 * Capacitor 的 WebView 不会把 navigator.mediaSession 接到 Android 平台的 MediaSession，
 * 因此网页里设置的锁屏信息不会变成通知栏的播放控制条。本插件补上这条链路：
 * - JS → 原生：updateState 推送 歌名/歌手/专辑/封面/是否播放/进度，由
 *   MediaPlaybackService 渲染 MediaStyle 通知；stop 在停止播放时收起常驻通知。
 * - 原生 → JS：dispatchToWeb 调用网页里注册的 window.__hutaoMediaCmd(cmd, arg)，
 *   由前端把命令交给 pinia store 执行（真正的音频只在 WebView 中）。
 * 原生 → JS 直接用 Bridge.eval 注入脚本，不依赖 Capacitor 的事件监听机制，
 * 即使 App 冷启动、前端插件包装尚未就绪也不会丢命令（函数未定义时网页自行忽略）。
 */
@CapacitorPlugin(name = "MusicControl")
public class MusicControlPlugin extends Plugin {

    /** 当前实例：通知按钮的 PendingIntent 回到 Service 后，需要它把命令注入 WebView */
    private static volatile MusicControlPlugin instance;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    // 网页音频之外再持有一份焦点请求：WebView 只负责暂停媒体，无法可靠通知前端何时应续播。
    // 瞬时丢失保留请求，AUDIOFOCUS_GAIN 时再恢复；永久丢失立即放弃，避免抢走其他应用的声音。
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private boolean playbackActive = false;
    private boolean audioFocusGranted = false;
    private boolean audioFocusDelayed = false;

    // ===== 等待打断方结束的原生看门狗 =====
    // 为什么放原生：切到别的应用后 WebView 的 JS 定时器会被 Chromium 强力节流，
    // 厂商还可能冻结渲染进程，前端 1 秒轮询在后台根本不跑，导致"对方结束后不会
    // 自动续播、要切回来才行"。原生 Handler 只依赖进程存活；本应用播放期间持有
    // 前台服务（通知栏），进程不会被回收，轮询在后台照常工作。
    // 为什么轮询而不是等焦点回调：本应用正常播放期间焦点条目由 Chromium 持有，
    // 被打断时条目被系统移除，打断方释放焦点后系统不会再通知本应用。
    // 为什么静默确认 5 秒：信息流应用两条视频之间会短暂停播（1~3 秒），
    // 立即续播会在用户刷视频的间隙反复抢播；持续静默满 5 秒才认定"对方真的结束了"。
    private static final long RESUME_WATCH_INTERVAL_MS = 1000;
    private static final long RESUME_WATCH_SILENCE_MS = 5000;
    private boolean resumeWatchRunning = false;
    private long resumeWatchSilenceStart = 0;
    private final Runnable resumeWatchRunnable = this::resumeWatchTick;
    private final AudioManager.OnAudioFocusChangeListener audioFocusListener = focusChange -> {
        boolean granted = focusChange == AudioManager.AUDIOFOCUS_GAIN;
        boolean transientLoss = focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK;
        synchronized (this) {
            if (!granted) {
                audioFocusGranted = false;
                if (transientLoss) {
                    // 保留延迟获焦资格：电话结束后系统会主动归还焦点，不需要前端定时抢焦点。
                    audioFocusDelayed = true;
                } else {
                    audioFocusDelayed = false;
                    playbackActive = false;
                    abandonAudioFocusLocked();
                }
            } else {
                if (!playbackActive) return;
                audioFocusGranted = true;
                audioFocusDelayed = false;
            }
        }
        // 是否真正暂停由 WebView 的媒体 pause 事件判断；焦点回调本身只负责通知前端，
        // 避免 Chromium 申请自己的焦点时把这次交接误判成外部中断并强制暂停。
        JSObject arg = new JSObject();
        arg.put("granted", granted);
        arg.put("transient", granted || transientLoss);
        dispatchToWeb("audioFocusChange", arg);
    };

    @Override
    public void load() {
        instance = this;
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            playbackActive = false;
            abandonAudioFocusLocked();
        }
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    /**
     * 播放前申请音频焦点，主动暂停时释放。
     * granted=true 可立即 play；delayed=true 表示电话/其他应用仍占焦点，等原生 audioFocusChange 回调。
     */
    @PluginMethod
    public void setPlaybackActive(PluginCall call) {
        boolean active = bool(call, "active");
        JSObject result = new JSObject();
        synchronized (this) {
            if (!active) {
                playbackActive = false;
                audioFocusGranted = false;
                audioFocusDelayed = false;
                // 用户主动暂停：续播意图随前端 clearInterruptionResume 一并取消，看门狗同步停止
                stopResumeWatchLocked();
                abandonAudioFocusLocked();
                result.put("granted", false);
                result.put("delayed", false);
                call.resolve(result);
                return;
            }

            playbackActive = true;
            // 本会话的焦点请求仍在系统排队（delayed）或已持有时，绝不能再重复申请：
            // 音频焦点按"请求"隔离而非按应用隔离，同一应用里的第二次 requestAudioFocus
            // 会把前一个监听器顶掉。WebView 恢复播放时 Chromium 也会自己申请焦点，
            // 这里若再申请一次就会把 Chromium 顶掉，系统随即把刚恢复播放的媒体元素
            // 又暂停——这正是"中断恢复后马上又暂停"的根源。
            // 请求对象非空说明焦点仍在本会话手里，等系统回调（AUDIOFOCUS_GAIN）即可。
            if (audioFocusRequest != null) {
                result.put("granted", audioFocusGranted);
                result.put("delayed", audioFocusDelayed);
                call.resolve(result);
                return;
            }
            // 走到这里说明请求对象已被放弃（永久丢失/用户暂停），重新申请是必要的：
            // 上次延迟获焦可能只是 WebView 自身焦点交接留下的旧状态；用户再次播放时重新请求，
            // 电话已结束就能立即获焦，真正仍在通话中时系统会继续返回 delayed。
            if (audioManager == null) {
                audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            }
            int status;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest == null) {
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_MEDIA)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                    .build())
                            .setWillPauseWhenDucked(true)
                            .setAcceptsDelayedFocusGain(true)
                            .setOnAudioFocusChangeListener(audioFocusListener)
                            .build();
                }
                status = audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                // API 24/25 没有延迟获焦 API，使用兼容的旧式请求。
                status = audioManager.requestAudioFocus(audioFocusListener,
                        AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            }

            audioFocusGranted = status == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            audioFocusDelayed = status == AudioManager.AUDIOFOCUS_REQUEST_DELAYED;
            if (status == AudioManager.AUDIOFOCUS_REQUEST_FAILED) {
                // 申请失败说明系统没有为本请求建立排队条目，必须置空对象：
                // 否则非空对象会让后续播放一直走"跳过申请"分支，永远拿不到焦点。
                // 置空后下次播放会重新走完整申请流程。
                audioFocusRequest = null;
                playbackActive = false;
            }
            result.put("granted", audioFocusGranted);
            result.put("delayed", audioFocusDelayed);
            call.resolve(result);
        }
    }

    /**
     * 查询当前是否有其他应用正在占用媒体音频（本应用媒体处于暂停态时调用才有意义）。
     * 用途：自动续播前的安全检查。后台冻结（vivo 等厂商会冻结后台进程）会导致
     * 音频焦点回调丢失，前端的"已获焦"标志不可信；此时以系统真实播放状态为准：
     * - 没有其他应用出声 → 焦点事实上已归还，可以安全续播；
     * - 仍有应用在出声（通话/其他视频音乐）→ 不能抢回焦点，等对方结束后再续播。
     * 检测项：isMusicActive()（STREAM_MUSIC 上有活跃播放）+ 通话模式（getMode() != NORMAL）。
     */
    @PluginMethod
    public void isOtherAppPlaying(PluginCall call) {
        try {
            if (audioManager == null) {
                audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            }
            boolean playing = audioManager.isMusicActive()
                    || audioManager.getMode() != AudioManager.MODE_NORMAL;
            JSObject result = new JSObject();
            result.put("playing", playing);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("isOtherAppPlaying failed: " + e.getMessage());
        }
    }

    /**
     * 启动"等待打断方结束"的原生看门狗：每秒查询系统真实播放状态，
     * 打断方停止出声且持续静默满 5 秒后，向网页派发 granted=true 的焦点回调，
     * 由前端既有的门控恢复流程自动续播——全程无需用户切回应用。
     * 查询失败时保守当作"仍有人播放"，下一轮再试。
     * 停止时机：前端清除续播意图（用户暂停/切歌/播完/恢复成功）时调用 stopResumeWatch，
     * 或本方法派发恢复回调后自行停止。
     */
    @PluginMethod
    public void startResumeWatch(PluginCall call) {
        synchronized (this) {
            if (audioManager == null) {
                audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            }
            resumeWatchRunning = true;
            resumeWatchSilenceStart = 0;
            mainHandler.removeCallbacks(resumeWatchRunnable);
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
        }
        call.resolve();
    }

    /** 停止看门狗：用户主动暂停、切歌、恢复成功等场景由前端调用 */
    @PluginMethod
    public void stopResumeWatch(PluginCall call) {
        stopResumeWatchLocked();
        call.resolve();
    }

    // 停止看门狗并清掉静默计时；调用方若已持有 this 锁则直接复用
    private void stopResumeWatchLocked() {
        resumeWatchRunning = false;
        resumeWatchSilenceStart = 0;
        mainHandler.removeCallbacks(resumeWatchRunnable);
    }

    // 看门狗每秒执行一次：有人在播则重新计时静默，静默满 5 秒即派发恢复
    private void resumeWatchTick() {
        synchronized (this) {
            if (!resumeWatchRunning) return;
        }
        boolean otherPlaying;
        try {
            otherPlaying = audioManager.isMusicActive()
                    || audioManager.getMode() != AudioManager.MODE_NORMAL;
        } catch (Exception e) {
            otherPlaying = true; // 查询失败保守等待，下一轮再试
        }
        if (otherPlaying) {
            synchronized (this) {
                resumeWatchSilenceStart = 0;
            }
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
            return;
        }
        long silenceStart;
        synchronized (this) {
            if (resumeWatchSilenceStart == 0) resumeWatchSilenceStart = SystemClock.elapsedRealtime();
            silenceStart = resumeWatchSilenceStart;
        }
        if (SystemClock.elapsedRealtime() - silenceStart < RESUME_WATCH_SILENCE_MS) {
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
            return;
        }
        // 持续静默满 5 秒：打断方确认结束。派发 granted=true 让前端走门控恢复，
        // 门控里的 isOtherAppPlaying 会再做一次最终确认，避免派发与恢复之间的竞态。
        synchronized (this) {
            stopResumeWatchLocked();
        }
        JSObject arg = new JSObject();
        arg.put("granted", true);
        arg.put("transient", true);
        dispatchToWeb("audioFocusChange", arg);
    }

    // 同步释放本插件持有的焦点；调用方必须已持有 this 锁，避免与焦点回调并发破坏状态。
    private void abandonAudioFocusLocked() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest != null) audioManager.abandonAudioFocusRequest(audioFocusRequest);
            } else {
                audioManager.abandonAudioFocus(audioFocusListener);
            }
        } catch (Exception ignored) {
            // 系统音频服务异常时只释放本地状态，不影响网页暂停。
        }
        audioFocusRequest = null;
    }

    /**
     * 推送播放状态并刷新通知栏控制条（同时确保前台服务已启动）。
     * 参数：title / artist / album / cover（http(s) 绝对地址）/ playing（布尔）/ position（秒）
     *      / duration（秒，1.1.0 新增：用于系统媒体面板与原子岛的总时长）
     *      / superxEnabled（布尔，1.1.0 新增：vivo 原子岛开关，缺省视为开）。
     *      / ended（布尔，1.2.1 新增：自然播完，用于系统 STOPPED 状态，缺省为 false）。
     * 新增参数都可选：旧版网页不传时按保守默认值处理，不会抛异常。
     */
    @PluginMethod
    public void updateState(PluginCall call) {
        try {
            MediaPlaybackService.pushState(getContext(),
                    str(call, "title"), str(call, "artist"), str(call, "album"),
                    str(call, "cover"), bool(call, "playing"), secondsToMs(call),
                    secondsOf(call, "duration"), boolDefaultTrue(call, "superxEnabled"),
                    bool(call, "ended"));
            call.resolve(new JSObject());
        } catch (Exception e) {
            call.reject("updateState failed: " + e.getMessage());
        }
    }

    /** 停止播放：收起常驻通知并释放唤醒锁（服务随之退出前台状态） */
    @PluginMethod
    public void stop(PluginCall call) {
        try {
            getContext().stopService(new Intent(getContext(), MediaPlaybackService.class));
            call.resolve(new JSObject());
        } catch (Exception e) {
            call.reject("stop failed: " + e.getMessage());
        }
    }

    private static String str(PluginCall call, String key) {
        String v = call.getString(key);
        return v == null ? "" : v;
    }

    private static boolean bool(PluginCall call, String key) {
        Boolean v = call.getBoolean(key, Boolean.FALSE);
        return v != null && v;
    }

    /** 前端传秒（与 audio.currentTime 一致），原生进度用毫秒 */
    private static long secondsToMs(PluginCall call) {
        Double v = call.getDouble("position", 0d);
        return v == null ? 0L : (long) (v * 1000L);
    }

    /**
     * 读取「时长」类参数（单位秒）并转毫秒。
     * 网页在拿到 metadata 前 audio.duration 是 Infinity/NaN，
     * 直接强转会变成 Long.MAX_VALUE 让系统显示离谱总时长，这里统一过滤为 0（未知）。
     */
    private static long secondsOf(PluginCall call, String key) {
        Double v = call.getDouble(key, 0d);
        if (v == null || v.isNaN() || v.isInfinite() || v <= 0) return 0L;
        return (long) (v * 1000L);
    }

    /** 缺省为 true 的布尔开关：前端不传时保持默认开启的行为 */
    private static boolean boolDefaultTrue(PluginCall call, String key) {
        Boolean v = call.getBoolean(key, Boolean.TRUE);
        return v == null || v;
    }

    /**
     * 原生 → JS：把通知按钮 / 锁屏 / 线控 / 音频焦点命令注入网页执行。
     * @param cmd play | pause | playPause | next | prev | seek | audioFocusChange
     * @param arg 数字位置，或原生构造的 JSObject（只含布尔值，不拼接外部字符串）
     */
    public static void dispatchToWeb(String cmd, long arg) {
        dispatchToWeb(cmd, Long.toString(arg));
    }

    public static void dispatchToWeb(String cmd) {
        dispatchToWeb(cmd, 0);
    }

    // 焦点回调参数由原生 JSObject 生成；命令名仍走白名单，避免网页注入。
    public static void dispatchToWeb(String cmd, JSObject arg) {
        MusicControlPlugin p = instance;
        if (p == null || p.getBridge() == null) return;
        final String js = "window.__hutaoMediaCmd&&window.__hutaoMediaCmd(\"" + safeCmd(cmd) + "\"," + arg + ")";
        p.mainHandler.post(() -> {
            try {
                p.getBridge().eval(js, null);
            } catch (Exception ignored) {
                // WebView 已销毁等场景：命令丢弃，前端下次同步状态时会自动纠正
            }
        });
    }

    // 公共注入入口：只接受数字或原生 JSON，拒绝任意字符串参数。
    private static void dispatchToWeb(String cmd, String safeArg) {
        MusicControlPlugin p = instance;
        if (p == null || p.getBridge() == null) return;
        final String js = "window.__hutaoMediaCmd&&window.__hutaoMediaCmd(\"" + safeCmd(cmd) + "\"," + safeArg + ")";
        p.mainHandler.post(() -> {
            try {
                p.getBridge().eval(js, null);
            } catch (Exception ignored) {
                // WebView 已销毁等场景：命令丢弃，前端下次同步状态时会自动纠正
            }
        });
    }

    /** 命令白名单：非法值降级为 noop，绝不拼进 eval 脚本 */
    private static String safeCmd(String cmd) {
        switch (cmd) {
            case "play":
            case "pause":
            case "playPause":
            case "next":
            case "prev":
            case "seek":
            case "audioFocusChange":
                return cmd;
            default:
                return "noop";
        }
    }
}
