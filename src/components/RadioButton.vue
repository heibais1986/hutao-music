<template>
  <!-- 单曲电台按钮：以这首歌为种子拉相似歌曲，接管播放队列连续播放。
       组件抽出来是为了在歌曲卡、排行榜行、首页榜单行等处复用同一套状态与逻辑。 -->
  <button class="radio-btn" :class="[`radio-${state}`, { 'radio-on': isOrigin }]" :disabled="state === 'loading'"
    :title="title" @click.stop="onClick">
    <svg v-if="state !== 'error'" class="radio-icon" :class="{ spin: state === 'loading' }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <!-- 广播图标：中心实心点 + 左右两道信号弧，15px 左右也要能看清 -->
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M7.6 16.4a6.2 6.2 0 0 1 0-8.8" />
      <path d="M16.4 7.6a6.2 6.2 0 0 1 0 8.8" />
    </svg>
    <svg v-else class="radio-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
      <line x1="7" y1="7" x2="17" y2="17" />
      <line x1="17" y1="7" x2="7" y2="17" />
    </svg>
  </button>
</template>

<script setup>
import { ref, computed, onUnmounted } from 'vue'
import { usePlayerStore, radioSeedKey } from '../stores/player'

const props = defineProps({
  // 电台种子歌：需要 title/artist；网易云的歌会带上 platformId
  song: { type: Object, required: true }
})

const store = usePlayerStore()

// idle=可开启 loading=生成中 error=失败（短暂显示后复位可重试）
// loading 态取自 store 的 radioLoadingId：同一首歌可能在歌曲卡/排行榜行同时出现，
// 各组件自维护一份本地 state 会让状态互相看不见（一个在转圈、另一个还能点，点了只会被 store 拒掉）
const failed = ref(false)
let resetTimer = null
const seedKey = computed(() => radioSeedKey(props.song))
const state = computed(() => (store.radioLoadingId === seedKey.value ? 'loading' : (failed.value ? 'error' : 'idle')))
// 当前这首歌是不是电台的起点（电台进行中时高亮，让用户知道电台从哪首起播）
const isOrigin = computed(() => store.radio.active && store.radio.origin?.id === props.song.id)
const title = computed(() => {
  if (isOrigin.value) return '电台进行中（基于这首歌）'
  return {
    idle: '以此歌开启单曲电台',
    loading: '正在生成电台…',
    error: '电台启动失败，点击重试'
  }[state.value]
})

// 开启电台：拉一批相似歌曲替换播放队列并立即起播
async function onClick() {
  if (state.value === 'loading') return
  failed.value = false
  const res = await store.startRadio(props.song)
  if (res.ok) return
  failed.value = true
  clearTimeout(resetTimer)
  resetTimer = setTimeout(() => { failed.value = false }, 2500)
}

// 组件卸载（列表滚动回收/切路由）时清掉定时器，避免定时器悬着
onUnmounted(() => clearTimeout(resetTimer))
</script>

<style scoped>
/* 单曲电台按钮：默认灰，hover 变红；电台进行中（当前歌是起点）保持红色高亮 */
.radio-btn {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--text-muted);
  background: transparent;
  transition: color 0.2s, background 0.2s;
  flex-shrink: 0;
}

.radio-btn .radio-icon {
  width: 17px;
  height: 17px;
}

.radio-btn:hover:not(:disabled) { color: var(--accent); background: var(--accent-softer); }
.radio-btn.radio-on { color: var(--accent); background: var(--accent-softer); }
.radio-btn.radio-loading { color: var(--accent); cursor: default; }
.radio-btn.radio-error { color: #ef4444; }
.radio-btn.radio-error:hover { color: #ef4444; background: rgba(239, 68, 68, 0.1); }

/* 电台按钮加载中的转圈（与下载按钮同一套关键帧节奏） */
.radio-icon.spin { animation: radio-spin 0.9s linear infinite; }

@keyframes radio-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 767px) {
  .radio-btn {
    width: 29px;
    height: 29px;
  }
}

@media (max-width: 480px) {
  .radio-btn {
    width: 28px;
    height: 28px;
  }
}
</style>
