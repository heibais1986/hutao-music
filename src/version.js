// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.7：榜单数据改为 App 内直连各平台官方 API（绕过 Cloudflare），不可用时回退自建服务端
export const APP_VERSION = '1.2.7'
