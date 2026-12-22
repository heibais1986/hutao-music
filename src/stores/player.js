import { defineStore } from 'pinia'
import { ref, computed, watch, toRaw } from 'vue'
import {
  getPlaylist, savePlaylist, addRecentPlay, getVolume, saveVolume,
  getPlaybackSession, savePlaybackSession, clearPlaybackSession,
  getShuffleState, saveShuffleState, clearShuffleState,
  getRadioBackup, saveRadioBackup, clearRadioBackup
} from '../utils/storage'
import { fetchSimilarSongs } from '../services/api'

// ---------- 随机播放：整列表洗牌，一轮之内每首歌恰好播一次 ----------
// 旧做法每切一次歌都在「除当前歌曲外的 N-1 首」里等概率重抽，播过的歌并不会出局（有放回抽样），
// 于是有的歌短时间内反复出现、有的歌很久都轮不到：N 首歌要切约 N·lnN 次才能都听到一遍。
// 现在把全部歌洗一次牌排成待播队列，从队首依次播，播完再排下一轮。
// 下一轮的顺序不是整体重洗（那样上一轮末尾刚听过的歌可能排到新一轮开头，照样很快重复），
// 而是带约束地打乱，保证同一首歌相邻两次播放的间隔落在 N/2 ~ 1.5N 之间：
// 既不会很快重复，也不会太久听不到。队列是确定的，所以"下一首"还能被精确预取。

// 播放历史的基础保留量。实际保留量 = 当前列表长度 + 这个值：
// 一轮最多播 n 首，必须让整轮都留在历史里，否则列表很大时这一轮前面播过的歌会被忘掉、
// 被当成新歌重新排进队列；多留的这部分供"上一首"跨轮回溯，同时避免长时间挂机无限增长
const SHUFFLE_HISTORY_BASE = 2000

// 没有 id 的歌曲按对象身份发的临时 key。队列要能序列化落盘，所以不能直接存歌曲对象
let anonKeySeq = 0
const anonKeys = new WeakMap()

// 取歌曲在随机队列里使用的 key：有 id 用 id（与播放列表去重、按 id 查下标的口径一致）；
// 没有 id 的歌按对象身份发临时 key 兜底，否则它们会全部被当成同一首。
// song：播放列表里的歌曲对象；没有传歌曲时返回 null
function songKey(song) {
  if (!song) return null
  // 统一按原始对象算：同一个对象经响应式代理访问时也要得到相同的 key
  song = toRaw(song)
  const id = song.id
  if (id != null && id !== '') return id
  let key = anonKeys.get(song)
  if (key === undefined) {
    key = `#anon${++anonKeySeq}`
    anonKeys.set(song, key)
  }
  return key
}

// ---------- 单曲电台：以一首歌为种子，播放队列由相似歌曲流接管 ----------
// 交互：歌曲卡/播放条点「电台」→ 拉一批相似歌曲 → 替换播放列表并立即播放种子歌；
// 队列快播完时自动续拉下一批，播完一批接一批，实现「电台」式的连续播放。
// 电台是「临时接管」：接管前把原播放列表与播放位置备份下来（内存 + localStorage 双份），
// 退出电台时整表还原并回到原来那首歌；电台进行中 App 被回收/重开时也按备份还原，
// 否则播放列表已经被电台内容落盘，用户的原列表就永久丢了。

// 网易云的相似歌曲接口一次只给 5 首且不支持翻页（offset 无效），
// 所以续播靠「种子漂移」：把这一批里的某首歌当成下一轮的种子再拉一批，
// 电台因此能一直往下挖，不会播几首就断流。
// 队列里剩余电台歌曲少于这个数时就预拉下一批，保证不会播到一半断流
const RADIO_KEEP = 3

// 电台种子的唯一标识：有 id 用 id，没有 id（跨平台歌曲等）用「歌名|歌手」。
// 导出给按钮组件判断「是不是我这首歌正在生成电台」，两边口径必须一致，否则按钮状态会错位。
export function radioSeedKey(song) {
  return song?.id || `${song?.title}|${song?.artist}`
}

export const usePlayerStore = defineStore('player', () => {
  // 启动时若发现电台备份：说明上次是在电台进行中被关闭/被系统回收的。
  // 电台态只在内存里、不会跨重启恢复，但播放列表已经按电台内容落盘，
  // 这里按备份还原原列表与播放位置，避免用户的原列表被电台流永久覆盖。
  const startupBackup = getRadioBackup()
  const playlist = ref(startupBackup ? startupBackup.playlist : getPlaylist())
  // 启动时恢复上次播放会话：只恢复歌曲/索引/进度/模式，不自动出声，
  // 避免 WebView 被系统回收后重新打开 App 时进度归零、播放按钮无歌可播。
  const savedSession = getPlaybackSession()
  // 有电台备份时以备份为准：会话里那首是电台歌，已经不在还原后的列表里
  const restoredSong = startupBackup ? (startupBackup.song || null) : (savedSession?.song || null)
  const currentSong = ref(restoredSong)
  const currentIndex = ref(restoredSong ? playlist.value.findIndex(s => s.id === restoredSong.id) : -1)
  const isPlaying = ref(false)
  const volume = ref(getVolume())
  // 备份还原时进度归零：会话里的进度属于电台歌，不能套到原列表那首上
  const currentTime = ref(startupBackup ? 0 : (Number(savedSession?.time) || 0))
  const duration = ref(startupBackup ? 0 : (Number(savedSession?.duration) || 0))
  const playMode = ref(['sequence', 'loop', 'random'].includes(savedSession?.playMode) ? savedSession.playMode : 'sequence')
  // 备份用完即弃：写回还原后的列表并清掉备份，避免下次启动重复还原
  if (startupBackup) {
    savePlaylist(playlist.value)
    clearRadioBackup()
  }
  const showPlaylist = ref(false)
  const rawLyrics = ref('')
  const rawTransLyrics = ref('')
  const currentLyricIndex = ref(-1)
  // 桌面歌词默认开启：未做过选择（localStorage 无值）时播放即在播放栏上方显示歌词条，
  // 网页与 App 共用同一开关；用 !== '0' 而非 === '1' 才能让"从未设置过"的老用户/新安装也自动生效。
  // 手动关闭写入 '0'，但只在当前这首歌内有效：切歌后由下面的 watch 强制恢复默认开。
  const desktopLyrics = ref(localStorage.getItem('hutao_dl_on') !== '0')
  watch(desktopLyrics, v => localStorage.setItem('hutao_dl_on', v ? '1' : '0'))

  // 切歌后强制重新打开桌面歌词：把"关"降级为仅本首歌有效的临时操作。
  // 统一监听 currentSong 变化可覆盖 playSong / playNext / playPrev / playAll /
  // 删除当前歌曲 / 自动播完切下一首等所有入口，新增切歌入口也不会漏。
  let lastLyricsSongKey = songKey(currentSong.value)
  watch(currentSong, song => {
    const key = songKey(song)
    // 用 songKey（有 id 用 id，无 id 按对象身份）判定是否真换了歌：
    // 列表增删导致同一首歌对象重建时不应误触发，清空列表置 null 也不算切歌
    if (!key || key === lastLyricsSongKey) {
      lastLyricsSongKey = key
      return
    }
    lastLyricsSongKey = key
    desktopLyrics.value = true
    // 同步清掉"用户关过"的 '0'，避免切歌后重开 App 又读回关闭状态
    localStorage.setItem('hutao_dl_on', '1')
  })
  const showLyricsPanel = ref(false)
  const seekTime = ref(-1)
  // 收藏变更版本号：任意入口（播放条/榜单/歌曲卡）收藏变动后 +1，首页据此刷新"我的喜欢"列表
  const favVersion = ref(0)
  // 下载变更版本号：任意入口下载/删除本地歌曲后 +1，各列表据此刷新"已下载"标记
  const dlVersion = ref(0)
  // 最近播放变更版本号：任意入口写入播放记录后 +1，首页/我的页据此刷新「最近播放」列表
  const recentVersion = ref(0)

  // 记录最近播放：收藏/历史改用 IndexedDB 后为异步，播放流程不等待返回值；
  // 落盘成功后再通知界面刷新，避免列表读到还没写完的旧数据，失败静默即可
  function recordRecent(song) {
    addRecentPlay(song).then(() => { recentVersion.value++ }).catch(() => {})
  }

  // 单曲电台状态：
  // active  是否处于电台模式（播放队列由电台流接管）
  // origin  用户点「电台」时的那首歌（界面用来显示电台从哪首起播）
  // seed    下一轮要用的种子歌（电台以此为起点找相似歌曲，播着播着会往下漂）
  // loading 正在拉取电台歌曲（拉取中不允许重复触发）
  // exhausted 已经挖不出更多相似歌曲了
  // songIds 队列中属于电台的歌曲 id，用于判断还剩几首电台歌
  const radio = ref({ active: false, origin: null, seed: null, loading: false, exhausted: false, songIds: [] })

  // 电台是否正在以某首歌为种子拉取（歌曲卡/播放条按钮据此显示加载态）。
  // 存的是 radioSeedKey(seed)：按钮组件拿自己的 key 比对，多个入口共用同一份状态。
  const radioLoadingId = ref('')

  // 电台接管前的备份：{ playlist, index, song }。
  // 只在「从普通列表进入电台」时记录；电台中再次点电台（换种子）不能覆盖它，
  // 否则备份会变成电台列表，退出时就回不到最初的列表了。
  let radioBackup = null

  // 电台代次：每次重置/新开电台 +1。在途请求返回后据此判断结果是否还属于当前这一轮，
  // 只比对 seed.id 挡不住「退出后用同一首歌重开」「旧请求返回时新一轮正在 loading」这类串台。
  let radioGen = 0

  const playModes = ['sequence', 'loop', 'random']

  const nextMode = computed(() => playModes[(playModes.indexOf(playMode.value) + 1) % playModes.length])

  // 随机队列（存歌曲 key，见 songKey），只在随机模式下有内容：
  // shuffleQueue：本轮还没播的歌，按即将播放的先后排列，队首就是下一首；
  // shuffleHistory：播放历史，按播放先后排列，末尾永远是当前这首（排下一轮顺序、"上一首"回溯都用它）。
  // 启动时恢复上次的存档：App 被系统回收后重开要接着这一轮播，否则刚播过的歌又很快再出现
  const savedShuffle = playMode.value === 'random' ? getShuffleState() : null
  let shuffleQueue = savedShuffle?.queue || []
  let shuffleHistory = savedShuffle?.history || []
  // 播放列表的 key → 首次出现的下标，以及它是否需要按当前列表重建。
  // 列表可能很大，每次切歌都重新扫描一遍太浪费，所以只在列表真的变化后才重建；
  // 播放列表只在本 store 内修改，各修改入口改完把 shuffleDirty 置回 true
  let shuffleIndex = new Map()
  let shuffleDirty = true

  // 把当前播放会话写入 localStorage；进度由 PlayerBar 的 timeupdate 低频刷新，
  // 切歌/暂停/切模式等关键状态变化时立即保存，保证后台被回收后仍能续播。
  function persistPlayback() {
    if (!currentSong.value) {
      clearPlaybackSession()
      return
    }
    savePlaybackSession({
      song: currentSong.value,
      index: currentIndex.value,
      time: currentTime.value,
      duration: duration.value,
      playMode: playMode.value,
      savedAt: Date.now()
    })
  }

  function playSong(song) {
    // 随机模式下先整理一次：确保切换前的当前这首已在播放历史末尾（排下一轮顺序要用到它）
    if (playMode.value === 'random') normalizeShuffle()
    currentSong.value = song
    const idx = playlist.value.findIndex(s => s.id === song.id)
    if (idx === -1) {
      playlist.value.unshift(song)
      currentIndex.value = 0
    } else {
      currentIndex.value = idx
    }
    shuffleDirty = true
    // 随机模式下手动点歌也要同步队列：点的这首已经播了，从待播队列摘掉（本轮后面不会再排到它），
    // 并成为播放历史末尾（即当前这首），"上一首"据此回到之前在播的那首。
    // 重复点当前正在播的这首歌不算切换，不动队列
    if (playMode.value === 'random') {
      const key = currentSongKey()
      if (shuffleHistory[shuffleHistory.length - 1] !== key) {
        shuffleQueue = shuffleQueue.filter(k => k !== key)
        pushShuffleHistory(key)
        persistShuffle()
      }
    }
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    recordRecent(song)
    isPlaying.value = true
    persistPlayback()
  }

  function togglePlay() {
    if (currentSong.value) {
      isPlaying.value = !isPlaying.value
      persistPlayback()
    }
  }

  // 当前这首歌的 key；当前没有歌（或不在列表里）时返回 null
  function currentSongKey() {
    return songKey(playlist.value[currentIndex.value])
  }

  // 把 key 对应的歌记入播放历史末尾（即成为当前这首）
  function pushShuffleHistory(key) {
    shuffleHistory.push(key)
    // 超出保留量时丢弃最早的（当前这首在末尾，不会被丢）
    const limit = SHUFFLE_HISTORY_BASE + playlist.value.length
    if (shuffleHistory.length > limit) shuffleHistory.splice(0, shuffleHistory.length - limit)
  }

  // 随机队列落盘：队列或历史每次变化后调用
  function persistShuffle() {
    saveShuffleState({ queue: shuffleQueue, history: shuffleHistory })
  }

  // 清空随机队列（含存档）：离开随机模式、替换或清空播放列表时调用。
  // 其他模式下切歌不会同步进队列，留着只会变成过期数据
  function resetShuffle() {
    shuffleQueue = []
    shuffleHistory = []
    shuffleDirty = true
    clearShuffleState()
  }

  // 把一批歌 keys 插进待播队列的随机位置：每首落在任意位置的概率都相同
  function enqueueShuffle(keys) {
    for (const key of keys) {
      shuffleQueue.splice(Math.floor(Math.random() * (shuffleQueue.length + 1)), 0, key)
    }
  }

  // 播放列表变过后，按当前列表校正随机队列和历史（由 normalizeShuffle 在 shuffleDirty 时调用）
  function syncShuffleWithPlaylist() {
    // 直接遍历原始数组而不是响应式代理：经代理逐个访问元素要慢上百倍
    const list = toRaw(playlist.value)
    const index = new Map()
    for (let i = 0; i < list.length; i++) {
      const key = songKey(list[i])
      // 同一 key 重复出现时只认第一首，随机里也只算一首
      if (!index.has(key)) index.set(key, i)
    }
    shuffleIndex = index
    // 已移出列表的歌从历史和队列里剔除
    shuffleHistory = shuffleHistory.filter(key => index.has(key))
    const queued = new Set(shuffleQueue)
    shuffleQueue = shuffleQueue.filter(key => index.has(key))
    // 队列空了由调用方排下一轮
    if (!shuffleQueue.length) return
    // 本轮还没播完：新加入列表、且没播过的歌插到队列的随机位置（本轮就能播到）
    const played = new Set(shuffleHistory)
    const fresh = []
    for (const key of index.keys()) {
      if (!queued.has(key) && !played.has(key)) fresh.push(key)
    }
    enqueueShuffle(fresh)
  }

  // 本轮播完后排下一轮的顺序，返回新的待播队列（包含当前这首，它在下一轮同样播一次）。
  // 每首歌先按"距上次播放的远近"定一个基准位置（刚播过的排最后，越久没播越靠前，
  // 理想情况下每首歌恰好每隔 N 首播一次），再加 [0, N/2) 的随机扰动后排序。
  // 排序后每首歌的新位置最多比基准前移/后移 N/2，所以相邻两次播放的间隔落在 N/2 ~ 1.5N 之间
  function nextRoundOrder() {
    const n = shuffleIndex.size
    const curKey = currentSongKey()
    // 列表里只有当前这一首时没有下一轮可排，返回空队列（切歌时据此保持不动）
    if (n === 0 || (n === 1 && curKey !== null)) return []
    // 历史末尾是最近播的：上次播放在历史第 pos 位的歌，距今已隔 end-pos 首
    const lastPos = new Map()
    for (let i = 0; i < shuffleHistory.length; i++) lastPos.set(shuffleHistory[i], i)
    const end = shuffleHistory.length - 1
    const items = []
    for (const key of shuffleIndex.keys()) {
      const pos = lastPos.get(key)
      // 播过的歌：基准为负说明很久没播，按最靠前算。
      // 没播过的歌一律按最靠前算（它们最该先播）：这样刚进入随机模式时正在播的那首会排在本轮最后，
      // 不会很快又听到；若给它们随机基准，偶尔会把它挤到本轮很靠前的位置
      const base = pos === undefined ? 0 : Math.max(0, n - 1 - (end - pos))
      items.push({ key, rank: base + Math.random() * n / 2 })
    }
    items.sort((a, b) => a.rank - b.rank)
    return items.map(item => item.key)
  }

  // 整理随机队列（切歌、预取前都会调用，只整理不消费）
  function normalizeShuffle() {
    const curKey = currentSongKey()
    // 历史末尾应是当前这首：刚进入随机模式、移除当前歌曲后换了歌等情况在这里补记
    if (curKey !== null && shuffleHistory[shuffleHistory.length - 1] !== curKey) pushShuffleHistory(curKey)
    // 播放列表变过才重新对照一遍列表，否则沿用现有队列
    if (shuffleDirty) {
      syncShuffleWithPlaylist()
      shuffleDirty = false
    }
    // 队列空了 = 本轮播完（或刚进入随机模式）：排下一轮
    if (!shuffleQueue.length) shuffleQueue = nextRoundOrder()
    // 队首不能是当前这首（否则连着重复）。正常排下一轮时不会出现，这里兜底：
    // 队列里只剩当前这首就重排下一轮，否则把它挪到队尾
    if (shuffleQueue[0] === curKey) {
      if (shuffleQueue.length === 1) shuffleQueue = nextRoundOrder()
      else shuffleQueue.push(shuffleQueue.shift())
    }
  }

  // key 对应的歌在播放列表中的下标，找不到返回 -1（查的是 normalizeShuffle 维护的缓存）
  function indexOfShuffleKey(key) {
    const idx = shuffleIndex.get(key)
    return idx === undefined ? -1 : idx
  }

  // 随机模式下"下一首"在播放列表中的下标：只预览、不消费队列。
  // 没有别的歌可切（列表只有当前这一首）时返回当前下标，与顺序模式单首列表的行为一致
  function peekShuffleIndex() {
    normalizeShuffle()
    const key = shuffleQueue[0]
    if (key === undefined) return currentIndex.value
    const idx = indexOfShuffleKey(key)
    // 整理后队首一定在列表里，这里只是兜底
    return idx < 0 ? currentIndex.value : idx
  }

  // 随机模式取"上一首"在播放列表中的下标：优先回到上一首播过的歌；
  // 没有历史可回溯（刚进入随机模式）时取待播队列排在最后的一首，不会和"下一首"撞成同一首。
  // 当前这首放回队首，之后点"下一首"能沿原路前进
  function takeShufflePrevIndex() {
    normalizeShuffle()
    const curIndex = currentIndex.value
    const curKey = currentSongKey()
    // 回溯目标：历史里当前这首的前一首
    const hasCur = curKey !== null && shuffleHistory[shuffleHistory.length - 1] === curKey
    let prevKey = hasCur && shuffleHistory.length > 1 ? shuffleHistory[shuffleHistory.length - 2] : undefined
    // 没有更早的历史：改取待播队列里排在最后的、且不是当前这首的歌
    let from = -1
    if (prevKey === undefined) {
      for (let i = shuffleQueue.length - 1; i >= 0; i--) {
        if (shuffleQueue[i] !== curKey) {
          prevKey = shuffleQueue[i]
          from = i
          break
        }
      }
    }
    // 没有别的歌可切：与顺序模式单首列表一致，保持不动
    if (prevKey === undefined) return curIndex
    const prevIndex = indexOfShuffleKey(prevKey)
    // 整理后它一定在列表里，这里只是兜底
    if (prevIndex < 0) return curIndex
    // 当前这首出历史、放回队首；出历史后末尾自然就是上一首，不必再记。
    // 目标取自队列时它原本不在历史末尾，才需要补记为当前这首
    if (hasCur) shuffleHistory.pop()
    if (from >= 0) shuffleQueue.splice(from, 1)
    if (curKey !== null) shuffleQueue.unshift(curKey)
    if (from >= 0) shuffleHistory.push(prevKey)
    return prevIndex
  }

  // 预览"下一首"会是哪首歌而不真正切换，供播放条提前预取播放地址和音频。
  // 随机模式下就是待播队列的队首，所以预取的歌和实际切到的歌一致
  function peekNextSong() {
    const list = playlist.value
    if (!list.length) return null
    if (playMode.value === 'random') return list[peekShuffleIndex()]
    return list[(currentIndex.value + 1) % list.length]
  }

  function playNext() {
    if (playlist.value.length === 0) return
    if (playMode.value === 'random') {
      const nextIndex = peekShuffleIndex()
      // 队首出队成为下一首，同时成为播放历史的末尾（即当前这首）
      if (shuffleQueue.length) {
        pushShuffleHistory(shuffleQueue.shift())
        persistShuffle()
      }
      currentIndex.value = nextIndex
    } else {
      currentIndex.value = (currentIndex.value + 1) % playlist.value.length
    }
    currentSong.value = playlist.value[currentIndex.value]
    currentTime.value = 0
    duration.value = 0
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
    // 电台模式：队列快播完时后台续拉下一批相似歌曲，保证连播不断流
    maybeExtendRadio()
  }

  function playPrev() {
    if (playlist.value.length === 0) return
    if (playMode.value === 'random') {
      // 回到上一首播过的歌（见 takeShufflePrevIndex），没有别的歌可切时保持不动
      const prevIndex = takeShufflePrevIndex()
      if (prevIndex !== currentIndex.value) persistShuffle()
      currentIndex.value = prevIndex
    } else {
      currentIndex.value = (currentIndex.value - 1 + playlist.value.length) % playlist.value.length
    }
    currentSong.value = playlist.value[currentIndex.value]
    currentTime.value = 0
    duration.value = 0
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
  }

  function addToPlaylist(song) {
    if (!playlist.value.find(s => s.id === song.id)) {
      playlist.value.push(song)
      shuffleDirty = true
      savePlaylist(playlist.value)
    }
  }

  function removeFromPlaylist(songId) {
    const idx = playlist.value.findIndex(s => s.id === songId)
    if (idx === -1) return
    if (idx === currentIndex.value) {
      if (playlist.value.length === 1) {
        currentSong.value = null
        currentIndex.value = -1
        isPlaying.value = false
        currentTime.value = 0
        duration.value = 0
      } else {
        currentIndex.value = idx % (playlist.value.length - 1)
        currentSong.value = playlist.value[currentIndex.value]
        currentTime.value = 0
        duration.value = 0
      }
    } else if (idx < currentIndex.value) {
      currentIndex.value--
    }
    playlist.value.splice(idx, 1)
    shuffleDirty = true
    // 列表被删空后随机队列已无意义，一并清掉（否则会作为过期存档一直留着）
    if (!playlist.value.length) resetShuffle()
    savePlaylist(playlist.value)
    persistPlayback()
  }

  function clearPlaylist() {
    playlist.value = []
    currentSong.value = null
    currentIndex.value = -1
    isPlaying.value = false
    currentTime.value = 0
    duration.value = 0
    // 列表都没了，随机队列和存档一并清掉
    resetShuffle()
    // 队列空了，电台没有继续的意义；用户主动清空列表，电台备份也一并作废
    resetRadio()
    discardRadioBackup()
    savePlaylist(playlist.value)
    clearPlaybackSession()
  }

  function setVolume(v) {
    volume.value = v
    saveVolume(v)
  }

  function togglePlayMode() {
    playMode.value = nextMode.value
    // 离开随机模式就清掉随机队列，下次进入时按当时的列表重新洗牌
    if (playMode.value !== 'random') resetShuffle()
    persistPlayback()
  }

  function togglePlaylist() {
    showPlaylist.value = !showPlaylist.value
  }

  // 关闭播放列表面板（供面板内关闭按钮使用）
  function closePlaylist() {
    showPlaylist.value = false
  }

  // 播放全部：清空原播放列表并替换为传入列表，从第一首开始播放
  // fromRadio：电台接管队列时调用，此时不能作废电台备份（备份正是为退出电台时还原而存的）
  function playAll(songs, { fromRadio = false } = {}) {
    if (!songs?.length) return
    playlist.value = [...songs]
    // 换了列表，随机队列按新列表重新开始，旧列表的待播/历史不再沿用
    resetShuffle()
    // 队列已经不是电台流了，电台随之退出（startRadio 会在换完队列后重新写回电台态）
    resetRadio()
    // 用户自己换了列表：电台备份里的旧列表已经没有还原的意义，留着只会在下次误还原
    if (!fromRadio) discardRadioBackup()
    currentIndex.value = 0
    currentSong.value = songs[0]
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    recordRecent(currentSong.value)
    isPlaying.value = true
    persistPlayback()
  }

  /**
   * 把异步补齐的歌曲元信息（目前是设备媒体库的内嵌封面）同步回播放队列与当前歌曲。
   * 「播放全部」时队列是设备歌曲的快照，扫描列表后续回填的封面不会自动流到队列，
   * 通知栏/锁屏与重启续播都会一直用旧的空封面，所以这里按 id 统一 patch 并立即落盘。
   * @param {string|number} id 歌曲 id（设备歌曲形如 media:123）
   * @param {Object} patch 要合并的字段，只允许元信息类字段
   */
  function patchSongMeta(id, patch) {
    if (id == null || !patch) return
    let changed = false
    for (const s of playlist.value) {
      if (s?.id !== id) continue
      Object.assign(s, patch)
      changed = true
    }
    // 从会话恢复时 currentSong 可能是独立对象，队列里没有同 id 也要单独更新
    if (currentSong.value?.id === id) {
      Object.assign(currentSong.value, patch)
      changed = true
    }
    if (!changed) return
    // 只改元信息不动列表结构，随机队列的 key 基于 id，无需重建
    savePlaylist(playlist.value)
    // 有当前歌才续写会话：没有当前歌时不该由一次元信息 patch 去清播放会话
    if (currentSong.value) persistPlayback()
  }

  // 通知收藏列表变更（首页据此刷新"我的喜欢"）
  function touchFavVersion() {
    favVersion.value++
  }

  // 通知本地下载列表变更（歌曲卡/榜单/我的页据此刷新已下载状态）
  function touchDlVersion() {
    dlVersion.value++
  }

  // ===== 单曲电台 =====

  // 退出电台模式：播放列表被换成别的内容时，队列已经不是电台流，电台自然失效。
  // 代次 +1：让所有在途的电台请求（startRadio / maybeExtendRadio）返回后自行作废，
  // 不再比对 seed.id —— 退出后用同一首歌重开时 id 相同，只靠 id 挡不住串台。
  // 这里不动备份：备份只在用户主动换列表（playAll/clearPlaylist）或退出电台时处理。
  function resetRadio() {
    radioGen++
    radio.value = { active: false, origin: null, seed: null, loading: false, exhausted: false, songIds: [] }
    radioLoadingId.value = ''
  }

  // 作废电台备份：用户自己换了播放列表，或已按备份还原过，再留着只会在下次误还原
  function discardRadioBackup() {
    if (!radioBackup) return
    radioBackup = null
    clearRadioBackup()
  }

  /**
   * 主动退出电台：把播放列表还原成电台接管前的样子，并回到当时那首歌重新播放。
   * 电台是「临时接管」，退出后原列表必须能回来（原来只停续拉、队列仍是电台流，
   * 且电台内容已经落盘，重启后原列表就彻底丢了）。
   * 电台期间手动增删的歌不保留：还原的是接管那一刻的列表。
   */
  function stopRadio() {
    const backup = radioBackup
    resetRadio()
    discardRadioBackup()
    // 没有备份（理论上不会发生）时退化为「只停止续拉」，保持当前队列不动
    if (!backup) return
    playlist.value = backup.playlist
    // 列表换了，随机队列按还原后的列表重新开始
    resetShuffle()
    const song = backup.song
    const idx = song ? playlist.value.findIndex(s => s.id === song.id) : -1
    // 优先用列表里的对象，保证 currentSong 与队列同源（封面 patch 等才一致）
    currentSong.value = idx >= 0 ? playlist.value[idx] : null
    currentIndex.value = idx
    // 从头播放：PlayerBar 监听 currentSong 走的是 loadSong(song, { autoplay: true })，
    // 不带 resumeTime，原进度传不进去，置 0 与实际行为一致
    currentTime.value = 0
    duration.value = 0
    savePlaylist(playlist.value)
    if (currentSong.value) {
      isPlaying.value = true
      persistPlayback()
    } else {
      isPlaying.value = false
      clearPlaybackSession()
    }
  }

  // 队列里还剩几首电台歌（不含当前这首），用来判断要不要预拉下一批
  function remainingRadioCount() {
    const ids = new Set(radio.value.songIds)
    if (!ids.size) return 0
    let n = 0
    for (let i = currentIndex.value + 1; i < playlist.value.length; i++) {
      if (ids.has(playlist.value[i]?.id)) n++
    }
    return n
  }

  // 从一批新歌里挑下一轮的种子：排除正在播放的这首后随机取一首，
  // 这样电台会顺着风格往下漂，又不会固定沿着同一条线走到底
  function pickNextSeed(songs) {
    const curId = currentSong.value?.id
    const pool = songs.filter(s => s && s.id !== curId)
    if (!pool.length) return null
    return pool[Math.floor(Math.random() * pool.length)]
  }

  /**
   * 开启单曲电台：以 seed 这首歌为起点拉一批相似歌曲，替换播放队列并立即播放种子歌。
   * 之后队列快播完时会自动续拉下一批（maybeExtendRadio，种子会顺着新歌往下漂）。
   * 接管前会把原播放列表与播放位置存成备份，退出电台（stopRadio）时整表还原。
   * @param seed 种子歌对象（需要 title/artist；网易云的歌会带上 platformId）
   * @returns { ok: boolean, message?: string, count?: number } 供调用方提示
   */
  async function startRadio(seed) {
    if (!seed || (!seed.title && !seed.artist)) return { ok: false, message: '这首歌缺少歌名/歌手信息' }
    // 本次请求的代次：返回时若代次已变（用户退出了电台 / 又开了别的电台），结果整批作废，
    // 且不能去动当前的电台态与 loadingId —— 那已经是新一轮的状态了
    const gen = ++radioGen
    // 开这次电台之前的电台态：换种子失败时要退回它，不能直接清空。
    // 队列此时还是上一轮电台列表，清掉电台态会让 banner 与「退出」入口消失，原列表就再也还原不回去。
    const prevRadio = radio.value.active
      ? { ...radio.value, songIds: [...radio.value.songIds] }
      : null
    radioLoadingId.value = radioSeedKey(seed)
    radio.value = { active: true, origin: seed, seed, loading: true, exhausted: false, songIds: [] }
    try {
      const { songs } = await fetchSimilarSongs(seed)
      if (gen !== radioGen) return { ok: false, message: '电台已切换' }
      radioLoadingId.value = ''
      if (!songs.length) {
        // 服务端明确答复没有相似歌曲（不是网络问题）：电台起不来，队列保持原样。
        // 电台中换种子时同样要保住原电台态，别把退出入口一起清掉
        if (prevRadio) radio.value = { ...prevRadio, loading: false }
        else resetRadio()
        return { ok: false, message: '没有找到相似歌曲' }
      }
      // 电台队列 = 种子歌 + 相似歌曲（去掉与种子重复的那首）
      const fresh = songs.filter(s => s.id !== seed.id)
      // 备份只在「从普通列表进入电台」时记录：电台中换种子再开一次电台，
      // 必须保留最初那份备份，否则还原出来的会是电台列表而不是用户的原列表。
      // 每首歌浅拷贝一份：队列里的对象后续可能被 patchSongMeta 改写，不能污染备份。
      if (!radioBackup) {
        radioBackup = {
          playlist: playlist.value.map(s => ({ ...s })),
          index: currentIndex.value,
          song: currentSong.value ? { ...currentSong.value } : null
        }
        saveRadioBackup(radioBackup)
      }
      // 先换队列（playAll 内部会重置电台态），再写回新的电台态
      playAll([seed, ...fresh], { fromRadio: true })
      radio.value = {
        active: true,
        origin: seed,
        seed: pickNextSeed(fresh) || seed,
        loading: false,
        exhausted: false,
        songIds: fresh.map(s => s.id)
      }
      return { ok: true, count: fresh.length }
    } catch (e) {
      // 请求期间已退出/换了电台：当前状态属于新一轮，不能被这次失败清掉
      if (gen !== radioGen) return { ok: false, message: '电台已切换' }
      radioLoadingId.value = ''
      // 换种子失败：退回开这次电台之前的电台态，保留 banner 与退出入口。
      // loading 一律解开：本次请求已结束，原先在途的续拉请求因代次变化会被整批丢弃，
      // 锁不解开电台就再也续不了拉了。从普通列表进入时本来就没有电台态，直接重置。
      if (prevRadio) radio.value = { ...prevRadio, loading: false }
      else resetRadio()
      // fetchSimilarSongs 已把浏览器英文错误换成中文文案，这里只做兜底
      return { ok: false, message: e?.message || '电台启动失败' }
    }
  }

  // 电台队列快播完时后台续拉下一批相似歌曲（不阻塞切歌，播到队尾时队列已经续上）
  function maybeExtendRadio() {
    const r = radio.value
    if (!r.active || r.loading || r.exhausted || !r.seed) return
    if (remainingRadioCount() > RADIO_KEEP) return
    const seed = r.seed
    const gen = radioGen
    r.loading = true
    fetchSimilarSongs(seed).then(({ songs }) => {
      // 请求期间可能已经退出电台、换了种子或重开了电台：代次对不上就整批丢弃，
      // 也不去动 loading —— 那已经是新一轮的状态
      if (gen !== radioGen) return
      radio.value.loading = false
      if (!songs.length) {
        // 服务端明确答复挖不到更多了（不是网络问题）：标记枯竭，不再续拉
        radio.value.exhausted = true
        return
      }
      // 只追加队列里还没有的，避免同一首重复出现
      const exist = new Set(playlist.value.map(s => s.id))
      const fresh = songs.filter(s => !exist.has(s.id))
      if (fresh.length) {
        playlist.value.push(...fresh)
        radio.value.songIds = [...radio.value.songIds, ...fresh.map(s => s.id)]
        shuffleDirty = true
        savePlaylist(playlist.value)
      }
      // 种子往下漂：这一批里的某首成为下一轮的种子，电台因此能一直续下去
      const nextSeed = pickNextSeed(fresh)
      if (nextSeed) radio.value.seed = nextSeed
    }).catch(() => {
      // 网络失败/超时不算枯竭：只解锁 loading，下次切歌时会再试一次，
      // 否则一次抖动就会让电台永久停在同一批歌上循环
      if (gen !== radioGen) return
      radio.value.loading = false
    })
  }

  return {
    currentSong, playlist, currentIndex, isPlaying, volume, currentTime, duration,
    playMode,     showPlaylist, playModes, nextMode,
    rawLyrics, rawTransLyrics, currentLyricIndex, desktopLyrics, showLyricsPanel, seekTime, favVersion, dlVersion, recentVersion,
    radio, radioLoadingId,
    playSong, togglePlay, playNext, playPrev, peekNextSong, addToPlaylist, removeFromPlaylist,
    clearPlaylist, setVolume, togglePlayMode, togglePlaylist, closePlaylist, playAll, patchSongMeta, touchFavVersion, touchDlVersion,
    startRadio, stopRadio, maybeExtendRadio,
    persistPlayback
  }
})
