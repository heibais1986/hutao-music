package com.hutao.music;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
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
    // 焦点请求代次：Android 的音频焦点回调按「请求」投递，请求被 abandon 之后系统
    // 仍可能把该请求的 LOSS 回调排在后面。若此时用户已从通知栏再次点播放，旧回调
    // 会被当成「新请求丢了焦点」，于是刚申请到的焦点被再次放弃、刚响起的音频立刻
    // 被系统暂停——这正是「暂停后点播放，响一下就停」的根源。每次新建或放弃请求
    // 都递增代次，回调只认当前代次，旧请求的迟到回调直接丢弃。
    private int focusGeneration = 0;
    // 当前请求绑定的监听器（旧 API 分支 abandon 时需要同一个对象）
    private AudioManager.OnAudioFocusChangeListener focusChangeListener;
    private boolean playbackActive = false;
    private boolean audioFocusGranted = false;
    private boolean audioFocusDelayed = false;

    // ===== 耳机/蓝牙断开时暂停播放 =====
    // 为什么必须在原生侧识别：音频真正在 WebView 的 Audio() 里，Chromium 对
    // ACTION_AUDIO_BECOMING_NOISY 的处理在部分 ROM/WebView 版本上并不可靠；更关键的是
    // 前端 PlayerBar.onAudioPause 会把「任何媒体 pause 事件」都当成「被其他应用临时打断」
    // 并自动续播（原生还有 5 秒静默看门狗），于是拔掉耳机后音乐稍停又从扬声器放出来。
    // 这里从系统侧明确识别「输出设备断开」，派发专用命令让网页走用户主动暂停路径，
    // 同时锁存一个短暂的续播抑制，堵住命令到达前的竞态窗口。
    private static final long HEADSET_DEBOUNCE_MS = 800;          // 同一轮断开三条信号只处理一次
    private static final long HEADSET_RESUME_GUARD_MS = 15000;    // 抑制兜底时长，网页确认后立即解除
    private static final long HEADSET_DEVICE_CHECK_DELAY_MS = 400; // 设备列表抖动的去抖窗口

    private BroadcastReceiver headsetReceiver;
    private AudioDeviceCallback audioDeviceCallback;
    private boolean headsetWatchRegistered = false;
    private volatile long lastHeadsetPauseAt = 0;
    private volatile long headsetGuardUntil = 0;
    private volatile boolean headsetGuardPending = false;
    // 设备移除后延迟复查：路由切换可能先移除再添加（蓝牙断开后切到有线耳机），
    // 若复查时已重新接上外接设备就不该暂停
    private final Runnable headsetDeviceCheckRunnable = this::checkExternalAudioSinkRemoved;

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

    /** 每次申请焦点都生成一个绑定代次的监听器，旧请求的回调据此被识别并忽略 */
    private AudioManager.OnAudioFocusChangeListener createFocusListener(final int generation) {
        return focusChange -> handleAudioFocusChange(focusChange, generation);
    }

    private void handleAudioFocusChange(int focusChange, int generation) {
        boolean granted = focusChange == AudioManager.AUDIOFOCUS_GAIN;
        boolean transientLoss = focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK;
        synchronized (this) {
            // 代次不一致 = 已放弃请求的迟到回调，绝不能碰当前请求的状态
            if (generation != focusGeneration) return;
            if (!granted) {
                // 已处于暂停态时收到的 LOSS 来自本应用自己的 abandon 或无关请求：
                // 前端没有正在播放的媒体需要中断，派发过去只会把 transient 标记毒化，
                // 下次真实中断会被误判成永久丢失而不续播。
                if (!playbackActive) return;
                audioFocusGranted = false;
                if (transientLoss) {
                    // 保留延迟获焦资格：电话结束后系统会主动归还焦点，不需要前端定时抢焦点。
                    audioFocusDelayed = true;
                } else {
                    audioFocusDelayed = false;
                    playbackActive = false;
                    // abandon 内部会递增代次，本请求后续回调全部失效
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
    }

    @Override
    public void load() {
        instance = this;
        registerHeadsetDisconnectWatch();
    }

    @Override
    protected void handleOnDestroy() {
        unregisterHeadsetDisconnectWatch();
        synchronized (this) {
            playbackActive = false;
            abandonAudioFocusLocked();
        }
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    // ==================== 耳机 / 蓝牙断开 → 暂停 ====================

    /**
     * 注册「输出设备断开」监听：三条互补信号都是系统广播 / 系统回调，无需任何权限。
     * 1) ACTION_AUDIO_BECOMING_NOISY：Android 官方约定的「音频即将从耳机/蓝牙切到外放」
     *    广播，有线耳机拔出、蓝牙 A2DP 断连都会发；
     * 2) ACTION_HEADSET_PLUG（state=0）：部分 ROM 只发有线插拔广播，作为有线耳机补充；
     * 3) AudioDeviceCallback.onAudioDevicesRemoved：部分国产 ROM 蓝牙断开不发上面两个广播，
     *    但音频输出设备列表一定会变化，用 API 23+ 的设备回调兜底。
     */
    private void registerHeadsetDisconnectWatch() {
        if (headsetWatchRegistered) return;
        Context ctx = getContext();
        if (ctx == null) return;
        ensureAudioManager();
        try {
            headsetReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context c, Intent intent) {
                    // ACTION_HEADSET_PLUG 是 sticky 广播：注册瞬间会回投一次当前状态，
                    // 未插耳机时为 state=0。不忽略会在「正用扬声器播放」时误暂停。
                    if (isInitialStickyBroadcast()) return;
                    String action = intent == null ? null : intent.getAction();
                    if (AudioManager.ACTION_HEADSET_PLUG.equals(action)) {
                        if (intent.getIntExtra("state", -1) == 0) pauseForHeadsetDisconnect();
                    } else {
                        // ACTION_AUDIO_BECOMING_NOISY
                        pauseForHeadsetDisconnect();
                    }
                }
            };
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            filter.addAction(AudioManager.ACTION_HEADSET_PLUG);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                // targetSdk 33+ 动态注册接收器需显式声明导出性；系统广播本身豁免，
                // 显式声明可兼容各 ROM 的严格实现
                ctx.registerReceiver(headsetReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ctx.registerReceiver(headsetReceiver, filter);
            }
            headsetWatchRegistered = true;
        } catch (Exception ignored) {
            // 极少数 ROM 对动态注册有限制：失败时仍有下面的设备回调兜底
        }

        try {
            if (audioManager != null) {
                audioDeviceCallback = new AudioDeviceCallback() {
                    @Override
                    public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                        if (!containsExternalAudioSink(removedDevices)) return;
                        mainHandler.removeCallbacks(headsetDeviceCheckRunnable);
                        mainHandler.postDelayed(headsetDeviceCheckRunnable, HEADSET_DEVICE_CHECK_DELAY_MS);
                    }
                };
                audioManager.registerAudioDeviceCallback(audioDeviceCallback, mainHandler);
            }
        } catch (Exception ignored) {
            // 个别 ROM 不支持设备回调：忽略，前面两条广播仍然有效
        }
    }

    private void unregisterHeadsetDisconnectWatch() {
        mainHandler.removeCallbacks(headsetDeviceCheckRunnable);
        if (headsetWatchRegistered) {
            try {
                getContext().unregisterReceiver(headsetReceiver);
            } catch (Exception ignored) {
                // 重复注销 / 上下文已销毁
            }
            headsetWatchRegistered = false;
        }
        headsetReceiver = null;
        if (audioManager != null && audioDeviceCallback != null) {
            try {
                audioManager.unregisterAudioDeviceCallback(audioDeviceCallback);
            } catch (Exception ignored) {
            }
        }
        audioDeviceCallback = null;
    }

    /** 输出设备列表里是否还有外接 sink（耳机/蓝牙/USB/HDMI）；内置扬声器不算 */
    private static boolean containsExternalAudioSink(AudioDeviceInfo[] devices) {
        if (devices == null) return false;
        for (AudioDeviceInfo d : devices) {
            if (d != null && isExternalOutputType(d.getType())) return true;
        }
        return false;
    }

    /** 只把「外接输出设备」视为摘掉耳机；TYPE_BUILTIN_SPEAKER / TYPE_TELEPHONY 不算 */
    private static boolean isExternalOutputType(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:      // 3  带麦耳机
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:  // 4  耳机
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:     // 7  蓝牙通话
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:    // 8  蓝牙音乐
            case AudioDeviceInfo.TYPE_HDMI:              // 9
            case AudioDeviceInfo.TYPE_HDMI_ARC:          // 10
            case AudioDeviceInfo.TYPE_USB_DEVICE:        // 11 USB 声卡
            case AudioDeviceInfo.TYPE_USB_HEADSET:       // 22 USB 耳机
            case AudioDeviceInfo.TYPE_BLE_HEADSET:       // BLE 耳机
            case AudioDeviceInfo.TYPE_BLE_SPEAKER:       // BLE 音箱
                return true;
            default:
                return false;
        }
    }

    /** 延迟复查：确认此刻系统里已经没有任何外接输出设备，才判定为「耳机断开」 */
    private void checkExternalAudioSinkRemoved() {
        if (audioManager == null) return;
        try {
            if (!containsExternalAudioSink(audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS))) {
                pauseForHeadsetDisconnect();
            }
        } catch (Exception ignored) {
            // 查询失败时不猜测，交给系统广播处理
        }
    }

    /**
     * 统一断开处理：
     * 1) 去抖：三条信号常在同一轮断开里先后到达，只处理一次；
     * 2) 停掉原生续播看门狗，并锁存一个「禁止自动续播」窗口：系统可能先暂停 WebView 媒体，
     *    前端会立刻按「临时被打断」尝试续播，必须堵住命令到达前的竞态；
     * 3) 派发 headsetDisconnect 给网页，由 PlayerBar 清掉续播意图并按用户主动暂停处理，
     *    处理完调用 clearHeadsetPause 解除抑制（15 秒后也会自动兜底解除）。
     */
    private void pauseForHeadsetDisconnect() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastHeadsetPauseAt < HEADSET_DEBOUNCE_MS) return;
        lastHeadsetPauseAt = now;
        headsetGuardPending = true;
        headsetGuardUntil = now + HEADSET_RESUME_GUARD_MS;
        synchronized (this) {
            stopResumeWatchLocked();
        }
        dispatchToWeb("headsetDisconnect");
    }

    private boolean isHeadsetResumeGuardActive() {
        return headsetGuardPending && SystemClock.elapsedRealtime() < headsetGuardUntil;
    }

    /** 网页已按用户主动暂停处理完耳机断开，解除自动续播抑制 */
    @PluginMethod
    public void clearHeadsetPause(PluginCall call) {
        headsetGuardPending = false;
        call.resolve();
    }

    private void ensureAudioManager() {
        if (audioManager == null) {
            try {
                audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            } catch (Exception ignored) {
            }
        }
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
            // 新的一代请求：绑定新监听器，旧请求迟到的回调将无法再改变本请求状态。
            focusGeneration++;
            final AudioManager.OnAudioFocusChangeListener listener = createFocusListener(focusGeneration);
            focusChangeListener = listener;
            int status;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                .build())
                        .setWillPauseWhenDucked(true)
                        .setAcceptsDelayedFocusGain(true)
                        .setOnAudioFocusChangeListener(listener)
                        .build();
                status = audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                // API 24/25 没有延迟获焦 API，使用兼容的旧式请求；audioFocusRequest
                // 保持 null，因此每次播放都会走完整申请流程，同样由代次隔离旧回调。
                status = audioManager.requestAudioFocus(listener,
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
            // 耳机断开后的抑制窗口内一律视为「不宜续播」：这时系统里其实没有别的播放器，
            // 若返回 false，前端会在网页暂停命令到达前立刻把音乐从扬声器放回来。
            if (isHeadsetResumeGuardActive()) {
                JSObject guard = new JSObject();
                guard.put("playing", true);
                call.resolve(guard);
                return;
            }
            ensureAudioManager();
            // 拿不到 AudioManager 时保守当作「仍有人在播」，宁可不自动续播也不抢声
            boolean playing = audioManager == null
                    || audioManager.isMusicActive()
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
            // 耳机断开后的抑制窗口内不启动续播看门狗，避免它在网页暂停命令到达前恢复播放
            if (isHeadsetResumeGuardActive()) {
                call.resolve();
                return;
            }
            ensureAudioManager();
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
            // 抑制窗口内看门狗立即收工：这一轮暂停是耳机断开，不是「等别人放完」
            if (isHeadsetResumeGuardActive()) {
                stopResumeWatchLocked();
                return;
            }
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
        // 先让本代请求的所有回调失效：abandon 会触发系统投递 LOSS，若用户紧接着
        // 从通知栏再次播放，这条迟到回调绝不能落到新请求上。
        focusGeneration++;
        if (audioManager == null) {
            audioFocusRequest = null;
            focusChangeListener = null;
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest != null) audioManager.abandonAudioFocusRequest(audioFocusRequest);
            } else if (focusChangeListener != null) {
                audioManager.abandonAudioFocus(focusChangeListener);
            }
        } catch (Exception ignored) {
            // 系统音频服务异常时只释放本地状态，不影响网页暂停。
        }
        audioFocusRequest = null;
        focusChangeListener = null;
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
     * @param cmd play | pause | playPause | next | prev | seek | audioFocusChange | headsetDisconnect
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
            case "headsetDisconnect":
                return cmd;
            default:
                return "noop";
        }
    }
}
