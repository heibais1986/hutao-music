// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.3.1：App 内移除 audio.crossOrigin——咪咕等无跨域响应头的 CDN 被浏览器拦截导致无法播放
export const APP_VERSION = '1.3.1'
