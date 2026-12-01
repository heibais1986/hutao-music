<template>
  <div class="home">
    <!-- 顶部主视觉：深色渐变 + 专辑封面堆叠，作为全站「每日推荐」入口 -->
    <section class="hero">
      <div class="hero-bg" :style="heroBgStyle"></div>
      <div class="hero-glow"></div>
      <div class="hero-content">
        <span class="hero-kicker"><span class="kicker-dot"></span> HUTAO MUSIC · 每日推荐</span>
        <h1 class="hero-title">让每一次播放<br />都遇见<em>心动的声音</em></h1>
        <p class="hero-desc">聚合七大平台热歌榜单，一个入口，听见全网正在流行。</p>
        <div class="hero-actions">
          <button class="hero-play" :disabled="!heroSongs.length" @click="playHero">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
            播放今日推荐
          </button>
          <button class="hero-explore" @click="router.push('/charts')">
            探索排行榜 <span>&rarr;</span>
          </button>
        </div>
        <div class="hero-tags">
          <span class="hero-tag">七大平台</span>
          <span class="hero-tag">每日更新</span>
          <span class="hero-tag">免费试听</span>
        </div>
      </div>

      <div class="hero-art" aria-hidden="true">
        <div class="hero-disc">
          <img v-if="heroSongs[0]?.cover" :src="heroSongs[0].cover" alt="" @error="hideImg" />
          <span v-else class="hero-disc-note">&#x266B;</span>
        </div>
        <div v-if="heroSongs[1]?.cover" class="hero-cover hc-1"><img :src="heroSongs[1].cover" alt="" @error="hideHeroCover" /></div>
        <div v-if="heroSongs[2]?.cover" class="hero-cover hc-2"><img :src="heroSongs[2].cover" alt="" @error="hideHeroCover" /></div>
        <div v-if="heroSongs[3]?.cover" class="hero-cover hc-3"><img :src="heroSongs[3].cover" alt="" @error="hideHeroCover" /></div>
        <span class="hero-note">&#x266B;</span>
      </div>
    </section>

    <!-- 各平台榜单速览 -->
    <section class="section">
      <div class="section-head">
        <div>
          <span class="eyebrow">TOP CHARTS</span>
          <h2 class="section-title">热门榜单</h2>
        </div>
        <router-link to="/charts" class="section-link">全部榜单 <span>&rarr;</span></router-link>
      </div>

      <div v-if="Object.keys(top3ByPlatform).length" class="chart-preview-grid">
        <article
          v-for="(songs, platform) in top3ByPlatform"
          :key="platform"
          class="chart-card"
          :data-platform="platform"
          @click="router.push({ path: '/charts', query: { platform } })"
        >
          <header class="chart-header">
            <div class="chart-platform-wrap">
              <span class="platform-mark" :style="{ background: platformColors[platform] }">{{ platform.charAt(0) }}</span>
              <span class="chart-platform" :style="{ color: platformColors[platform] }">{{ platform }}</span>
            </div>
            <span class="chart-more">查看全部 <span>&rarr;</span></span>
          </header>
          <div class="chart-songs">
            <div v-for="(song, i) in songs" :key="song.id" class="chart-song" @click.stop="store.playSong(song)">
              <span class="chart-rank" :class="{ gold: i === 0, silver: i === 1, bronze: i === 2 }">{{ i + 1 }}</span>
              <img class="chart-cover" :src="song.cover" :alt="song.title" loading="lazy" @error="hideImg" />
              <div class="chart-song-info">
                <div class="chart-song-title">{{ song.title }}</div>
                <div class="chart-song-artist">{{ song.artist }}</div>
              </div>
              <span class="chart-play" title="播放">&#x25B6;</span>
            </div>
          </div>
        </article>
      </div>

      <!-- 首次加载时的骨架占位，避免大片空白 -->
      <div v-else class="chart-preview-grid">
        <div v-for="n in 4" :key="n" class="chart-card skeleton-card">
          <div class="skeleton sk-line sk-title"></div>
          <div v-for="i in 5" :key="i" class="sk-row">
            <span class="skeleton sk-rank"></span>
            <span class="skeleton sk-cover"></span>
            <span class="skeleton sk-copy"></span>
          </div>
        </div>
      </div>
    </section>

    <!-- 猜你想听：基于本地听歌历史的相似歌曲推荐（仅 App 内提供，网页版受 CORS 限制直连不了平台接口） -->
    <section v-if="showGuess" class="section">
      <div class="section-head">
        <div>
          <span class="eyebrow">FOR YOU</span>
          <h2 class="section-title">猜你想听</h2>
        </div>
        <button class="section-link guess-refresh" :disabled="guessLoading" @click="refreshGuess">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          换一批
        </button>
      </div>

      <div v-if="guessLoading && !guessSongs.length" class="recent-list">
        <div v-for="n in 4" :key="n" class="sk-row">
          <span class="skeleton sk-cover"></span>
          <span class="skeleton sk-copy"></span>
        </div>
      </div>
      <div v-else-if="guessSongs.length" class="recent-list">
        <SongCard
          v-for="song in guessSongs"
          :key="song.id"
          :song="song"
          show-play
          :note="song.reason"
          @play="store.playSong"
          @fav-changed="refreshFavorites"
        />
      </div>
      <div v-else class="empty-state">
        <div class="empty-title">暂无推荐</div>
        <div class="empty-desc">网络不稳定或还没听够歌，点「换一批」或稍后再来看看</div>
      </div>
    </section>

    <!-- 我的喜欢 / 历史播放 -->
    <section class="library-section" ref="libraryRef">
      <div class="section-head">
        <div>
          <span class="eyebrow">MY MUSIC</span>
          <h2 class="section-title">我的音乐</h2>
        </div>
        <span class="library-tip">登录后收藏自动固化到云端，换设备不丢、源链接失效也能播</span>
      </div>

      <div class="library-panel">
        <div class="library-tabs">
          <button class="library-tab" :class="{ active: activeSection === 'favorites' }" @click="switchSection('favorites')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
            </svg>
            我的喜欢
            <span class="library-count">{{ favoriteSongs.length }}</span>
          </button>
          <button class="library-tab" :class="{ active: activeSection === 'recent' }" @click="switchSection('recent')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
            历史播放
            <span class="library-count">{{ recentPlays.length }}</span>
          </button>
        </div>

        <div class="library-body">
          <template v-if="activeSection === 'favorites'">
            <div v-if="favoriteSongs.length" class="list-head">
              <span class="list-count">共 {{ favoriteSongs.length }} 首</span>
              <button class="play-all-btn" :class="{ playing: playingAll }" @click="playAllFx(favoriteSongs)">&#x25B6; 播放全部</button>
            </div>
            <div v-if="favoriteSongs.length" class="recent-list">
              <SongCard v-for="song in favoriteSongs" :key="song.id" :song="song" show-play @play="store.playSong" @fav-changed="refreshFavorites" />
            </div>
            <div v-else class="empty-state">
              <div class="empty-icon-wrap">
                <svg viewBox="0 0 24 24" class="empty-icon" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                </svg>
              </div>
              <div class="empty-title">还没有收藏歌曲</div>
              <div class="empty-desc">去排行榜逛逛，遇到喜欢的歌点一下 &#x2665; 就能收藏到这里</div>
              <button class="empty-btn" @click="router.push('/charts')">去发现音乐</button>
            </div>
          </template>

          <template v-else>
            <div v-if="recentPlays.length" class="list-head">
              <span class="list-count">共 {{ recentPlays.length }} 首</span>
              <button class="play-all-btn" :class="{ playing: playingAll }" @click="playAllFx(recentPlays)">&#x25B6; 播放全部</button>
            </div>
            <div v-if="recentPlays.length" class="recent-list">
              <SongCard v-for="song in recentPlays" :key="song.id" :song="song" show-play @play="store.playSong" @fav-changed="refreshFavorites" />
            </div>
            <div v-else class="empty-state">
              <div class="empty-icon-wrap">
                <svg viewBox="0 0 24 24" class="empty-icon" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
              </div>
              <div class="empty-title">还没有播放记录</div>
              <div class="empty-desc">现在播放一首歌，它会自动出现在这里，方便下次继续听</div>
              <button class="empty-btn" @click="router.push('/charts')">去听排行榜</button>
            </div>
          </template>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { platforms, platformColors } from '../data/platforms'
import { fetchCharts } from '../services/api'
import { fetchGuessYouLike } from '../services/platformRecommend'
import { getRecentPlays, getFavorites } from '../utils/storage'
import { isNativeApp } from '../utils/nativeMedia'
import SongCard from '../components/SongCard.vue'

const route = useRoute()
const router = useRouter()
const store = usePlayerStore()

// 首屏即按路由 query.tab 决定看「我的喜欢」还是「历史播放」，侧边栏入口才能直达
const activeSection = ref(route.query.tab === 'recent' ? 'recent' : 'favorites')
const recentPlays = ref([])
const favoriteSongs = ref([])
const liveCharts = ref({})
// 播放全部按钮的弹跳动画状态，触发后短暂点亮再复位
const playingAll = ref(false)

// 猜你想听：仅 App 内提供（网页版受 CORS 限制直连不了平台接口）
const showGuess = isNativeApp()
const guessSongs = ref([])
const guessLoading = ref(false)

// 拉取/刷新一批推荐：种子取自本地最近播放+收藏，服务端无需参与
async function refreshGuess() {
  if (guessLoading.value) return
  guessLoading.value = true
  try {
    guessSongs.value = await fetchGuessYouLike()
  } catch (e) {
    console.warn('猜你想听获取失败:', e.message)
  } finally {
    guessLoading.value = false
  }
}

// 切换「我的喜欢 / 历史播放」并同步到地址栏，刷新后仍停留在当前分区
function switchSection(section) {
  activeSection.value = section
  router.replace({ path: '/', query: section === 'recent' ? { tab: 'recent' } : {} })
}

// 侧边栏点击不同入口时，同步切换首页分区
watch(() => route.query.tab, (tab) => {
  activeSection.value = tab === 'recent' ? 'recent' : 'favorites'
  // 从侧边栏进入「我的喜欢 / 历史播放」时直接滚到面板，避免还要手动找
  if (tab) scrollToLibrary()
})

// 我的音乐面板引用：用于侧边栏入口跳转后自动定位
const libraryRef = ref(null)

// 平滑滚动到「我的音乐」面板；等 DOM 更新后再滚，避免 position 未生效
function scrollToLibrary() {
  nextTick(() => {
    libraryRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

// 播放全部并触发按钮弹跳动画
function playAllFx(songs) {
  if (!songs?.length) return
  playingAll.value = true
  store.playAll(songs)
  setTimeout(() => { playingAll.value = false }, 350)
}

const top3ByPlatform = computed(() => {
  const result = {}
  for (const platform of platforms) {
    const live = liveCharts.value[platform]
    if (live?.songs?.length) {
      // 首页每个平台显示前5首
      result[platform] = live.songs.slice(0, 5)
    }
  }
  return result
})

// 今日推荐歌曲：把所有平台榜单前几首合并去重，既保证有封面，又避免重复
const heroSongs = computed(() => {
  const seen = new Set()
  const list = []
  for (const platform of platforms) {
    const songs = liveCharts.value[platform]?.songs || []
    for (const song of songs.slice(0, 3)) {
      if (song?.id && !seen.has(song.id)) {
        seen.add(song.id)
        list.push(song)
      }
    }
    if (list.length >= 12) break
  }
  return list
})

// 主视觉背景：用首首推荐歌曲封面做模糊底图，没有数据时交给 CSS 渐变兜底
const heroBgStyle = computed(() => {
  const cover = heroSongs.value[0]?.cover
  return cover ? { backgroundImage: `url("${cover}")` } : {}
})

// 播放今日推荐：替换播放列表并从第一首开始
function playHero() {
  if (!heroSongs.value.length) return
  store.playAll(heroSongs.value)
}

function hideImg(e) {
  e.target.style.display = 'none'
}

// 小封面加载失败时隐藏整张装饰卡，避免留下只有边框的空盒子
function hideHeroCover(e) {
  const box = e.target.closest('.hero-cover')
  if (box) box.style.display = 'none'
  else e.target.style.display = 'none'
}

onMounted(async () => {
  // 最近播放/我的喜欢不限制数量，显示全部
  recentPlays.value = await getRecentPlays()
  favoriteSongs.value = await getFavorites()
  // 猜你想听的种子依赖本地听歌记录，先读记录再拉推荐；不阻塞榜单加载
  if (showGuess) refreshGuess()
  // 等所有榜单请求结束后再判断是否滚动，否则骨架屏高度与真实卡片不同会定位偏移
  await Promise.all(platforms.map(platform =>
    fetchCharts(platform).then(data => {
      if (data?.[0]?.songs?.length) {
        liveCharts.value[platform] = data[0]
      }
    }).catch(() => {})
  ))
  // 带 tab 参数进入（侧边栏「我的喜欢 / 历史播放」）时，数据加载完再定位到面板
  if (route.query.tab) scrollToLibrary()
})

async function refreshFavorites() {
  // 重新读取全部收藏与最近播放，不做数量截断
  favoriteSongs.value = await getFavorites()
  recentPlays.value = await getRecentPlays()
}

// 任意入口（播放条/榜单/歌曲卡）收藏变化时刷新"我的喜欢"列表
watch(() => store.favVersion, async () => {
  favoriteSongs.value = await getFavorites()
})
</script>

<style scoped>
.home {
  padding-bottom: 16px;
}

/* ===== 主视觉 ===== */
.hero {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 32px;
  min-height: 320px;
  padding: 44px 48px;
  margin-bottom: 40px;
  border-radius: 26px;
  overflow: hidden;
  color: #fff;
  background: linear-gradient(115deg, #2a0d12 0%, #4b121c 42%, #1b1b22 100%);
  box-shadow: 0 24px 60px rgba(50, 12, 20, 0.28);
  isolation: isolate;
}

/* 封面模糊底图：叠在渐变之上，让主视觉与实时榜单产生联系 */
.hero-bg {
  position: absolute;
  inset: -40px;
  background-size: cover;
  background-position: center;
  filter: blur(42px) saturate(130%);
  opacity: 0.28;
  z-index: -2;
}

.hero-glow {
  position: absolute;
  width: 520px;
  height: 520px;
  right: -120px;
  top: -220px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 96, 96, 0.42), transparent 66%);
  z-index: -1;
}

/* 右侧加一层暗角，保证左侧文字对比度稳定 */
.hero::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, rgba(20, 8, 12, 0.5) 0%, rgba(20, 8, 12, 0.12) 55%, rgba(20, 8, 12, 0.35) 100%);
  z-index: -1;
  pointer-events: none;
}

.hero-content {
  position: relative;
  z-index: 1;
  max-width: 520px;
}

.hero-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: rgba(255, 255, 255, 0.68);
  margin-bottom: 18px;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ff6b6b;
  box-shadow: 0 0 0 4px rgba(255, 107, 107, 0.16);
}

.hero-title {
  font-size: clamp(30px, 3.2vw, 42px);
  font-weight: 800;
  line-height: 1.22;
  letter-spacing: -0.02em;
  text-shadow: 0 2px 24px rgba(0, 0, 0, 0.2);
}

.hero-title em {
  font-style: normal;
  background: linear-gradient(100deg, #ffd0d0, #ff7b7b 45%, #ffb36b);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.hero-desc {
  font-size: 14px;
  line-height: 1.7;
  color: rgba(255, 255, 255, 0.65);
  margin-top: 14px;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 26px;
}

.hero-play {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 24px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 700;
  color: #fff;
  background: var(--gradient-accent);
  box-shadow: 0 10px 26px rgba(236, 65, 65, 0.4);
  transition: transform 0.2s var(--ease), box-shadow 0.2s;
}

.hero-play svg {
  width: 16px;
  height: 16px;
}

.hero-play:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 14px 32px rgba(236, 65, 65, 0.5);
}

.hero-play:active:not(:disabled) {
  transform: scale(0.97);
}

.hero-play:disabled {
  opacity: 0.55;
  cursor: default;
}

.hero-explore {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 20px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(8px);
  transition: background 0.2s, color 0.2s, transform 0.2s var(--ease);
}

.hero-explore:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  transform: translateY(-1px);
}

.hero-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 24px;
}

.hero-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  color: rgba(255, 255, 255, 0.66);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

/* 右侧封面堆叠：主封面为唱片造型，三张小封面错落环绕 */
.hero-art {
  position: relative;
  width: 340px;
  height: 250px;
  flex-shrink: 0;
}

.hero-disc {
  position: absolute;
  right: 42px;
  top: 26px;
  width: 200px;
  height: 200px;
  border-radius: 50%;
  padding: 12px;
  background:
    radial-gradient(circle at 50% 50%, #2a2a32 0 26%, #101014 27% 31%, #1c1c22 32% 40%, #101014 41% 44%, #1c1c22 45% 100%);
  box-shadow: 0 26px 60px rgba(0, 0, 0, 0.55);
  animation: disc-spin 26s linear infinite;
}

.hero-disc img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
}

.hero-disc-note {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: var(--gradient-accent);
  font-size: 54px;
  color: #fff;
}

@keyframes disc-spin {
  to { transform: rotate(360deg); }
}

.hero-cover {
  position: absolute;
  border-radius: 16px;
  overflow: hidden;
  border: 3px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
  transition: transform 0.4s var(--ease);
}

.hero-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.hc-1 {
  width: 104px;
  height: 104px;
  right: 232px;
  top: 0;
  transform: rotate(-8deg);
}

.hc-2 {
  width: 88px;
  height: 88px;
  right: 18px;
  bottom: 6px;
  transform: rotate(7deg);
}

.hc-3 {
  width: 74px;
  height: 74px;
  right: 246px;
  bottom: 0;
  transform: rotate(-4deg);
}

.hero-art:hover .hc-1 { transform: rotate(-11deg) translateY(-4px); }
.hero-art:hover .hc-2 { transform: rotate(10deg) translateY(-4px); }
.hero-art:hover .hc-3 { transform: rotate(-6deg) translateY(-3px); }

.hero-note {
  position: absolute;
  right: 6px;
  top: 2px;
  font-size: 26px;
  color: rgba(255, 255, 255, 0.16);
}

/* ===== 榜单卡片 ===== */
.section {
  margin-bottom: 40px;
}

.chart-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(248px, 1fr));
  gap: 16px;
}

.chart-card {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius);
  padding: 18px 18px 12px;
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition: transform 0.25s var(--ease), box-shadow 0.25s var(--ease), border-color 0.25s;
}

.chart-card:hover {
  transform: translateY(-3px);
  box-shadow: var(--shadow);
  border-color: var(--border-strong);
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 12px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--border-color);
}

.chart-platform-wrap {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

/* 平台首字色块：一眼区分平台，又不必依赖平台 logo */
.platform-mark {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 800;
  color: #fff;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.16);
}

.chart-platform {
  font-size: 15px;
  font-weight: 800;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-more {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  transition: color 0.2s;
}

.chart-card:hover .chart-more {
  color: var(--accent);
}

.chart-song {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 6px;
  margin: 0 -6px;
  border-radius: 9px;
  transition: background 0.2s;
}

.chart-song:hover {
  background: var(--bg-hover);
}

.chart-rank {
  width: 18px;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 800;
  color: var(--text-muted);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.chart-rank.gold { color: #f2a93b; }
.chart-rank.silver { color: #9aa6bd; }
.chart-rank.bronze { color: #cf8a55; }

.chart-cover {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-hover);
}

.chart-song-info {
  flex: 1;
  min-width: 0;
}

.chart-song-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-song-artist {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-play {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 9px;
  color: #fff;
  background: var(--accent);
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.2s, transform 0.2s var(--ease);
}

.chart-song:hover .chart-play {
  opacity: 1;
  transform: scale(1);
}

/* 骨架屏 */
.skeleton-card {
  cursor: default;
}

.sk-line {
  height: 16px;
  margin-bottom: 18px;
}

.sk-title {
  width: 45%;
}

.sk-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
}

.sk-rank { width: 16px; height: 12px; }
.sk-cover { width: 34px; height: 34px; border-radius: 8px; }
.sk-copy { flex: 1; height: 12px; }

/* 猜你想听：换一批按钮沿用全局 section-link 观感，补按钮样式重置 */
.guess-refresh {
  border: none;
  background: transparent;
  cursor: pointer;
}
.guess-refresh:disabled {
  opacity: 0.5;
  cursor: default;
}
.guess-refresh svg {
  width: 13px;
  height: 13px;
}

/* ===== 我的音乐 ===== */
.library-section {
  margin-bottom: 12px;
  /* 自动定位到「我的音乐」时留出顶部呼吸空间，避免标题贴边 */
  scroll-margin-top: 24px;
}

.library-tip {
  font-size: 12px;
  color: var(--text-muted);
}

.library-panel {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.library-tabs {
  display: flex;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-soft);
}

.library-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 16px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  transition: color 0.2s, background 0.2s;
}

.library-tab svg {
  width: 16px;
  height: 16px;
}

.library-tab:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.library-tab.active {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: 700;
}

.library-count {
  font-size: 11px;
  font-weight: 700;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-muted);
}

.library-tab.active .library-count {
  background: rgba(255, 255, 255, 0.7);
  color: var(--accent);
}

:root[data-theme="dark"] .library-tab.active .library-count {
  background: rgba(0, 0, 0, 0.2);
}

.library-body {
  padding: 14px;
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  padding: 0 2px;
}

.list-count {
  font-size: 12px;
  color: var(--text-muted);
}

/* 播放全部按钮：主色圆角胶囊样式 */
.play-all-btn {
  font-size: 12px;
  font-weight: 600;
  color: #fff;
  background: var(--gradient-accent);
  padding: 6px 14px;
  border-radius: 999px;
  box-shadow: 0 4px 12px rgba(236, 65, 65, 0.24);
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

.recent-list {
  border-radius: var(--radius-sm);
  overflow: hidden;
}

/* 空状态：渐变圆底图标 + 引导按钮 */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 52px 24px;
  text-align: center;
}

.empty-icon-wrap {
  width: 72px;
  height: 72px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
  color: var(--accent);
  background: radial-gradient(circle at 30% 20%, var(--accent-soft), var(--accent-softer));
}

.empty-icon {
  width: 32px;
  height: 32px;
  opacity: 0.9;
}

.empty-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 8px;
}

.empty-desc {
  font-size: 13px;
  color: var(--text-secondary);
  max-width: 320px;
  margin-bottom: 20px;
  line-height: 1.6;
  /* 避免中文描述最后一行只剩一个字（孤字） */
  text-wrap: pretty;
}

.empty-btn {
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  background: var(--gradient-accent);
  padding: 9px 22px;
  border-radius: 999px;
  box-shadow: 0 6px 16px rgba(236, 65, 65, 0.24);
  transition: opacity 0.2s, transform 0.2s;
}

.empty-btn:hover { opacity: 0.88; }
.empty-btn:active { transform: scale(0.95); }

/* ===== 平板 / 窄屏笔记本：主视觉收紧 =====
   1024–1199px 仍保留左侧栏，可用宽度变小，因此复用平板尺寸避免标题、按钮换行 */
@media (max-width: 1199px) {
  .hero {
    padding: 36px 34px;
  }

  .hero-art {
    width: 280px;
    transform: scale(0.9);
    transform-origin: right center;
  }

  /* 缩小描述文字，保证在窄内容区里不被拆成「孤字」换行 */
  .hero-desc {
    font-size: 12.5px;
    text-wrap: pretty;
  }
}

/* 平板/手机顶部导航固定在视口上方，定位面板时让出导航高度 */
@media (max-width: 1023px) {
  .library-section {
    scroll-margin-top: calc(var(--nav-height) + 14px);
  }
}

/* ===== 手机端 ===== */
@media (max-width: 767px) {
  .home {
    padding-bottom: 4px;
  }

  .hero {
    min-height: 0;
    padding: 26px 22px 24px;
    margin-bottom: 28px;
    border-radius: 22px;
    gap: 0;
  }

  .hero-content {
    max-width: 100%;
  }

  .hero-kicker {
    font-size: 10px;
    margin-bottom: 12px;
  }

  .hero-title {
    font-size: 27px;
    line-height: 1.26;
  }

  .hero-desc {
    font-size: 13px;
    margin-top: 10px;
    max-width: 85%;
  }

  .hero-actions {
    margin-top: 20px;
    gap: 10px;
  }

  .hero-play,
  .hero-explore {
    height: 40px;
    padding: 0 18px;
    font-size: 13px;
  }

  .hero-tags {
    margin-top: 18px;
  }

  /* 手机上封面堆叠改为右下角半透明黑胶装饰：避免遮挡标题，只保留品牌氛围 */
  .hero-art {
    position: absolute;
    right: -46px;
    bottom: -54px;
    top: auto;
    width: 170px;
    height: 170px;
    opacity: 0.24;
    transform: none;
    pointer-events: none;
  }

  .hero-disc {
    width: 170px;
    height: 170px;
    right: 0;
    top: 0;
    padding: 10px;
  }

  /* 小封面在手机上会压住文字，直接隐藏，只留唱片剪影 */
  .hc-1, .hc-2, .hc-3 { display: none; }
  .hero-note { display: none; }

  .section {
    margin-bottom: 30px;
  }

  /* 榜单卡片在手机上横向滑动，像原生 App 的推荐卡片流 */
  .chart-preview-grid {
    display: flex;
    gap: 12px;
    overflow-x: auto;
    padding: 2px 2px 10px;
    margin: 0 -14px;
    padding-left: 14px;
    padding-right: 14px;
    scroll-snap-type: x mandatory;
    /* 让吸附位置从内边距之后开始，首张卡片不会被推到贴边 */
    scroll-padding-left: 14px;
    scrollbar-width: none;
  }

  .chart-preview-grid::-webkit-scrollbar {
    display: none;
  }

  .chart-card {
    flex: 0 0 min(82vw, 320px);
    /* 长歌名会把 flex 子项撑破，限定 min-width 保证卡片定宽 */
    min-width: 0;
    scroll-snap-align: start;
    padding: 16px 16px 10px;
  }

  .chart-card:hover {
    transform: none;
  }

  .chart-play {
    opacity: 1;
    transform: scale(1);
  }

  .library-tip {
    display: none;
  }

  .library-tabs {
    padding: 8px;
  }

  .library-tab {
    flex: 1;
    justify-content: center;
    height: 36px;
    padding: 0 10px;
    font-size: 12.5px;
  }

  .library-body {
    padding: 10px;
  }

  .empty-state {
    padding: 38px 16px;
  }

  .empty-icon-wrap {
    width: 62px;
    height: 62px;
  }
}

/* ===== 超窄手机（≤480px）：主视觉按钮收紧，避免文字被挤成两行 ===== */
@media (max-width: 480px) {
  .hero-actions {
    gap: 8px;
  }

  .hero-play,
  .hero-explore {
    padding: 0 14px;
    font-size: 12.5px;
  }
}
</style>
