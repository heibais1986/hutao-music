package com.hutao.music;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * Android 13+ 通知权限请求码。
     * 取一个很大的值：androidx.activity 内部用自增的小整数分配 requestCode，
     * 避开它们可防止系统回调被误派发给其它权限请求。
     */
    private static final int REQ_NOTIFICATION_PERMISSION = 0x4854; // "HT"

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 之前注册：BridgeActivity.onCreate 内部会调用 load()
        // 构建 Bridge，之后再 registerPlugin 只写进 builder 而不会被装配，JS 侧将取不到插件
        registerPlugin(MusicControlPlugin.class);
        // 设备媒体库扫描：读系统 MediaStore 的本地音乐，供「我的-本地音乐」使用
        registerPlugin(MediaLibraryPlugin.class);

        super.onCreate(savedInstanceState);
        // Android WebView 默认要求用户手势才能播放媒体，导致后台自动切歌时
        // audio.play() 被拒绝（无手势调用），关闭后可在无用户操作时连续播放
        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            // 【1.7.5 新增】把 WebView 渲染进程提到「重要」优先级。
            //
            // 原因：WebView 的渲染进程是独立进程，国产 ROM（OriginOS）在 App 退到后台、
            // 长时间不活跃后会用 cgroup 把它连同它的定时器、媒体播放一起冻住。
            // MusicControlPlugin 的静音保活音轨跑在主进程里，只能保住主进程，
            // 护不住渲染进程 —— 渲染进程一冻，通知栏的播放命令即使送进网页，
            // 媒体元素也再也起不来，表现为「按播放键没反应，必须切回 App」。
            // RENDERER_PRIORITY_IMPORTANT 会让系统把这个渲染进程当成重要进程对待，
            // 不再冻结/回收它（代价是后台时多占一点内存，对音乐播放器可以接受）。
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        }
        startMediaPlaybackService();
        requestNotificationPermission();
    }

    /**
     * Activity 退到后台时，让 WebView 继续保持「已恢复」状态。
     *
     * 【1.7.5 新增】为什么必须这么做：WebView 的渲染进程是独立进程，
     * 页面不可见一段时间后 Chromium 会把它整个冻住（定时器停摆、原生插件回包送不进来、
     * 连媒体元素都起不来）。实测本机 vivo V2324A 上后台约 1~2 分钟即进入该状态：
     * 此时通知栏的播放命令即使送达网页，网页里的 play() 也发不出声音，
     * 表现为「按播放键没反应，必须切回 App 才能继续播」。
     *
     * Capacitor 的 Bridge 不会调用 WebView.onPause()，因此这里显式保持恢复态：
     * 既让渲染进程不被冻住，也让网页里的定时器继续走（保活、续播、状态同步都靠它）。
     */
    @Override
    public void onPause() {
        super.onPause();
        keepWebViewAlive();
    }

    @Override
    public void onResume() {
        super.onResume();
        keepWebViewAlive();
    }

    /** 让 WebView 保持在恢复态并恢复其定时器（异常一律忽略，不能影响 App 正常使用） */
    private void keepWebViewAlive() {
        try {
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;
            // onResume() 让 Chromium 认为网页仍然可见：渲染进程不会被冻住
            webView.onResume();
            // 恢复网页的定时器：后台时网页仍需按节奏工作（保活、续播、状态同步）
            webView.resumeTimers();
        } catch (Throwable ignored) {
            // 个别 ROM 上这些调用可能抛异常，忽略即可，不影响播放功能
        }
    }

    // 启动前台播放服务（后台/锁屏时音乐连续播放）
    private void startMediaPlaybackService() {
        Intent service = new Intent(this, MediaPlaybackService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(service);
        } else {
            startService(service);
        }
    }

    /**
     * Android 13+ 申请通知权限。
     * 播放控制条要出现在通知栏，必须允许「显示通知」；
     * 系统只会在首次询问，拒绝后不再弹窗，用户仍可在系统设置里开启。
     */
    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return; // 13 以下无需运行时权限
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                REQ_NOTIFICATION_PERMISSION);
    }
}
