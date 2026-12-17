// 存储工具：收藏与最近播放改用 IndexedDB 持久化（上限 999 条，超出删除最早加入的一条），
// 其余偏好（播放列表/音量/搜索/桌面歌词）仍存 localStorage。
// 全部收藏/历史 API 改为异步（返回 Promise）。
// 云端收藏同步：收藏记录带 ts 与 deleted 墓碑，与服务端共用 shared/account-core.js 的 LWW 合并规则。
import { mergeRecords, visibleSongs } from '../../shared/account-core.js'

const KEYS = {
  RECENT_PLAYS: 'musichub_recent',
  SEARCH_HISTORY: 'musichub_search_history',
  PLAY_LIST: 'musichub_playlist',
  VOLUME: 'musichub_volume',
  // 播放会话：WebView 被系统回收/重载后，据此恢复当前歌曲、索引与进度
  PLAYBACK_SESSION: 'musichub_playback_session',
  // 随机播放队列：记录本轮待播/已播顺序，重开后接着上一轮播而不是整轮重来
  SHUFFLE_STATE: 'musichub_shuffle_state',
  // 电台接管播放列表前的备份：电台会整表替换并落盘，没有备份的话退出电台或重启后原列表就彻底没了
  RADIO_BACKUP: 'musichub_radio_backup'
}

// 收藏/最近播放上限
const MAX_ITEMS = 999

// IndexedDB 结构化克隆无法序列化 Vue 的 reactive Proxy（会抛 DataCloneError），
// 入库前统一转成纯普通对象
function toPlain(obj) {
  return JSON.parse(JSON.stringify(obj))
}

// ---------- IndexedDB 封装 ----------
const DB_NAME = 'musichub_db'
// v2：新增 downloads（本地音乐）store；老用户打开时自动升级建表
const DB_VERSION = 2
// 三个 object store：favorites 收藏、recent 最近播放、downloads 已下载本地音乐，keyPath 用歌曲 id
const STORE_FAVORITES = 'favorites'
const STORE_RECENT = 'recent'
const STORE_DOWNLOADS = 'downloads'

let dbPromise = null

// 打开数据库（单例，惰性初始化）
function openDB() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_FAVORITES)) {
        db.createObjectStore(STORE_FAVORITES, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(STORE_RECENT)) {
        db.createObjectStore(STORE_RECENT, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(STORE_DOWNLOADS)) {
        db.createObjectStore(STORE_DOWNLOADS, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => { reject(req.error) }
  })
  return dbPromise
}

// 事务中执行回调，事务状态变化时进行写操作，完成时 resolve/失败时 reject
function withStore(storeName, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    tx.oncomplete = finish
    tx.onerror = () => { done = true; reject(tx.error) }
    tx.onabort = () => { done = true; reject(tx.error) }
    fn(store, finish)
  }))
}

// 读取某个 store 的全部记录（不保证顺序，调用方再排序）
function getAllRecords(storeName) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const req = tx.objectStore(storeName).getAll()
    req.onsuccess = () => resolve(req.result || [])
    req.onerror = () => reject(req.error)
  }))
}

// 批量写入记录，并把 store 内不在新列表中的旧记录删除
function putRecords(storeName, records) {
  return withStore(storeName, 'readwrite', (store) => {
    for (const r of records) store.put(r)
  })
}

// 整体替换某个 store 的全部记录（先清空再写入）。
// 收藏同步需要它：合并后的列表可能比原列表短，只 put 会留下已删除的旧记录。
function replaceRecords(storeName, records) {
  return withStore(storeName, 'readwrite', (store) => {
    store.clear()
    for (const r of records) store.put(r)
  })
}

function deleteRecord(storeName, id) {
  return withStore(storeName, 'readwrite', (store) => {
    store.delete(id)
  })
}

// 旧 localStorage 数据一次性迁移到 IndexedDB。
// 只迁移收藏与最近播放两个 key，保证老用户数据不丢失。
// 注意：逐一安全写入，只有写库成功才 removeItem，避免失败时把源数据也清掉。
async function migrateLegacyData() {
  const results = await Promise.allSettled([
    migrateKey('musichub_favorites', STORE_FAVORITES),
    migrateKey('musichub_recent', STORE_RECENT)
  ])
  // 任一迁移失败都不抛出，避免 migratePromise 永久卡死后续全部读写
  results.forEach(r => { if (r.status === 'rejected') console.warn('IndexedDB 迁移失败:', r.reason) })
}

async function migrateKey(key, storeName) {
  const legacy = JSON.parse(localStorage.getItem(key) || '[]')
  if (!Array.isArray(legacy) || !legacy.length) return
  // 过滤缺失 id 的脏数据（真实浏览器中无效 key 会令写入事务整体失败）
  const valid = legacy.filter(s => s && s.id != null && s.id !== '')
  if (!valid.length) return
  // 根据旧数组顺序生成加入时间：靠前（index 小）越新，ts 越大
  const now = Date.now()
  const records = valid.map((song, i) => ({
    id: song.id,
    song: toPlain(song),
    ts: now + (valid.length - i)
  })).slice(0, MAX_ITEMS)
  await putRecords(storeName, records)
  // 写库成功后才删除源数据，失败则不删，下次可重新迁移
  localStorage.removeItem(key)
}

// 迁移只执行一次的并发保护；一旦迁移失败重置，下次调用可重新尝试
let migratePromise = null
function ensureMigrated() {
  if (!migratePromise) {
    migratePromise = migrateLegacyData().catch(err => {
      console.warn('IndexedDB 首次迁移失败，重置以便重试:', err)
      migratePromise = null
    })
  }
  return migratePromise
}

// 取指定 store 的歌曲列表，按加入时间倒序（最新在前）
async function getSongList(storeName) {
  await ensureMigrated()
  const records = await getAllRecords(storeName)
  return records.sort((a, b) => b.ts - a.ts).map(r => r.song)
}

// 新增一条记录：相同 id 不重复插入；若超过上限则删除最早（ts 最小）的一条
async function addSongRecord(storeName, song) {
  await ensureMigrated()
  const records = await getAllRecords(storeName)
  if (records.some(r => r.id === song.id)) return
  records.push({ id: song.id, song: toPlain(song), ts: Date.now() })
  records.sort((a, b) => b.ts - a.ts)
  const kept = records.slice(0, MAX_ITEMS)
  await putRecords(storeName, kept)
}

// 把最近播放置顶：先移除同 id 旧记录，再插入最新；超限删除最早的一条
async function touchRecent(song) {
  await ensureMigrated()
  const records = (await getAllRecords(STORE_RECENT)).filter(r => r.id !== song.id)
  records.push({ id: song.id, song: toPlain(song), ts: Date.now() })
  records.sort((a, b) => b.ts - a.ts)
  const kept = records.slice(0, MAX_ITEMS)
  await putRecords(STORE_RECENT, kept)
}

// ---------- 收藏 ----------
// 记录结构：{ id, song, ts, deleted? }
// deleted=true 为删除墓碑：取消收藏时保留一条墓碑而不是物理删除，
// 这样换设备合并时「已取消的收藏」不会因另一台设备的旧记录而复活。
// 多个订阅者：云端收藏同步与云端音频固化各自注册，互不覆盖。
const favoriteChangeHooks = new Set()

// 兼容既有单订阅者写法（favoriteSync 用），实际按多订阅者注册并返回注销函数
export function setFavoriteChangeHook(fn) {
  return addFavoriteChangeHook(fn)
}

export function addFavoriteChangeHook(fn) {
  if (typeof fn !== 'function') return () => {}
  favoriteChangeHooks.add(fn)
  return () => { favoriteChangeHooks.delete(fn) }
}

function notifyFavoriteChange() {
  for (const hook of favoriteChangeHooks) {
    try { hook() } catch { /* 单个订阅者失败不影响本地收藏与其余订阅者 */ }
  }
}

// 读取全部收藏记录（含墓碑），供云端同步使用
export async function getFavoriteRecords() {
  await ensureMigrated()
  return getAllRecords(STORE_FAVORITES)
}

// 与远端记录做 LWW 合并并整体替换本地 store，返回合并后的全量记录
export async function mergeFavoriteRecords(remoteRecords) {
  await ensureMigrated()
  const local = await getAllRecords(STORE_FAVORITES)
  const merged = mergeRecords(local, remoteRecords)
  await replaceRecords(STORE_FAVORITES, merged)
  return merged
}

// 界面使用的歌曲列表：过滤墓碑，按加入时间倒序
export async function getFavorites() {
  return visibleSongs(await getFavoriteRecords())
}

export async function addFavorite(song) {
  await ensureMigrated()
  if (!song || song.id == null) return
  const records = (await getAllRecords(STORE_FAVORITES)).filter(r => r.id !== song.id)
  records.push({ id: song.id, song: toPlain(song), ts: Date.now(), deleted: false })
  const kept = records.sort((a, b) => b.ts - a.ts).slice(0, MAX_ITEMS)
  await replaceRecords(STORE_FAVORITES, kept)
  notifyFavoriteChange()
}

export async function removeFavorite(songId) {
  await ensureMigrated()
  const records = await getAllRecords(STORE_FAVORITES)
  const idx = records.findIndex(r => r.id === songId)
  if (idx === -1) return
  records[idx] = { id: records[idx].id, song: records[idx].song || null, ts: Date.now(), deleted: true }
  await replaceRecords(STORE_FAVORITES, records)
  notifyFavoriteChange()
}

export async function isFavorite(songId) {
  const records = await getAllRecords(STORE_FAVORITES)
  return records.some(r => r.id === songId && !r.deleted)
}

// 音频固化完成后把服务器副本信息写回收藏记录（不改 ts，避免影响 LWW 排序）。
// cloudAudio 会随收藏同步带到云端，换设备登录后无需重新解析源链接即可直接播放。
export async function updateFavoriteSongAudio(songId, cloudAudio) {
  await ensureMigrated()
  if (songId == null || !cloudAudio || !cloudAudio.key || !cloudAudio.url) return false
  const records = await getAllRecords(STORE_FAVORITES)
  const idx = records.findIndex(r => r.id === songId)
  if (idx === -1 || records[idx].deleted || !records[idx].song) return false
  const song = { ...toPlain(records[idx].song), cloudAudio: toPlain(cloudAudio) }
  records[idx] = { ...records[idx], song }
  await replaceRecords(STORE_FAVORITES, records)
  notifyFavoriteChange()
  return true
}

// ---------- 最近播放 ----------
export async function getRecentPlays() {
  return getSongList(STORE_RECENT)
}

export async function addRecentPlay(song) {
  await touchRecent(song)
}

// ---------- 本地音乐（已下载） ----------
// 记录结构：{ id, song, ts, size, fileName, filePath(APK 文件相对路径), blob(仅网页版) }
// 列表只返回元信息，不带 blob，避免大对象拖慢渲染；播放时再按 id 取完整记录。
export async function getDownloads() {
  await ensureMigrated()
  const records = await getAllRecords(STORE_DOWNLOADS)
  return records
    .sort((a, b) => b.ts - a.ts)
    .map(r => ({ id: r.id, song: r.song, ts: r.ts, size: r.size || 0, fileName: r.fileName || '', filePath: r.filePath || '' }))
}

// 取单条完整记录（网页版含音频 blob，用于本地播放）
export async function getDownloadRecord(id) {
  await ensureMigrated()
  return openDB().then(db => new Promise((resolve, reject) => {
    const req = db.transaction(STORE_DOWNLOADS, 'readonly').objectStore(STORE_DOWNLOADS).get(id)
    req.onsuccess = () => resolve(req.result || null)
    req.onerror = () => reject(req.error)
  }))
}

export async function isDownloaded(id) {
  const rec = await getDownloadRecord(id)
  return !!rec
}

// 写入/覆盖一条下载记录（同 id 重复下载视为更新）
export async function addDownloadRecord(record) {
  await ensureMigrated()
  await withStore(STORE_DOWNLOADS, 'readwrite', (store) => {
    store.put(toPlain({ ...record, blob: undefined }))
  })
}

// 网页版专用：连音频 blob 一起入库（Filesystem 不可用时本地播放的数据源）。
// blob 不能被 toPlain 的 JSON 序列化，单独走结构化克隆写入。
export async function addDownloadRecordWithBlob(record) {
  await ensureMigrated()
  await withStore(STORE_DOWNLOADS, 'readwrite', (store) => {
    store.put(record)
  })
}

export async function removeDownloadRecord(id) {
  await deleteRecord(STORE_DOWNLOADS, id)
}

// ---------- 以下仍用 localStorage ----------
export function getSearchHistory() {
  return JSON.parse(localStorage.getItem(KEYS.SEARCH_HISTORY) || '[]')
}

export function addSearchHistory(keyword) {
  let list = getSearchHistory().filter(k => k !== keyword)
  list.unshift(keyword)
  if (list.length > 10) list = list.slice(0, 10)
  localStorage.setItem(KEYS.SEARCH_HISTORY, JSON.stringify(list))
  return list
}

export function clearSearchHistory() {
  localStorage.removeItem(KEYS.SEARCH_HISTORY)
  return []
}

export function getPlaylist() {
  return JSON.parse(localStorage.getItem(KEYS.PLAY_LIST) || '[]')
}

export function savePlaylist(list) {
  localStorage.setItem(KEYS.PLAY_LIST, JSON.stringify(list))
}

export function getVolume() {
  return parseFloat(localStorage.getItem(KEYS.VOLUME) || '0.7')
}

export function saveVolume(v) {
  localStorage.setItem(KEYS.VOLUME, String(v))
}

// ---------- 播放会话持久化 ----------
// 读取上次播放会话；数据损坏或缺少歌曲 id 时返回 null，避免启动阶段抛错。
export function getPlaybackSession() {
  try {
    const raw = localStorage.getItem(KEYS.PLAYBACK_SESSION)
    if (!raw) return null
    const session = JSON.parse(raw)
    if (!session || !session.song || session.song.id == null) return null
    return session
  } catch {
    return null
  }
}

// 保存当前歌曲、索引、进度与播放模式；localStorage 不可用时静默降级，不影响播放。
export function savePlaybackSession(session) {
  try {
    localStorage.setItem(KEYS.PLAYBACK_SESSION, JSON.stringify(session))
  } catch { /* 存储不可用则忽略 */ }
}

// 清空播放会话：歌单清空或当前歌曲被移除且无后续歌曲时调用。
export function clearPlaybackSession() {
  try {
    localStorage.removeItem(KEYS.PLAYBACK_SESSION)
  } catch { /* 存储不可用则忽略 */ }
}

// ---------- 随机播放队列持久化 ----------
// 与播放会话分开存：队列可能含上千首歌，而会话每 5 秒随进度落盘一次，
// 并入会话会让每次进度保存都重新序列化整个队列，所以只在随机模式下切歌时单独写。

// 读取随机播放队列；数据损坏或结构不对（不是 { queue, history } 两个数组）时返回 null，按"没有存档"处理
export function getShuffleState() {
  try {
    const state = JSON.parse(localStorage.getItem(KEYS.SHUFFLE_STATE) || 'null')
    return Array.isArray(state?.queue) && Array.isArray(state?.history) ? state : null
  } catch {
    return null
  }
}

// 保存随机播放队列；state 为 { queue, history }，元素是歌曲 key（正常情况下即歌曲 id）
export function saveShuffleState(state) {
  try {
    localStorage.setItem(KEYS.SHUFFLE_STATE, JSON.stringify(state))
  } catch { /* 存储不可用或超出配额：忽略，重开后按新一轮重新洗牌 */ }
}

// 清空随机播放队列存档：离开随机模式、替换或清空播放列表时调用
export function clearShuffleState() {
  try {
    localStorage.removeItem(KEYS.SHUFFLE_STATE)
  } catch { /* 存储不可用则忽略 */ }
}

// ---------- 电台接管前的播放列表备份 ----------
// 电台会把播放列表整表替换成「种子 + 相似歌曲」并落盘，退出电台时要还原成原来的列表，
// 所以接管前必须先存一份备份。备份跟着落盘：电台进行中 App 被回收/重开时，
// 内存里的电台态会丢，但备份还在，启动时据此把原列表找回来（否则用户原列表被永久覆盖）。

// 读取电台备份；结构不对（没有 playlist 数组）时返回 null，按"没有备份"处理
export function getRadioBackup() {
  try {
    const backup = JSON.parse(localStorage.getItem(KEYS.RADIO_BACKUP) || 'null')
    return Array.isArray(backup?.playlist) ? backup : null
  } catch {
    return null
  }
}

// 保存电台备份；backup 为 { playlist, index, song, playMode }
export function saveRadioBackup(backup) {
  try {
    localStorage.setItem(KEYS.RADIO_BACKUP, JSON.stringify(backup))
  } catch { /* 存储不可用或超出配额：忽略，退出电台时仍能用内存里的备份还原 */ }
}

// 清除电台备份：退出电台还原后、或用户主动换掉播放列表后调用
export function clearRadioBackup() {
  try {
    localStorage.removeItem(KEYS.RADIO_BACKUP)
  } catch { /* 存储不可用则忽略 */ }
}

const DL_KEYS = {
  COLOR: 'musichub_desktop_lyrics_color'
}

export function getDesktopLyricsColor() {
  return localStorage.getItem(DL_KEYS.COLOR) || '#818cf8'
}

export function setDesktopLyricsColor(c) {
  localStorage.setItem(DL_KEYS.COLOR, c)
}