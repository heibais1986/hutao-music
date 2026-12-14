<template>
  <!-- 停靠式桌面歌词：固定在播放栏正上方（原频谱横条的位置）。
       桌面/平板为宽幅歌词带（当前行卡拉OK式扫色 + 下一行预告），手机/App 为紧凑歌词条。
       整体 pointer-events:none 不挡页面操作，仅右上角工具簇可点。 -->
  <transition name="dl-fade">
    <div v-if="visible" class="dl-dock" :class="{ compact: isCompact }" :style="{ '--dl-color': lyricColor }">
      <div class="dl-scrim"></div>
      <div class="dl-lines">
        <!-- :key 含歌曲 id，换行或切歌时都重建节点，触发入场动画，歌词切换有可感知的反馈 -->
        <div class="dl-current" :class="{ 'no-lyrics': !hasLyrics }" :key="(store.currentSong?.id || '') + '-' + store.currentLyricIndex">
          <span class="dl-base">{{ currentLine }}</span>
          <span class="dl-fill" aria-hidden="true"
            :style="{ clipPath: `inset(-30% ${100 - lineProgress}% -30% 0)` }">{{ currentLine }}</span>
        </div>
        <div v-if="nextLine" class="dl-next">{{ nextLine }}</div>
      </div>
      <div class="dl-tools">
        <button v-if="!isCompact" class="dl-btn" @click.stop="showColorPicker = !showColorPicker" title="歌词颜色">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-1 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>
        </button>
        <button class="dl-btn" @click.stop="store.desktopLyrics = false" title="关闭桌面歌词">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
        <div v-if="showColorPicker && !isCompact" class="dl-color-picker" @click.stop>
          <div v-for="c in colors" :key="c" class="dl-swatch" :style="{ background: c }"
            :class="{ active: lyricColor === c }" @click.stop="selectColor(c)"></div>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { getDesktopLyricsColor, setDesktopLyricsColor } from '../utils/storage'
// 用 Capacitor 原生平台判定（而非音乐控制插件是否存在）识别 App，插件未注册时也能命中
import { isNativeApp } from '../utils/localMusic'

const store = usePlayerStore()
const route = useRoute()
const showColorPicker = ref(false)
const lyricColor = ref(getDesktopLyricsColor())

// 手机宽度（含 App 迷你播放条）用紧凑歌词条，桌面/平板用宽幅歌词带；
// App 直接按原生平台判定，避免某些 WebView 的媒体查询宽度不稳定导致歌词带过宽
const mq = window.matchMedia('(max-width: 767px)')
const isCompact = ref(mq.matches || isNativeApp())
function onMqChange(e) { isCompact.value = e.matches || isNativeApp() }
onMounted(() => mq.addEventListener('change', onMqChange))
onUnmounted(() => mq.removeEventListener('change', onMqChange))

const colors = ['#818cf8', '#f472b6', '#34d399', '#fbbf24', '#f87171', '#60a5fa', '#a78bfa', '#ffffff']

const parsedLyrics = computed(() => {
  const lines = store.rawLyrics.split('\n')
  const result = []
  for (const line of lines) {
    const match = line.match(/\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/)
    if (match) {
      const m = parseInt(match[1])
      const s = parseInt(match[2])
      const ms = parseInt(match[3].padEnd(3, '0'))
      result.push({ time: m * 60 + s + ms / 1000, text: match[4].trim() })
    }
  }
  return result.sort((a, b) => a.time - b.time)
})

// 歌词页（手机全屏播放器）本身已有完整歌词，避免再叠一条歌词带
const isFullPlayer = computed(() => route.path === '/lyrics')
const hasLyrics = computed(() => parsedLyrics.value.length > 0)

// 每次播放都显示：去掉"必须有歌词"的限制，歌词加载中/纯音乐/接口失败时用歌名占位。
// 播放列表/歌词面板展开时它们也占据播放栏上方空间，歌词条让位避免叠在一起。
const visible = computed(() =>
  store.desktopLyrics && !!store.currentSong &&
  !store.showPlaylist && !store.showLyricsPanel && !isFullPlayer.value)

const currentLine = computed(() => {
  const idx = store.currentLyricIndex
  if (idx >= 0 && idx < parsedLyrics.value.length) return parsedLyrics.value[idx].text
  if (parsedLyrics.value.length > 0) return parsedLyrics.value[0].text
  // 无歌词时用「歌名 - 歌手」占位，保证每次播放歌词条都有内容；
  // 同时由 .no-lyrics 关闭卡拉OK扫色，避免占位文字被当成正在唱的歌词
  const song = store.currentSong
  return song ? (song.artist ? `${song.title} - ${song.artist}` : song.title) : '...'
})

const nextLine = computed(() => {
  const idx = store.currentLyricIndex
  if (idx >= 0 && idx + 1 < parsedLyrics.value.length) return parsedLyrics.value[idx + 1].text
  return ''
})

// 当前行已唱进度（0~100）：驱动卡拉OK式扫色；行尾到下一行间隔未知时按 5 秒估算
const lineProgress = computed(() => {
  const idx = store.currentLyricIndex
  const lines = parsedLyrics.value
  if (idx < 0 || idx >= lines.length) return 0
  const start = lines[idx].time
  const end = idx + 1 < lines.length ? lines[idx + 1].time : start + 5
  const span = Math.max(end - start, 0.8)
  return Math.min(Math.max((store.currentTime - start) / span, 0), 1) * 100
})

function selectColor(c) {
  lyricColor.value = c
  setDesktopLyricsColor(c)
  showColorPicker.value = false
}
</script>

<style scoped>
/* 停靠在播放栏正上方：与原频谱覆盖层同一槽位（bottom:100%），随播放条高度自动跟随 */
.dl-dock {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  height: 118px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 3;
  user-select: none;
}

/* 底部渐深的 scrim + 轻模糊：歌词浮在任意页面内容上都保持可读 */
.dl-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, transparent 0%, color-mix(in srgb, var(--bg-primary) 46%, transparent) 58%, color-mix(in srgb, var(--bg-primary) 82%, transparent) 100%);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.dl-lines {
  position: relative;
  width: 100%;
  padding: 0 72px;
  text-align: center;
}

.dl-current {
  position: relative;
  font-size: clamp(22px, 2.6vw, 32px);
  font-weight: 800;
  line-height: 1.35;
  letter-spacing: 0.02em;
  animation: dl-line-in 0.4s ease;
}

/* 双层同文：底层暗色、上层亮色按演唱进度 clip 扫过，形成卡拉OK填充 */
.dl-base,
.dl-fill {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dl-base { color: color-mix(in srgb, var(--text-primary) 32%, transparent); }
.dl-fill {
  position: absolute;
  inset: 0;
  color: var(--dl-color, #818cf8);
  filter: drop-shadow(0 0 16px color-mix(in srgb, var(--dl-color, #818cf8) 45%, transparent));
  transition: clip-path 0.3s linear;
}

.dl-next {
  margin-top: 6px;
  font-size: 14px;
  color: var(--text-muted);
  opacity: 0.8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 无歌词占位（歌词加载中/纯音乐）：次级文字色 + 常规字重，且不做卡拉OK扫色 */
.no-lyrics { font-size: clamp(16px, 1.8vw, 22px); font-weight: 600; }
.no-lyrics .dl-base { color: var(--text-secondary); }
.no-lyrics .dl-fill { display: none; }

@keyframes dl-line-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}

/* 工具簇：桌面悬停歌词带才浮现，保持平时画面干净 */
.dl-tools {
  position: absolute;
  top: 8px;
  right: 12px;
  display: flex;
  gap: 6px;
  align-items: center;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: auto;
}
.dl-dock:hover .dl-tools { opacity: 1; }

.dl-btn {
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--bg-secondary) 72%, transparent);
  border: 1px solid var(--border-color);
  transition: all 0.2s;
  cursor: pointer;
}
.dl-btn:hover { color: var(--text-primary); background: var(--bg-hover); }

.dl-color-picker {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 6px;
  display: flex;
  gap: 5px;
  padding: 7px 9px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
}
.dl-swatch {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  cursor: pointer;
  border: 2px solid transparent;
  transition: border-color 0.2s, transform 0.2s;
}
.dl-swatch:hover { transform: scale(1.15); }
.dl-swatch.active { border-color: var(--text-primary); }

/* ===== 手机 / App：紧凑歌词条，直接贴在播放栏上沿 ===== */
.dl-dock.compact { height: 46px; }
.compact .dl-scrim {
  background: color-mix(in srgb, var(--bg-primary) 78%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border-top: 1px solid color-mix(in srgb, var(--border-color) 60%, transparent);
}
.compact .dl-lines { padding: 0 42px 0 16px; }
.compact .dl-current { font-size: 15px; font-weight: 700; line-height: 1.3; }
/* 手机/App 无歌词占位同样降字重，避免与真正歌词行混淆 */
.compact .dl-current.no-lyrics { font-weight: 500; }
.compact .dl-fill { filter: none; }
.compact .dl-next { margin-top: 1px; font-size: 11px; opacity: 0.65; }
/* 触屏没有 hover：关闭键常显，颜色选择收起 */
.compact .dl-tools { opacity: 1; top: 50%; right: 8px; transform: translateY(-50%); }
.compact .dl-btn { width: 24px; height: 24px; }

/* 进出场：自播放栏上沿滑入滑出 */
.dl-fade-enter-active,
.dl-fade-leave-active { transition: opacity 0.25s ease, transform 0.25s ease; }
.dl-fade-enter-from,
.dl-fade-leave-to { opacity: 0; transform: translateY(10px); }
</style>