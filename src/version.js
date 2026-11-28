// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.6：被打断后无需切回应用——原生看门狗后台等待打断方结束，自动续播
export const APP_VERSION = '1.2.6'
