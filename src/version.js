// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.3.0：修复直连响应解析——网易云接口返回 text/plain JSON 导致业务层读不到数据
export const APP_VERSION = '1.3.0'
