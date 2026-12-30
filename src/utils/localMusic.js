// 本地音乐工具：歌曲下载、本地播放地址解析、删除与体积格式化。
// APK（Capacitor）：音频写入系统「文档/胡桃音悦」目录，用户可在文件管理器看到真实文件；
// 网页版：音频 blob 存入 IndexedDB 供应用内离线播放，同时触发浏览器下载留一份文件。
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { getSongUrl, toAbsolute } from '../services/api'
import { cloudAudioFor, resolveCloudAudioUrl } from '../services/audioCache'
import {
  addDownloadRecord, addDownloadRecordWithBlob, getDownloadRecord, removeDownloadRecord
} from './storage'

// APK 下载目录（系统文档目录下的子文件夹），播放时按同一相对路径取回
const DOWNLOAD_DIR = '胡桃音悦'

export function isNativeApp() {
  return Capacitor.isNativePlatform()
}

// 平台判定：iOS 上下载的文件落在 App 自己的「文稿」目录（开启文件共享后可在「文件」App 里看到），
// Android 上落在系统文档目录。文案提示要按平台区分，否则会对着 iOS 用户说「文件管理器」。
export function isIOS() {
  return Capacitor.getPlatform() === 'ios'
}

// 文件名清洗：去掉 Windows/Android 非法字符，限长避免路径溢出
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 80) || '未知'
}

// 按 MIME 推断扩展名，未知类型按 mp3 处理（后端默认输出 mp3）
function extFromType(type) {
  const t = String(type || '')
  if (t.includes('mpeg')) return '.mp3'
  if (t.includes('mp4')) return '.m4a'
  if (t.includes('aac')) return '.aac'
  if (t.includes('flac')) return '.flac'
  if (t.includes('ogg')) return '.ogg'
  if (t.includes('wav')) return '.wav'
  if (t.includes('webm')) return '.webm'
  return '.mp3'
}

// 取音频源地址：已收藏并固化到服务器的歌曲优先用副本（源链接失效也能下载）；
// 其余走自带直链或向后端取址，直链优先、同源代理兜底
async function resolveAudioSource(song, quality) {
  const cloud = cloudAudioFor(song, quality || 'standard')
  if (cloud) return { url: await resolveCloudAudioUrl(cloud), fallback: '' }
  const embedded = toAbsolute(song.audioUrl || song.sourceUrl || '')
  if (embedded) return { url: embedded, fallback: '' }
  const res = await getSongUrl(song, quality || 'standard')
  const url = res.directUrl || res.url
  if (!url) throw new Error('无法获取播放地址')
  const fallback = res.directUrl && res.url && res.url !== res.directUrl ? res.url : ''
  return { url, fallback }
}

// 下载音频为 Blob：主地址失败（过期/防盗链）时回退同源代理再试一次
async function fetchAudioBlob(song, quality) {
  const { url, fallback } = await resolveAudioSource(song, quality)
  let res
  try {
    res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } catch (e) {
    if (!fallback) throw e
    res = await fetch(fallback)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }
  const blob = await res.blob()
  // 空响应/错误页（如返回 JSON 的 403 页）不能当音频保存
  if (!blob.size || blob.type.includes('json') || blob.type.includes('html')) {
    throw new Error('音频内容无效')
  }
  return blob
}

// Blob 转 base64（Capacitor Filesystem.writeFile 的数据格式）
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// Android 旧系统（≤10）写公共文档目录需要存储权限；新系统 scoped storage 自动放行
async function ensureWritePermission() {
  try {
    const perm = await Filesystem.checkPermissions()
    if (perm.publicStorage !== 'granted') await Filesystem.requestPermissions()
  } catch { /* 权限接口不可用时直接尝试写入，失败再报错 */ }
}

// 入库前剥离本地播放标记，保证记录里是"原始歌曲"，下次播放重新解析本地地址
function plainSong(song) {
  const { local, localPath, ...rest } = song
  return JSON.parse(JSON.stringify(rest))
}

// 下载歌曲到本地。返回 { fileName, size }；失败抛错由调用方提示。
export async function downloadSongToLocal(song, quality = 'standard') {
  if (!song || song.id == null) throw new Error('歌曲信息缺失')
  const blob = await fetchAudioBlob(song, quality)
  const fileName = `${safeName(song.title)} - ${safeName(song.artist)}${extFromType(blob.type)}`
  const base = { id: song.id, song: plainSong(song), ts: Date.now(), size: blob.size, fileName }

  if (isNativeApp()) {
    await ensureWritePermission()
    const filePath = `${DOWNLOAD_DIR}/${fileName}`
    const data = await blobToBase64(blob)
    await Filesystem.writeFile({ path: filePath, data, directory: Directory.Documents, recursive: true })
    await addDownloadRecord({ ...base, filePath })
  } else {
    // 网页版：blob 入库供应用内播放，同时触发浏览器下载让用户拿到文件
    await addDownloadRecordWithBlob({ ...base, filePath: '', blob })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(a.href)
  }
  return { fileName, size: blob.size }
}

// 解析本地歌曲的可播放地址：APK 走 Capacitor 文件服务，网页版从 IndexedDB 取 blob。
// 返回空串表示文件已不存在（被用户手动删除等），调用方按播放失败处理。
export async function resolveLocalPlayUrl(song) {
  try {
    if (isNativeApp()) {
      // 设备媒体库歌曲：content:// URI 交给 Capacitor 本地服务器（/_capacitor_content_/ 前缀），
      // 它会用 ContentResolver 打开并按 Range 分片返回，所以拖进度条、断点续播都正常
      if (song.localContentUri) return Capacitor.convertFileSrc(song.localContentUri)
      if (!song.localPath) return ''
      const { uri } = await Filesystem.getUri({ directory: Directory.Documents, path: song.localPath })
      return Capacitor.convertFileSrc(uri)
    }
    const rec = await getDownloadRecord(song.id)
    if (rec && rec.blob) return URL.createObjectURL(rec.blob)
    return ''
  } catch {
    return ''
  }
}

// 删除本地歌曲：APK 同时删除磁盘文件，再移除下载记录
export async function deleteLocalSong(meta) {
  if (isNativeApp() && meta.filePath) {
    try {
      await Filesystem.deleteFile({ directory: Directory.Documents, path: meta.filePath })
    } catch { /* 文件可能已被手动删除，忽略后继续清记录 */ }
  }
  await removeDownloadRecord(meta.id)
}

// 体积格式化：列表展示用
export function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

// ========== 设备媒体库（Android） ==========
// 手机里已有的歌现在也能在 App 内播：Android 侧用原生 MediaLibrary 插件查系统 MediaStore 索引，
// 拿到每首歌的 content:// URI，交给 Capacitor 本地服务器转成可播放的 http 地址。
// 浏览器不允许枚举本地文件、iOS 读系统媒体库要 Apple 的 media-user-data entitlement，
// 所以这个入口只在 Android 上出现。

// 是否运行在 Android 原生容器里（设备媒体库能力只在这里存在）
export function isAndroidApp() {
  return Capacitor.getPlatform() === 'android'
}

// 取原生插件代理：非原生环境或插件未注册时返回 null。
// 与 nativeMedia.js 取 MusicControl 的写法保持一致——Capacitor 在页面加载时把原生插件
// 注入到 window.Capacitor.Plugins 上，从这里取才不会因为模块加载顺序拿不到。
function mediaLibraryPlugin() {
  const cap = window.Capacitor
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null
  return (cap.Plugins && cap.Plugins.MediaLibrary) || null
}

// 毫秒转 "分:秒"，与线上歌曲的 duration 字段（字符串）保持同一口径
function formatDuration(ms) {
  const total = Math.floor((Number(ms) || 0) / 1000)
  if (!total) return '00:00'
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// 原生 MediaStore 字段 → App 内统一的歌曲结构
function toDeviceSong(item) {
  // 专辑封面也是 content:// URI，同样能被本地服务器取到
  const artUri = item.albumArtUri || ''
  // MediaStore 对没有标签的文件会把歌手写成 "<unknown>"，这里换成正常文案
  const artist = item.artist && item.artist !== '<unknown>' ? item.artist : '未知歌手'
  return {
    // id 形如 media:123，与线上歌曲（netease_xxx / qq_xxx）不会撞号
    id: item.id,
    mediaId: item.mediaId,
    title: item.title || '未知歌曲',
    artist,
    album: item.album || '',
    platform: '本地',
    duration: formatDuration(item.duration),
    size: Number(item.size) || 0,
    cover: artUri ? Capacitor.convertFileSrc(artUri) : '',
    // local 标记让播放条走本地分支，不去解析线上播放地址
    local: true,
    // content:// URI：播放时用 Capacitor.convertFileSrc 转成 http 地址
    localContentUri: item.contentUri || '',
    // 标记是否已回填内嵌封面：用于忽略失效 albumart 迟到的 error 事件
    artReady: false,
    source: 'device'
  }
}

/**
 * 逐首补内嵌封面：MediaStore 的专辑图在很多设备上是空的（album_art=NULL），
 * 这时只能让原生从音频文件里读内嵌图片，取到后回填 cover，列表里的灰方块就变成真封面。
 *
 * 不 await 完再返回：取图是逐首解析文件、比较慢，先把列表显示出来，封面取到再一张张补上。
 * 传入的要是响应式数组里的元素（代理对象），这样回填才能触发界面刷新。
 * @param {Array} songs 扫描结果里的响应式歌曲数组
 * @param {Function} onArt 可选回调 (song, coverUrl)：封面回填后同步给播放队列
 *   （播放全部时队列是快照，不额外 patch 的话通知栏/锁屏封面会一直是空的）
 */
export function loadDeviceArt(songs, onArt) {
  const plugin = mediaLibraryPlugin()
  if (!plugin || !songs?.length) return
  const limit = 3
  let cursor = 0
  const worker = async () => {
    while (cursor < songs.length) {
      const song = songs[cursor++]
      if (!song || song.mediaId == null) continue
      try {
        // mediaId 传字符串：原生侧 PluginCall.getLong 只认 Long 类型，小整数会被解析成 Integer 取不到值
        const res = await plugin.art({ mediaId: String(song.mediaId) })
        const path = res?.path
        if (!path) continue
        const cover = Capacitor.convertFileSrc(path)
        // 先打标记再放行：失效 albumart 迟到的 error 不能把刚回填的真封面清掉
        song.artReady = true
        song.cover = cover
        // 队列里可能是同一首歌的普通对象快照，按 id 把封面同步过去
        if (typeof onArt === 'function') onArt(song, cover)
      } catch { /* 取不到封面就保持占位图，不影响播放 */ }
    }
  }
  for (let i = 0; i < Math.min(limit, songs.length); i++) worker()
}

/**
 * 扫描设备媒体库。
 * 返回 { granted, items, canAskAgain, error, unsupported }：
 * - granted=false：用户没给读取权限，前端要提示并引导去系统设置开启
 * - unsupported=true：当前平台没有这个能力（网页版 / iOS）
 */
export async function scanDeviceMusic() {
  if (!isAndroidApp()) return { granted: true, items: [], unsupported: true }
  try {
    const plugin = mediaLibraryPlugin()
    if (!plugin) return { granted: true, items: [], unsupported: true }
    const res = await plugin.scan()
    return {
      granted: res.granted !== false,
      canAskAgain: !!res.canAskAgain,
      error: res.error || '',
      items: (res.items || []).map(toDeviceSong)
    }
  } catch (e) {
    return { granted: true, items: [], error: String(e?.message || e) }
  }
}

/** 打开本应用的系统设置页：权限被永久拒绝后系统不会再弹框，只能让用户自己去开 */
export async function openDeviceMusicSettings() {
  if (!isAndroidApp()) return false
  try {
    const plugin = mediaLibraryPlugin()
    if (!plugin) return false
    await plugin.openAppSettings()
    return true
  } catch {
    return false
  }
}