<template>
  <div class="mine">
    <!-- 顶部个人音乐库头图：深红渐变 + 旋转唱片，统计本地/收藏/占用空间 -->
    <section class="mine-hero">
      <div class="mine-hero-glow"></div>
      <div class="mine-hero-content">
        <span class="mine-kicker"><span class="kicker-dot"></span> MY LIBRARY · 我的音乐库</span>
        <h1 class="mine-title">我的音乐</h1>
        <p class="mine-desc">下载的歌曲保存在本机，没有网络也能随时听。</p>
        <div class="mine-stats">
          <div class="stat">
            <span class="stat-num">{{ downloads.length }}</span>
            <span class="stat-label">本地音乐</span>
          </div>
          <span class="stat-divider"></span>
          <div class="stat">
            <span class="stat-num">{{ favorites.length }}</span>
            <span class="stat-label">我的收藏</span>
          </div>
          <span class="stat-divider"></span>
          <div class="stat">
            <span class="stat-num">{{ totalSizeText }}</span>
            <span class="stat-label">占用空间</span>
          </div>
        </div>
      </div>
      <div class="mine-disc" aria-hidden="true">
        <img v-if="heroCover" :src="heroCover" alt="" @error="e => e.target.style.display = 'none'" />
        <span v-else class="disc-note">&#x266B;</span>
      </div>
    </section>

    <!-- 账号卡片：登录后收藏同步到服务器，换设备不丢；不登录则完全保持本地行为 -->
    <section class="account-card">
      <div class="account-avatar">{{ account.isLoggedIn ? account.user.username.slice(0, 1).toUpperCase() : '♫' }}</div>
      <div class="account-info">
        <div class="account-name">{{ account.isLoggedIn ? account.user.username : '未登录' }}</div>
        <div class="account-sub">{{ accountStatusText }}</div>
        <div v-if="account.isLoggedIn" class="account-audio">
          <span>云端音频 {{ audioCacheStatus.count }} 首 · {{ formatSize(audioCacheStatus.bytes) }}</span>
          <button
            v-if="favorites.length"
            class="audio-refresh-btn"
            :class="{ failed: audioCacheFailed > 0 }"
            :disabled="audioCachePending > 0 || !audioCacheChecked"
            :title="audioCacheLabel"
            @click="recachePending"
          >
            {{ audioCacheLabel }}
          </button>
          <span v-if="audioCacheFailed > 0 && audioCacheFailReason" class="account-audio-err">{{ audioCacheFailReason }}</span>
        </div>
      </div>
      <div class="account-actions">
        <template v-if="!account.isLoggedIn">
          <button class="account-btn primary" @click="showAuth = true">登录 / 注册</button>
        </template>
        <template v-else>
          <button class="account-btn" :disabled="account.syncing" @click="manualSync">{{ account.syncing ? '同步中…' : '立即同步' }}</button>
          <button class="account-btn ghost" @click="doLogout">退出</button>
        </template>
      </div>
    </section>

    <AuthDialog v-model="showAuth" @success="onAuthSuccess" />

    <div class="mine-panel">
      <!-- 本地音乐 / 我的收藏 分区切换 -->
      <div class="mine-tabs">
        <button class="mine-tab" :class="{ active: tab === 'local' }" @click="switchTab('local')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          本地音乐
          <span class="mine-count">{{ downloads.length }}</span>
        </button>
        <button class="mine-tab" :class="{ active: tab === 'favorites' }" @click="switchTab('favorites')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
          我的收藏
          <span class="mine-count">{{ favorites.length }}</span>
        </button>
      </div>

      <div class="mine-body">
        <!-- ===== 本地音乐 ===== -->
        <template v-if="tab === 'local'">
          <div v-if="downloads.length" class="list-head">
            <span class="list-count">共 {{ downloads.length }} 首 · 离线可播</span>
            <button class="play-all-btn" :class="{ playing: playingAll }" @click="playAllLocal">&#x25B6; 播放全部</button>
          </div>

          <div v-if="downloads.length" class="local-list">
            <div
              v-for="rec in downloads"
              :key="rec.id"
              class="local-row"
              :class="{ playing: isCurrent(rec), confirming: confirmId === rec.id }"
              @click="playLocal(rec)"
            >
              <div class="local-cover">
                <img v-if="rec.song.cover" :src="rec.song.cover" :alt="rec.song.title" loading="lazy" @error="e => e.target.style.display = 'none'" />
                <span v-else class="cover-note">&#x266B;</span>
                <span class="cover-play">&#x25B6;</span>
                <!-- 正在播放的小音柱 -->
                <span v-if="isCurrent(rec)" class="row-eq" :class="{ paused: !store.isPlaying }"><i></i><i></i><i></i></span>
              </div>
              <div class="local-info">
                <div class="local-title">
                  <span class="title-text">{{ rec.song.title }}</span>
                  <span class="platform-tag" :style="{ background: platformColor(rec.song.platform) + '20', color: platformColor(rec.song.platform) }">{{ rec.song.platform }}</span>
                </div>
                <div class="local-meta">
                  <span>{{ rec.song.artist }}</span>
                  <span class="meta-sep">&middot;</span>
                  <span>{{ formatSize(rec.size) }}</span>
                  <span class="meta-sep">&middot;</span>
                  <span class="meta-date">{{ formatDate(rec.ts) }}</span>
                </div>
              </div>
              <div class="local-actions" @click.stop>
                <!-- 删除二次确认：第一次点垃圾桶变为「删除/取消」，避免误删文件 -->
                <template v-if="confirmId === rec.id">
                  <span class="confirm-tip">删除本地文件？</span>
                  <button class="confirm-btn yes" @click="doDelete(rec)">删除</button>
                  <button class="confirm-btn no" @click="confirmId = ''">取消</button>
                </template>
                <template v-else>
                  <button class="row-btn play" :title="isCurrent(rec) ? '正在播放' : '播放'" @click="playLocal(rec)">
                    <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                  </button>
                  <button class="row-btn del" title="删除本地文件" @click="askDelete(rec)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                      <line x1="10" y1="11" x2="10" y2="17" /><line x1="14" y1="11" x2="14" y2="17" />
                    </svg>
                  </button>
                </template>
              </div>
            </div>
          </div>

          <div v-else class="empty-state">
            <div class="empty-icon-wrap">
              <svg viewBox="0 0 24 24" class="empty-icon" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <div class="empty-title">还没有本地音乐</div>
            <div class="empty-desc">在排行榜或搜索列表点歌曲右侧的下载按钮，歌曲就会保存到本机，之后离线也能一键播放</div>
            <button class="empty-btn" @click="router.push('/charts')">去发现音乐</button>
          </div>

          <p v-if="downloads.length" class="local-tip">{{ storageTip }}</p>
        </template>

        <!-- ===== 我的收藏 ===== -->
        <template v-else>
          <div v-if="favorites.length" class="list-head">
            <span class="list-count">共 {{ favorites.length }} 首</span>
            <button class="play-all-btn" :class="{ playing: playingAll }" @click="playAllFav">&#x25B6; 播放全部</button>
          </div>
          <div v-if="favorites.length" class="fav-list">
            <SongCard v-for="song in favorites" :key="song.id" :song="song" show-play @play="store.playSong" @fav-changed="refreshFavorites" />
          </div>
          <div v-else class="empty-state">
            <div class="empty-icon-wrap">
              <svg viewBox="0 0 24 24" class="empty-icon" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
            </div>
            <div class="empty-title">还没有收藏歌曲</div>
            <div class="empty-desc">遇到喜欢的歌点一下 &#x2665; 就能收藏到这里，随时回来听</div>
            <button class="empty-btn" @click="router.push('/charts')">去发现音乐</button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { getDownloads, getFavorites } from '../utils/storage'
import { deleteLocalSong, formatSize, isNativeApp } from '../utils/localMusic'
import { platformColors } from '../data/platforms'
import SongCard from '../components/SongCard.vue'
import AuthDialog from '../components/AuthDialog.vue'
import { useAccountStore } from '../stores/account'
import { syncNow } from '../services/favoriteSync'
import { audioCacheStatus, audioCachePending, audioCacheFailed, audioCacheFailReason, audioCacheChecked, ensurePendingAudioCaches, refreshAudioCacheStatus } from '../services/audioCache'

const route = useRoute()
const router = useRouter()
const store = usePlayerStore()
const account = useAccountStore()
const showAuth = ref(false)

// 账号卡片状态文案：优先展示同步中/错误，其次最近同步时间
const accountStatusText = computed(() => {
  if (!account.isLoggedIn) return '登录后收藏自动同步到云端，换设备不丢'
  if (account.syncing) return '正在同步收藏…'
  if (account.error) return account.error
  if (account.lastSyncedAt) {
    const d = new Date(account.lastSyncedAt)
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `收藏已同步 · ${hh}:${mm}`
  }
  return '收藏同步已开启'
})

async function manualSync() { await syncNow() }
function onAuthSuccess() { refreshFavorites(); refreshAudioCacheStatus() }
async function doLogout() { await account.doLogout(); refreshAudioCacheStatus(); refreshFavorites() }

// 固化按钮文案。此前不在固化中时固定写「补传未完成」：全部成功也像在报错，
// 真失败时又看不到原因。改为按真实状态区分：检查中 / 固化中 / 有失败（可点重试）/ 已全部固化
const audioCacheLabel = computed(() => {
  if (!audioCacheChecked.value) return '检查中…'
  if (audioCachePending.value > 0) return `固化中 ${audioCachePending.value}`
  if (audioCacheFailed.value > 0) return `${audioCacheFailed.value} 首未固化，点击重试`
  return '已全部固化'
})

// 手动补齐尚未固化的收藏音频（源链接此前失效、离线期间收藏等场景）
async function recachePending() {
  await ensurePendingAudioCaches()
  await refreshAudioCacheStatus()
}

// 分区：local 本地音乐 / favorites 我的收藏；?tab=favorites 可直达收藏
const tab = ref(route.query.tab === 'favorites' ? 'favorites' : 'local')
const downloads = ref([])
const favorites = ref([])
const playingAll = ref(false)
// 待确认删除的记录 id；3.5 秒不操作自动收起，避免误触后一直停在确认态
const confirmId = ref('')
let confirmTimer = null

function switchTab(t) {
  tab.value = t
  confirmId.value = ''
  router.replace({ path: '/mine', query: t === 'favorites' ? { tab: 'favorites' } : {} })
}

watch(() => route.query.tab, (t) => {
  tab.value = t === 'favorites' ? 'favorites' : 'local'
})

async function refreshDownloads() {
  try { downloads.value = await getDownloads() } catch { downloads.value = [] }
}
async function refreshFavorites() {
  try { favorites.value = await getFavorites() } catch { favorites.value = [] }
}

onMounted(() => {
  refreshDownloads()
  refreshFavorites()
  refreshAudioCacheStatus()
})

// 任意入口下载/删除、收藏变动后同步本页
watch(() => store.dlVersion, refreshDownloads)
watch(() => store.favVersion, refreshFavorites)

const totalSizeText = computed(() => formatSize(downloads.value.reduce((sum, r) => sum + (r.size || 0), 0)))

// 头图唱片封面：优先第一首本地歌，其次第一首收藏，让页面与用户数据产生联系
const heroCover = computed(() => downloads.value[0]?.song?.cover || favorites.value[0]?.cover || '')

const storageTip = computed(() => isNativeApp()
  ? '文件已保存到系统「文档 / 胡桃音悦」目录，可在文件管理器中查看'
  : '网页版音乐保存在浏览器本地存储中，清除站点数据会将其删除')

function platformColor(p) {
  return platformColors[p] || '#ec4141'
}

function formatDate(ts) {
  const d = new Date(Number(ts) || Date.now())
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function isCurrent(rec) {
  return store.currentSong?.id === rec.id
}

// 本地歌曲一键播放：带上 local 标记与文件路径，播放条直接解析本地地址，无需网络
function toLocalSong(rec) {
  return { ...rec.song, local: true, localPath: rec.filePath || '' }
}

function playLocal(rec) {
  store.playSong(toLocalSong(rec))
}

function playAllLocal() {
  if (!downloads.value.length) return
  playingAll.value = true
  store.playAll(downloads.value.map(toLocalSong))
  setTimeout(() => { playingAll.value = false }, 350)
}

function playAllFav() {
  if (!favorites.value.length) return
  playingAll.value = true
  store.playAll(favorites.value)
  setTimeout(() => { playingAll.value = false }, 350)
}

function askDelete(rec) {
  confirmId.value = rec.id
  clearTimeout(confirmTimer)
  confirmTimer = setTimeout(() => { confirmId.value = '' }, 3500)
}

// 确认删除：删文件 + 清记录 + 从播放列表移除（正在播放时自动切下一首）
async function doDelete(rec) {
  confirmId.value = ''
  clearTimeout(confirmTimer)
  try {
    await deleteLocalSong(rec)
    store.removeFromPlaylist(rec.id)
    store.touchDlVersion()
  } catch { /* 删除失败保持列表原样，下次可重试 */ }
  refreshDownloads()
}
</script>

<style scoped>
.mine {
  padding-bottom: 16px;
}

/* ===== 头图：与首页主视觉同源的深红渐变，右侧旋转唱片 ===== */
.mine-hero {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  min-height: 220px;
  padding: 36px 44px;
  margin-bottom: 24px;
  border-radius: 24px;
  overflow: hidden;
  color: #fff;
  background: linear-gradient(115deg, #2a0d12 0%, #4b121c 46%, #1b1b22 100%);
  box-shadow: 0 20px 50px rgba(50, 12, 20, 0.26);
  isolation: isolate;
}

.mine-hero-glow {
  position: absolute;
  width: 420px;
  height: 420px;
  right: -100px;
  top: -180px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 96, 96, 0.4), transparent 66%);
  z-index: -1;
}

.mine-hero-content {
  position: relative;
  z-index: 1;
}

.mine-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: rgba(255, 255, 255, 0.68);
  margin-bottom: 12px;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ff6b6b;
  box-shadow: 0 0 0 4px rgba(255, 107, 107, 0.16);
}

.mine-title {
  font-size: clamp(26px, 3vw, 36px);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.mine-desc {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.62);
  margin-top: 8px;
}

/* 三项统计：大数字 + 小标签，竖线分隔 */
.mine-stats {
  display: flex;
  align-items: center;
  gap: 22px;
  margin-top: 22px;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stat-num {
  font-size: 22px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  background: linear-gradient(100deg, #ffd0d0, #ff7b7b 55%, #ffb36b);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.stat-label {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.55);
  letter-spacing: 0.06em;
}

.stat-divider {
  width: 1px;
  height: 30px;
  background: rgba(255, 255, 255, 0.16);
}

/* 右侧唱片：封面旋转，中心红点，呼应首页黑胶造型 */
.mine-disc {
  position: relative;
  width: 150px;
  height: 150px;
  flex-shrink: 0;
  border-radius: 50%;
  padding: 10px;
  background:
    radial-gradient(circle at 50% 50%, #2a2a32 0 26%, #101014 27% 31%, #1c1c22 32% 40%, #101014 41% 44%, #1c1c22 45% 100%);
  box-shadow: 0 20px 46px rgba(0, 0, 0, 0.5);
  animation: mine-disc-spin 24s linear infinite;
}

.mine-disc img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
}

.disc-note {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: var(--gradient-accent);
  font-size: 42px;
  color: #fff;
}

@keyframes mine-disc-spin {
  to { transform: rotate(360deg); }
}

/* ===== 分区面板 ===== */
.mine-panel {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.mine-tabs {
  display: flex;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-soft);
}

.mine-tab {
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

.mine-tab svg {
  width: 16px;
  height: 16px;
}

.mine-tab:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.mine-tab.active {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: 700;
}

.mine-count {
  font-size: 11px;
  font-weight: 700;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-muted);
}

.mine-tab.active .mine-count {
  background: rgba(255, 255, 255, 0.7);
  color: var(--accent);
}

:root[data-theme="dark"] .mine-tab.active .mine-count {
  background: rgba(0, 0, 0, 0.2);
}

.mine-body {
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
.play-all-btn.playing { animation: mine-playall-pop 0.3s ease; }

@keyframes mine-playall-pop {
  0% { transform: scale(1); }
  40% { transform: scale(1.08); }
  100% { transform: scale(1); }
}

/* ===== 本地音乐行 ===== */
.local-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.local-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 12px;
  cursor: pointer;
  transition: background 0.2s;
}

.local-row:hover { background: var(--bg-hover); }

/* 正在播放行：淡红底 + 左侧红条，与侧栏选中态呼应 */
.local-row.playing {
  background: var(--accent-softer);
}

.local-row.confirming {
  background: rgba(239, 68, 68, 0.07);
}

.local-cover {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 10px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--bg-hover);
}

.local-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cover-note {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 20px;
  color: var(--text-muted);
  background: var(--bg-soft);
}

/* hover 播放遮罩 */
.cover-play {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #fff;
  background: rgba(20, 10, 14, 0.45);
  opacity: 0;
  transition: opacity 0.2s;
}

.local-row:hover .cover-play { opacity: 1; }
.local-row.playing .cover-play { opacity: 0; }

/* 播放中的小音柱 */
.row-eq {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 1px;
  padding-bottom: 4px;
}

.row-eq i {
  width: 2px;
  border-radius: 1px;
  background: #fff;
  animation: mine-eq-bounce 0.9s ease-in-out infinite;
}

.row-eq i:nth-child(1) { height: 4px; animation-delay: -0.2s; }
.row-eq i:nth-child(2) { height: 7px; animation-delay: -0.5s; }
.row-eq i:nth-child(3) { height: 5px; animation-delay: -0.35s; }
.row-eq.paused i { animation-play-state: paused; }

@keyframes mine-eq-bounce {
  0%, 100% { transform: scaleY(0.45); }
  50% { transform: scaleY(1); }
}

.local-info {
  flex: 1;
  min-width: 0;
}

.local-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.title-text {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-row.playing .title-text { color: var(--accent); }

.platform-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 6px;
  flex-shrink: 0;
  font-weight: 600;
}

.local-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
  overflow: hidden;
  white-space: nowrap;
}

.meta-sep { opacity: 0.6; }

.local-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.row-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--text-muted);
  transition: all 0.2s;
}

.row-btn svg { width: 16px; height: 16px; }
.row-btn.play svg { width: 18px; height: 18px; }
.row-btn.play:hover { color: #fff; background: var(--accent); }
.row-btn.del:hover { color: #ef4444; background: rgba(239, 68, 68, 0.1); }

/* 删除确认态 */
.confirm-tip {
  font-size: 12px;
  color: #ef4444;
  font-weight: 600;
  margin-right: 2px;
  white-space: nowrap;
}

.confirm-btn {
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  transition: opacity 0.2s, transform 0.2s;
}

.confirm-btn:active { transform: scale(0.95); }

.confirm-btn.yes {
  color: #fff;
  background: #ef4444;
}

.confirm-btn.yes:hover { opacity: 0.88; }

.confirm-btn.no {
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.confirm-btn.no:hover { background: var(--bg-hover); }

.local-tip {
  margin-top: 12px;
  padding: 0 2px;
  font-size: 11.5px;
  color: var(--text-muted);
}

/* ===== 收藏列表 ===== */
.fav-list {
  border-radius: var(--radius-sm);
  overflow: hidden;
}

/* ===== 空状态 ===== */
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
  max-width: 340px;
  margin-bottom: 20px;
  line-height: 1.6;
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

/* ===== 平板 ===== */
@media (max-width: 1023px) {
  .mine-hero {
    padding: 30px 32px;
    min-height: 190px;
  }

  .mine-disc {
    width: 120px;
    height: 120px;
  }
}

/* ===== 手机端（≤767px）===== */
@media (max-width: 767px) {
  .mine {
    padding-bottom: 4px;
  }

  .mine-hero {
    min-height: 0;
    padding: 24px 20px;
    margin-bottom: 16px;
    border-radius: 20px;
  }

  .mine-kicker {
    font-size: 10px;
    margin-bottom: 8px;
  }

  .mine-title { font-size: 25px; }
  .mine-desc { font-size: 12px; }

  .mine-stats {
    gap: 16px;
    margin-top: 16px;
  }

  .stat-num { font-size: 19px; }
  .stat-divider { height: 26px; }

  /* 唱片缩小并半透明衬在右下角，不挤占文字空间 */
  .mine-disc {
    position: absolute;
    right: -34px;
    bottom: -40px;
    width: 130px;
    height: 130px;
    opacity: 0.3;
    pointer-events: none;
  }

  .mine-tabs { padding: 8px; }

  .mine-tab {
    flex: 1;
    justify-content: center;
    height: 36px;
    padding: 0 10px;
    font-size: 12.5px;
  }

  .mine-body { padding: 10px; }

  .local-row {
    gap: 10px;
    padding: 7px 6px;
  }

  .local-cover {
    width: 42px;
    height: 42px;
    border-radius: 9px;
  }

  /* 手机没有 hover：播放遮罩不显示，播放入口交给右侧按钮 */
  .cover-play { display: none; }

  .row-btn {
    width: 30px;
    height: 30px;
  }

  .empty-state { padding: 38px 16px; }

  .empty-icon-wrap {
    width: 62px;
    height: 62px;
  }
}

/* ===== 超窄手机（≤480px）：隐藏日期与平台标签，给歌名让位 ===== */
@media (max-width: 480px) {
  /* 隐藏日期及其前面的分隔点（第 4 个 span），避免末尾留下孤立的"·" */
  .meta-date,
  .local-meta span:nth-of-type(4) {
    display: none;
  }

  .platform-tag { display: none; }

  .confirm-tip { display: none; }

  .row-btn {
    width: 28px;
    height: 28px;
  }
}

/* ===== 账号卡片：登录 / 注册入口与云端收藏同步状态 ===== */
.account-card {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 18px 0 4px;
  padding: 16px 18px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 16px;
}

.account-avatar {
  flex: 0 0 46px;
  height: 46px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  font-weight: 800;
  color: #fff;
  background: var(--gradient-accent);
}

.account-info { flex: 1; min-width: 0; }
.account-name { font-size: 15px; font-weight: 800; color: var(--text-primary); }

/* 云端音频副本统计与手动补传 */
.account-audio {
  margin-top: 6px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: var(--text-muted);
}
.audio-refresh-btn {
  padding: 2px 9px;
  border-radius: 10px;
  font-size: 11px;
  color: var(--accent-light);
  background: transparent;
  border: 1px solid var(--border-color);
  cursor: pointer;
  transition: opacity .2s;
}
.audio-refresh-btn:hover:not(:disabled) { opacity: .75; }
.audio-refresh-btn:disabled { opacity: .55; cursor: default; }
/* 有歌曲固化失败：按钮标红提示可重试，下方另起一行给出失败原因 */
.audio-refresh-btn.failed { color: #ef4444; border-color: rgba(239, 68, 68, .35); }
.account-audio-err {
  flex-basis: 100%;
  font-size: 11px;
  line-height: 1.5;
  color: #ef4444;
  word-break: break-all;
}
.account-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-actions { display: flex; gap: 8px; flex-shrink: 0; }
.account-btn {
  padding: 8px 16px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  background: var(--bg-card);
  transition: opacity 0.2s, background 0.2s;
}
.account-btn:hover { background: var(--bg-hover); }
.account-btn:disabled { opacity: 0.55; }
.account-btn.primary { color: #fff; border-color: transparent; background: var(--gradient-accent); }
.account-btn.ghost { background: transparent; }

@media (max-width: 767px) {
  .account-card { flex-wrap: wrap; padding: 14px; gap: 10px; }
  .account-actions { width: 100%; }
  .account-btn { flex: 1; }
  /* 手机上账号信息列更窄：固化状态按钮独占一行，避免和统计文字挤在同一行折行错位 */
  .account-audio .audio-refresh-btn { flex: 1 1 100%; text-align: left; }
}
</style>