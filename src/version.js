// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.4：修复被其他应用打断后自动续播随即又暂停（原生与 Chromium 焦点互相抢占导致）
export const APP_VERSION = '1.2.4'
