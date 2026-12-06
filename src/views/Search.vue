<template>
  <div class="search-page">
    <header class="search-hero">
      <div class="search-hero-copy">
        <span class="eyebrow">SEARCH</span>
        <h1 class="page-title">寻找你想听的</h1>
        <p class="page-desc">跨平台搜索歌曲与歌手，一键试听</p>

        <div class="search-box">
          <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
          <input v-model="keyword" type="text" placeholder="搜索歌曲、歌手..." class="search-input" @input="onInput" @keydown.enter="doSearch" />
          <!-- 听歌识曲入口：放在搜索框右端（与网易云、QQ音乐的惯例一致），点开即开始录音 -->
          <button class="search-mic" type="button" title="听歌识曲" aria-label="听歌识曲" @click="showRecognizer = true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="2.5" width="6" height="11" rx="3" />
              <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
              <line x1="12" y1="17.5" x2="12" y2="21" />
              <line x1="8.5" y1="21" x2="15.5" y2="21" />
            </svg>
          </button>
          <button class="search-submit" @click="doSearch">搜索</button>
        </div>

        <div class="platform-filters">
          <span class="filter-label">平台</span>
          <span v-for="p in allPlatforms" :key="p"
            class="platform-filter"
            :class="{ active: selectedPlatform === p && !useThirdParty }"
            :style="{ '--pf-color': platformColors[p] || '#ec4141' }"
            @click="selectPlatform(p)"><i class="pf-dot"></i>{{ p }}</span>
          <span class="filter-divider"></span>
          <span class="platform-filter hutao-search"
            :class="{ active: useThirdParty }"
            @click="toggleThirdParty">&#x1F335; 胡桃搜</span>
        </div>

        <div v-if="selectedPlatform === 'B站'" class="scope-filters">
          <span class="filter-label">范围</span>
          <span class="platform-filter" :class="{ active: selectedScope === 'music' }" @click="selectScope('music')">音乐分区</span>
          <span class="platform-filter" :class="{ active: selectedScope === 'all' }" @click="selectScope('all')">全站</span>
        </div>
      </div>
    </header>

    <div class="search-content">
      <div v-if="!keyword && searchHistory.length" class="section">
        <div class="result-head">
          <h3 class="result-title">搜索历史</h3>
          <button class="clear-history" @click="clearHistory">清空</button>
        </div>
        <div class="history-tags">
          <span v-for="kw in searchHistory" :key="kw" class="history-tag" @click="clickHistory(kw)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
            {{ kw }}
          </span>
        </div>
      </div>

      <div v-if="!keyword && !searchHistory.length" class="section">
        <div class="start-state">
          <div class="start-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="16.5" y1="16.5" x2="21" y2="21" />
            </svg>
          </div>
          <div class="start-title">输入关键词开始搜索</div>
          <div class="start-desc">支持歌曲名、歌手名，一次搜索多个平台</div>
          <div class="quick-searches">
            <span class="quick-label">试试搜索</span>
            <span v-for="kw in quickKeywords" :key="kw" class="history-tag" @click="clickHistory(kw)">{{ kw }}</span>
          </div>
        </div>
      </div>

      <div v-if="keyword" class="section">
        <div class="result-head">
          <h3 class="result-title">歌曲结果 <span>{{ loading ? '…' : filteredSongs.length }}</span></h3>
          <button v-if="filteredSongs.length" class="play-all-btn" :class="{ playing: playingAll }" @click="playAllFx">&#x25B6; 播放全部</button>
        </div>
        <HutaoLoading v-if="loading" text="胡桃正在全力搜索中" />
        <div v-if="filteredSongs.length" class="result-list">
          <SongCard v-for="song in filteredSongs" :key="song.id" :song="song" :show-actions="true" @play="store.playSong" @add="store.addToPlaylist" />
        </div>
        <p v-if="!loading && !filteredSongs.length" class="no-result">未找到相关歌曲</p>
        <button v-if="hasMore" class="load-more" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? '加载中...' : '加载更多' }}
        </button>
      </div>

      <!-- 歌手结果是第二批数据，加载中先不渲染，避免和「正在搜索」提示同时出现「未找到歌手」 -->
      <div v-if="keyword && !loading" class="section">
        <div class="result-head">
          <h3 class="result-title">歌手结果 <span>{{ artistResults.length }}</span></h3>
        </div>
        <div v-if="artistResults.length" class="artist-result-grid">
          <!-- 跳转歌手详情时把歌手名放进 query，供 B站/抖音/咪咕等平台按名字搜索其歌曲 -->
          <div v-for="artist in artistResults" :key="artist.id" class="artist-result-item" @click="router.push({ path: `/artist/${artist.id}`, query: { name: artist.name } })">
            <img :src="artist.avatar" :alt="artist.name" class="artist-avatar" @error="e => e.target.style.display = 'none'" />
            <div class="artist-info">
              <div class="artist-name">{{ artist.name }}</div>
              <!-- 有粉丝/单曲数据时展示数量（只显示有值的），否则退回地区/流派 -->
              <div class="artist-meta">
                <template v-if="artist.fans > 0 || artist.songCount > 0">
                  <span v-if="artist.fans > 0">粉丝 {{ formatNum(artist.fans) }}</span>
                  <span v-if="artist.fans > 0 && artist.songCount > 0">&middot;</span>
                  <span v-if="artist.songCount > 0">单曲 {{ formatNum(artist.songCount) }}</span>
                </template>
                <template v-else>{{ artist.region }} &middot; {{ artist.genre }}</template>
              </div>
            </div>
            <span class="artist-arrow">&rarr;</span>
          </div>
        </div>
        <p v-else class="no-result">未找到相关歌手</p>
      </div>
    </div>

    <!-- 听歌识曲面板：由搜索框右端的麦克风按钮打开 -->
    <SongRecognizer v-model="showRecognizer" />
  </div>
</template>

<script>
// 搜索结果缓存（普通 script 块，模块级共享，组件销毁重建后仍保留）
const searchCache = new Map()
</script>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { searchAll as apiSearchAll, thirdPartySearch } from '../services/api'
import { getSearchHistory, addSearchHistory, clearSearchHistory } from '../utils/storage'
import { platforms, platformColors } from '../data/platforms'
import SongCard from '../components/SongCard.vue'
import HutaoLoading from '../components/HutaoLoading.vue'
import SongRecognizer from '../components/SongRecognizer.vue'

const router = useRouter()
const route = useRoute()
const store = usePlayerStore()
// 听歌识曲面板的显示状态
const showRecognizer = ref(false)

const keyword = ref('')
const allSongs = ref([])
const artistResults = ref([])
const searchHistory = ref([])
const SEARCH_PLATFORM_STORAGE_KEY = 'hutao:search-platform'
const lastSearchPlatform = localStorage.getItem(SEARCH_PLATFORM_STORAGE_KEY)
// 恢复上次选中的平台，避免从歌词页等返回时被重置为默认
const selectedPlatform = ref(lastSearchPlatform && platforms.includes(lastSearchPlatform) ? lastSearchPlatform : '网易云音乐')
// 胡桃搜开关：启用时使用第三方 API 搜索，关闭时使用官方 API 搜索
const useThirdParty = ref(false)
const SEARCH_SCOPE_STORAGE_KEY = 'hutao:search-scope'
const lastSearchScope = localStorage.getItem(SEARCH_SCOPE_STORAGE_KEY)
const selectedScope = ref(lastSearchScope === 'music' || lastSearchScope === 'all' ? lastSearchScope : 'music') // B站搜索范围：music=音乐分区，all=全站+增强过滤
const page = ref(1) // 当前搜索页码（B站分页）
const hasMore = ref(false) // 是否还有下一页
const loadingMore = ref(false)
const loading = ref(false) // 搜索请求进行中，展示胡桃加载动画
const playingAll = ref(false)
const allPlatforms = platforms.filter(p => p !== '抖音')
// 空状态的热门搜索词：首次使用没有历史时也能一键体验，避免页面过于空旷
const quickKeywords = ['周杰伦', '林俊杰', '邓紫棋', '薛之谦', '毛不易', '五月天']
let debounceTimer = null

const filteredSongs = computed(() => {
  return allSongs.value.filter(s => s.platform === selectedPlatform.value)
})

// 数字格式化：1.2万 / 3.5亿，用于展示粉丝数和单曲数
function formatNum(n) {
  const num = Number(n) || 0
  if (num >= 100000000) return (num / 100000000).toFixed(1) + '亿'
  if (num >= 10000) return (num / 10000).toFixed(1) + '万'
  return String(num)
}

function selectPlatform(p) {
  if (selectedPlatform.value === p && !useThirdParty.value) return
  selectedPlatform.value = p
  useThirdParty.value = false
  localStorage.setItem(SEARCH_PLATFORM_STORAGE_KEY, p)
  if (keyword.value.trim()) doSearch()
}

// 切换胡桃搜开关：启用时使用第三方 API 搜索，关闭时使用官方 API 搜索
function toggleThirdParty() {
  useThirdParty.value = !useThirdParty.value
  if (keyword.value.trim()) doSearch()
}

function selectScope(scope) {
  if (selectedScope.value === scope) return
  selectedScope.value = scope
  localStorage.setItem(SEARCH_SCOPE_STORAGE_KEY, scope)
  if (keyword.value.trim()) doSearch()
}

// 播放全部并触发按钮弹跳动画
function playAllFx() {
  const songs = filteredSongs.value
  if (!songs.length) return
  playingAll.value = true
  store.playAll(songs)
  setTimeout(() => { playingAll.value = false }, 350)
}

function onInput() {
  clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    doSearch()
  }, 300)
}

async function doSearch() {
  const kw = keyword.value.trim()
  if (!kw) {
    allSongs.value = []
    artistResults.value = []
    return
  }
  addSearchHistory(kw)
  searchHistory.value = getSearchHistory()

  // 构造缓存 key，相同关键词+平台+范围直接复用
  const cacheKey = `${kw}|${selectedPlatform.value}|${useThirdParty.value ? '3rd' : (selectedPlatform.value === 'B站' ? selectedScope.value : '')}`
  const cached = searchCache.get(cacheKey)
  if (cached) {
    allSongs.value = cached.songs
    artistResults.value = cached.artists
    hasMore.value = cached.hasMore
    router.replace({ query: { q: kw } })
    return
  }

  try {
    loading.value = true
    if (useThirdParty.value) {
      // 胡桃搜：第三方 API 搜索
      const apiData = await thirdPartySearch(kw, selectedPlatform.value)
      allSongs.value = apiData?.songs || []
      artistResults.value = []
      hasMore.value = false
    } else {
      // 官方 API 搜索
      const scope = selectedPlatform.value === 'B站' ? selectedScope.value : undefined
      const apiData = await apiSearchAll(kw, selectedPlatform.value, scope, 1)
      allSongs.value = apiData?.songs || []
      artistResults.value = apiData?.artists || []
      hasMore.value = !!apiData?.hasMore
    }
    page.value = 1
    // 写入缓存
    searchCache.set(cacheKey, { songs: allSongs.value, artists: artistResults.value, hasMore: hasMore.value })
  } catch {
    allSongs.value = []
    artistResults.value = []
    hasMore.value = false
  } finally {
    loading.value = false
  }
  router.replace({ query: { q: kw } })
}

// B站"加载更多"：翻一页追加到结果列表
async function loadMore() {
  const kw = keyword.value.trim()
  if (!kw || loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const scope = selectedPlatform.value === 'B站' ? selectedScope.value : undefined
    const apiData = await apiSearchAll(kw, selectedPlatform.value, scope, page.value + 1)
    const songs = apiData?.songs || []
    if (songs.length) {
      page.value += 1
      allSongs.value = allSongs.value.concat(songs)
    }
    hasMore.value = !!apiData?.hasMore
  } catch {
    hasMore.value = false
  }
  loadingMore.value = false
}

function clickHistory(kw) {
  keyword.value = kw
  doSearch()
}

function clearHistory() {
  clearSearchHistory()
  searchHistory.value = []
}

onMounted(() => {
  searchHistory.value = getSearchHistory()
  if (route.query.q) {
    keyword.value = route.query.q
    doSearch()
  }
})
</script>

<style scoped>
.search-page {
  padding-bottom: 8px;
}

/* ===== 顶部搜索区：渐变面板 + 悬浮搜索框 ===== */
.search-hero {
  position: relative;
  padding: 30px 32px 22px;
  margin-bottom: 26px;
  border-radius: 24px;
  border: 1px solid var(--border-color);
  background: linear-gradient(115deg, var(--bg-card) 0%, var(--bg-card) 50%, var(--accent-softer) 100%);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.search-hero::after {
  content: '';
  position: absolute;
  right: -70px;
  top: -130px;
  width: 320px;
  height: 320px;
  border-radius: 50%;
  background: radial-gradient(circle, var(--accent-soft), transparent 66%);
  pointer-events: none;
}

.search-hero-copy {
  position: relative;
  z-index: 1;
}

.page-title {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.15;
}

.page-desc {
  font-size: 14px;
  color: var(--text-secondary);
  margin-top: 7px;
}

/* 搜索框：白底胶囊，聚焦时红色描边光晕 */
.search-box {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 700px;
  height: 52px;
  margin-top: 20px;
  padding: 0 6px 0 18px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  box-shadow: var(--shadow-sm);
  transition: border-color 0.2s, box-shadow 0.2s;
}

.search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-softer);
}

.search-icon {
  width: 19px;
  height: 19px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  width: 100%;
  height: 100%;
  font-size: 15px;
  color: var(--text-primary);
}

/* 外层 .search-box 已用 :focus-within 显示红色边框与光晕，
   输入框自身不再重复描边，避免出现「框中框」 */
.search-input:focus-visible {
  outline: none;
}

.search-input::placeholder {
  color: var(--text-muted);
}

.search-submit {
  height: 40px;
  padding: 0 22px;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 700;
  color: #fff;
  background: var(--gradient-accent);
  box-shadow: 0 6px 16px rgba(236, 65, 65, 0.26);
  transition: opacity 0.2s, transform 0.2s;
  flex-shrink: 0;
}

.search-submit:hover { opacity: 0.9; }
.search-submit:active { transform: scale(0.96); }

/* 听歌识曲按钮：搜索框内、搜索按钮左侧的圆形图标按钮 */
.search-mic {
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--text-muted);
  transition: color 0.2s, background 0.2s;
}

.search-mic:hover {
  color: var(--accent);
  background: var(--accent-softer);
}

.search-mic svg {
  width: 19px;
  height: 19px;
}

/* ===== 平台筛选 ===== */
.platform-filters,
.scope-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.platform-filters {
  margin-top: 16px;
}

.scope-filters {
  margin-top: 8px;
}

.filter-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: var(--text-muted);
  flex-shrink: 0;
}

.platform-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--bg-soft);
  color: var(--text-secondary);
  border: 1px solid transparent;
  cursor: pointer;
  transition: all 0.2s;
  user-select: none;
}

.pf-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--pf-color);
}

.platform-filter:hover {
  color: var(--pf-color);
  background: color-mix(in srgb, var(--pf-color) 8%, var(--bg-card));
}

.platform-filter.active {
  background: color-mix(in srgb, var(--pf-color) 12%, var(--bg-card));
  border-color: color-mix(in srgb, var(--pf-color) 40%, transparent);
  color: var(--pf-color);
  font-weight: 700;
}

.filter-divider {
  width: 1px;
  height: 14px;
  margin: 0 2px;
  background: var(--border-color);
}

.hutao-search {
  --pf-color: #10b981;
}

.hutao-search.active {
  background: linear-gradient(135deg, #10b981 0%, #059669 100%);
  color: white;
  border-color: transparent;
}

/* ===== 内容区 ===== */
.search-content {
  position: relative;
}

.section {
  margin-bottom: 30px;
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.result-title {
  font-size: 18px;
  font-weight: 800;
  letter-spacing: -0.01em;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.result-title span {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.clear-history {
  font-size: 12px;
  color: var(--text-muted);
  padding: 5px 10px;
  border-radius: 999px;
  transition: color 0.2s, background 0.2s;
}

.clear-history:hover {
  color: var(--accent);
  background: var(--accent-softer);
}

.history-tags,
.quick-searches {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.history-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 15px;
  border-radius: 999px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  transition: all 0.2s;
}

.history-tag svg {
  width: 14px;
  height: 14px;
  opacity: 0.6;
}

.history-tag:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

/* 空状态 */
.start-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 56px 24px;
  text-align: center;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
}

.start-icon {
  width: 74px;
  height: 74px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 18px;
  color: var(--accent);
  background: radial-gradient(circle at 30% 20%, var(--accent-soft), var(--accent-softer));
}

.start-icon svg {
  width: 32px;
  height: 32px;
}

.start-title {
  font-size: 17px;
  font-weight: 700;
}

.start-desc {
  font-size: 13px;
  color: var(--text-muted);
  margin-top: 8px;
}

.quick-searches {
  justify-content: center;
  margin-top: 22px;
}

.quick-label {
  font-size: 12px;
  color: var(--text-muted);
  margin-right: 2px;
}

.result-list {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  padding: 6px;
  box-shadow: var(--shadow-sm);
}

.play-all-btn {
  font-size: 12px;
  font-weight: 600;
  color: #fff;
  background: var(--gradient-accent);
  padding: 7px 15px;
  border-radius: 999px;
  box-shadow: 0 6px 16px rgba(236, 65, 65, 0.24);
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

.no-result {
  padding: 24px 0;
  color: var(--text-muted);
  font-size: 14px;
}

.load-more {
  display: block;
  margin: 16px auto 0;
  padding: 8px 28px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  background: var(--bg-soft);
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.2s;
}

.load-more:hover:not(:disabled) {
  border-color: var(--accent-soft);
  color: var(--accent);
  background: var(--accent-softer);
}

.load-more:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ===== 歌手结果卡片 ===== */
.artist-result-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 12px;
}

.artist-result-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition: transform 0.22s var(--ease), box-shadow 0.22s, border-color 0.2s;
}

.artist-result-item:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow);
  border-color: var(--border-strong);
}

.artist-avatar {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-hover);
  box-shadow: 0 4px 12px rgba(20, 20, 35, 0.14);
}

.artist-info {
  flex: 1;
  min-width: 0;
}

.artist-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artist-meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artist-arrow {
  color: var(--text-muted);
  font-size: 16px;
  flex-shrink: 0;
  transition: transform 0.2s, color 0.2s;
}

.artist-result-item:hover .artist-arrow {
  transform: translateX(3px);
  color: var(--accent);
}

/* ===== 手机端 ===== */
@media (max-width: 767px) {
  .search-hero {
    padding: 22px 18px 16px;
    margin-bottom: 18px;
    border-radius: 20px;
  }

  .page-title {
    font-size: 27px;
  }

  .page-desc {
    font-size: 13px;
  }

  .search-box {
    height: 46px;
    margin-top: 16px;
    padding: 0 4px 0 14px;
  }

  .search-input {
    font-size: 14px;
  }

  .search-submit {
    height: 36px;
    padding: 0 17px;
    font-size: 13px;
  }

  /* 手机上搜索框更矮更窄：麦克风按钮相应缩小，避免把输入框挤得太短 */
  .search-mic {
    width: 34px;
    height: 34px;
  }

  .search-mic svg {
    width: 18px;
    height: 18px;
  }

  .platform-filters {
    gap: 6px;
    margin-top: 13px;
    /* 手机上将平台筛选改为单行横向滑动，避免换行后「胡桃搜」独占一行 */
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    margin-right: -18px;
    padding-right: 18px;
  }

  .platform-filters::-webkit-scrollbar {
    display: none;
  }

  /* 胶囊禁止压缩，保证横向滑动时完整可读 */
  .platform-filter {
    padding: 4px 10px;
    font-size: 11.5px;
    flex-shrink: 0;
  }

  .filter-label {
    font-size: 10px;
  }

  .filter-divider {
    display: none;
  }

  .hutao-search {
    margin-left: 0;
  }

  .result-title {
    font-size: 16px;
  }

  .start-state {
    padding: 40px 18px;
  }

  .start-icon {
    width: 62px;
    height: 62px;
  }

  .start-title {
    font-size: 15px;
  }

  .quick-searches {
    gap: 6px;
  }

  .history-tag {
    padding: 7px 13px;
    font-size: 12px;
  }

  .result-list {
    padding: 4px;
    border-radius: 14px;
  }

  .artist-result-grid {
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .artist-result-item {
    padding: 11px;
    gap: 10px;
    border-radius: 14px;
  }

  .artist-avatar {
    width: 46px;
    height: 46px;
  }

  .artist-name {
    font-size: 13.5px;
  }

  .artist-meta {
    font-size: 11px;
  }

  .artist-arrow {
    display: none;
  }
}

@media (max-width: 480px) {
  .artist-result-grid {
    grid-template-columns: 1fr;
  }

  /* 窄屏下收紧搜索框内的间距，保证输入框仍有可用宽度 */
  .search-box {
    gap: 6px;
  }

  .search-submit {
    padding: 0 13px;
  }
}
</style>
