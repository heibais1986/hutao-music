// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.3：修复起播时原生焦点交接被误判为中断，以及切歌后暂停标记残留
export const APP_VERSION = '1.2.3'
