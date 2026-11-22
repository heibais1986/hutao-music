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

        super.onCreate(savedInstanceState);
        // Android WebView 默认要求用户手势才能播放媒体，导致后台自动切歌时
        // audio.play() 被拒绝（无手势调用），关闭后可在无用户操作时连续播放
        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        }
        startMediaPlaybackService();
        requestNotificationPermission();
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
