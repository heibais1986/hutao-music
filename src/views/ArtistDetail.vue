<template>
  <div class="artist-detail">
    <header v-if="songs.length" class="artist-hero">
      <div class="artist-hero-bg" :style="heroBg"></div>
      <div class="artist-hero-inner">
        <div class="avatar-ring">
          <img :src="songs[0]?.cover" :alt="artistName" class="artist-avatar" @error="e => e.target.style.display = 'none'" />
        </div>
        <div class="artist-copy">
          <span class="hero-kicker">ARTIST</span>
          <h1 class="artist-name">{{ artistName }}</h1>
          <p class="artist-sub">{{ songs.length }} 首热门歌曲 · 多平台聚合</p>
          <button class="hero-play-all" @click="playAll">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
            播放全部
          </button>
        </div>
      </div>
    </header>

    <section class="section">
      <div class="section-head">
        <div>
          <span class="eyebrow">POPULAR</span>
          <h2 class="section-title">热门歌曲</h2>
        </div>
        <span v-if="songs.length" class="song-count">共 {{ songs.length }} 首</span>
      </div>

      <div class="song-list">
        <div v-for="(song, idx) in songs" :key="song.id" class="song-row" @dblclick="store.playSong(song)">
          <span class="song-rank">{{ idx + 1 }}</span>
          <img :src="song.cover" :alt="song.title" class="song-cover" loading="lazy" @error="e => e.target.style.display = 'none'" />
          <div class="song-info">
            <!-- 标题右侧显示 VIP 标识（付费歌曲），与搜索/榜单卡片样式一致 -->
            <div class="song-title">
              {{ song.title }}
              <span v-if="song.vip" class="vip-badge">VIP</span>
            </div>
            <div class="song-album">{{ song.album }}</div>
          </div>
          <span class="song-platform" :style="{ color: platformColors[song.platform], background: (platformColors[song.platform] || '#ec4141') + '14' }">{{ song.platform }}</span>
          <span class="song-duration">{{ song.duration }}</span>
          <button class="action-btn" @click="store.playSong(song)" title="播放">&#x25B6;</button>
          <button class="action-btn" @click="store.addToPlaylist(song)" title="添加到播放列表">&#x2795;</button>
        </div>
      </div>
      <p v-if="!songs.length && !loading" class="no-result">暂无歌曲数据</p>
      <button v-if="hasMore && !loading" class="load-more-btn" @click="loadMore">加载更多</button>
      <p v-else-if="loading" class="no-result">加载中...</p>
    </section>

    <button class="back-btn" @click="router.back()">&larr; 返回</button>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { platformColors } from '../data/platforms'
import { getArtistSongs as apiArtistSongs } from '../services/api'

const router = useRouter()
const route = useRoute()
const store = usePlayerStore()

const artist = ref(null)
const songs = ref([])
// 歌手页头图：用第一首歌封面做模糊背景；没有封面时由 CSS 渐变兜底
const heroBg = computed(() => {
  const cover = songs.value[0]?.cover
  return cover ? { backgroundImage: `url("${cover}")` } : {}
})
// 歌手名：优先使用搜索页传入的 query.name
// （直接用 songs[0].artist 会把合唱歌曲的多个歌手拼在一起，标题会变长变形）
const artistName = computed(() => route.query.name || songs.value[0]?.artist || '歌手')

// 咪咕分页加载状态：当前页码、是否还有下一页、是否加载中
const page = ref(1)
const hasMore = ref(false)
const loading = ref(false)

// 解析歌手 id 前缀，返回 { platform, artistId }；咪咕等平台需剥离前缀传真实 id
function parseArtistId(id) {
  if (id.startsWith('netease_artist_')) return { platform: '网易云音乐', artistId: id.replace('netease_artist_', '') }
  if (id.startsWith('qqmusic_artist_')) return { platform: 'QQ音乐', artistId: id.replace('qqmusic_artist_', '') }
  if (id.startsWith('bilibili_artist_')) return { platform: 'B站', artistId: id.replace('bilibili_artist_', '') }
  if (id.startsWith('douyin_artist_')) return { platform: '抖音', artistId: id }
  if (id.startsWith('migu_artist_')) return { platform: '咪咕音乐', artistId: id.replace('migu_artist_', '') }
  return { platform: '', artistId: id }
}

// 加载歌手歌曲；append=true 时追加到列表（加载更多），否则覆盖
async function loadSongs(append = false) {
  if (loading.value) return
  loading.value = true
  const id = route.params.id
  // 歌手名从路由 query 传入，供 B站/抖音/咪咕等需按名字搜索的平台使用
  const name = route.query.name || ''
  const { platform, artistId } = parseArtistId(id)
  const data = await apiArtistSongs(platform, artistId, name, page.value)
  if (append) songs.value.push(...data.songs)
  else songs.value = data.songs
  hasMore.value = data.hasMore
  loading.value = false
}

// 点击"加载更多"：页码 +1 并追加下一页歌曲
function loadMore() {
  page.value += 1
  loadSongs(true)
}

onMounted(() => loadSongs())

function playAll() {
  if (songs.value.length) {
    store.playSong(songs.value[0])
    for (let i = 1; i < songs.value.length; i++) {
      store.addToPlaylist(songs.value[i])
    }
  }
}
</script>

<style scoped>
.artist-detail {
  padding-bottom: 8px;
}

/* ===== 歌手头图：深色沉浸式，封面模糊铺底 ===== */
.artist-hero {
  position: relative;
  min-height: 260px;
  margin-bottom: 34px;
  border-radius: 24px;
  overflow: hidden;
  color: #fff;
  background: linear-gradient(115deg, #241016 0%, #421620 48%, #17171d 100%);
  box-shadow: 0 22px 52px rgba(40, 12, 20, 0.26);
  isolation: isolate;
}

.artist-hero-bg {
  position: absolute;
  inset: -40px;
  background-size: cover;
  background-position: center;
  filter: blur(40px) saturate(130%);
  opacity: 0.34;
  z-index: -2;
}

.artist-hero::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, rgba(16, 8, 12, 0.72) 0%, rgba(16, 8, 12, 0.25) 60%, rgba(16, 8, 12, 0.5) 100%);
  z-index: -1;
}

.artist-hero-inner {
  display: flex;
  align-items: center;
  gap: 30px;
  padding: 40px 44px;
}

.avatar-ring {
  width: 148px;
  height: 148px;
  padding: 5px;
  border-radius: 50%;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.55), rgba(255, 255, 255, 0.06));
  flex-shrink: 0;
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.4);
}

.artist-avatar {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
  background: #222;
}

.artist-copy {
  min-width: 0;
}

.hero-kicker {
  display: block;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: rgba(255, 255, 255, 0.6);
  margin-bottom: 10px;
}

.artist-name {
  font-size: clamp(28px, 3.4vw, 42px);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.15;
}

.artist-sub {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.62);
  margin-top: 10px;
}

.hero-play-all {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 42px;
  padding: 0 24px;
  margin-top: 22px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 700;
  color: #fff;
  background: var(--gradient-accent);
  box-shadow: 0 10px 26px rgba(236, 65, 65, 0.38);
  transition: transform 0.2s var(--ease), box-shadow 0.2s;
}

.hero-play-all svg {
  width: 16px;
  height: 16px;
}

.hero-play-all:hover {
  transform: translateY(-1px);
  box-shadow: 0 14px 30px rgba(236, 65, 65, 0.46);
}

.hero-play-all:active {
  transform: scale(0.97);
}

/* ===== 歌曲列表 ===== */
.section {
  margin-bottom: 24px;
}

.song-count {
  font-size: 12px;
  color: var(--text-muted);
}

.song-list {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 18px;
  box-shadow: var(--shadow-sm);
  overflow: hidden;
  padding: 6px;
}

.song-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 12px;
  border-radius: 12px;
  transition: background 0.2s;
  cursor: default;
}

.song-row:hover {
  background: var(--bg-hover);
}

.song-rank {
  width: 28px;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 800;
  color: var(--text-muted);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.song-cover {
  width: 46px;
  height: 46px;
  border-radius: 10px;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-hover);
  box-shadow: 0 2px 8px rgba(20, 20, 35, 0.1);
}

.song-info {
  flex: 1;
  min-width: 0;
}

.song-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* VIP 付费歌曲徽标 */
.vip-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 5px;
  background: linear-gradient(135deg, #f7b94a, #e09a2c);
  color: white;
  font-weight: 800;
  flex-shrink: 0;
  letter-spacing: 0.4px;
}

.song-album {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-platform {
  font-size: 11px;
  font-weight: 600;
  width: auto;
  padding: 3px 9px;
  border-radius: 999px;
  flex-shrink: 0;
}

.song-duration {
  font-size: 12px;
  color: var(--text-muted);
  width: 50px;
  text-align: right;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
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
  flex-shrink: 0;
}

.action-btn:hover {
  color: #fff;
  background: var(--accent);
}

/* 第二个按钮是「添加到播放列表」，hover 用绿色区分 */
.action-btn + .action-btn:hover {
  background: #10b981;
  color: #fff;
}

.no-result {
  padding: 40px;
  text-align: center;
  color: var(--text-muted);
  font-size: 14px;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 9px 20px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-card);
  transition: all 0.2s;
}

.back-btn:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

/* 咪咕等平台歌曲分页加载按钮 */
.load-more-btn {
  display: block;
  margin: 18px auto 8px;
  padding: 8px 28px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.2s;
}

.load-more-btn:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

/* ===== 平板：头图收紧 ===== */
@media (max-width: 1023px) {
  .artist-hero-inner {
    padding: 34px;
    gap: 24px;
  }

  .avatar-ring {
    width: 124px;
    height: 124px;
  }
}

/* ===== 手机端：头图纵向排列 ===== */
@media (max-width: 767px) {
  .artist-hero {
    min-height: 0;
    margin-bottom: 24px;
    border-radius: 20px;
  }

  .artist-hero-inner {
    flex-direction: column;
    text-align: center;
    padding: 28px 20px;
    gap: 18px;
  }

  .avatar-ring {
    width: 108px;
    height: 108px;
  }

  .artist-name {
    font-size: 26px;
  }

  .hero-play-all {
    margin-top: 16px;
    height: 40px;
    padding: 0 22px;
  }

  .song-list {
    padding: 4px;
    border-radius: 16px;
  }

  .song-row {
    gap: 9px;
    padding: 8px 8px;
  }

  .song-rank {
    width: 22px;
    font-size: 11px;
  }

  .song-cover {
    width: 42px;
    height: 42px;
    border-radius: 9px;
  }

  .song-platform,
  .song-duration {
    display: none;
  }

  .action-btn {
    width: 28px;
    height: 28px;
    font-size: 12px;
  }
}

/* 超窄屏（≤480px）：封面再缩一档，保证标题与两个操作按钮不换行 */
@media (max-width: 480px) {
  .song-rank {
    width: 18px;
  }

  .song-cover {
    width: 38px;
    height: 38px;
  }

  .song-row {
    gap: 7px;
  }
}
</style>
