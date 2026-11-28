// APK 当前版本号，需与 android/app/build.gradle 的 versionName 保持一致
// 发布新版本时同步递增这里、build.gradle 以及服务器 server/downloads/version.json
// 1.2.5：真机排查修复——后台冻结丢失焦点回调导致打断后无法恢复播放，
//        增加恢复前"其他应用是否在播"安全检查与轮询续播；debug 签名固定入库
export const APP_VERSION = '1.2.5'
