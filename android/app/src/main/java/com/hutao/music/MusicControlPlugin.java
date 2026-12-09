package com.hutao.music;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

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

    // 诊断日志标签：真机抓日志用 `adb logcat -s HutaoMusic`，
    // 可定位「被其他 app 打断后卡在哪一环」（音频焦点 / 看门狗 / 对方播放状态）
    private static final String TAG = "HutaoMusic";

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
    // 看门狗派发恢复指令后的「重派间隔」与「等待网页确认的总时长」：
    // 后台恢复正是 WebView 最容易被厂商冻结的时段，这一发 eval 可能送不到网页
    // （排队等解冻，或渲染进程已被回收）。原实现派发一次就彻底停机，
    // 丢掉就再没有第二次机会 —— 表现为「被其他 app 打断后彻底没法恢复播放」。
    // 现在改为周期性重派，直到网页恢复成功（网页会调 stopResumeWatch）或超时放弃。
    private static final long RESUME_REDISPATCH_INTERVAL_MS = 3000;
    // 网页长时间没确认后的低频重派间隔：网页可能只是被厂商冻结了十几秒，
    // 一旦停机这一轮就再没有第二次机会，超时后不停机、改为低频重派继续等。
    private static final long RESUME_SLOW_REDISPATCH_INTERVAL_MS = 15000;
    // 等待网页确认的时长（毫秒）：原实现只有 20 秒，WebView 被冻结十几秒就会被判超时停机。
    private static final long RESUME_CONFIRM_TIMEOUT_MS = 90000;
    // 看门狗的总时长上限：从本轮等待开始算起，超过就整体收工。
    // 兜底场景是「网页反复拿不到焦点、只能靠看门狗反复派发」，
    // 没有上限就会一直重试下去（保活音轨 + 周期 IPC），白白耗电。
    // 30 分钟：对方（视频 / 长音频）播放很久才结束时，仍然应该能自动恢复。
    private static final long RESUME_WATCH_MAX_DURATION_MS = 30 * 60 * 1000;
    private boolean resumeWatchRunning = false;
    private long resumeWatchSilenceStart = 0;
    private final Runnable resumeWatchRunnable = this::resumeWatchTick;
    // 「已派发恢复指令、等待网页确认」的状态：
    // resumeWatchConfirmUntil 为 0 表示还没派发过；非 0 表示正在等网页确认
    private long resumeWatchConfirmUntil = 0;
    private long resumeWatchLastDispatchAt = 0;
    // 低频重派模式：网页长时间没有确认（多半是被厂商冻结）时启用，
    // 把重派间隔从 3 秒放宽到 15 秒，既不放弃自动恢复，也不至于频繁空转
    private boolean resumeWatchSlowMode = false;

    // ===== 等待期间的保活（防止被厂商冻结） =====
    // 为什么光有上面的 Handler 轮询不够：vivo 等厂商会在应用退到后台且不再出声后的几秒到半分钟内，
    // 用 cgroup 把整个进程（连同 WebView 渲染进程）冻结。冻结期间 Handler 回调和 JS 定时器全部停摆，
    // 而「等待打断方结束」恰恰发生在本应用不出声的时候——被打断后稍过一会儿，看门狗就再也醒不来，
    // 表现为被打断后不再自动续播。
    // 冻结之后没有任何自救手段（vivo 实测）：闹钟在冻结瞬间被系统清除（闹钟记录里 Reason=frozen），
    // 定时任务挂起不执行，把应用加进电池优化白名单也照样冻结。所以只能避免被冻结。
    // 实测唯一稳定的例外是「应用仍在出声」：出声期间进程不会被冻结。
    // 因此退到后台等待时播放一段无声音轨，让系统继续把本应用当作正在播放；
    // 续播、用户暂停或回到 App 时立即收掉，单次最长保活 RESUME_KEEPALIVE_MAX_MS。
    // 音轨必须走提示音流而不是媒体流：看门狗靠 isMusicActive() 判断「对方是否还在出声」，
    // 它只看媒体流。走媒体流的话保活音轨自己就会被算成「有人在播」（实测即使每次探测前
    // 短暂暂停它，结果也不稳定），看门狗永远等不到静默，无法续播。
    //
    // 【1.6.8 关键改动】保活的存活条件从「正在等对方结束」扩展为「后台 + 用户还想听歌」。
    // 原因：国产 ROM 是在 App 从有声变无声的那一刻开始冻结进程的，而「被别的 app 打断」
    // 恰好制造了这个静默。若等到网页察觉中断才启保活，就晚了一步——WebView 可能还没
    // 派发 pause 事件就被冻住，续播意图根本没建立，前面的门控续播链路完全没机会跑。
    // 只要后台还在听歌就一直保持出声，冻结就不会发生，网页侧也就能正常收到中断信号。
    private static final int SILENT_SAMPLE_RATE = 44100;
    // 循环缓冲长度：静态模式下由系统底层直接循环播放，应用层不需要持续写入，没有 CPU 开销
    private static final int SILENT_DURATION_MS = 100;
    // 「等对方结束」这一轮保活的时长上限：长时间无人理睬时不再占着音频通道耗电。
    // 到点只收掉保活，看门狗继续运行（没被冻结的设备上仍能自动续播）
    private static final long RESUME_KEEPALIVE_MAX_MS = 30 * 60 * 1000L;
    private AudioTrack keepAliveTrack;
    // 本轮等待的起始时间：用于判断保活是否超时
    private long resumeWatchStartedAt = 0;
    // 保活自愈的重试节奏与次数上限：音轨创建失败或被系统回收时重试拉起，
    // 超过上限就放弃（音频 HAL 真出问题时反复重建也没有意义）
    private static final long KEEPALIVE_RETRY_INTERVAL_MS = 10000;
    private static final int KEEPALIVE_RETRY_MAX = 12;
    private boolean keepAliveRetryScheduled = false;
    private int keepAliveRetryCount = 0;
    private final Runnable keepAliveRetryRunnable = this::keepAliveRetryTick;
    // 播放确认看门狗的状态：网页确认已出声或用户暂停后即失效
    private boolean playConfirmScheduled = false;
    private int playConfirmCount = 0;
    // 本轮播放请求之后网页是否确认过「在播」：用于区分「用户主动暂停」与「命令刚落地」
    private boolean playConfirmSawPlaying = false;
    // WebView 所在页面是否可见：前台不存在被冻结的问题，只在后台才需要保活
    private boolean webViewForeground = true;

    // ===== 后台播放监督器 =====
    // 为什么需要：前面那套「网页侧检测中断 → 建立续播意图 → 原生看门狗等待」的链路，
    // 前提是网页真的收到了「媒体被系统暂停」的信号。但国产 ROM 会在 App 静默后冻结进程，
    // 冻结可能抢在 pause 事件派发之前——此时网页侧完全不知情，续播意图根本没建立。
    // 这里由原生侧独立判断：「我们仍处于播放意图状态，但系统里已经没有任何媒体在出声」
    // → 说明本应用的媒体确实被系统停掉了 → 直接派发恢复指令，不依赖网页是否收到事件。
    // 判据用的是系统播放状态（isMusicActive 只统计处于 STARTED 的媒体播放器），
    // 所以网络卡顿、缓冲、断流都不会误判——那些情况下播放器状态仍是 STARTED。
    private static final long BG_SUPERVISOR_INTERVAL_MS = 2000;
    // 连续多少个周期都没人出声才判定「确实被停掉了」：留出缓冲/切歌间隙的容错
    private static final int BG_SUPERVISOR_SILENT_TICKS = 3;
    // 派发恢复指令的最短间隔：条件不满足时原实现每 2 秒就派发一次，
    // 长时间无法恢复会形成 IPC 风暴（每次派发都会让网页发起一轮查询 + 焦点申请），
    // 白白耗电还可能把焦点队列搅乱。10 秒足够快，也不至于刷屏。
    private static final long BG_SUPERVISOR_DISPATCH_INTERVAL_MS = 10000;
    private boolean bgSupervisorRunning = false;
    private int bgSilentTicks = 0;
    private long bgSupervisorLastDispatchAt = 0;
    private final Runnable bgSupervisorRunnable = this::bgSupervisorTick;

    // WebView 里的媒体起播时 Chromium 会以自己的客户端再申请一次焦点，把本插件的请求顶掉，
    // 而 Chromium 在媒体暂停后仍长期保留自己的焦点条目。下次播放前若本插件重新申请，
    // 系统会给 Chromium 的旧条目补发「永久失去焦点」；这个回调异步到达，一旦晚于 play()，
    // Chromium 就会把刚起播的媒体暂停掉（进程被系统解冻的瞬间主线程很忙，这种乱序很容易出现）。
    // 所以只要确定焦点仍在 Chromium 手里就不再重复申请，直接放行，焦点交给 Chromium 自己处理。
    private boolean webViewHoldsFocus = false;
    // 本进程是否已经申请过焦点：首次申请时 WebView 里还没有任何媒体播过，不存在旧条目，无需延迟
    private boolean focusRequestedBefore = false;
    // 新申请焦点后延迟回包的时间：等系统发给 Chromium 旧条目的「永久失去焦点」先被主线程处理完，
    // 再让前端 play()，避免刚起播就被那个迟到的回调暂停（200 毫秒是留给解冻瞬间主线程繁忙的余量；
    // 实测那条回调在申请焦点后 30 毫秒左右被处理）
    private static final long FOCUS_RESOLVE_DELAY_MS = 200;
    // 重新申请焦点的最小间隔：避免对方应用只是暂停却仍持焦时，我们每 3 秒就
    // 放弃+重申请一次，焦点队列被反复搅动
    private static final long FOCUS_REREQUEST_MIN_INTERVAL_MS = 2000;
    // 上次「丢弃陈旧请求并重新申请」的时刻
    private long lastFocusRerequestAt = 0;

    /** 每次申请焦点都生成一个绑定代次的监听器，旧请求的回调据此被识别并忽略 */
    private AudioManager.OnAudioFocusChangeListener createFocusListener(final int generation) {
        return focusChange -> handleAudioFocusChange(focusChange, generation);
    }

    private void handleAudioFocusChange(int focusChange, int generation) {
        boolean granted = focusChange == AudioManager.AUDIOFOCUS_GAIN;
        boolean transientLoss = focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK;
        Log.i(TAG, "音频焦点变化 focusChange=" + focusChange + " generation=" + generation
                + " granted=" + granted + " transient=" + transientLoss);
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
                    // 本请求被顶掉后焦点不在我们手里：若是 WebView 起播造成的交接，
                    // 条目归 Chromium 并长期保留（见 webViewHoldsFocus 注释）
                    webViewHoldsFocus = true;
                    // abandon 内部会递增代次，本请求后续回调全部失效
                    abandonAudioFocusLocked();
                }
            } else {
                // 【1.6.9 修复】获焦回调不再因为「当前没在播放」被整条丢弃。
                // 原实现在 playbackActive=false 时直接 return，连 audioFocusGranted 都不更新。
                // 而「暂停/等待期间系统把之前排队的焦点真正给回我们」正是这条路径：
                // 回调被丢掉后 audioFocusGranted 永远停在 false，插件一直回答「延迟授予」，
                // 网页就一直卡在 waiting，必须切回 App 才能恢复。
                // 焦点状态是客观事实，与我们此刻想不想播无关，这里如实记录；
                // 要不要派发给网页由下面的 dispatch 决定，网页侧对无续播意图的回调会自行忽略。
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
            // 网页已不存在，续播看门狗与保活音轨一并收掉
            stopResumeWatchLocked();
            stopBackgroundWatchLocked();
            abandonAudioFocusLocked();
        }
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    // 页面回到前台：冻结只发生在后台，不再需要保活
    @Override
    protected void handleOnStart() {
        webViewForeground = true;
        synchronized (this) {
            syncBackgroundWatchLocked();
        }
        super.handleOnStart();
    }

    // 页面退到后台（含锁屏）：只要用户还想听歌就保持出声，避免被厂商冻结进程
    @Override
    protected void handleOnStop() {
        webViewForeground = false;
        synchronized (this) {
            syncBackgroundWatchLocked();
        }
        super.handleOnStop();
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
            // 请求对象非空说明焦点仍在本会话手里（或上一条排队请求还没作废）。
            if (audioFocusRequest != null) {
                // 【1.7.2 关键修复】请求卡在「延迟授予」时的死路。
                //
                // 系统把 requestAudioFocus 的结果分成「立即授予」和「延迟授予」：
                // 延迟授予的请求会被排进系统队列，只有当前持焦者**主动放弃焦点**才会回调
                // AUDIOFOCUS_GAIN。但现实中经常等不到——对方只是停下却没释放焦点；
                // 或者系统只保留一条排队中的延迟请求，对方重新申请焦点就把我们这条顶掉了；
                // 或者获焦回调到达时我们正处于非播放态而被整条丢弃。
                // 一旦回调不来，插件就永远回答「延迟授予」，而网页侧每 3 秒的重试只是把
                // 同一个陈旧状态再读一遍，等于什么都没做 —— 表现为「被打断后一两分钟内能恢复，
                // 超过之后就再也恢复不了，必须切回 App」（切回 App 能恢复是因为 WebView 一到
                // 前台 Chromium 就会自己重新申请焦点，跟这条链路无关）。
                //
                // 现在：只要系统里已经没有任何应用在出声（对方确实结束了），就丢弃这条陈旧的
                // 排队请求并重新申请一次 —— 通道空闲时新请求会立刻拿到 GRANTED。
                // 注意不能无条件重申请：对方还在出声时重申请等于抢声，通话中更不能碰。
                refreshStaleFocusLocked();
                result.put("granted", audioFocusGranted);
                result.put("delayed", audioFocusDelayed);
                // 重新申请过焦点时同样要延迟回包：系统会给 Chromium 的旧条目补发
                // 「永久失去焦点」，那个回调晚于 play() 到达会把刚起播的媒体又暂停掉。
                resolveFocusResult(call, result);
                return;
            }
            // 焦点仍由 Chromium 持有（上次起播交接后它一直保留条目）：不再重复申请，
            // 避免 Chromium 的旧条目收到「永久失去焦点」后把刚起播的媒体暂停（见 webViewHoldsFocus 注释）
            if (webViewHoldsFocus) {
                audioFocusGranted = true;
                audioFocusDelayed = false;
                result.put("granted", true);
                result.put("delayed", false);
                call.resolve(result);
                return;
            }
            // 走到这里说明请求对象已被放弃（永久丢失/用户暂停），重新申请是必要的：
            // 上次延迟获焦可能只是 WebView 自身焦点交接留下的旧状态；用户再次播放时重新请求，
            // 电话已结束就能立即获焦，真正仍在通话中时系统会继续返回 delayed。
            requestAudioFocusLocked();
            result.put("granted", audioFocusGranted);
            result.put("delayed", audioFocusDelayed);
            resolveFocusResult(call, result);
        }
    }

    /**
     * 发起一次全新的音频焦点申请，并同步刷新 audioFocusGranted / audioFocusDelayed 状态。
     * 调用前应已作废旧请求：同一应用里的第二次 requestAudioFocus 会把前一个监听器顶掉，
     * 所以每次申请都绑定新的代次，旧请求迟到的回调无法再改变当前状态。
     * @return 系统返回的状态码：AUDIOFOCUS_REQUEST_GRANTED / DELAYED / FAILED
     */
    private int requestAudioFocusLocked() {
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
        Log.i(TAG, "申请音频焦点 status=" + status + " granted=" + audioFocusGranted
                + " delayed=" + audioFocusDelayed + " 首次=" + !focusRequestedBefore);
        return status;
    }

    /**
     * 焦点保鲜：把卡在系统队列里、早已失效的「延迟授予」请求换掉。
     *
     * 为什么需要：延迟授予的请求被排进系统队列后，只有当前持焦者**主动放弃焦点**才会回调
     * AUDIOFOCUS_GAIN。但现实中经常等不到——对方只是停下却没释放焦点；或者系统只保留一条
     * 排队中的延迟请求，对方重新申请焦点就把我们这条顶掉；或者获焦回调到达时我们正处于
     * 非播放态而被丢弃。一旦回调不来，插件就永远回答「延迟授予」，网页侧读一百次也是
     * 同一个陈旧状态，表现为「被打断后就再也恢复不了，必须切回 App 手动播放」。
     *
     * 处理：确认系统里已经没有任何应用在出声（对方确实结束了）时，丢弃这条陈旧的排队请求
     * 并重新申请一次 —— 通道空闲时新请求会立刻拿到 GRANTED。
     * 不能无条件重申请：对方还在出声时重申请等于抢声，通话中更不能碰。
     *
     * @return true 表示确实重新申请过（调用方需重新读取 audioFocusGranted / audioFocusDelayed）
     */
    private boolean refreshStaleFocusLocked() {
        // 没有排队中的请求：没什么可刷新（下次正常申请会走到完整流程）
        if (audioFocusRequest == null) return false;
        // 已经拿到焦点或请求已失败：状态有效，不能动
        if (!audioFocusDelayed) return false;
        // 对方还在出声：不能抢，也不能丢（丢掉就彻底拿不回来了）
        if (isOtherAppPlayingNow()) return false;
        long now = SystemClock.elapsedRealtime();
        // 最小间隔：避免焦点队列被反复搅动（每次重申请都会让系统重新排一次队）
        if (now - lastFocusRerequestAt < FOCUS_REREQUEST_MIN_INTERVAL_MS) return false;
        lastFocusRerequestAt = now;
        Log.i(TAG, "焦点请求卡在延迟授予、但对方已停止出声：丢弃陈旧请求重新申请");
        // 先作废旧请求（abandon 内部会递增代次，旧回调全部失效），再发起新请求
        abandonAudioFocusLocked();
        requestAudioFocusLocked();
        return true;
    }

    /**
     * 把焦点申请结果回包给网页。
     * 不是本进程的首次申请时延迟 200 毫秒：让系统发给 Chromium 旧条目的「永久失去焦点」
     * 先被主线程处理完，前端再 play()，否则那个迟到的回调会暂停刚起播的媒体
     * （见 FOCUS_RESOLVE_DELAY_MS 注释）。延迟期间用户若已暂停/切歌，前端会用序号丢弃这个结果。
     * @param call   待回包的插件调用
     * @param result 已填好 granted / delayed 的结果对象
     */
    private void resolveFocusResult(PluginCall call, JSObject result) {
        if (focusRequestedBefore) {
            mainHandler.postDelayed(() -> call.resolve(result), FOCUS_RESOLVE_DELAY_MS);
        } else {
            call.resolve(result);
        }
        focusRequestedBefore = true;
    }

    /**
     * 系统当前是否真的有音乐在出声。
     *
     * 为什么不用网页上报的「在播」标志来判断「点了播放到底响没响」：
     * WebView 渲染进程在后台被冻结时，媒体元素会停留在「未暂停」的状态
     * （界面上显示播放中），实际却一点声音都没有——网页自报的状态完全不可信。
     * 系统的 isMusicActive() 才是真实出声状态（按 PLAYER_STATE_STARTED 判定，
     * 暂停中的播放器不算）。
     */
    private boolean isMusicAudibleNow() {
        ensureAudioManager();
        if (audioManager == null) return false;
        try {
            return audioManager.isMusicActive();
        } catch (Exception e) {
            // 查询失败时当作「没出声」，让看门狗继续确认（宁可多唤醒一次也别让用户以为没反应）
            return false;
        }
    }

    /**
     * 当前是否有「别的应用」正在出声。
     *
     * 判据（只能用公开 SDK 里的 API）：
     * - getMode() != MODE_NORMAL：通话 / 铃声；
     * - isMusicActive()：媒体流上有活跃播放。系统内部按 PLAYER_STATE_STARTED 判定，
     *   暂停中的播放器不算——所以本应用被系统暂停后它会正确地变 false，
     *   不会因为「自己的播放器条目还挂着」而一直为 true。
     *
     * 说明：曾想用 getActivePlaybackConfigurations() 逐个播放器判断「是不是别的 app」，
     * 但 AudioPlaybackConfiguration 的 getUid() / getPlayerState() 在公开 SDK 里是 @hide，
     * 编译期不可用；剩下的 getAudioAttributes() 无法区分「暂停但仍登记」与「真在播」，
     * 贸然使用反而会把暂停中的其它播放器算成「有人在播」而永远等下去，
     * 比不修更糟，故维持原判据。
     */
    private boolean isOtherAppPlayingNow() {
        ensureAudioManager();
        if (audioManager == null) {
            // 拿不到音频服务时保守当作「有人在播」，宁可不自动续播也不抢声
            return true;
        }
        try {
            // 通话 / 铃声：系统不在 NORMAL 模式
            if (audioManager.getMode() != AudioManager.MODE_NORMAL) return true;
            // 媒体流上有活跃播放
            return audioManager.isMusicActive();
        } catch (Exception e) {
            // 查询失败不猜测，保守当作「仍有人播放」，下一轮再试
            return true;
        }
    }

    /**
     * 查询当前是否有其他应用正在占用媒体音频（本应用媒体处于暂停态时调用才有意义）。
     * 用途：自动续播前的安全检查。后台冻结（vivo 等厂商会冻结后台进程）会导致
     * 音频焦点回调丢失，前端的"已获焦"标志不可信；此时以系统真实播放状态为准：
     * - 没有其他应用出声 → 焦点事实上已归还，可以安全续播；
     * - 仍有应用在出声（通话/其他视频音乐）→ 不能抢回焦点，等对方结束后再续播。
     * 检测项：isOtherAppPlayingNow()（媒体流有活跃播放 + 非正常音频模式即通话/铃声）。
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
            boolean playing = isOtherAppPlayingNow();
            Log.i(TAG, "isOtherAppPlaying → " + playing);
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
        Log.i(TAG, "启动续播看门狗");
        synchronized (this) {
            // 耳机断开后的抑制窗口内不启动续播看门狗，避免它在网页暂停命令到达前恢复播放
            if (isHeadsetResumeGuardActive()) {
                call.resolve();
                return;
            }
            ensureAudioManager();
            // 同一轮等待被重复启动时只重置静默计时，起始时间和保活沿用本轮已有的
            if (!resumeWatchRunning) {
                resumeWatchStartedAt = SystemClock.elapsedRealtime();
                resumeWatchRunning = true;
            }
            resumeWatchSilenceStart = 0;
            mainHandler.removeCallbacks(resumeWatchRunnable);
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
            // 进入等待说明媒体是被别的声音打断的：Chromium 的焦点条目多半已被系统移除，
            // 之后续播前需要重新申请（电话等场景仍靠「延迟获焦」判断）
            webViewHoldsFocus = false;
            // 等待期间本应用不出声，必须保活防止被国产 ROM 冻结
            syncBackgroundWatchLocked();
        }
        call.resolve();
    }

    /** 停止看门狗：用户主动暂停、切歌、恢复成功等场景由前端调用 */
    @PluginMethod
    public void stopResumeWatch(PluginCall call) {
        Log.i(TAG, "停止续播看门狗");
        synchronized (this) {
            stopResumeWatchLocked();
        }
        call.resolve();
    }

    // 停止看门狗并清掉静默计时；调用方需已持有 this 锁
    private void stopResumeWatchLocked() {
        resumeWatchRunning = false;
        resumeWatchSilenceStart = 0;
        // 「等待网页确认」状态一并作废：看门狗停了就不再等待确认
        resumeWatchConfirmUntil = 0;
        resumeWatchLastDispatchAt = 0;
        // 退出低频重派模式：下一轮等待重新按 3 秒的节奏派发
        resumeWatchSlowMode = false;
        mainHandler.removeCallbacks(resumeWatchRunnable);
        // 保活不能在这里无条件收掉：后台播放期间保活是「防冻结」的主力，
        // 是否继续由播放意图决定，重新走一次同步即可
        syncBackgroundWatchLocked();
    }

    /**
     * 同步「后台相关」的两件事：保活音轨 + 后台监督器。
     *
     * 保活（防冻结）：后台 且 用户还想听歌 → 保持一段静音输出。
     * 这是国产 ROM 上「被打断后无法恢复」的关键防线——ROM 会在 App 静默后冻结进程，
     * 只要 App 还在出声就不会被冻结，网页侧也就能正常收到中断信号并建立续播意图。
     *
     * 后台监督器：后台 且 用户还想听歌 → 周期检查「系统里还有没有别的媒体在出声」，
     * 连续几个周期都没人出声就说明本应用的媒体被系统停掉了，原生侧直接派发恢复指令，
     * 不依赖网页是否收到了 pause 事件。
     *
     * 调用方需已持有 this 锁。
     */
    private void syncBackgroundWatchLocked() {
        boolean background = !webViewForeground;
        boolean intendPlay = MediaPlaybackService.isPlaybackIntended();

        // --- 后台监督器 ---
        if (background && intendPlay) {
            if (!bgSupervisorRunning) {
                bgSupervisorRunning = true;
                bgSilentTicks = 0;
                // 新一轮监督从零开始计时，节流窗口也随之重置
                bgSupervisorLastDispatchAt = 0;
                mainHandler.removeCallbacks(bgSupervisorRunnable);
                mainHandler.postDelayed(bgSupervisorRunnable, BG_SUPERVISOR_INTERVAL_MS);
            }
        } else {
            bgSupervisorRunning = false;
            bgSilentTicks = 0;
            bgSupervisorLastDispatchAt = 0;
            mainHandler.removeCallbacks(bgSupervisorRunnable);
        }

        // --- 保活音轨 ---
        // 「等对方结束」这一轮等待同样需要保活（等待期间 App 也不出声，同样会被冻结）；
        // 这一轮额外受 RESUME_KEEPALIVE_MAX_MS 约束，避免长时间无人理睬还占着音频通道。
        boolean waitingKeepAlive = resumeWatchRunning
                && SystemClock.elapsedRealtime() - resumeWatchStartedAt < RESUME_KEEPALIVE_MAX_MS;
        // 【1.7.4 新增】后台「暂停但还有歌可播」时也要保活。
        // 根因：用户主动暂停后 App 完全静默，OriginOS 等国产 ROM 会用 cgroup 冻结
        // 整个进程（连 WebView 渲染进程一起冻），之后通知栏/任务栏的播放键命令
        // 根本送不进冻结中的 WebView —— 表现就是「按播放键不会继续播放，
        // 只能切回 App」。只要还有歌可播，后台就保持一段静音输出，冻结就不会发生，
        // 网页随时能收到播放命令。
        // 没有歌时（sTitle 为空）不保活，避免空转耗电。
        boolean pausedButPlayable = MediaPlaybackService.hasLoadedSong();
        if (background && (intendPlay || waitingKeepAlive || pausedButPlayable)) {
            if (!startKeepAliveTrackLocked()) {
                // 音轨没起来：安排重试，别让 App 就此静默被冻结
                scheduleKeepAliveRetryLocked();
            }
        } else {
            stopKeepAliveTrackLocked();
        }
    }

    /**
     * 用户从通知栏/系统媒体面板/耳机线控点了播放：确保后台保活音轨在运行。
     *
     * 为什么需要：进程被 ROM 冻结后，播放命令要等到解冻才会送达网页；
     * 解冻瞬间如果不重新保活，App 很可能再次被冻结，播放刚起就被冻回去。
     * 这里在收到播放意图时先把保活拉起来，保证播放过程不会再被冻住。
     *
     * 【1.7.5 新增】同时启动「播放确认看门狗」：网页在后台久置时可能收不到命令，
     * 或收到了也起不了播（网页里的 JS 定时器被 Chromium 冻结，原生回包送不到），
     * 原生侧必须周期性重发播放指令，直到网页上报「正在出声」为止。
     */
    public static void onUserPlayRequested() {
        MusicControlPlugin p = instance;
        if (p == null) return;
        p.mainHandler.post(() -> {
            synchronized (p) {
                if (!p.webViewForeground) {
                    if (!p.startKeepAliveTrackLocked()) p.scheduleKeepAliveRetryLocked();
                }
                // 只有「当前确实没在播」才需要确认看门狗：
                // 原生侧认为在播时用户按的是暂停，重发播放指令会把刚停下的歌又放出来。
                if (!MediaPlaybackService.isPlayingState()) {
                    p.playConfirmCount = 0;
                    p.playConfirmSawPlaying = false;
                    p.schedulePlayConfirmLocked();
                }
            }
        });
    }

    // ---- 播放确认看门狗 ----
    //
    // 背景：Android WebView 在后台停留久了会冻结网页里的 JS 定时器
    // （原生 eval 进来的任务照常执行，但 setTimeout/setInterval 不再触发），
    // 原生插件的调用回包也送不到网页。此时网页侧的播放流程会永远卡在
    // 「等原生回包」上，媒体元素一次 play() 都没被调用——
    // 症状就是「通知栏按播放没反应，必须切回 App 才继续播」。
    //
    // 做法：原生侧每 1.5 秒重发一次「播放」指令，直到网页确认已经出声。
    // 网页侧对「播放」是幂等的（已在播时只刷新通知状态），
    // 所以重复派发是安全的；网页一旦恢复响应就会立刻出声。
    private static final long PLAY_CONFIRM_INTERVAL_MS = 1500L;
    private static final int PLAY_CONFIRM_MAX_RETRY = 12;
    // 连续几次都没有声音后判定「渲染进程被冻住了」，把 App 拉回前台唤醒它
    private static final int PLAY_WAKE_AFTER_RETRY = 3;

    /** 播放确认看门狗的运行体：在主线程上周期性检查网页是否已出声 */
    private final Runnable playConfirmRunnable = new Runnable() {
        @Override
        public void run() {
            MusicControlPlugin p = instance;
            if (p == null) return;
            boolean wake = false;
            int count;
            synchronized (p) {
                p.playConfirmScheduled = false;
                // 系统确认真的有音乐在出声：使命完成。
                // 用系统的真实出声状态，而不是网页自报的「在播」标志——
                // 渲染进程被冻结时网页会自报「在播」而实际一点声音都没有。
                if (p.isMusicAudibleNow()) {
                    p.playConfirmCount = 0;
                    return;
                }
                if (p.playConfirmCount >= PLAY_CONFIRM_MAX_RETRY) {
                    p.playConfirmCount = 0;
                    return;
                }
                p.playConfirmCount++;
                count = p.playConfirmCount;
                // 连着几次都没有声音：多半是 WebView 渲染进程在后台被冻结了
                if (count >= PLAY_WAKE_AFTER_RETRY) wake = true;
                p.schedulePlayConfirmLocked();
            }
            Log.i(TAG, "播放确认：网页还没出声，重发播放指令（第 " + count + " 次）");
            // 重发「播放」而不是「播放/暂停」：用户按的是播放，不能把正在播的歌停掉
            dispatchToWeb("play");
            if (wake) wakeUpAppForPlayback();
        }
    };

    /**
     * 拉起 App 界面，把被冻结的 WebView 渲染进程唤醒。
     *
     * 背景：App 长时间待在后台时，WebView 的渲染进程会被 Chromium 冻结——
     * 网页里的定时器停摆、原生插件回包送不进来、媒体元素也起不来声音
     * （实测真机：这时把 App 切回前台，音乐立刻就响了）。
     * 于是通知栏的播放键命令虽然送得进网页，却发不出任何声音，
     * 表现为「按播放键没反应，必须切回 App 才能继续播」。
     *
     * 这里在确认「点了播放一直没响」之后，自动把 App 拉回前台，
     * 等于替用户把「切到 App」那一步做了：界面弹出来、音乐同时续上。
     */
    private static void wakeUpAppForPlayback() {
        try {
            MusicControlPlugin p = instance;
            if (p == null) return;
            Context ctx = p.getContext();
            if (ctx == null) return;
            Intent intent = new Intent(ctx, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ctx.startActivity(intent);
            Log.i(TAG, "播放一直没响：把 App 拉回前台，唤醒被冻结的渲染进程");
        } catch (Exception e) {
            Log.w(TAG, "拉回前台失败：" + e.getMessage());
        }
    }

    /** 安排下一次播放确认检查；调用方需已持有 this 锁 */
    private void schedulePlayConfirmLocked() {
        if (playConfirmScheduled) return;
        playConfirmScheduled = true;
        mainHandler.postDelayed(playConfirmRunnable, PLAY_CONFIRM_INTERVAL_MS);
    }

    /** 停止播放确认看门狗（用户已暂停/切歌，或网页已确认出声） */
    private void stopPlayConfirmLocked() {
        playConfirmCount = 0;
        playConfirmScheduled = false;
        playConfirmSawPlaying = false;
        mainHandler.removeCallbacks(playConfirmRunnable);
    }

    // 彻底停掉后台相关的一切（插件销毁时调用）；调用方需已持有 this 锁
    private void stopBackgroundWatchLocked() {
        bgSupervisorRunning = false;
        bgSilentTicks = 0;
        mainHandler.removeCallbacks(bgSupervisorRunnable);
        stopKeepAliveTrackLocked();
    }

    /**
     * 后台监督器每 2 秒跑一次：
     * 「我们仍想听歌，但系统里已经没有任何媒体在出声」持续几个周期 → 判定本应用的媒体
     * 确实被系统停掉了 → 派发恢复指令给网页。
     *
     * 为什么要在原生侧做：国产 ROM 冻结进程时，网页可能还没派发「媒体被暂停」的 pause
     * 事件就被冻住，网页侧完全不知情，这条链路只能由原生侧兜底。
     * 为什么不会误判：isMusicActive() 统计的是处于 STARTED 状态的媒体播放器，
     * 网络卡顿/缓冲/断流时播放器状态仍是 STARTED，不会被当成「没人出声」。
     */
    private void bgSupervisorTick() {
        synchronized (this) {
            if (!bgSupervisorRunning) return;
        }
        boolean dispatch = false;
        if (isHeadsetResumeGuardActive()) {
            // 耳机断开后的抑制窗口内不插手：这一轮是用户主动暂停，不是系统打断
            synchronized (this) { bgSilentTicks = 0; }
        } else if (isOtherAppPlayingNow()) {
            // 还有别的应用在出声：不是我们该出手的时候，等它结束
            synchronized (this) { bgSilentTicks = 0; }
        } else {
            int ticks;
            long now = SystemClock.elapsedRealtime();
            synchronized (this) {
                ticks = ++bgSilentTicks;
                if (ticks >= BG_SUPERVISOR_SILENT_TICKS) {
                    bgSilentTicks = 0;
                    // 派发节流：长时间无法恢复时不要每 2 秒就派发一次（IPC 风暴）
                    if (now - bgSupervisorLastDispatchAt >= BG_SUPERVISOR_DISPATCH_INTERVAL_MS) {
                        bgSupervisorLastDispatchAt = now;
                        dispatch = true;
                    }
                }
            }
        }
        if (dispatch) {
            Log.i(TAG, "后台监督器：播放意图仍在但系统已无任何媒体出声，派发恢复指令");
            // 【1.7.2】本应用的媒体已被系统停掉，Chromium 的焦点条目多半也被移除了，
            // webViewHoldsFocus 是陈旧标志。清掉它，让网页恢复时走完整的焦点申请流程，
            // 而不是「假装焦点还在」导致 play() 之后依然没有声音。
            synchronized (this) { webViewHoldsFocus = false; }
            dispatchToWeb("mediaStopped");
        }
        mainHandler.postDelayed(bgSupervisorRunnable, BG_SUPERVISOR_INTERVAL_MS);
    }

    /**
     * 创建循环播放的无声音轨（走提示音流，原因见保活段首的说明）。
     * @return 已开始播放的音轨；创建失败返回 null（保活只是尽力而为，不影响续播流程本身）
     */
    private AudioTrack createSilentTrack() {
        AudioTrack track = null;
        try {
            int channelMask = AudioFormat.CHANNEL_OUT_MONO;
            int frames = SILENT_SAMPLE_RATE * SILENT_DURATION_MS / 1000;
            int bytes = Math.max(frames * 2, AudioTrack.getMinBufferSize(
                    SILENT_SAMPLE_RATE, channelMask, AudioFormat.ENCODING_PCM_16BIT));
            track = new AudioTrack(
                    new AudioAttributes.Builder()
                            // 提示音用途：系统会把它归到提示音流而不是媒体流，看门狗的判断不受影响
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    new AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(SILENT_SAMPLE_RATE)
                            .setChannelMask(channelMask)
                            .build(),
                    bytes, AudioTrack.MODE_STATIC, AudioManager.AUDIO_SESSION_ID_GENERATE);
            // 写入全 0 的静音数据；静态模式下这段数据留在系统底层，应用层不再参与
            track.write(new short[bytes / 2], 0, bytes / 2, AudioTrack.WRITE_BLOCKING);
            // 循环区间为整个缓冲，-1 表示无限循环；必须在 play 之前设好，否则放完一遍就停
            track.setLoopPoints(0, bytes / 2, -1);
            track.play();
            if (track.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
                throw new IllegalStateException("play state " + track.getPlayState());
            }
            return track;
        } catch (Exception e) {
            if (track != null) {
                try {
                    track.release();
                } catch (Exception ignored) {
                    // 释放失败不影响后续流程
                }
            }
            return null;
        }
    }

    // 收掉保活音轨：续播成功、用户暂停、回到前台或不再需要保活时；调用方需已持有 this 锁
    private void stopKeepAliveTrackLocked() {
        AudioTrack track = keepAliveTrack;
        keepAliveTrack = null;
        // 不再需要保活：取消待执行的重试，避免稍后又凭空把音轨拉起来
        keepAliveRetryScheduled = false;
        keepAliveRetryCount = 0;
        mainHandler.removeCallbacks(keepAliveRetryRunnable);
        if (track == null) return;
        Log.i(TAG, "保活音轨收掉");
        try {
            track.stop();
            track.release();
        } catch (Exception ignored) {
            // 释放失败不影响后续流程
        }
    }

    // 启动保活音轨（已存在则复用）；调用方需已持有 this 锁
    // 返回值：保活是否真的在出声（音轨存在且处于播放态）
    private boolean startKeepAliveTrackLocked() {
        // 已有的音轨若被系统回收（音频 HAL 重置）就不再出声了：此时重建，
        // 否则 App 重新变静默，又会被 ROM 冻结，播放键就再也按不动了
        if (keepAliveTrack != null
                && keepAliveTrack.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
            Log.i(TAG, "保活音轨已失效，重建");
            try {
                keepAliveTrack.release();
            } catch (Exception ignored) {
                // 释放失败不影响重建
            }
            keepAliveTrack = null;
        }
        if (keepAliveTrack == null) {
            keepAliveTrack = createSilentTrack();
            Log.i(TAG, "保活音轨启动: " + (keepAliveTrack != null ? "成功" : "失败"));
        }
        return keepAliveTrack != null
                && keepAliveTrack.getPlayState() == AudioTrack.PLAYSTATE_PLAYING;
    }

    /**
     * 保活自愈：音轨创建失败或被系统回收时，定期重试把静默输出拉起来。
     *
     * 为什么需要：保活音轨是「不被 ROM 冻结」的唯一保障，一旦它哑掉，
     * App 静默后就会被冻结，通知栏播放键随之失灵。系统回收音轨、音频 HAL
     * 短暂被占用都会造成这种情况，重试几次通常就能恢复。
     * 次数上限避免音频 HAL 真坏时无限空转。
     */
    private void keepAliveRetryTick() {
        synchronized (this) {
            keepAliveRetryScheduled = false;
            if (webViewForeground) return;
            // 只在「确实还需要保活」时重试
            boolean needed = MediaPlaybackService.isPlaybackIntended()
                    || MediaPlaybackService.hasLoadedSong();
            if (!needed || keepAliveRetryCount >= KEEPALIVE_RETRY_MAX) return;
            // 音轨还在且确实在出声：无需处理
            if (keepAliveTrack != null
                    && keepAliveTrack.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) {
                keepAliveRetryCount = 0;
                return;
            }
            keepAliveRetryCount++;
            if (startKeepAliveTrackLocked()) {
                keepAliveRetryCount = 0;
                return;
            }
            scheduleKeepAliveRetryLocked();
        }
    }

    // 安排一次保活重试；调用方需已持有 this 锁
    private void scheduleKeepAliveRetryLocked() {
        if (keepAliveRetryScheduled) return;
        keepAliveRetryScheduled = true;
        mainHandler.removeCallbacks(keepAliveRetryRunnable);
        mainHandler.postDelayed(keepAliveRetryRunnable, KEEPALIVE_RETRY_INTERVAL_MS);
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
            // 本轮等待已超时：整体收工，不再重试（断点由网页落盘，用户可手动播放）
            if (SystemClock.elapsedRealtime() - resumeWatchStartedAt >= RESUME_WATCH_MAX_DURATION_MS) {
                Log.i(TAG, "看门狗总时长超时，停止自动续播");
                stopResumeWatchLocked();
                return;
            }
            // 保活的存废统一由 syncBackgroundWatchLocked 裁决（后台播放意图 + 等待时长上限），
            // 这里同步一次：等待超时后不再占着音频通道，看门狗本身继续跑
            syncBackgroundWatchLocked();
        }
        // 对方是否还在出声：用统一判据（媒体流 + 通话模式 + 其它应用的非媒体流播放器）
        boolean otherPlaying = isOtherAppPlayingNow();
        long now = SystemClock.elapsedRealtime();
        if (otherPlaying) {
            synchronized (this) {
                resumeWatchSilenceStart = 0;
                // 对方又开始出声：撤销「等待网页确认」，回到正常等待
                resumeWatchConfirmUntil = 0;
                resumeWatchLastDispatchAt = 0;
                // 退出低频重派模式：对方重新出声说明这轮等待还在正常推进
                resumeWatchSlowMode = false;
            }
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
            return;
        }
        long silenceStart;
        synchronized (this) {
            if (resumeWatchSilenceStart == 0) resumeWatchSilenceStart = now;
            silenceStart = resumeWatchSilenceStart;
        }
        if (now - silenceStart < RESUME_WATCH_SILENCE_MS) {
            mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
            return;
        }
        // 持续静默满 5 秒：打断方确认结束。派发 granted=true 让前端走门控恢复，
        // 门控里的 isOtherAppPlaying 会再做一次最终确认，避免派发与恢复之间的竞态。
        //
        // 【修复】不再「派发一次就彻底停机」：后台恢复正是 WebView 最容易被厂商冻结的时段，
        // 这一发 eval 可能送不到网页（排队等解冻，或渲染进程已被回收），
        // 丢掉就再没有第二次机会 —— 表现为「被其他 app 打断后彻底没法恢复播放」。
        // 现在进入「等待网页确认」状态：每隔 RESUME_REDISPATCH_INTERVAL_MS 重派一次，
        // 直到网页恢复成功（网页会调 stopResumeWatch）或超过 RESUME_CONFIRM_TIMEOUT_MS 仍无响应。
        boolean dispatch = false;
        synchronized (this) {
            if (resumeWatchConfirmUntil == 0) {
                resumeWatchConfirmUntil = now + RESUME_CONFIRM_TIMEOUT_MS;
                resumeWatchLastDispatchAt = 0;
            }
            // 【1.7.2】派发前先刷新可能被系统丢弃的「延迟授予」请求：
            // 系统队列里只保留一条排队请求，对方重新申请焦点就会把它顶掉，
            // 此时 AUDIOFOCUS_GAIN 回调永远不来，网页只会反复读到同一个陈旧状态。
            // 通道空闲时重新申请一次，网页随后 play() 就能立刻出声。
            refreshStaleFocusLocked();
            long interval = resumeWatchSlowMode
                    ? RESUME_SLOW_REDISPATCH_INTERVAL_MS : RESUME_REDISPATCH_INTERVAL_MS;
            if (now - resumeWatchLastDispatchAt >= interval) {
                resumeWatchLastDispatchAt = now;
                dispatch = true;
            }
            if (now > resumeWatchConfirmUntil) {
                // 【1.7.2】网页长时间没有确认（多半是被厂商冻结）：不再停机。
                // 原实现在这里 stopResumeWatchLocked()，看门狗就此永久停掉，
                // 这一轮再没有第二次机会 —— 表现为「对方播放超过一两分钟后，
                // 对方结束了却再也恢复不了，必须切回 App 手动播放」。
                // 改为转入低频重派（15 秒一次）并延长确认窗口，
                // 一直守到总时长上限（30 分钟），保证对方播多久后结束都能自动恢复。
                Log.i(TAG, "看门狗等待网页确认超时，转入低频重派，继续等待自动恢复");
                resumeWatchSlowMode = true;
                resumeWatchConfirmUntil = now + RESUME_CONFIRM_TIMEOUT_MS;
            }
        }
        if (dispatch) {
            Log.i(TAG, "看门狗检测到对方静默，派发恢复指令（等待网页确认）");
            // 【1.7.2】Chromium 的焦点条目在「被其他 app 打断」时已被系统移除，
            // webViewHoldsFocus 此时是陈旧标志。若继续让它为真，插件会「假装有焦点」
            // 而不真正申请，Chromium 又认为自己仍持焦、不肯重新申请，
            // 结果就是系统里没有任何人真正拿到焦点，play() 之后依然没有声音。
            // 这里清掉它，让网页下一次申请焦点时走完整流程（首次播放那样，已验证可靠）。
            synchronized (this) { webViewHoldsFocus = false; }
            JSObject arg = new JSObject();
            arg.put("granted", true);
            arg.put("transient", true);
            dispatchToWeb("audioFocusChange", arg);
        }
        mainHandler.postDelayed(resumeWatchRunnable, RESUME_WATCH_INTERVAL_MS);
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
     *      / interrupted（布尔，1.6.8 新增：被系统打断、正等待自动续播，缺省为 false）。
     * 新增参数都可选：旧版网页不传时按保守默认值处理，不会抛异常。
     */
    @PluginMethod
    public void updateState(PluginCall call) {
        try {
            boolean playing = bool(call, "playing");
            boolean interrupted = bool(call, "interrupted");
            // 1.7.5 新增：网页侧媒体元素是否真的在出声（老版网页不传时按 playing 兜底）
            Boolean audible = call.getBoolean("audible", null);
            MediaPlaybackService.pushState(getContext(),
                    str(call, "title"), str(call, "artist"), str(call, "album"),
                    str(call, "cover"), playing, secondsToMs(call),
                    secondsOf(call, "duration"), boolDefaultTrue(call, "superxEnabled"),
                    bool(call, "ended"), interrupted, audible == null ? playing : audible.booleanValue());
            // 【1.7.5 新增】网页上报「不在播、也不在等续播」：只有在本轮播放请求之后
            // 网页曾经确认过「在播」，才说明用户随后主动按了暂停（这时要停掉看门狗，
    // 否则它会把刚停下的歌又放出来）。播放请求刚发出时网页还报着「不在播」，
            // 那只是命令落地前的中间状态，不能据此判定用户按了暂停。
            if (playing) {
                synchronized (this) { playConfirmSawPlaying = true; }
            } else if (!interrupted) {
                boolean sawPlaying;
                synchronized (this) { sawPlaying = playConfirmSawPlaying; }
                if (sawPlaying) {
                    synchronized (this) { stopPlayConfirmLocked(); }
                }
            }
            call.resolve(new JSObject());
        } catch (Exception e) {
            call.reject("updateState failed: " + e.getMessage());
        }
    }

    /**
     * 网页推送播放状态后由 MediaPlaybackService 调用：播放意图（正在出声 / 被打断待续播）
     * 可能变了，保活音轨与后台监督器都要跟着调整。
     * 走主线程 + 异步，避免与服务侧的调用形成锁嵌套。
     */
    public static void onPlaybackIntentChanged() {
        MusicControlPlugin p = instance;
        if (p == null) return;
        p.mainHandler.post(() -> {
            synchronized (p) {
                p.syncBackgroundWatchLocked();
            }
        });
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
     * @param cmd play | pause | playPause | next | prev | seek | audioFocusChange | headsetDisconnect | mediaStopped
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
            case "mediaStopped":
                return cmd;
            default:
                return "noop";
        }
    }
}
