// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.8：播放地址解析改为 App 内直连（含第三方 302 捕获），不可用时回退服务端
export const APP_VERSION = '1.2.8'
