package com.hutao.music;

import android.Manifest;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 设备媒体库扫描插件：读取系统 MediaStore 里的本地音乐，让 App 能播手机上已有的歌。
 *
 * 为什么要原生插件：
 * 浏览器的 File API 不允许枚举本地文件，只能让用户手动挑文件；
 * 而 Android 侧 MediaStore 是系统级索引，一次查询就能拿到手机里全部音频的标题/歌手/专辑/时长，
 * 这是「扫描」体验的前提，纯前端拿不到。
 *
 * 播放地址怎么给前端：
 * MediaStore 给的是 content:// URI，WebView 不能直接加载它。
 * 但 Capacitor 自带的本地服务器认 /_capacitor_content_/ 前缀（见 native-bridge.js 的 convertFileSrc），
 * 会用 ContentResolver 打开 content URI 并按 Range 请求返回 206 分片，
 * 所以前端只要拿到 contentUri，交给 Capacitor.convertFileSrc() 就能得到一个可播放、可拖进度的 http 地址，
 * 播放进度、频谱、桌面歌词等既有链路完全不用改。
 *
 * 权限分两套别名：
 * Android 13(API 33) 起读音频要用细分权限 READ_MEDIA_AUDIO，13 以下只能申请整卡存储 READ_EXTERNAL_STORAGE。
 * 这两个权限在同一个别名里混着申请会导致「一个被拒就算全拒」，所以分成两个别名，按系统版本挑一个用。
 */
@CapacitorPlugin(
    name = "MediaLibrary",
    permissions = {
        @Permission(alias = "mediaAudio", strings = { Manifest.permission.READ_MEDIA_AUDIO }),
        @Permission(alias = "mediaAudioLegacy", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class MediaLibraryPlugin extends Plugin {

    // 诊断日志标签：真机抓日志用 `adb logcat -s HutaoMusic`
    private static final String TAG = "HutaoMusic";

    // Android 13+ 的细分媒体权限别名
    private static final String ALIAS_MEDIA_AUDIO = "mediaAudio";
    // Android 12 及以下的整卡存储权限别名
    private static final String ALIAS_MEDIA_AUDIO_LEGACY = "mediaAudioLegacy";

    // 小于 10 秒的多半是提示音、闹钟、语音留言，不当作音乐收录
    private static final long MIN_DURATION_MS = 10_000L;

    // 单次扫描最多返回多少首：曲库极大的手机一次性回传太多会把 WebView 的 IPC 消息撑爆
    private static final int MAX_ITEMS = 3000;

    // App 自己下载歌曲的目录名：这些歌已经出现在「已下载」里，扫描时要排除，否则同一首歌会出现两次
    private static final String OWN_DOWNLOAD_DIR = "胡桃音悦";

    // MediaStore 查询放到子线程，避免扫描时卡住调用方
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    /**
     * 扫描系统媒体库并返回本地音乐列表。
     * 没有读取权限时先发起运行时授权，授权结果在 permissionCallback 里继续处理，不在这里 reject。
     */
    @PluginMethod
    public void scan(PluginCall call) {
        String alias = currentAlias();
        if (!hasReadPermission(alias)) {
            requestPermissionForAlias(alias, call, "permissionCallback");
            return;
        }
        runScan(call);
    }

    /**
     * 授权回调：授准则继续扫描；被拒则把 granted=false 交回前端，由前端提示并引导去系统设置开启。
     * 被永久拒绝时系统不会再弹授权框，只能让用户自己去设置页手动打开。
     */
    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        String alias = currentAlias();
        if (!hasReadPermission(alias)) {
            JSObject result = new JSObject();
            result.put("granted", false);
            // 只有「可以再问一次」才值得前端再弹一次授权框，否则直接引导去设置页
            result.put("canAskAgain", getPermissionState(alias) == PermissionState.PROMPT_WITH_RATIONALE);
            call.resolve(result);
            return;
        }
        runScan(call);
    }

    /**
     * 取歌曲内嵌封面，返回缓存文件的绝对路径（空串表示没有封面）。
     *
     * 为什么不用 MediaStore 的 albumart：
     * MediaStore 只在相册目录里存在 albumart.jpg 时才会填 album_art 列，
     * 很多设备的音乐是从下载器直接放进来的（相册目录没有 albumart.jpg），album_art 就是 NULL，
     * content://media/external/audio/albumart/<id> 会返回 0 字节，界面上就是一排灰方块。
     * 所以改为直接用 MediaMetadataRetriever 从音频文件里读内嵌图片（FLAC/MP3 的 picture 块），
     * 读出来缩放后缓存到 cache 目录，前端用 Capacitor.convertFileSrc 转成可加载的地址。
     *
     * @param mediaId MediaStore 的歌曲 id
     */
    @PluginMethod
    public void art(PluginCall call) {
        // 注意：PluginCall.getLong 只认 JSON 里的 Long 类型，网页端传来的小整数会被解析成 Integer 而取不到值，
        // 所以这里让网页端传字符串，这里自己解析。
        final long mediaId = parseLong(call.getString("mediaId", ""));
        if (mediaId < 0) {
            call.resolve(new JSObject().put("path", ""));
            return;
        }
        final File cached = new File(artCacheDir(), mediaId + ".jpg");
        if (cached.exists() && cached.length() > 0) {
            call.resolve(new JSObject().put("path", cached.getAbsolutePath()));
            return;
        }
        executor.execute(() -> {
            String path = "";
            try {
                path = extractEmbeddedArt(mediaId, cached);
            } catch (Exception e) {
                Log.w(TAG, "读取内嵌封面失败: mediaId=" + mediaId + " -> " + e);
            }
            // 诊断日志：真机 `adb logcat -s HutaoMusic` 可以看哪些歌取到了内嵌封面
            Log.d(TAG, "内嵌封面 mediaId=" + mediaId + " -> " + (path.isEmpty() ? "无" : path));
            call.resolve(new JSObject().put("path", path));
        });
    }

    /** 字符串转 long，失败返回 -1 */
    private long parseLong(String raw) {
        try {
            return Long.parseLong(String.valueOf(raw).trim());
        } catch (Exception e) {
            return -1L;
        }
    }

    /** 封面缓存目录：放在 cache 下，系统空间紧张时会被自动清理 */
    private File artCacheDir() {
        File dir = new File(getContext().getCacheDir(), "hutao-art");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /**
     * 从音频文件里抽内嵌图片，缩放到 512px 以内写成 JPEG 缓存起来。
     * 返回缓存文件路径；没有内嵌图片或解码失败时返回空串。
     */
    private String extractEmbeddedArt(long mediaId, File out) {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, mediaId);
            retriever.setDataSource(getContext(), uri);
            byte[] picture = retriever.getEmbeddedPicture();
            if (picture == null || picture.length == 0) return "";
            Bitmap bitmap = BitmapFactory.decodeByteArray(picture, 0, picture.length);
            if (bitmap == null) return "";
            // 列表里的封面只有几十像素，没必要存原图，缩到 512 足够清晰也省空间
            Bitmap scaled = scaleDown(bitmap, 512);
            try (FileOutputStream fos = new FileOutputStream(out)) {
                scaled.compress(Bitmap.CompressFormat.JPEG, 85, fos);
            }
            return out.getAbsolutePath();
        } catch (Exception e) {
            Log.w(TAG, "解析内嵌封面异常: mediaId=" + mediaId + " -> " + e);
            return "";
        } finally {
            try {
                retriever.release();
            } catch (Exception ignored) {
                // release 失败不影响结果
            }
        }
    }

    /** 等比缩放到最长边不超过 maxPx */
    private Bitmap scaleDown(Bitmap src, int maxPx) {
        int w = src.getWidth();
        int h = src.getHeight();
        int longest = Math.max(w, h);
        if (longest <= maxPx) return src;
        float ratio = (float) maxPx / longest;
        return Bitmap.createScaledBitmap(src, Math.round(w * ratio), Math.round(h * ratio), true);
    }

    /**
     * 打开本应用的系统设置页：权限被永久拒绝后无法再弹框，只能让用户自己去设置里开。
     */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    /** 当前系统版本该用哪个权限别名 */
    private String currentAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? ALIAS_MEDIA_AUDIO : ALIAS_MEDIA_AUDIO_LEGACY;
    }

    /** 检查对应权限是否已经授予 */
    private boolean hasReadPermission(String alias) {
        String permission = ALIAS_MEDIA_AUDIO.equals(alias)
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;
        return ActivityCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** 查库并回传结果；查询在子线程里做，避免阻塞 */
    private void runScan(PluginCall call) {
        executor.execute(() -> {
            JSObject result = new JSObject();
            try {
                JSArray items = queryMediaStore();
                result.put("granted", true);
                result.put("items", items);
                result.put("count", items.length());
            } catch (Exception e) {
                Log.w(TAG, "扫描系统媒体库失败", e);
                result.put("granted", true);
                result.put("error", String.valueOf(e.getMessage()));
                result.put("items", new JSArray());
            }
            call.resolve(result);
        });
    }

    /**
     * 查询 MediaStore 的外部音频库，按标题排序返回。
     * 各项字段都做了空值兜底：不同厂商 ROM 与 Android 10+ 的分区存储会让部分列为空。
     */
    private JSArray queryMediaStore() {
        JSArray items = new JSArray();
        String[] projection = new String[] {
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.DISPLAY_NAME,
            MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM,
            MediaStore.Audio.Media.ALBUM_ID,
            MediaStore.Audio.Media.DURATION,
            MediaStore.Audio.Media.SIZE,
            MediaStore.Audio.Media.MIME_TYPE,
            MediaStore.Audio.Media.DATA
        };
        // IS_MUSIC != 0：只要音乐，铃声/闹钟/通知音排除在外；再按时长滤掉短提示音
        String selection =
            MediaStore.Audio.Media.IS_MUSIC + " != 0 AND " + MediaStore.Audio.Media.DURATION + " >= " + MIN_DURATION_MS;
        String order = MediaStore.Audio.Media.TITLE + " ASC";

        Cursor cursor = null;
        try {
            cursor = getContext()
                .getContentResolver()
                .query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, projection, selection, null, order);
            if (cursor == null) return items;

            int idIdx = cursor.getColumnIndex(MediaStore.Audio.Media._ID);
            int titleIdx = cursor.getColumnIndex(MediaStore.Audio.Media.TITLE);
            int nameIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME);
            int artistIdx = cursor.getColumnIndex(MediaStore.Audio.Media.ARTIST);
            int albumIdx = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM);
            int albumIdIdx = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM_ID);
            int durationIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION);
            int sizeIdx = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE);
            int mimeIdx = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE);
            int dataIdx = cursor.getColumnIndex(MediaStore.Audio.Media.DATA);

            while (cursor.moveToNext() && items.length() < MAX_ITEMS) {
                if (idIdx < 0) continue;
                long mediaId = cursor.getLong(idIdx);
                String path = dataIdx >= 0 ? cursor.getString(dataIdx) : null;

                // App 自己下载的歌曲已在「已下载」列表里，排除避免同一首歌出现两次
                if (path != null && path.contains(OWN_DOWNLOAD_DIR)) continue;

                String title = titleIdx >= 0 ? cursor.getString(titleIdx) : null;
                if (title == null || title.isEmpty()) {
                    // 有些文件没有标题列，用带扩展名的文件名兜底
                    String displayName = nameIdx >= 0 ? cursor.getString(nameIdx) : null;
                    title = displayName == null ? "未知歌曲" : stripExtension(displayName);
                }
                long albumId = albumIdIdx >= 0 ? cursor.getLong(albumIdIdx) : 0L;
                String artist = artistIdx >= 0 ? cursor.getString(artistIdx) : null;

                JSObject item = new JSObject();
                // id 前缀标来源，避免与线上歌曲（id 形如 netease_xxx）撞号
                item.put("id", "media:" + mediaId);
                item.put("mediaId", mediaId);
                item.put("title", title);
                item.put("artist", artist == null ? "未知歌手" : artist);
                item.put("album", albumIdx >= 0 ? cursor.getString(albumIdx) : "");
                item.put("albumId", albumId);
                item.put("duration", durationIdx >= 0 ? cursor.getLong(durationIdx) : 0L);
                item.put("size", sizeIdx >= 0 ? cursor.getLong(sizeIdx) : 0L);
                item.put("mime", mimeIdx >= 0 ? cursor.getString(mimeIdx) : "");
                item.put(
                    "contentUri",
                    ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, mediaId).toString()
                );
                // 专辑封面走 MediaStore 的 albumart 接口，同样是 content URI，前端 convertFileSrc 后可直接当封面图
                item.put("albumArtUri", albumId > 0 ? "content://media/external/audio/albumart/" + albumId : "");
                item.put("path", path == null ? "" : path);
                items.put(item);
            }
        } finally {
            if (cursor != null) cursor.close();
        }
        return items;
    }

    /** 去掉文件名里的扩展名，作为没有标题时的兜底歌名 */
    private String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }
}
