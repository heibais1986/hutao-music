// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.5.2：耳机/蓝牙断开时立即暂停并阻止误判为临时中断后的自动续播；网页版外接输出设备断开同步检测
// 1.5.1：酷狗/咪咕 VIP 通过同曲换源（匹配其他平台原唱原版）可播放；拦截 lx 音源偶发的占位音频；咪咕 VIP 恢复正常展示
// 1.5.0：QQ VIP 歌曲回退第三方解析链可播放；咪咕 VIP（需白金会员，无匿名途径）从榜单/搜索剔除
export const APP_VERSION = '1.5.2'
