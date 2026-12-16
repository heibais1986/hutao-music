<template>
  <div class="song-card" @click="$emit('play', song)">
    <div class="rank" v-if="rank !== undefined">
      <span class="rank-num" :class="{ 'top-three': rank <= 3 }">{{ rank }}</span>
    </div>
    <img :src="song.cover" :alt="song.title" class="cover" @error="hideImg" />
    <div class="info">
      <div class="title-row">
        <span class="title">{{ song.title }}</span>
        <span v-if="song.vip" class="vip-badge">VIP</span>
        <span class="platform-tag" :style="{ background: platformColor + '20', color: platformColor }">{{ song.platform }}</span>
        <span v-if="audioCached" class="cloud-badge" title="已固化到服务器，源链接失效也能播放和下载">云端</span>
      </div>
      <div class="artist">{{ song.artist }}</div>
      <!-- 可选附加说明行：猜你想听的推荐理由（"因为你听过《xxx》"）等场景使用 -->
      <div v-if="note" class="card-note">{{ note }}</div>
    </div>
    <span class="duration">{{ song.duration }}</span>
    <!-- 仅显示播放按钮（我的喜欢/历史播放列表），与整卡播放互不冲突 -->
    <button v-if="showPlay && !showActions" class="action-btn play-btn" @click.stop="$emit('play', song)" title="播放">&#x25B6;</button>
    <!-- showActions 为 true 时显示播放/添加到播放列表按钮（搜索结果等场景），点击不触发整卡播放 -->
    <template v-if="showActions">
      <button class="action-btn" @click.stop="$emit('play', song)" title="播放">&#x25B6;</button>
      <button class="action-btn" @click.stop="$emit('add', song)" title="添加到播放列表">&#x2795;</button>
    </template>
    <!-- 下载按钮：所有歌曲列表通用，点击保存到「我的-本地音乐」；下载中转圈，完成后绿色对勾 -->
    <button class="action-btn dl-btn" :class="'dl-' + dlState" :disabled="dlState === 'loading'" :title="dlTitle" @click.stop="onDownload">
      <svg v-if="dlState === 'loading'" class="dl-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
        <path d="M21 12a9 9 0 1 1-6.2-8.56" />
      </svg>
      <svg v-else-if="dlState === 'done'" class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      <svg v-else-if="dlState === 'error'" class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
      </svg>
      <svg v-else class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </svg>
    </button>
    <!-- 单曲电台按钮：以这首歌为种子拉相似歌曲，接管播放队列连续播放 -->
    <RadioButton v-if="showRadio" :song="song" />
    <button class="fav-btn" :class="favClass" @click.stop="toggleFav"><span class="fav-heart">&#x2665;</span></button>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { getFavorites, addFavorite, removeFavorite, isDownloaded } from '../utils/storage'
import { downloadSongToLocal } from '../utils/localMusic'
import { ensureAudioCached, cloudAudioFor, audioCacheVersion } from '../services/audioCache'
import { platformColors } from '../data/platforms'
import { usePlayerStore } from '../stores/player'
import RadioButton from './RadioButton.vue'

const store = usePlayerStore()

const props = defineProps({
  song: { type: Object, required: true },
  rank: { type: Number },
  // 是否显示播放/添加到播放列表按钮，默认隐藏（保留原有整卡点击播放）
  showActions: { type: Boolean, default: false },
  // 是否只显示播放按钮（我的喜欢/历史播放等处显式提供播放入口）
  showPlay: { type: Boolean, default: false },
  // 歌名/歌手下方的附加说明（猜你想听的推荐理由等）
  note: { type: String, default: '' },
  // 是否显示「单曲电台」按钮：默认显示，点它会以这首歌为种子生成相似歌曲电台
  showRadio: { type: Boolean, default: true }
})

const emit = defineEmits(['play', 'add', 'fav-changed'])

const isFav = ref(false)
// 云端副本状态：收藏列表里的歌曲带 cloudAudio 时显示「云端」徽标
const audioCached = ref(!!cloudAudioFor(props.song))
// 副本是异步写进 IndexedDB 的，页面里的 song 引用不会自动变；订阅版本号让徽标及时更新
watch([() => props.song?.cloudAudio, audioCacheVersion], () => {
  audioCached.value = !!cloudAudioFor(props.song)
})
const platformColor = platformColors[props.song.platform] || '#ec4141'
const anim = ref('')
let animTimer = null

// 收藏状态存储在 IndexedDB（异步），挂载后异步获取初始收藏状态
getFavorites().then(list => {
  isFav.value = list.some(s => s.id === props.song.id)
}).catch(() => {})

const favClass = computed(() => {
  const c = { favorited: isFav.value }
  if (anim.value) c[anim.value] = true
  return c
})

function hideImg(e) { e.target.style.display = 'none' }

async function toggleFav() {
  // IndexedDB 写入为异步，先翻转 UI 再落盘，避免等待造成卡顿
  isFav.value = !isFav.value
  anim.value = isFav.value ? 'fav-anim-love' : 'fav-anim-break'
  clearTimeout(animTimer)
  animTimer = setTimeout(() => { anim.value = '' }, 800)
  try {
    if (isFav.value) {
      await addFavorite(props.song)
      // 收藏即刻把音频固化到服务器（趁源链接还有效），完成后显示「云端」徽标。
      // 后台扫描也会兜底补传，队列按 歌曲id+音质 去重，不会重复下载。
      ensureAudioCached(props.song).then(m => { if (m) audioCached.value = true }).catch(() => {})
    } else {
      await removeFavorite(props.song.id)
      audioCached.value = false
    }
    // 通知父组件（如"我的喜欢"列表）刷新收藏数据
    emit('fav-changed')
    // 通知全局收藏版本号，其他页面（首页）同步刷新
    store.touchFavVersion()
  } catch { /* 忽略落盘失败，UI 已即时反馈 */ }
}

// ---------- 下载到本地 ----------
// idle=可下载 loading=下载中 done=已在本地 error=失败（短暂显示后复位可重试）
const dlState = ref('idle')
let dlResetTimer = null
const dlTitle = computed(() => ({
  idle: '下载到本地',
  loading: '正在下载…',
  done: '已保存到本地音乐',
  error: '下载失败，点击重试'
}[dlState.value]))

// 挂载时查询是否已下载；其他入口下载/删除后随 dlVersion 同步刷新
async function refreshDlState() {
  if (dlState.value === 'loading') return
  try {
    dlState.value = (await isDownloaded(props.song.id)) ? 'done' : 'idle'
  } catch { /* IndexedDB 不可用时保持可下载态 */ }
}
refreshDlState()
watch(() => store.dlVersion, refreshDlState)

async function onDownload() {
  if (dlState.value === 'loading' || dlState.value === 'done') return
  dlState.value = 'loading'
  try {
    // 音质跟随播放条的全局偏好，下载到的就是用户常听的档位
    await downloadSongToLocal(props.song, localStorage.getItem('playQuality') || 'standard')
    dlState.value = 'done'
    store.touchDlVersion()
  } catch {
    dlState.value = 'error'
    clearTimeout(dlResetTimer)
    dlResetTimer = setTimeout(() => { if (dlState.value === 'error') dlState.value = 'idle' }, 2500)
  }
}

// ---------- 单曲电台 ----------
// 电台按钮抽到 RadioButton 组件里（歌曲卡/排行榜行/首页榜单行共用同一套逻辑）
</script>

<style scoped>
/* 云端副本徽标：极简版由亮蓝实心改为中性灰细线描边，避免列表里出现第三种强调色 */
.cloud-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  font-size: 10px;
  line-height: 1.5;
  color: var(--text-muted);
  border: 1px solid var(--border-color);
}

/* 歌曲行：左侧排名/封面 + 中部信息 + 右侧时长/操作，hover 时整行浅色底。
   圆角统一到 --radius-sm，与全站 4 级圆角体系保持一致 */
.song-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.15s;
}

.song-card:hover { background: var(--bg-hover); }

.rank {
  width: 26px;
  text-align: center;
  flex-shrink: 0;
}

/* 排名数字：字重降到 600，前三名用红色点缀即可，无需粗体叠加 */
.rank-num {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.rank-num.top-three { color: var(--accent); }

/* 封面：去掉投影，小圆角 + 中性占位底色，让列表更干净 */
.cover {
  width: 46px;
  height: 46px;
  border-radius: var(--radius-sm);
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-hover);
}

.info {
  flex: 1;
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

/* 歌名：字重 500，与 12px 歌手行靠字号/颜色区分，不靠加粗堆叠 */
.title {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 6px;
  flex-shrink: 0;
  font-weight: 600;
}

/* VIP 标：极简版去掉金色渐变实心块，改为低饱和细线描边 */
.vip-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--gold);
  border: 1px solid var(--border-strong);
  font-weight: 600;
  flex-shrink: 0;
}

.artist {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 推荐理由等附加说明行：比歌手行更小更淡，单行截断 */
.card-note {
  font-size: 10.5px;
  color: var(--text-muted);
  opacity: 0.85;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.duration {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

/* 播放 / 添加到播放列表按钮 */
.action-btn {
  font-size: 12px;
  color: var(--text-muted);
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: all 0.2s;
  flex-shrink: 0;
}

.action-btn:hover { color: var(--text-primary); background: var(--bg-hover); }

/* 播放按钮：hover 变红，方便我的喜欢/历史播放列表快速播放 */
.play-btn:hover { color: #fff; background: var(--accent); }

/* 下载按钮：默认灰、hover 提亮；完成态绿色对勾，失败态红色叉 */
.dl-btn .dl-icon {
  width: 15px;
  height: 15px;
}

.dl-btn:hover:not(:disabled) { color: var(--accent); background: var(--accent-softer); }
.dl-btn.dl-loading { color: var(--accent); cursor: default; }
.dl-btn.dl-done { color: #22c55e; }
.dl-btn.dl-done:hover { color: #22c55e; background: rgba(34, 197, 94, 0.1); }
.dl-btn.dl-error { color: #ef4444; }

/* 下载中的转圈动画 */
.dl-icon.spin { animation: dl-spin 0.9s linear infinite; }

@keyframes dl-spin {
  to { transform: rotate(360deg); }
}

.fav-btn {
  font-size: 15px;
  color: var(--text-muted);
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: all 0.2s;
  flex-shrink: 0;
}

.fav-btn:hover { color: var(--text-secondary); background: var(--bg-hover); }
.fav-btn.favorited { color: #ef4444; }

/* 手机端：收紧间距，隐藏时长，让标题与歌手有更多空间 */
@media (max-width: 767px) {
  .song-card {
    gap: 10px;
    padding: 7px 6px;
  }

  .cover {
    width: 42px;
    height: 42px;
    border-radius: 9px;
  }

  .duration {
    display: none;
  }
}

@media (max-width: 480px) {
  .rank {
    width: 20px;
  }

  .platform-tag {
    display: none;
  }

  .action-btn,
  .fav-btn {
    width: 28px;
    height: 28px;
  }
}
</style>
