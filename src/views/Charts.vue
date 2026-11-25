<template>
  <div class="charts">
    <header class="page-head">
      <div class="page-head-copy">
        <span class="eyebrow">TOP CHARTS</span>
        <h1 class="page-title">排行榜</h1>
        <p class="page-desc">汇聚七大平台热门歌曲，每日更新</p>
      </div>
      <div class="page-head-art" aria-hidden="true">&#x266B;</div>
    </header>

    <div class="platform-tabs">
      <button
        v-for="p in platforms"
        :key="p"
        class="platform-tab"
        :class="{ active: activePlatform === p }"
        :style="{ '--pf-color': platformColors[p] }"
        @click="switchPlatform(p)"
      >
        <span class="platform-dot"></span>
        {{ p }}
      </button>
    </div>

    <div class="filter-panel">
      <div v-if="sublists.length > 1" class="filter-row">
        <span class="filter-label">榜单</span>
        <div class="sublist-tabs">
          <button v-for="(list, i) in sublists" :key="i" class="sublist-tab" :class="{ active: activeSubList === i }" @click="activeSubList = i">{{ list.name }}</button>
        </div>
      </div>
      <div v-if="currentSongs.length" class="filter-row">
        <span class="filter-label">筛选</span>
        <div class="vip-filter">
          <button class="vip-filter-btn" :class="{ active: vipFilter === 'all' }" @click="vipFilter = 'all'">全部 <span>{{ currentSongs.length }}</span></button>
          <button v-if="vipCount" class="vip-filter-btn" :class="{ active: vipFilter === 'free' }" @click="vipFilter = 'free'">免费 <span>{{ freeCount }}</span></button>
          <button v-if="vipCount" class="vip-filter-btn" :class="{ active: vipFilter === 'vip' }" @click="vipFilter = 'vip'">VIP <span>{{ vipCount }}</span></button>
        </div>
      </div>
    </div>

    <HutaoLoading v-if="loading" text="胡桃正在全力加载中" />
    <div v-if="!loading && !currentSongs.length" class="no-result">暂无榜单数据</div>

    <section v-if="currentSongs.length" class="chart-panel">
      <div class="chart-toolbar">
        <div class="chart-toolbar-title">
          <span class="toolbar-name">{{ currentSubList?.name || '热门歌曲' }}</span>
          <span class="toolbar-count">共 {{ filteredSongs.length }} 首</span>
        </div>
        <button class="play-all-btn" :class="{ playing: playingAll }" @click="playAllFx(filteredSongs)">&#x25B6; 播放全部</button>
      </div>

      <div v-if="filteredSongs.length" class="chart-header-row">
        <span class="col-rank">#</span>
        <span class="col-cover"></span>
        <span class="col-title">歌曲</span>
        <span class="col-artist">歌手</span>
        <span class="col-duration">时长</span>
        <span class="col-action">操作</span>
      </div>

      <div v-if="filteredSongs.length" class="chart-list">
        <div v-for="(song, idx) in filteredSongs" :key="song.id" class="chart-row" @dblclick="store.playSong(song)">
          <span class="col-rank">
            <span class="rank-badge" :class="{ gold: idx === 0, silver: idx === 1, bronze: idx === 2 }">{{ idx + 1 }}</span>
          </span>
          <span class="col-cover" @click.stop="store.playSong(song)">
            <img :src="song.cover" :alt="song.title" class="row-cover" loading="lazy" @error="e => e.target.style.display = 'none'" />
            <span class="cover-play">&#x25B6;</span>
          </span>
          <span class="col-title">
            <span class="row-title">{{ song.title }}</span>
            <span v-if="song.vip" class="chart-vip">VIP</span>
          </span>
          <span class="col-artist">{{ song.artist }}</span>
          <span class="col-duration">{{ song.duration }}</span>
          <span class="col-action">
            <button class="action-btn play-btn" @click="store.playSong(song)" title="播放">&#x25B6;</button>
            <button class="action-btn add-btn" @click="store.addToPlaylist(song)" title="添加到播放列表">&#x2795;</button>
            <!-- 下载到本地：转圈=下载中，绿勾=已入本地音乐，红叉=失败可重试 -->
            <button class="action-btn dl-btn" :class="'dl-' + dlStateOf(song.id)" :disabled="dlStateOf(song.id) === 'loading'" :title="dlTitleOf(song.id)" @click="onDownload(song)">
              <svg v-if="dlStateOf(song.id) === 'loading'" class="dl-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <path d="M21 12a9 9 0 1 1-6.2-8.56" />
              </svg>
              <svg v-else-if="dlStateOf(song.id) === 'done'" class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <svg v-else-if="dlStateOf(song.id) === 'error'" class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              <svg v-else class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </button>
            <button class="action-btn fav-btn" :class="favClass(song.id)" @click="toggleFav(song)" title="收藏"><span class="fav-heart">&#x2665;</span></button>
          </span>
        </div>
        <button v-if="chartHasMore" class="load-more" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? '加载中...' : '加载更多' }}
        </button>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { platforms, platformColors } from '../data/platforms'
import { fetchCharts } from '../services/api'
import { getFavorites, addFavorite, removeFavorite, getDownloads } from '../utils/storage'
import { downloadSongToLocal } from '../utils/localMusic'
import HutaoLoading from '../components/HutaoLoading.vue'

const route = useRoute()
const store = usePlayerStore()

// 支持从首页"查看全部"带平台参数进入，如 /charts?platform=网易云音乐
// 默认展示网易云音乐排行榜（保持平台标签原有顺序）
const DEFAULT_PLATFORM = '网易云音乐'
const PLATFORM_STORAGE_KEY = 'hutao:charts-platform'
// 优先用路由参数（明确导航意图），否则恢复上次选中的平台，都没有才回退默认
const lastPlatform = localStorage.getItem(PLATFORM_STORAGE_KEY)
const activePlatform = ref(route.query.platform && platforms.includes(route.query.platform)
  ? route.query.platform
  : (lastPlatform && platforms.includes(lastPlatform) ? lastPlatform : DEFAULT_PLATFORM))
const activeSubList = ref(0)

const liveData = ref({})
const loading = ref(false)
// 播放全部按钮的弹跳动画状态，触发后短暂点亮再复位
const playingAll = ref(false)

// 播放全部并触发按钮弹跳动画
function playAllFx(songs) {
  if (!songs?.length) return
  playingAll.value = true
  store.playAll(songs)
  setTimeout(() => { playingAll.value = false }, 350)
}

const sublists = computed(() => {
  return liveData.value[activePlatform.value] || []
})

const currentSubList = computed(() => {
  const lists = liveData.value[activePlatform.value]
  if (!lists?.length) return null
  return lists[activeSubList.value] || null
})

const currentSongs = computed(() => {
  return currentSubList.value?.songs || []
})

// VIP 筛选：all=全部，free=免费，vip=VIP
const vipFilter = ref('all')
const freeCount = computed(() => currentSongs.value.filter(s => !s.vip).length)
const vipCount = computed(() => currentSongs.value.filter(s => s.vip).length)
const filteredSongs = computed(() => {
  if (vipFilter.value === 'free') return currentSongs.value.filter(s => !s.vip)
  if (vipFilter.value === 'vip') return currentSongs.value.filter(s => s.vip)
  return currentSongs.value
})

const loadingMore = ref(false)
const chartHasMore = computed(() => !!currentSubList.value?.hasMore)

// "加载更多"：加载当前榜单的下一页并追加到列表
async function loadMore() {
  const list = currentSubList.value
  const platform = activePlatform.value
  if (!list || loadingMore.value || !list.hasMore) return
  loadingMore.value = true
  try {
    const data = await fetchCharts(platform, (list.page || 1) + 1)
    if (data?.length) {
      // 按榜单名匹配下一页数据（fetchCharts 返回当前页所有榜单）
      const next = data.find(l => l.name === list.name)
      if (next?.songs?.length) {
        list.page = (list.page || 1) + 1
        list.songs = list.songs.concat(next.songs)
        list.hasMore = next.hasMore
      } else {
        list.hasMore = false
      }
    } else {
      list.hasMore = false
    }
  } catch {
    list.hasMore = false
  } finally {
    loadingMore.value = false
  }
}

function switchPlatform(p) {
  activePlatform.value = p
  activeSubList.value = 0
  vipFilter.value = 'all'
  localStorage.setItem(PLATFORM_STORAGE_KEY, p)
}

async function loadPlatform(platform) {
  loading.value = true
  try {
    const data = await fetchCharts(platform)
    if (data?.length) {
      liveData.value[platform] = data
    }
  } catch (e) {
  } finally {
    loading.value = false
  }
}

watch(activePlatform, (p) => {
  if (!liveData.value[p]) loadPlatform(p)
})

watch(activeSubList, () => {
  vipFilter.value = 'all'
})

// 路由平台参数变化时（如再次从首页进入）同步切换当前平台
watch(() => route.query.platform, (p) => {
  if (p && platforms.includes(p) && p !== activePlatform.value) {
    switchPlatform(p)
  }
})

onMounted(() => {
  loadPlatform(activePlatform.value)
  // 异步加载已收藏列表，初始化收藏按钮状态
  getFavorites().then(list => { favList.value = list }).catch(() => {})
  // 初始化每行"已下载"标记
  refreshDownloaded()
})

// 收藏状态版本号：点击收藏后 +1 触发 isFav 重算，保证按钮状态实时刷新
const favVersion = ref(0)
// 已收藏歌曲列表（IndexedDB 异步读取，缓存为响应式数组供模板同步判断）
const favList = ref([])
// 每行收藏按钮的动画类（收藏=心动 / 取消=破裂），按歌曲 id 记录
const favAnim = reactive({})
const favAnimTimers = {}

function isFav(songId) {
  favVersion.value // 建立响应式依赖
  return favList.value.some(s => s.id === songId)
}

function favClass(songId) {
  favVersion.value
  const c = { favorited: isFav(songId) }
  const a = favAnim[songId]
  if (a) c[a] = true
  return c
}

async function toggleFav(song) {
  const removing = isFav(song.id)
  if (removing) {
    await removeFavorite(song.id)
  } else {
    await addFavorite(song)
  }
  // 重新从 IndexedDB 拉取收藏列表，保证按钮状态同步
  favList.value = await getFavorites()
  favVersion.value++
  store.touchFavVersion()
  favAnim[song.id] = removing ? 'fav-anim-break' : 'fav-anim-love'
  clearTimeout(favAnimTimers[song.id])
  favAnimTimers[song.id] = setTimeout(() => { favAnim[song.id] = '' }, 800)
}

// ---------- 下载到本地 ----------
// 已下载歌曲 id 集合（挂载/下载变更时刷新）+ 每行临时状态（loading/error）
const downloadedIds = ref(new Set())
const dlAnim = reactive({})
const dlTimers = {}

async function refreshDownloaded() {
  try {
    const list = await getDownloads()
    downloadedIds.value = new Set(list.map(r => r.id))
  } catch { /* IndexedDB 不可用时全部按可下载处理 */ }
}

// 行状态：临时态（下载中/失败）优先，否则看是否已下载
function dlStateOf(songId) {
  return dlAnim[songId] || (downloadedIds.value.has(songId) ? 'done' : 'idle')
}

function dlTitleOf(songId) {
  return { idle: '下载到本地', loading: '正在下载…', done: '已保存到本地音乐', error: '下载失败，点击重试' }[dlStateOf(songId)]
}

async function onDownload(song) {
  const state = dlStateOf(song.id)
  if (state === 'loading' || state === 'done') return
  dlAnim[song.id] = 'loading'
  try {
    await downloadSongToLocal(song, localStorage.getItem('playQuality') || 'standard')
    delete dlAnim[song.id]
    await refreshDownloaded()
    store.touchDlVersion()
  } catch {
    dlAnim[song.id] = 'error'
    clearTimeout(dlTimers[song.id])
    dlTimers[song.id] = setTimeout(() => { delete dlAnim[song.id] }, 2500)
  }
}

// 其他入口（播放条/歌曲卡/我的页）下载或删除后同步本列表标记
watch(() => store.dlVersion, refreshDownloaded)
</script>

<style scoped>
.charts {
  padding-bottom: 8px;
}

/* ===== 页面头：浅色渐变面板 + 右侧大音符水印 ===== */
.page-head {
  position: relative;
  padding: 28px 32px;
  margin-bottom: 20px;
  border-radius: 22px;
  border: 1px solid var(--border-color);
  background: linear-gradient(115deg, var(--bg-card) 0%, var(--bg-card) 52%, var(--accent-softer) 100%);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.page-head::before {
  content: '';
  position: absolute;
  right: -90px;
  top: -140px;
  width: 330px;
  height: 330px;
  border-radius: 50%;
  background: radial-gradient(circle, var(--accent-soft), transparent 66%);
  pointer-events: none;
}

.page-head-art {
  position: absolute;
  right: 30px;
  bottom: -34px;
  font-size: 150px;
  line-height: 1;
  color: var(--accent);
  opacity: 0.07;
  pointer-events: none;
}

.page-head-copy {
  position: relative;
}

.page-title {
  font-size: 36px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.15;
}

.page-desc {
  font-size: 14px;
  color: var(--text-secondary);
  margin-top: 7px;
}

/* ===== 平台标签：横向滚动的胶囊，激活时用平台色描边 ===== */
.platform-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
  padding: 2px 2px 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.platform-tabs::-webkit-scrollbar {
  display: none;
}

.platform-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 0 18px;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  white-space: nowrap;
  flex-shrink: 0;
  transition: color 0.2s, background 0.2s, border-color 0.2s, box-shadow 0.2s;
}

.platform-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--pf-color);
  flex-shrink: 0;
}

.platform-tab:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
}

.platform-tab.active {
  color: var(--pf-color);
  border-color: color-mix(in srgb, var(--pf-color) 45%, transparent);
  background: color-mix(in srgb, var(--pf-color) 10%, var(--bg-card));
  box-shadow: 0 6px 16px color-mix(in srgb, var(--pf-color) 18%, transparent);
}

/* ===== 筛选面板 ===== */
.filter-panel {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px 16px;
  margin-bottom: 18px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  box-shadow: var(--shadow-sm);
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.filter-label {
  width: 30px;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: var(--text-muted);
}

.sublist-tabs,
.vip-filter {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.sublist-tab,
.vip-filter-btn {
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-soft);
  border: 1px solid transparent;
  transition: color 0.2s, background 0.2s, border-color 0.2s;
}

.vip-filter-btn span {
  font-size: 11px;
  opacity: 0.6;
  margin-left: 2px;
}

.sublist-tab:hover,
.vip-filter-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.sublist-tab.active,
.vip-filter-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: rgba(236, 65, 65, 0.24);
}

/* ===== 榜单主体 ===== */
.chart-panel {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 18px;
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.chart-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
}

.chart-toolbar-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.toolbar-name {
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toolbar-count {
  font-size: 12px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.play-all-btn {
  font-size: 12.5px;
  font-weight: 600;
  color: #fff;
  background: var(--gradient-accent);
  padding: 7px 16px;
  border-radius: 999px;
  box-shadow: 0 6px 16px rgba(236, 65, 65, 0.26);
  transition: opacity 0.2s, transform 0.2s;
  flex-shrink: 0;
  white-space: nowrap;
}

.play-all-btn:hover { opacity: 0.88; }
.play-all-btn:active { transform: scale(0.94); }
.play-all-btn.playing { animation: playall-pop 0.3s ease; }

@keyframes playall-pop {
  0% { transform: scale(1); }
  40% { transform: scale(1.08); }
  100% { transform: scale(1); }
}

.chart-header-row,
.chart-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 20px;
  font-size: 13px;
}

.chart-header-row {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  background: var(--bg-soft);
  border-top: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}

.chart-row {
  transition: background 0.2s;
}

.chart-row:hover {
  background: var(--bg-hover);
}

.chart-row + .chart-row {
  border-top: 1px solid color-mix(in srgb, var(--border-color) 55%, transparent);
}

.col-rank { width: 40px; text-align: center; flex-shrink: 0; }
.col-cover { position: relative; width: 48px; flex-shrink: 0; }
.col-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; }
.col-artist { width: 150px; color: var(--text-secondary); flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.col-duration { width: 58px; color: var(--text-muted); text-align: right; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.col-action { width: 134px; display: flex; gap: 2px; flex-shrink: 0; opacity: 0.35; transition: opacity 0.2s; }

.chart-row:hover .col-action {
  opacity: 1;
}

.rank-badge {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  font-size: 12px;
  font-weight: 800;
  color: var(--text-muted);
  background: var(--bg-soft);
  font-variant-numeric: tabular-nums;
}

.rank-badge.gold {
  color: #fff;
  background: linear-gradient(135deg, #ffc561, #e19a2a);
  box-shadow: 0 4px 10px rgba(225, 154, 42, 0.32);
}

.rank-badge.silver {
  color: #fff;
  background: linear-gradient(135deg, #cdd7e6, #909db6);
}

.rank-badge.bronze {
  color: #fff;
  background: linear-gradient(135deg, #e5a67d, #bb7446);
}

.col-cover img.row-cover {
  width: 48px;
  height: 48px;
  border-radius: 10px;
  object-fit: cover;
  background: var(--bg-hover);
  box-shadow: 0 2px 8px rgba(20, 20, 35, 0.1);
}

/* 封面 hover 播放遮罩 */
.cover-play {
  position: absolute;
  inset: 0;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #fff;
  background: rgba(0, 0, 0, 0.46);
  opacity: 0;
  transition: opacity 0.2s;
  cursor: pointer;
}

.chart-row:hover .cover-play {
  opacity: 1;
}

.row-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-vip {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 5px;
  background: linear-gradient(135deg, #f7b94a, #e09a2c);
  color: #fff;
  font-weight: 800;
  flex-shrink: 0;
  letter-spacing: 0.4px;
}

.action-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: 13px;
  color: var(--text-muted);
  transition: all 0.2s;
}

.action-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.play-btn:hover { color: #fff; background: var(--accent); }
.add-btn:hover { color: #10b981; }

/* 下载按钮：与歌曲卡一致的三态反馈（转圈/绿勾/红叉） */
.dl-btn .dl-icon { width: 15px; height: 15px; }
.dl-btn:hover:not(:disabled) { color: var(--accent); background: var(--accent-softer); }
.dl-btn.dl-loading { color: var(--accent); cursor: default; }
.dl-btn.dl-done { color: #22c55e; }
.dl-btn.dl-done:hover { color: #22c55e; background: rgba(34, 197, 94, 0.1); }
.dl-btn.dl-error { color: #ef4444; }
.dl-icon.spin { animation: chart-dl-spin 0.9s linear infinite; }

@keyframes chart-dl-spin {
  to { transform: rotate(360deg); }
}
.fav-btn.favorited { color: #ef4444; }

.no-result {
  padding: 48px;
  text-align: center;
  color: var(--text-muted);
  font-size: 14px;
}

.load-more {
  display: block;
  margin: 14px auto 18px;
  padding: 8px 26px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-soft);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  transition: all 0.2s;
}

.load-more:hover:not(:disabled) {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

.load-more:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ===== 手机端 ===== */
@media (max-width: 767px) {
  .page-head {
    padding: 22px 20px;
    margin-bottom: 16px;
    border-radius: 18px;
  }

  .page-title {
    font-size: 28px;
  }

  .page-desc {
    font-size: 13px;
  }

  .page-head-art {
    right: 6px;
    bottom: -26px;
    font-size: 110px;
  }

  .platform-tabs {
    gap: 6px;
    margin: 0 -14px 10px;
    padding: 2px 14px 4px;
  }

  .platform-tab {
    height: 34px;
    padding: 0 14px;
    font-size: 12.5px;
  }

  .filter-panel {
    padding: 10px 12px;
    gap: 8px;
    border-radius: 14px;
    margin-bottom: 14px;
  }

  .filter-row {
    gap: 8px;
    align-items: flex-start;
  }

  .filter-label {
    width: 100%;
    font-size: 10px;
    padding-left: 2px;
  }

  .sublist-tab,
  .vip-filter-btn {
    padding: 5px 12px;
    font-size: 12px;
  }

  .chart-panel {
    border-radius: 16px;
  }

  .chart-toolbar {
    padding: 14px 14px 10px;
  }

  .toolbar-name {
    font-size: 15px;
  }

  .toolbar-count {
    font-size: 11px;
  }

  .play-all-btn {
    padding: 6px 13px;
    font-size: 12px;
  }

  .chart-header-row,
  .chart-row {
    gap: 8px;
    padding: 8px 12px;
  }

  .chart-header-row {
    font-size: 10px;
  }

  /* 手机隐藏歌手与时长列，把空间留给歌名与操作 */
  .col-artist,
  .col-duration {
    display: none;
  }

  .col-rank { width: 28px; }
  .col-cover { width: 42px; }
  .col-action { width: 116px; opacity: 1; gap: 0; }

  .rank-badge {
    width: 24px;
    height: 24px;
    border-radius: 8px;
    font-size: 11px;
  }

  .col-cover img.row-cover {
    width: 42px;
    height: 42px;
    border-radius: 9px;
  }

  .row-title {
    font-size: 13px;
  }

  .action-btn {
    width: 29px;
    height: 29px;
    font-size: 12px;
  }

  .cover-play {
    display: none;
  }

  .load-more {
    margin: 12px auto 16px;
  }
}

/* ===== 超窄手机（≤480px）：进一步压缩操作列，避免歌名只剩两三个字 ===== */
@media (max-width: 480px) {
  .chart-header-row,
  .chart-row {
    gap: 6px;
    padding: 8px 10px;
  }

  .col-rank { width: 24px; }
  .col-cover { width: 38px; }
  .col-action { width: 87px; }

  .col-cover img.row-cover {
    width: 38px;
    height: 38px;
  }

  /* 收藏与播放是高频操作，添加列表按钮在超窄屏隐藏，给歌名让位 */
  .add-btn {
    display: none;
  }

  .row-title {
    font-size: 12.5px;
  }
}
</style>
