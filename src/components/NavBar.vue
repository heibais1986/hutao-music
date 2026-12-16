<template>
  <!-- 应用主导航：桌面端为左侧固定侧边栏；平板缩为顶部条；手机只留 logo + 快捷图标 -->
  <nav class="app-nav">
    <div class="nav-inner">
      <router-link to="/" class="logo">
        <span class="logo-icon">&#x266B;</span>
        <span class="logo-text">
          胡桃音悦
          <span class="logo-sub">HUTAO MUSIC</span>
        </span>
      </router-link>

      <!-- 侧边栏搜索入口：点击进入搜索页，视觉上模拟网易云的搜索框 -->
      <router-link to="/search" class="nav-search" aria-label="搜索音乐">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="7" />
          <line x1="16.5" y1="16.5" x2="21" y2="21" />
        </svg>
        <span>搜索音乐、歌手</span>
      </router-link>

      <div class="nav-scroll">
        <div class="nav-section">
          <span class="nav-label">发现音乐</span>
          <router-link
            v-for="item in navItems"
            :key="item.path"
            :to="item.path"
            class="nav-link"
            :class="{ active: isNavActive(item.path) }"
          >
            <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <template v-if="item.icon === 'discover'">
                <circle cx="12" cy="12" r="9" />
                <polygon points="15.5,8.5 13.2,13.2 8.5,15.5 10.8,10.8" fill="currentColor" stroke="none" />
              </template>
              <template v-else-if="item.icon === 'charts'">
                <line x1="6" y1="20" x2="6" y2="12" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="18" y1="20" x2="18" y2="9" />
              </template>
              <template v-else-if="item.icon === 'mine'">
                <!-- 我的：人形轮廓，与手机端底栏图标一致 -->
                <circle cx="12" cy="8" r="4" />
                <path d="M4.5 20.5c0-3.9 3.4-6 7.5-6s7.5 2.1 7.5 6" />
              </template>
              <template v-else>
                <circle cx="11" cy="11" r="7" />
                <line x1="16.5" y1="16.5" x2="21" y2="21" />
              </template>
            </svg>
            <span>{{ item.name }}</span>
          </router-link>
        </div>

        <div class="nav-section library">
          <span class="nav-label">我的音乐</span>
          <router-link
            :to="{ path: '/', query: { tab: 'favorites' } }"
            class="nav-link"
            :class="{ active: isLibraryActive('favorites') }"
          >
            <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
            </svg>
            <span>我的喜欢</span>
            <span v-if="favCount" class="nav-count">{{ favCount }}</span>
          </router-link>
          <router-link
            :to="{ path: '/', query: { tab: 'recent' } }"
            class="nav-link"
            :class="{ active: isLibraryActive('recent') }"
          >
            <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
            <span>历史播放</span>
          </router-link>
          <button class="nav-link" :class="{ active: store.showPlaylist }" type="button" @click="store.togglePlaylist">
            <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="14" y2="18" />
            </svg>
            <span>播放列表</span>
            <span v-if="store.playlist.length" class="nav-count">{{ store.playlist.length }}</span>
          </button>
        </div>
      </div>

      <div class="nav-bottom">
        <!-- 正在播放小卡：点击进入沉浸式歌词页，替代网易云侧栏的「正在播放」区域 -->
        <div v-if="store.currentSong" class="now-playing" @click="router.push('/lyrics')">
          <div class="np-cover">
            <img :src="store.currentSong.cover" :alt="store.currentSong.title" @error="hideImg" />
            <span class="eq" :class="{ paused: !store.isPlaying }"><i></i><i></i><i></i></span>
          </div>
          <div class="np-info">
            <div class="np-title">{{ store.currentSong.title }}</div>
            <div class="np-artist">{{ store.currentSong.artist }}</div>
          </div>
        </div>

        <!-- 固定链接：服务端按 version.json 自动重定向到最新版安装包，无需随发版改代码 -->
        <a v-if="!isApp" href="/downloads/胡桃音悦.apk" download class="download-card">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          <span class="dl-copy">
            <span class="dl-text">下载安卓版</span>
            <span class="dl-sub">随身带着胡桃音悦</span>
          </span>
        </a>
      </div>

      <div class="nav-actions">
        <!-- 手机端顶部搜索捷径（底部 TabBar 已有搜索，这里提供单手可达入口） -->
        <router-link to="/search" class="mobile-search-btn" aria-label="搜索">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
        </router-link>
        <!-- 主题切换按钮：太阳=切换到浅色，月亮=切换到深色 -->
        <button class="theme-toggle" type="button" :aria-label="isDark ? '切换到浅色' : '切换到深色'" @click="toggleTheme">
          <svg v-if="isDark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="5" />
            <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        </button>
      </div>
    </div>
  </nav>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isDark, toggleTheme } from '../stores/theme'
import { usePlayerStore } from '../stores/player'
import { getFavorites } from '../utils/storage'

const route = useRoute()
const router = useRouter()
const store = usePlayerStore()

const navItems = [
  { path: '/', name: '首页', icon: 'discover' },
  { path: '/charts', name: '排行榜', icon: 'charts' },
  { path: '/search', name: '搜索', icon: 'search' },
  // 我的：本地音乐与收藏入口，平板顶栏排在最右侧
  { path: '/mine', name: '我的', icon: 'mine' }
]

// APK 内不显示下载按钮（用户已在用 APK）
const isApp = computed(() => typeof window !== 'undefined' && !!window.Capacitor)

// 收藏数量：显示在侧栏「我的喜欢」右侧，收藏后随 favVersion 自动刷新
const favCount = ref(0)
async function refreshFavCount() {
  try {
    const list = await getFavorites()
    favCount.value = list.length
  } catch { /* IndexedDB 不可用时忽略，不显示数量 */ }
}
onMounted(refreshFavCount)
watch(() => store.favVersion, refreshFavCount)

// 首页 '/' 需要精确匹配；带 tab 参数时首页让位给「我的喜欢 / 历史播放」高亮
function isNavActive(path) {
  if (path === '/') return route.path === '/' && !route.query.tab
  return route.path.startsWith(path)
}

// 「我的喜欢 / 历史播放」都挂在首页，用 query.tab 区分
// 只有地址栏明确带 tab 时才高亮，避免首页默认同时亮起两个入口
function isLibraryActive(tab) {
  if (route.path !== '/') return false
  return route.query.tab === tab
}

function hideImg(e) {
  e.target.style.display = 'none'
}
</script>

<style scoped>
/* ===== 桌面端：固定左侧边栏 ===== */
.app-nav {
  position: fixed;
  top: 0;
  left: 0;
  bottom: 0;
  width: var(--sidebar-width);
  z-index: 120;
  display: flex;
  /* 侧栏内边距对齐 8pt 网格 */
  padding: 24px 16px calc(var(--player-height) + 16px);
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-color);
}

.nav-inner {
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-height: 0;
}

.logo {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 0 8px;
  flex-shrink: 0;
}

/* 品牌标识：极简版改为纯色实底 + 小圆角，去掉渐变与彩色投影，只留一个红色视觉锚点 */
.logo-icon {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--accent);
  color: #fff;
  font-size: 20px;
  line-height: 1;
  border-radius: var(--radius-sm);
}

.logo-text {
  display: flex;
  flex-direction: column;
  font-size: 17px;
  /* 字重由 800 降到 600，靠字号而非加粗建立层级 */
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.2;
}

.logo-sub {
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: var(--text-muted);
  margin-top: 3px;
}

.nav-search {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 40px;
  padding: 0 12px;
  /* 圆角统一到 --radius-sm，避免侧栏里多种半径混用 */
  border-radius: var(--radius-sm);
  background: var(--bg-soft);
  border: 1px solid var(--border-color);
  font-size: 13px;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: border-color 0.2s, color 0.2s, background 0.2s;
}

.nav-search:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

.nav-search svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.nav-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding-top: 2px;
}

.nav-scroll::-webkit-scrollbar {
  width: 0;
}

.nav-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: var(--text-muted);
  padding: 0 11px 8px;
}

.nav-link {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  height: 40px;
  padding: 0 11px;
  border-radius: 10px;
  font-size: 14px;
  text-align: left;
  color: var(--text-secondary);
  transition: background 0.2s, color 0.2s;
}

.nav-link:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.nav-link.active {
  color: var(--accent);
  background: var(--accent-softer);
  font-weight: 700;
}

/* 激活态左侧红色短竖条，呼应网易云侧栏选中样式 */
.nav-link.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 18px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}

.nav-icon {
  width: 19px;
  height: 19px;
  flex-shrink: 0;
}

.nav-count {
  margin-left: auto;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-hover);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}

.nav-link.active .nav-count {
  background: var(--accent-soft);
  color: var(--accent);
}

.nav-bottom {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}

/* 侧栏底部「正在播放」小卡 */
.now-playing {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border-radius: 12px;
  background: var(--bg-soft);
  border: 1px solid var(--border-color);
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s;
}

.now-playing:hover {
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

.np-cover {
  position: relative;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
}

.np-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 9px;
}

/* 播放中的小音柱，暂停时冻结动画 */
.eq {
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--bg-secondary);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 1px;
  padding-bottom: 4px;
}

.eq i {
  width: 2px;
  border-radius: 1px;
  background: #fff;
  animation: eq-bounce 0.9s ease-in-out infinite;
}

.eq i:nth-child(1) { height: 4px; animation-delay: -0.2s; }
.eq i:nth-child(2) { height: 7px; animation-delay: -0.5s; }
.eq i:nth-child(3) { height: 5px; animation-delay: -0.35s; }
.eq.paused i { animation-play-state: paused; }

@keyframes eq-bounce {
  0%, 100% { transform: scaleY(0.45); }
  50% { transform: scaleY(1); }
}

.np-info {
  flex: 1;
  min-width: 0;
}

.np-title,
.np-artist {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.np-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.np-artist {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

/* 下载卡：极简版改为细线描边的次级入口，红色只留给图标，
   避免侧栏底部出现大面积红色块抢走首页内容的视觉焦点 */
.download-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: transparent;
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
  transition: border-color 0.15s, color 0.15s;
}

.download-card:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.download-card svg { color: var(--accent); }

.download-card svg {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.dl-copy {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
  min-width: 0;
}

.dl-text {
  font-size: 13px;
  font-weight: 700;
}

.dl-sub {
  font-size: 10px;
  opacity: 0.78;
  margin-top: 2px;
}

.nav-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.theme-toggle {
  margin-left: auto;
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 11px;
  border: 1px solid var(--border-color);
  background: var(--bg-soft);
  color: var(--text-secondary);
  transition: color 0.2s, background 0.2s, border-color 0.2s;
}

.theme-toggle:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

.theme-toggle svg {
  width: 18px;
  height: 18px;
}

.mobile-search-btn {
  display: none;
}

/* ===== 平板（768–1023px）：顶部横向导航 ===== */
@media (max-width: 1023px) {
  .app-nav {
    right: 0;
    bottom: auto;
    width: auto;
    height: var(--nav-height);
    padding: 0 22px;
    /* 顶栏改为实色底 + 细线，去掉玻璃模糊与饱和度增强，与极简风一致 */
    background: var(--bg-secondary);
    border-right: none;
    border-bottom: 1px solid var(--border-color);
  }

  .nav-inner {
    flex-direction: row;
    align-items: center;
    gap: 22px;
    height: 100%;
  }

  .logo {
    padding: 0;
  }

  .logo-icon {
    width: 34px;
    height: 34px;
    font-size: 19px;
    border-radius: 10px;
  }

  .logo-text {
    font-size: 17px;
  }

  .logo-sub {
    display: none;
  }

  .nav-search {
    display: none;
  }

  .nav-scroll {
    flex: 0 1 auto;
    flex-direction: row;
    align-items: center;
    gap: 2px;
    height: 100%;
    overflow: visible;
    padding: 0;
  }

  .nav-section {
    flex-direction: row;
    align-items: center;
    gap: 2px;
    height: 100%;
  }

  /* 平板空间有限：隐藏「我的音乐」分组与分组标签，仅保留主导航 */
  .nav-section.library,
  .nav-label {
    display: none;
  }

  .nav-link {
    width: auto;
    height: 38px;
    padding: 0 14px;
  }

  .nav-link.active::before {
    display: none;
  }

  .nav-bottom {
    margin-left: auto;
    flex-direction: row;
    align-items: center;
    padding: 0;
    border-top: none;
  }

  .now-playing {
    display: none;
  }

  .download-card {
    padding: 9px 13px;
  }

  .dl-sub {
    display: none;
  }

  .nav-actions {
    margin-left: 0;
  }

  .theme-toggle {
    margin-left: 0;
  }
}

/* ===== 手机（≤767px）：只保留 logo + 搜索/主题按钮，页面切换交给底部 TabBar ===== */
@media (max-width: 767px) {
  .app-nav {
    /* 顶栏内容整体下移，让开 iOS 状态栏（原生容器里网页铺满全屏）。
       高度用 --nav-height（已含顶部安全区），配合 border-box，净内容高度仍是 56px。
       非 iOS / 无刘海设备 env() 为 0，与改动前一致。 */
    padding: env(safe-area-inset-top, 0px) 14px 0;
  }

  .nav-inner {
    gap: 12px;
  }

  .logo-icon {
    width: 32px;
    height: 32px;
    font-size: 18px;
    border-radius: 9px;
  }

  .logo-text {
    font-size: 17px;
  }

  .nav-scroll,
  .nav-bottom {
    display: none;
  }

  .nav-actions {
    margin-left: auto;
    gap: 6px;
  }

  .mobile-search-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    border: 1px solid var(--border-color);
    background: var(--bg-soft);
    color: var(--text-secondary);
  }

  .mobile-search-btn svg {
    width: 18px;
    height: 18px;
  }

  .theme-toggle {
    width: 36px;
    height: 36px;
  }
}
</style>
