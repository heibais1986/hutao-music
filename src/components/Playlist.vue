<template>
  <div class="playlist-panel">
    <div class="playlist-header">
      <h3>播放列表 ({{ store.playlist.length }})</h3>
      <div class="header-actions">
        <button class="clear-btn" @click="store.clearPlaylist">清空</button>
        <button class="close-btn" @click="store.closePlaylist" title="关闭">&times;</button>
      </div>
    </div>
    <!-- 电台模式标识：正在以某首歌为种子连播相似歌曲，可一键退出电台 -->
    <div v-if="store.radio.active" class="radio-banner">
      <span class="radio-banner-label">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="12" cy="12" r="2.4" />
          <path d="M8.3 15.7a5.2 5.2 0 0 1 0-7.4" />
          <path d="M15.7 8.3a5.2 5.2 0 0 1 0 7.4" />
        </svg>
        单曲电台 · 基于《{{ store.radio.origin?.title || '当前歌曲' }}》
      </span>
      <button class="radio-banner-exit" @click="store.stopRadio">退出</button>
    </div>
    <div class="playlist-list" ref="listRef" v-if="store.playlist.length">
      <div v-for="(song, idx) in store.playlist" :key="song.id" :ref="el => { if (idx === store.currentIndex) activeEl = el }" class="playlist-item" :class="{ active: idx === store.currentIndex }" @click="store.playSong(song)">
        <img :src="song.cover" :alt="song.title" class="item-cover" @error="hideImg" />
        <div class="item-info">
          <div class="item-title">{{ song.title }}</div>
          <div class="item-artist">{{ song.artist }}</div>
        </div>
        <span class="item-duration">{{ song.duration }}</span>
        <button class="remove-btn" @click.stop="store.removeFromPlaylist(song.id)">&times;</button>
      </div>
    </div>
    <div v-else class="empty-state">播放列表为空</div>
  </div>
</template>

<script setup>
import { ref, watch, nextTick, onMounted } from 'vue'
import { usePlayerStore } from '../stores/player'
const store = usePlayerStore()
const listRef = ref(null)
const activeEl = ref(null)

function hideImg(e) {
  e.target.style.display = 'none'
}

// 自定义平滑滚动：ease-out cubic 缓动，比原生 behavior: 'smooth' 更丝滑
function smoothScrollTo(container, target, duration = 400) {
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  // 目标相对容器顶部的偏移量
  const offset = targetRect.top - containerRect.top + container.scrollTop
  // 居中显示
  const end = offset - (container.clientHeight / 2) + (target.clientHeight / 2)
  const start = container.scrollTop
  const distance = end - start
  if (Math.abs(distance) < 1) return
  const startTime = performance.now()
  function step(now) {
    const elapsed = now - startTime
    const progress = Math.min(elapsed / duration, 1)
    // ease-out cubic: 先快后慢
    const ease = 1 - Math.pow(1 - progress, 3)
    container.scrollTop = start + distance * ease
    if (progress < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// 滚动到当前歌曲
function scrollToCurrent() {
  nextTick(() => {
    setTimeout(() => {
      if (activeEl.value && listRef.value) {
        smoothScrollTo(listRef.value, activeEl.value, 400)
      }
    }, 50)
  })
}

// 组件挂载时（v-if 首次渲染）自动滚动
onMounted(scrollToCurrent)

// 打开播放列表时自动滚动到当前播放歌曲位置
watch(() => store.showPlaylist, (v) => {
  if (v) scrollToCurrent()
})
</script>

<style scoped>
.playlist-panel {
  position: absolute;
  bottom: 100%;
  right: 32px;
  width: 400px;
  max-height: 460px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 18px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  margin-bottom: 10px;
}

.playlist-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
  border-bottom: 1px solid var(--border-color);
}

.playlist-header h3 {
  font-size: 15px;
  font-weight: 800;
  letter-spacing: -0.01em;
}

.clear-btn {
  font-size: 12px;
  color: var(--text-muted);
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  transition: all 0.2s;
}

.clear-btn:hover {
  color: #ef4444;
  border-color: rgba(239, 68, 68, 0.4);
  background: rgba(239, 68, 68, 0.06);
}

/* 头部右侧操作区：清空 + 关闭 */
.header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 关闭播放列表面板按钮 */
.close-btn {
  font-size: 20px;
  line-height: 1;
  color: var(--text-muted);
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: all 0.2s;
}

.close-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.playlist-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}

/* 电台模式标识条：红色细线描边的小标签，说明当前队列是电台流 */
.radio-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-color);
  background: var(--accent-softer);
}

.radio-banner-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.radio-banner-exit {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  transition: all 0.2s;
}

.radio-banner-exit:hover {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--bg-hover);
}

.playlist-item {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 8px 10px;
  border-radius: 12px;
  cursor: pointer;
  transition: background 0.2s;
}

.playlist-item:hover { background: var(--bg-hover); }

.playlist-item.active {
  background: var(--accent-softer);
}

.playlist-item.active .item-title {
  color: var(--accent);
}

.item-cover {
  width: 42px;
  height: 42px;
  border-radius: 9px;
  object-fit: cover;
  background: var(--bg-hover);
}

.item-info {
  flex: 1;
  min-width: 0;
}

.item-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-artist {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-duration {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.remove-btn {
  font-size: 18px;
  color: var(--text-muted);
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  opacity: 0;
  transition: all 0.2s;
  flex-shrink: 0;
}

.playlist-item:hover .remove-btn { opacity: 1; }
.remove-btn:hover { color: #ef4444; background: rgba(239, 68, 68, 0.1); }

.empty-state {
  padding: 48px 24px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

/* 手机端：面板与迷你播放器同宽（左右各留 10px），不超出屏幕 */
@media (max-width: 767px) {
  .playlist-panel {
    left: 0;
    right: 0;
    width: auto;
    max-height: min(58vh, 440px);
    margin-bottom: 10px;
    border-radius: 18px;
  }

  /* 触屏没有 hover，删除按钮必须常显，否则无法移除歌曲 */
  .remove-btn {
    opacity: 1;
  }
}
</style>
