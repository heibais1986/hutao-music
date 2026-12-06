<template>
  <!-- 听歌识曲面板：桌面/平板居中弹窗，手机为底部弹出的半屏面板 -->
  <transition name="rec-fade">
    <div v-if="modelValue" class="rec-mask" @click.self="close">
      <div class="rec-panel">
        <div class="rec-head">
          <span class="rec-title">听歌识曲</span>
          <button class="rec-close" type="button" aria-label="关闭" @click="close">&#x2715;</button>
        </div>

        <div class="rec-body">
          <!-- 录音区：呼吸圈随麦克风电平起伏 -->
          <div class="rec-stage" :class="state">
            <div class="rec-orbit">
              <div class="rec-ring" :style="{ '--lvl': level.toFixed(3) }">
                <!-- 麦克风图标：描边风格与全站一致 -->
                <svg class="rec-mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="9" y="2.5" width="6" height="11" rx="3" />
                  <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
                  <line x1="12" y1="17.5" x2="12" y2="21" />
                  <line x1="8.5" y1="21" x2="15.5" y2="21" />
                </svg>
              </div>
            </div>
            <p class="rec-status" aria-live="polite">{{ statusText }}</p>
            <p v-if="state === 'listening'" class="rec-progress">
              第 {{ currentWindow }} / {{ MAX_WINDOWS }} 段 · {{ elapsedSec }} / {{ WINDOW_SEC }} 秒
            </p>
          </div>

          <!-- 各段听到的歌词：让用户看得到「它在听什么」 -->
          <ul v-if="heard.length" class="rec-heard">
            <li v-for="(h, i) in heard" :key="i" :class="{ dim: !h.usable }">
              <span class="rec-heard-no">{{ i + 1 }}</span>
              <span>{{ h.usable ? h.text : '这一段没听出歌词' }}</span>
            </li>
          </ul>

          <!-- 候选歌曲：点击直接播放 -->
          <template v-if="candidates.length">
            <p class="rec-result-head">
              {{ confirmed || state === 'done' ? (candidates[0].windows > 1 || confirmed ? '识别结果' : '可能是这几首') : '初步结果，正在继续听…' }}
            </p>
            <ul class="rec-list">
              <li v-for="c in candidates.slice(0, 5)" :key="c.song.id" class="rec-item" @click="pick(c.song)">
                <img :src="c.song.cover" :alt="c.song.title" class="rec-cover" @error="hideImg" />
                <div class="rec-info">
                  <div class="rec-song-title">{{ c.song.title }}</div>
                  <div class="rec-song-artist">{{ c.song.artist }}</div>
                </div>
                <span class="rec-match" :class="{ strong: c.lyricRank === 1 }">{{ matchLabel(c) }}</span>
                <span class="rec-play">&#x25B6;</span>
              </li>
            </ul>
          </template>

          <p v-if="state === 'error'" class="rec-error">{{ error }}</p>
          <p v-else-if="state === 'done' && !candidates.length" class="rec-empty">
            没听出歌词。请靠近声源，换到有人声演唱的段落再试一次（纯音乐、前奏无法识别）。
          </p>

          <div class="rec-actions">
            <button v-if="state === 'listening' || state === 'analyzing'" class="rec-btn ghost" type="button" :disabled="state === 'analyzing'" @click="finish">
              {{ state === 'analyzing' ? '正在识别…' : '停止并查看结果' }}
            </button>
            <button v-else class="rec-btn primary" type="button" @click="start">
              {{ state === 'idle' ? '开始识曲' : '再听一次' }}
            </button>
          </div>

          <p class="rec-tip">
            识别原理是「听到的歌词 → 歌词搜索」，约需 15–45 秒，只对有人声演唱的片段有效。录音只用于本次识别，不会保存。
          </p>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup>
// 听歌识曲面板：录音、上传、投票的编排在 services/songRecognizer.js，这里只负责状态展示与交互
import { computed, watch, onBeforeUnmount } from 'vue'
import { useSongRecognizer } from '../services/songRecognizer'
import { usePlayerStore } from '../stores/player'
import { WINDOW_SEC, MAX_WINDOWS } from '../../shared/recognize-core.js'

const props = defineProps({ modelValue: { type: Boolean, default: false } })
const emit = defineEmits(['update:modelValue'])

const store = usePlayerStore()
const rec = useSongRecognizer()
// start / finish 直接给模板里的按钮用，必须一起解构出来
const { state, elapsed, level, heard, candidates, confirmed, error, currentWindow, start, finish } = rec

// 识曲时 App 自己的播放会盖住外部歌声：开始前先暂停，用户没选歌就关闭时再恢复
let resumeOnClose = false

// 当前端已录的整秒数
const elapsedSec = computed(() => Math.floor(elapsed.value))

const statusText = computed(() => ({
  idle: '点击开始，听一听外面的歌',
  listening: '正在听…',
  analyzing: '正在识别听到的歌词…',
  done: candidates.value.length ? (confirmed.value ? '找到了' : '可能是这几首') : '这次没认出来',
  error: '识曲失败'
}[state.value] || ''))

// 匹配依据：歌词搜索排第一最可信；多段都指向同一首时标出来
function matchLabel(c) {
  if (c.lyricRank === 1) return c.windows > 1 ? `歌词匹配 · ${c.windows} 段一致` : '歌词匹配'
  if (c.lyricRank > 1) return `歌词相近 · 第 ${c.lyricRank}`
  return '歌名相近'
}

// 点击候选：播放这首歌并关闭面板。原来的播放不恢复，直接切到识别出的歌
function pick(song) {
  resumeOnClose = false
  store.playSong(song)
  close()
}

function close() {
  emit('update:modelValue', false)
}

function hideImg(e) {
  e.target.style.display = 'none'
}

// 打开面板即开始识曲；关闭时停止录音、释放麦克风，并把刚才暂停的播放恢复
watch(() => props.modelValue, async (open) => {
  if (open) {
    resumeOnClose = store.isPlaying
    if (resumeOnClose) store.togglePlay()
    await rec.start()
  } else {
    resumePlayback()
  }
})

// 关闭面板（或直接跳转到别的页面）时收尾
function resumePlayback() {
  rec.stop()
  if (resumeOnClose && store.currentSong) store.togglePlay()
  resumeOnClose = false
}

onBeforeUnmount(resumePlayback)
</script>

<style scoped>
.rec-mask {
  position: fixed;
  inset: 0;
  z-index: 330; /* 高于登录弹窗(320)与普通对话框(300)，低于系统权限提示 */
  background: var(--overlay);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.rec-panel {
  width: 100%;
  max-width: 480px;
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 20px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.rec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 22px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.rec-title {
  font-size: 16px;
  font-weight: 800;
  color: var(--text-primary);
}

.rec-close {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--text-muted);
  font-size: 14px;
}

.rec-close:hover { background: var(--bg-hover); }

.rec-body {
  padding: 22px 22px 18px;
  overflow-y: auto;
}

/* 录音区：中心是麦克风，外面两层圈；录音中内圈随电平放大、外圈缓慢呼吸 */
.rec-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.rec-orbit {
  position: relative;
  width: 116px;
  height: 116px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.rec-orbit::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 1px solid var(--accent-soft);
}

.rec-ring {
  width: 88px;
  height: 88px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: var(--bg-soft);
  border: 1px solid var(--border-color);
  /* --lvl 为麦克风电平 0~1：录音中用它把圈放大，产生「跟着声音呼吸」的效果 */
  transform: scale(calc(1 + var(--lvl, 0) * 0.28));
  transition: transform 90ms linear, background 0.3s, color 0.3s, border-color 0.3s;
}

.rec-mic {
  width: 34px;
  height: 34px;
}

.rec-stage.listening .rec-ring,
.rec-stage.analyzing .rec-ring {
  color: #fff;
  background: var(--gradient-accent);
  border-color: transparent;
}

.rec-stage.listening .rec-orbit::before,
.rec-stage.analyzing .rec-orbit::before {
  border-color: var(--accent-soft);
  animation: rec-breathe 1.8s ease-in-out infinite;
}

.rec-stage.error .rec-ring {
  color: #ef4444;
  border-color: rgba(239, 68, 68, 0.35);
}

.rec-stage.done .rec-ring {
  color: var(--accent);
  border-color: var(--accent-soft);
  background: var(--accent-softer);
}

@keyframes rec-breathe {
  0%, 100% { transform: scale(1); opacity: 0.9; }
  50% { transform: scale(1.14); opacity: 0.35; }
}

.rec-status {
  margin-top: 16px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.rec-progress {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

/* 听到的歌词 */
.rec-heard {
  margin-top: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rec-heard li {
  display: flex;
  gap: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-primary);
}

.rec-heard li.dim { color: var(--text-muted); }

.rec-heard-no {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 50%;
  background: var(--bg-hover);
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 候选歌曲 */
.rec-result-head {
  margin: 18px 0 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.rec-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rec-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 12px;
  cursor: pointer;
  transition: background 0.2s;
}

.rec-item:hover { background: var(--bg-hover); }
.rec-item:active { transform: scale(0.985); }

.rec-cover {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 9px;
  background: var(--bg-hover);
}

.rec-info {
  flex: 1;
  min-width: 0;
}

.rec-song-title,
.rec-song-artist {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-song-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.rec-song-artist {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
}

/* 第一条的匹配标签更醒目 */
.rec-match {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--bg-hover);
  color: var(--text-muted);
  font-size: 11px;
}

.rec-match.strong {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 700;
}

.rec-play {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--accent);
  background: var(--accent-softer);
}

.rec-error,
.rec-empty {
  margin-top: 16px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-card);
  font-size: 13px;
  line-height: 1.7;
}

.rec-error {
  color: #ef4444;
  border-left: 3px solid #ef4444;
}

.rec-empty {
  color: var(--text-secondary);
  border-left: 3px solid var(--border-strong);
}

.rec-actions {
  margin-top: 18px;
  display: flex;
  justify-content: center;
}

.rec-btn {
  min-width: 200px;
  padding: 12px 24px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 700;
  transition: opacity 0.2s, background 0.2s, transform 0.2s;
}

.rec-btn:active { transform: scale(0.97); }
.rec-btn:disabled { opacity: 0.6; cursor: default; }

.rec-btn.ghost {
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.rec-btn.ghost:hover:not(:disabled) { background: var(--bg-hover); }

.rec-btn.primary {
  color: #fff;
  background: var(--gradient-accent);
  box-shadow: 0 8px 18px rgba(236, 65, 65, 0.26);
}

.rec-btn.primary:hover { opacity: 0.9; }

.rec-tip {
  margin-top: 14px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-muted);
  text-align: center;
}

.rec-fade-enter-active, .rec-fade-leave-active { transition: opacity 0.2s; }
.rec-fade-enter-from, .rec-fade-leave-to { opacity: 0; }

/* ===== 手机端（≤767px）：改为底部弹出的半屏面板 ===== */
@media (max-width: 767px) {
  .rec-mask {
    align-items: flex-end;
    padding: 0;
  }

  .rec-panel {
    max-width: none;
    max-height: 86vh;
    border-radius: 20px 20px 0 0;
    border-left: none;
    border-right: none;
    border-bottom: none;
  }

  .rec-head { padding: 15px 18px; }

  .rec-body {
    padding: 18px 16px;
    /* 给全面屏手势条留出空间 */
    padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  }

  .rec-orbit { width: 104px; height: 104px; }
  .rec-ring { width: 80px; height: 80px; }
  .rec-mic { width: 30px; height: 30px; }

  .rec-status { margin-top: 14px; font-size: 14px; }

  /* 半屏面板空间有限：候选最多露出三条，其余滚动 */
  .rec-list { max-height: 190px; overflow-y: auto; }

  .rec-cover { width: 40px; height: 40px; }
  .rec-song-title { font-size: 13.5px; }
  .rec-item { padding: 7px 8px; gap: 10px; }

  .rec-btn { width: 100%; min-width: 0; }
}

/* ===== 窄屏手机（≤480px）：进一步收紧，隐藏播放圆钮给歌名和匹配标签让位 ===== */
@media (max-width: 480px) {
  .rec-heard li { font-size: 12.5px; }
  .rec-match { padding: 2px 7px; font-size: 10.5px; }
  .rec-play { display: none; }
}
</style>
