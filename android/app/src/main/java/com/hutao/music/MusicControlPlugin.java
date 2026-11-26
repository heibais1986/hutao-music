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
        if (!granted) {
            // 不等待可能被后台冻结的 WebView：原生先立刻把通知/媒体会话改成暂停态。
            MediaPlaybackService.pushInterruptedState(getContext());
        }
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
                abandonAudioFocusLocked();
                result.put("granted", false);
                result.put("delayed", false);
                call.resolve(result);
                return;
            }

            playbackActive = true;
            if (audioFocusGranted) {
                result.put("granted", true);
                result.put("delayed", false);
                call.resolve(result);
                return;
            }
            if (audioFocusDelayed) {
                result.put("granted", false);
                result.put("delayed", true);
                call.resolve(result);
                return;
            }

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
            if (status == AudioManager.AUDIOFOCUS_REQUEST_FAILED) playbackActive = false;
            result.put("granted", audioFocusGranted);
            result.put("delayed", audioFocusDelayed);
            call.resolve(result);
        }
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
