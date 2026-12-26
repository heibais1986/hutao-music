<template>
  <!-- full-mode：手机端进入歌词页（全屏播放器）时播放条展开为网易云式控制面板 -->
  <div v-show="store.currentSong" class="player-bar" :class="{ 'full-mode': isFullPlayer }" @click="onPlayerBarClick">
    <div class="progress-area" ref="progressRef" :class="{ dragging: isDragging }" @click="seekProgress" @mousedown.prevent="startDrag" @touchstart.prevent="startDragTouch">
      <span class="time">{{ formatTime(store.currentTime) }}</span>
      <div class="progress-bar">
        <div class="progress-track">
          <div class="progress-fill" :style="{ width: displayPercent + '%' }"></div>
          <div class="progress-thumb" :style="{ left: displayPercent + '%' }"></div>
        </div>
      </div>
      <span class="time">{{ formatTime(durationSec) }}</span>
    </div>
    <div class="player-inner">
      <div class="player-left">
        <div v-if="store.currentSong" class="song-info">
          <!-- 网易云标志性旋转唱片：圆形封面 + 纹槽 + 中心轴点，播放时匀速转动 -->
          <div class="cover-wrap" @click="onCoverClick">
            <div class="vinyl" :class="{ spinning: store.isPlaying }">
              <img :src="store.currentSong.cover" :alt="store.currentSong.title" class="cover" @error="onImgError" />
              <div class="vinyl-grooves"></div>
              <div class="vinyl-label"></div>
            </div>
            <div class="cover-expand">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
            </div>
          </div>
          <div class="text">
            <div class="title">{{ store.currentSong.title }}</div>
            <div class="artist" :title="store.currentSong.artist">{{ store.currentSong.artist }}</div>
            <!-- 手机端副行显示当前歌词（网易云迷你播放条惯例），无歌词时回退歌手名 -->
            <div class="mini-lyric" :title="lyricLine">{{ lyricLine }}</div>
          </div>
          <button class="fav-btn" :class="favClass" @click="toggleFav" title="收藏">
            <span class="fav-heart">
              <svg viewBox="0 0 24 24" width="17" height="17" :fill="isFav ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.5s-7.5-4.7-9.3-9.2C1.4 8 3.2 4.9 6.4 4.9c2 0 3.6 1.1 4.6 2.7 1-1.6 2.6-2.7 4.6-2.7 3.2 0 5 3.1 3.7 6.4-1.8 4.5-9.3 9.2-9.3 9.2z"/></svg>
            </span>
          </button>
        </div>
        <div v-else class="song-info empty">
          <div class="text">
            <div class="title">未播放</div>
            <div class="artist">选择一首歌曲开始播放</div>
          </div>
        </div>
      </div>

      <!-- 全屏播放器动作行（仅手机歌词页显示）：收藏 / 下载 / 睡眠 / 设置，对应网易云唱盘页下方一排 -->
      <div class="action-row">
        <button class="ctrl-btn fav-btn" :class="favClass" @click="toggleFav" title="收藏">
          <span class="fav-heart">
            <svg viewBox="0 0 24 24" width="19" height="19" :fill="isFav ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.5s-7.5-4.7-9.3-9.2C1.4 8 3.2 4.9 6.4 4.9c2 0 3.6 1.1 4.6 2.7 1-1.6 2.6-2.7 4.6-2.7 3.2 0 5 3.1 3.7 6.4-1.8 4.5-9.3 9.2-9.3 9.2z"/></svg>
          </span>
        </button>
        <button v-if="downloadUrl" class="ctrl-btn" :disabled="dlBusy" :title="dlBusy ? '正在下载…' : '下载到本地'" @click="downloadSong">
          <svg v-if="dlBusy" class="dl-spin" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="3" x2="12" y2="15" /></svg>
        </button>
        <div class="sleep-wrap" ref="sleepWrapFull">
          <button class="ctrl-btn sleep-btn" :class="{ active: sleepActive }" @click.stop="toggleSleepMenu" title="睡眠定时">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.39 5.39 0 0 1-4.4 2.26 5.4 5.4 0 0 1-5.4-5.4c0-1.77.86-3.34 2.18-4.32C12.86 3.08 12.44 3 12 3z"/></svg>
            <span v-if="sleepActive" class="sleep-countdown">{{ sleepRemainingLabel }}</span>
          </button>
          <transition name="fade">
            <div v-if="showSleepMenu" class="sleep-menu">
              <div class="quality-menu-title">睡眠定时</div>
              <div class="sleep-option" :class="{ active: !sleepActive }" @click="selectSleepMinutes(0)">关闭</div>
              <div v-for="m in sleepPresets" :key="m" class="sleep-option" :class="{ active: sleepActive && sleepMinutes === m }" @click="selectSleepMinutes(m)">{{ m }} 分钟后</div>
              <div v-if="sleepActive" class="sleep-hint">剩余 {{ sleepRemainingLabel }}</div>
            </div>
          </transition>
        </div>
        <button class="ctrl-btn" @click="openPlayerSettings" title="播放器设置">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
        <!-- 桌面歌词开关：手机迷你条隐藏了右侧整组控件，全屏动作行是 App 端主要入口 -->
        <button class="ctrl-btn" :class="{ active: store.desktopLyrics }" @click="store.desktopLyrics = !store.desktopLyrics" title="桌面歌词">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M21 2H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H3V4h18v12z"/></svg>
        </button>
      </div>

      <div class="player-center">
        <div class="controls">
          <!-- mode-on：手机端无 title 悬浮提示，靠高亮表明当前已不是默认的顺序播放 -->
          <button class="ctrl-btn mode-btn" :class="{ 'mode-on': store.playMode !== 'sequence' }" @click="store.togglePlayMode" :title="playModeText">
            <!-- 顺序播放：循环箭头 -->
            <svg v-if="store.playMode === 'sequence'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
              <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
            </svg>
            <!-- 单曲循环：循环箭头+1 -->
            <svg v-else-if="store.playMode === 'loop'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
              <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
              <text x="12" y="15" font-size="8" text-anchor="middle" fill="currentColor" stroke="none" font-weight="bold">1</text>
            </svg>
            <!-- 随机播放：交叉箭头 -->
            <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/>
              <polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/>
              <line x1="4" y1="4" x2="9" y2="9"/>
            </svg>
          </button>
          <!-- 上一首/下一首：网易云式实心跳过图标（竖条+三角） -->
          <button class="ctrl-btn prev-btn" @click="store.playPrev" title="上一首">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="5" y="5" width="2.4" height="14" rx="1.2"/><path d="M20 6.4v11.2a1 1 0 0 1-1.56.83L9.6 12.83a1 1 0 0 1 0-1.66l8.84-5.6A1 1 0 0 1 20 6.4z"/></svg>
          </button>
          <!-- 播放/暂停：桌面与全屏为圆环描边键（网易云唱盘页标志），手机迷你条为纯图标 -->
          <button class="ctrl-btn play-btn" @click="store.togglePlay" :title="store.isPlaying ? '暂停' : '播放'">
            <svg v-if="store.isPlaying" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="6.5" y="5" width="3.6" height="14" rx="1.6"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.6"/></svg>
            <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8.5 5.9v12.2a1 1 0 0 0 1.53.85l9.6-6.1a1 1 0 0 0 0-1.7l-9.6-6.1A1 1 0 0 0 8.5 5.9z"/></svg>
          </button>
          <button class="ctrl-btn next-btn" @click="store.playNext" title="下一首">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="16.6" y="5" width="2.4" height="14" rx="1.2"/><path d="M4 6.4v11.2a1 1 0 0 0 1.56.83l8.84-5.6a1 1 0 0 0 0-1.66L5.56 5.57A1 1 0 0 0 4 6.4z"/></svg>
          </button>
          <button class="ctrl-btn spectrum-btn" :class="{ active: showSpectrum }" @click="toggleSpectrum" title="频谱开关">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <rect x="4" y="14" width="3" height="6" rx="1"/>
              <rect x="9" y="10" width="3" height="10" rx="1"/>
              <rect x="14" y="6" width="3" height="14" rx="1"/>
              <rect x="19" y="2" width="3" height="18" rx="1"/>
            </svg>
          </button>
          <template v-if="showSpectrum">
            <button class="ctrl-btn style-btn" :class="{ active: spectrumStyle === 'waveform' }" @click="setSpectrumStyle('waveform')" title="波形频谱">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M2 12h2l2-6 3 12 3-8 2 4h2l2-2 2 4h2"/>
              </svg>
            </button>
            <button class="ctrl-btn style-btn" :class="{ active: spectrumStyle === 'circle' }" @click="setSpectrumStyle('circle')" title="环形频谱">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="8"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
            <button class="ctrl-btn color-btn" :class="{ active: spectrumColor === 'rainbow' }" @click="setSpectrumColor('rainbow')" title="彩虹色">
              <span class="color-dot rainbow"></span>
            </button>
            <button class="ctrl-btn color-btn" :class="{ active: spectrumColor === 'amber' }" @click="setSpectrumColor('amber')" title="琥珀色">
              <span class="color-dot amber"></span>
            </button>
          </template>
          <!-- 单曲电台：以当前播放的歌为种子，拉相似歌曲接管播放队列连续播放 -->
          <button class="ctrl-btn radio-toggle-btn" :class="{ active: store.radio.active }" @click="onRadio" :disabled="!store.currentSong" title="单曲电台（基于当前歌曲）">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <circle cx="12" cy="12" r="2.4" />
              <path d="M8.3 15.7a5.2 5.2 0 0 1 0-7.4" />
              <path d="M15.7 8.3a5.2 5.2 0 0 1 0 7.4" />
            </svg>
          </button>
          <!-- 播放列表：网易云式队列图标（两横+播放三角+短横） -->
          <button class="ctrl-btn playlist-toggle-btn" @click="store.togglePlaylist" :class="{ active: store.showPlaylist }" title="播放列表">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="11.5" x2="20" y2="11.5"/><path d="M4 16.5v5l4.2-2.5z" fill="currentColor" stroke="none"/><line x1="11.5" y1="19" x2="20" y2="19"/></svg>
          </button>
        </div>
      </div>

      <div class="player-right">
        <!-- 睡眠定时：启用后显示剩余时间，点击可重新选择或关闭；
             全端共用一个按钮，手机端通过媒体查询隐藏其它次要控件 -->
        <div class="sleep-wrap" ref="sleepWrap">
          <button class="ctrl-btn sleep-btn" :class="{ active: sleepActive }" @click.stop="toggleSleepMenu" title="睡眠定时">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.39 5.39 0 0 1-4.4 2.26 5.4 5.4 0 0 1-5.4-5.4c0-1.77.86-3.34 2.18-4.32C12.86 3.08 12.44 3 12 3z"/></svg>
            <span v-if="sleepActive" class="sleep-countdown">{{ sleepRemainingLabel }}</span>
          </button>
          <transition name="fade">
            <div v-if="showSleepMenu" class="sleep-menu">
              <div class="quality-menu-title">睡眠定时</div>
              <div class="sleep-option" :class="{ active: !sleepActive }" @click="selectSleepMinutes(0)">关闭</div>
              <div v-for="m in sleepPresets" :key="m" class="sleep-option" :class="{ active: sleepActive && sleepMinutes === m }" @click="selectSleepMinutes(m)">{{ m }} 分钟后</div>
              <div v-if="sleepActive" class="sleep-hint">剩余 {{ sleepRemainingLabel }}</div>
            </div>
          </transition>
        </div>
        <div class="quality-wrap" ref="qualityWrap">
          <button class="ctrl-btn quality-btn" :class="{ boosted: quality !== 'standard' }" @click.stop="toggleQualityMenu" title="音质">{{ qualityLabel }} <span class="quality-caret">&#x25BE;</span></button>
          <transition name="fade">
            <div v-if="showQualityMenu" class="quality-menu">
              <div class="quality-menu-title">音质选择</div>
              <div v-for="o in menuOptions" :key="o.value" class="quality-option" :class="{ active: o.value === quality }" @click="setQuality(o.value)">
                <span class="quality-check">{{ o.value === quality ? '&#x2713;' : '' }}</span>
                {{ o.label }}
              </div>
            </div>
          </transition>
        </div>
        <button class="ctrl-btn" :class="{ active: store.showLyricsPanel }" @click="store.showLyricsPanel = !store.showLyricsPanel" title="歌词面板">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
        </button>
        <button class="ctrl-btn" :class="{ active: store.desktopLyrics }" @click="store.desktopLyrics = !store.desktopLyrics" title="桌面歌词">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M21 2H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H3V4h18v12z"/></svg>
        </button>
        <button v-if="downloadUrl" class="ctrl-btn" :disabled="dlBusy" :title="dlBusy ? '正在下载…' : '下载到本地'" @click="downloadSong">
          <svg v-if="dlBusy" class="dl-spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <path d="M21 12a9 9 0 1 1-6.2-8.56" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </button>
        <div class="volume-wrap" ref="volumeWrapRef">
          <button class="ctrl-btn" @click.stop="toggleVolumePopup" @mouseenter="showVolumePopup = true" title="音量">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor" stroke="none"/><path v-if="store.volume > 0" d="M15.5 8.5a5 5 0 0 1 0 7"/><path v-if="store.volume > 0.5" d="M18.5 5.5a9 9 0 0 1 0 13"/><line v-if="store.volume === 0" x1="16" y1="9" x2="22" y2="15"/><line v-if="store.volume === 0" x1="22" y1="9" x2="16" y2="15"/></svg>
          </button>
          <transition name="fade">
            <div v-if="showVolumePopup" class="volume-popup" @mouseenter="showVolumePopup = true" @mouseleave="showVolumePopup = false" @click.stop>
              <div class="volume-popup-track" ref="volumeRef" @mousedown.prevent="startVolumeDrag" @touchstart.prevent="startVolumeDragTouch">
                <div class="volume-popup-fill" :style="{ height: store.volume * 100 + '%' }"></div>
                <div class="volume-popup-thumb" :style="{ bottom: store.volume * 100 + '%' }"></div>
              </div>
            </div>
          </transition>
        </div>
      </div>
    </div>

    <transition name="slide-up">
      <div v-if="store.showLyricsPanel && parsedLyrics.length" class="lyrics-panel" ref="lyricsRef">
        <div class="lyrics-content">
          <div v-for="(line, i) in parsedLyrics" :key="i"
            class="lyric-line"
            :class="{ active: store.currentLyricIndex === i }"
            :ref="el => { if (i === store.currentLyricIndex) lyricActiveEl = el }"
            @click="seekTo(line.time)">
            {{ line.text }}
          </div>
        </div>
      </div>
    </transition>

    <transition name="slide-up">
      <Playlist v-if="store.showPlaylist" />
    </transition>

    <!-- 停靠式桌面歌词：占据播放栏上方原频谱槽位，开启时频谱让位 -->
    <DesktopLyrics />

    <!-- 频谱可视化：根据样式切换波形或环形；歌词条实际显示时让出播放栏上方槽位 -->
    <transition name="fade">
      <div v-if="store.currentSong && showSpectrum && !lyricsDockVisible" class="spectrum-overlay" :class="'style-' + spectrumStyle">
        <!-- 波形线条频谱 -->
        <AudioVisualizer
          v-if="spectrumStyle === 'waveform'"
          :is-playing="store.isPlaying"
          spectrum-style="waveform"
          :bar-count="120"
          :colors="COLOR_PRESETS[spectrumColor]"
          :glow="true"
          :line-width="2"
          :taper="0.85"
        />
        <!-- 环形LED频谱 -->
        <AudioVisualizer
          v-else
          :is-playing="store.isPlaying"
          spectrum-style="circle"
          :bar-count="72"
          :colors="COLOR_PRESETS[spectrumColor]"
          :glow="true"
          :mirror="true"
          :segments="10"
          :gap-ratio="0.35"
        />
      </div>
    </transition>

    <transition name="fade">
      <div v-if="playFailedToast" class="vip-toast failed-toast">胡桃暂时无法获取该歌曲，2秒后自动跳过</div>
    </transition>

    <!-- 下载结果提示：成功/失败都用同一条轻提示，2 秒自动消失 -->
    <transition name="fade">
      <div v-if="dlToast" class="vip-toast dl-toast">{{ dlToast }}</div>
    </transition>

    <!-- 单曲电台提示：电台开启/失败都提示一次，2 秒自动消失 -->
    <transition name="fade">
      <div v-if="radioToast" class="vip-toast radio-toast">{{ radioToast }}</div>
    </transition>
  </div>
</template>

<script setup>
import Playlist from './Playlist.vue'
import AudioVisualizer from './AudioVisualizer.vue'
import DesktopLyrics from './DesktopLyrics.vue'
import { usePlayerController } from '../composables/player'

// 播放条逻辑已按职责拆到 composables/player/ 下的组合式函数（音频引擎、续播、原生桥、歌词、设置、手势、动作）。
// 这里只做组装与模板绑定解构，<template> 与 <style> 保持原样，降低重构回归面。
const {
  store,
  isFullPlayer,
  lyricsDockVisible,
  sleepActive,
  sleepMinutes,
  sleepRemainingLabel,
  sleepPresets,
  downloadUrl,
  showSpectrum,
  quality,
  availableQualities,
  playFailedToast,
  parsedLyrics,
  lyricLine,
  lyricsRef,
  lyricActiveEl,
  spectrumColor,
  spectrumStyle,
  COLOR_PRESETS,
  toggleSpectrum,
  setSpectrumColor,
  setSpectrumStyle,
  qualityOptions,
  showQualityMenu,
  qualityWrap,
  showVolumePopup,
  volumeWrapRef,
  showSleepMenu,
  sleepWrap,
  sleepWrapFull,
  openPlayerSettings,
  toggleVolumePopup,
  qualityLabel,
  menuOptions,
  toggleQualityMenu,
  toggleSleepMenu,
  selectSleepMinutes,
  onDocClick,
  setQuality,
  progressRef,
  volumeRef,
  isDragging,
  seekProgress,
  startDrag,
  startDragTouch,
  onDragMove,
  onDragMoveTouch,
  updateDrag,
  stopDrag,
  stopDragTouch,
  seekVolume,
  onVolumeDrag,
  onVolumeDragEnd,
  startVolumeDrag,
  onVolumeDragTouch,
  onVolumeDragTouchEnd,
  startVolumeDragTouch,
  toggleMute,
  durationSec,
  progressPercent,
  displayPercent,
  playModeText,
  isFav,
  anim,
  favClass,
  toggleFav,
  onCoverClick,
  onPlayerBarClick,
  goLyrics,
  seekTo,
  formatTime,
  onImgError,
  dlBusy,
  dlToast,
  downloadSong,
  radioToast,
  onRadio
} = usePlayerController()
</script>


<style scoped>
/* ===== 桌面播放条：半透明毛玻璃 + 顶部细进度线 ===== */
.player-bar {
  position: fixed;
  /* bottom 跟随 --tabbar-height：桌面为 0 贴底；手机端抬升到 TabBar 之上（变量在 global.css 定义） */
  bottom: var(--tabbar-height);
  left: 0;
  right: 0;
  height: var(--player-height);
  background: color-mix(in srgb, var(--bg-secondary) 92%, transparent);
  backdrop-filter: blur(28px) saturate(150%);
  border-top: 1px solid var(--border-color);
  box-shadow: 0 -10px 36px rgba(20, 20, 35, 0.06);
  z-index: 200;
}

/* 播放进度条置于播放条顶部，全宽横条 */
.progress-area {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 36px;
  cursor: pointer;
}

.progress-bar {
  flex: 1;
  height: 20px;
  display: flex;
  align-items: center;
  cursor: pointer;
}

.progress-track {
  width: 100%;
  height: 3px;
  background: var(--border-color);
  border-radius: 3px;
  position: relative;
}

.progress-fill {
  height: 100%;
  background: var(--gradient-accent);
  border-radius: 3px;
  transition: width 0.1s linear;
}

.progress-thumb {
  position: absolute;
  top: 50%;
  width: 11px;
  height: 11px;
  background: #fff;
  border: 2px solid var(--accent);
  border-radius: 50%;
  transform: translate(-50%, -50%);
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
  cursor: grab;
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.25);
}

.progress-bar:hover .progress-thumb { opacity: 1; }
.progress-bar:active .progress-thumb { cursor: grabbing; }
.progress-bar:hover .progress-track { height: 5px; }
.progress-bar:hover .progress-fill { height: 5px; }
.progress-area:hover .progress-thumb { opacity: 1; }
/* 手机端拖动时显示进度条圆点和加粗轨道 */
.progress-area.dragging .progress-thumb { opacity: 1; }
.progress-area.dragging .progress-track { height: 5px; }
.progress-area.dragging .progress-fill { height: 5px; }

.time {
  font-size: 10.5px;
  color: var(--text-muted);
  min-width: 35px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.player-inner {
  max-width: 1440px;
  margin: 0 auto;
  padding: 0 36px;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 24px;
}

/* ===== 左：歌曲信息 ===== */
.player-left {
  width: 300px;
  flex-shrink: 0;
}

.song-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cover-wrap {
  position: relative;
  width: 52px;
  height: 52px;
  flex-shrink: 0;
  cursor: pointer;
  border-radius: 50%;
  overflow: hidden;
  box-shadow: 0 4px 14px rgba(20, 20, 35, 0.18);
}

.cover-wrap:hover .cover-expand { opacity: 1; }

/* 旋转唱片：封面裁成圆形，播放时整盘匀速转动，暂停时停在当前角度 */
.vinyl {
  position: absolute;
  inset: 0;
  animation: vinyl-spin 16s linear infinite;
  animation-play-state: paused;
}

.vinyl.spinning { animation-play-state: running; }

@keyframes vinyl-spin {
  to { transform: rotate(360deg); }
}

.song-info .cover {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  object-fit: cover;
  display: block;
}

/* 唱片纹槽：细密同心圆压纹，叠在封面上营造黑胶质感 */
.vinyl-grooves {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: repeating-radial-gradient(circle at 50% 50%, rgba(0, 0, 0, 0) 0 2px, rgba(0, 0, 0, 0.16) 2px 3px);
  box-shadow: inset 0 0 0 2px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}

/* 中心轴点：浅色小圆+深色轴孔 */
.vinyl-label {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 13px;
  height: 13px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: radial-gradient(circle, rgba(0, 0, 0, 0.55) 0 2.5px, var(--bg-secondary) 2.5px 100%);
  pointer-events: none;
}

.cover-expand {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
  opacity: 0;
  transition: opacity 0.2s;
  border-radius: 50%;
  color: white;
}

.song-info .text {
  min-width: 0;
}

.song-info .text .title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-info .text .artist {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 歌词副行与全屏动作行：桌面不显示，仅在手机端对应形态启用 */
.mini-lyric { display: none; }
.action-row { display: none; }

.song-info.empty .text .title { color: var(--text-muted); }

.fav-btn {
  font-size: 17px;
  color: var(--text-muted);
  transition: color 0.2s, transform 0.2s;
  margin-left: auto;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  flex-shrink: 0;
}

.fav-btn:hover { color: var(--accent); background: var(--bg-hover); }
.fav-btn.favorited { color: #ef4444; }

/* ===== 中：控制按钮 ===== */
.player-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.controls {
  display: flex;
  align-items: center;
  gap: 14px;
}

.ctrl-btn {
  font-size: 17px;
  color: var(--text-secondary);
  transition: color 0.2s, background 0.2s, transform 0.2s;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  cursor: pointer;
  background: transparent;
  flex-shrink: 0;
}

.ctrl-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.ctrl-btn:active {
  transform: scale(0.92);
}

.ctrl-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
}

/* 颜色选择按钮 */
.color-btn { padding: 0; }

.color-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.3);
}

.color-dot.rainbow {
  background: linear-gradient(135deg, #22d3ee, #818cf8, #f472b6);
}

.color-dot.amber {
  background: linear-gradient(135deg, #fbbf24, #f59e0b, #d97706);
}

.color-btn.active .color-dot {
  border-color: #fff;
  box-shadow: 0 0 6px rgba(255, 255, 255, 0.4);
}

/* 频谱样式选择按钮 */
.style-btn {
  width: 28px !important;
  height: 28px !important;
}

.style-btn.active {
  color: var(--accent);
}

/* 网易云唱盘页式圆环播放键：描边圆环+实心图标，替代原来的实底红圆 */
.play-btn {
  width: 46px;
  height: 46px;
  color: var(--text-primary);
  background: transparent;
  border: 2px solid currentColor;
  box-shadow: none;
}

.play-btn:hover {
  color: var(--accent);
  background: var(--bg-hover);
  transform: scale(1.04);
}

/* ===== 右：音质 / 歌词 / 音量 ===== */
.player-right {
  width: 240px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
}

/* 睡眠定时按钮与菜单：复用音质菜单的圆角面板风格 */
.sleep-wrap { position: relative; }

.sleep-btn {
  width: auto;
  min-width: 34px;
  padding: 0 6px;
  gap: 3px;
}

.sleep-countdown {
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.sleep-menu {
  position: absolute;
  bottom: 44px;
  right: -8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  padding: 6px;
  min-width: 118px;
  z-index: 100;
  box-shadow: var(--shadow-lg);
}

.sleep-menu::before {
  content: '';
  position: absolute;
  top: -5px;
  right: 22px;
  width: 10px;
  height: 10px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  border-left: 1px solid var(--border-color);
  transform: rotate(45deg);
}

.sleep-option {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 8px;
  white-space: nowrap;
  transition: all 0.2s;
}

.sleep-option:hover { background: var(--accent-softer); color: var(--text-primary); }
.sleep-option.active { background: var(--accent); color: #fff; font-weight: 600; }

.sleep-hint {
  font-size: 11px;
  color: var(--text-muted);
  padding: 6px 12px 2px;
  border-top: 1px solid var(--border-color);
  margin-top: 4px;
}

.quality-wrap { position: relative; }

.quality-btn {
  font-size: 11.5px;
  font-weight: 600;
  width: auto;
  min-width: 54px;
  height: 28px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 0.2s;
}

.quality-btn:hover {
  border-color: var(--accent);
  color: var(--text-primary);
}

/* 非标准音质时按钮高亮，提示当前正在用高音质/无损 */
.quality-btn.boosted {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-softer);
}

.quality-caret { font-size: 8px; opacity: 0.7; }

.quality-menu {
  position: absolute;
  bottom: 44px;
  right: -8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  padding: 6px;
  min-width: 128px;
  z-index: 100;
  box-shadow: var(--shadow-lg);
}

/* 指向按钮的小箭头 */
.quality-menu::before {
  content: '';
  position: absolute;
  top: -5px;
  right: 22px;
  width: 10px;
  height: 10px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  border-left: 1px solid var(--border-color);
  transform: rotate(45deg);
}

.quality-menu-title {
  font-size: 11px;
  color: var(--text-muted);
  padding: 4px 10px 6px;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 4px;
}

.quality-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 8px;
  white-space: nowrap;
  transition: all 0.2s;
}

.quality-check {
  display: inline-block;
  width: 14px;
  text-align: center;
  font-weight: 700;
}

.quality-option:hover {
  background: var(--accent-softer);
  color: var(--text-primary);
}

.quality-option.active {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
}

.volume-wrap { position: relative; }

.volume-popup {
  position: absolute;
  bottom: 44px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  padding: 16px 10px;
  z-index: 100;
  box-shadow: var(--shadow-lg);
}

.volume-popup::after {
  content: '';
  position: absolute;
  bottom: -5px;
  left: 50%;
  transform: translateX(-50%) rotate(45deg);
  width: 10px;
  height: 10px;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}

.volume-popup-track {
  width: 6px;
  height: 100px;
  background: var(--border-color);
  border-radius: 3px;
  position: relative;
  cursor: pointer;
}

.volume-popup-fill {
  width: 100%;
  background: var(--accent);
  border-radius: 3px;
  position: absolute;
  bottom: 0;
}

.volume-popup-thumb {
  position: absolute;
  left: 50%;
  width: 14px;
  height: 14px;
  background: #fff;
  border: 2px solid var(--accent);
  border-radius: 50%;
  transform: translate(-50%, 50%);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  pointer-events: none;
}

/* ===== 歌词小面板 ===== */
.lyrics-panel {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  width: 90%;
  max-width: 620px;
  max-height: 320px;
  overflow: hidden;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-bottom: none;
  border-radius: 18px 18px 0 0;
  padding: 20px;
  box-shadow: 0 -16px 40px rgba(20, 20, 35, 0.12);
}

.lyrics-content {
  height: 100%;
  max-height: 280px;
  overflow-y: auto;
  scroll-behavior: smooth;
}

.lyric-line {
  font-size: 14px;
  line-height: 2;
  color: var(--text-muted);
  text-align: center;
  transition: color 0.3s, font-size 0.3s;
  padding: 4px 0;
  cursor: pointer;
}

.lyric-line:hover { color: var(--text-secondary); }

.lyric-line.active {
  color: var(--accent);
  font-size: 16px;
  font-weight: 700;
}

.lyrics-content::-webkit-scrollbar { width: 4px; }
.lyrics-content::-webkit-scrollbar-thumb { background: var(--border-color); border-radius: 2px; }

.slide-up-enter-active, .slide-up-leave-active { transition: transform 0.3s, opacity 0.3s; }
.slide-up-enter-from, .slide-up-leave-to { transform: translateY(20px); opacity: 0; }

.fade-enter-active, .fade-leave-active { transition: opacity 0.3s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

.vip-toast {
  position: absolute;
  top: -48px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(239, 68, 68, 0.94);
  color: white;
  padding: 10px 20px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  z-index: 300;
  pointer-events: none;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
}

/* 拿不到真实音频时的提示样式 */
.failed-toast { background: rgba(249, 115, 22, 0.94); }

/* 下载提示：绿色成功基调，与失败提示的位置/动效一致 */
.dl-toast { background: rgba(34, 197, 94, 0.94); }

/* 单曲电台提示：与下载提示同位置，用红色基调区分「电台」这一功能 */
.radio-toast { background: rgba(236, 65, 65, 0.94); }

/* 下载按钮转圈 */
.dl-spin { animation: player-dl-spin 0.9s linear infinite; }

@keyframes player-dl-spin {
  to { transform: rotate(360deg); }
}

/* 频谱覆盖层：置于播放条上方 */
.spectrum-overlay {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  background: transparent;
  pointer-events: none;
  z-index: -1;
  transition: height 0.3s ease;
}

/* 波形样式：水平展开 */
.spectrum-overlay.style-waveform { height: 120px; }
/* 环形样式：居中圆形 */
.spectrum-overlay.style-circle {
  height: 320px;
  left: 50%;
  right: auto;
  transform: translateX(-50%);
  width: 320px;
}

/* ===== 平板：两侧信息收窄，避免控制区拥挤 ===== */
@media (max-width: 1023px) {
  .player-left { width: 240px; }
  .player-right { width: 224px; }
  .player-inner { padding: 0 24px; gap: 16px; }
  .progress-area { padding: 0 24px; }
  .song-info .text .title,
  .song-info .text .artist { max-width: 140px; }
}

/* ===== 手机端：网易云式迷你播放条（贴 TabBar 的整宽平条 + 顶部发丝进度线） ===== */
@media (max-width: 767px) {
  .player-bar {
    left: 0;
    right: 0;
    bottom: var(--tabbar-height);
    height: var(--player-height);
    border: none;
    border-top: 1px solid var(--border-color);
    border-radius: 0;
    background: color-mix(in srgb, var(--bg-secondary) 96%, transparent);
    box-shadow: 0 -6px 24px rgba(20, 20, 35, 0.08);
    /* 不能裁切：播放列表浮层从播放条上方展开，overflow:hidden 会让它完全不可见 */
    overflow: visible;
  }

  /* 发丝进度线贴条顶、通栏无内边距，与网易云迷你播放器一致 */
  .progress-area {
    top: 0;
    bottom: auto;
    height: 12px;
    padding: 0;
    gap: 0;
  }

  .progress-area .time {
    display: none;
  }

  .progress-bar {
    height: 12px;
    padding: 0;
  }

  .progress-track,
  .progress-bar:hover .progress-track {
    height: 2px;
    border-radius: 0;
  }

  .progress-fill,
  .progress-bar:hover .progress-fill {
    height: 2px;
    border-radius: 0;
    background: var(--accent);
  }

  .progress-thumb {
    display: none;
  }

  .progress-area.dragging .progress-track,
  .progress-area.dragging .progress-fill {
    height: 3px;
  }

  .player-inner {
    flex-wrap: nowrap;
    align-items: center;
    gap: 10px;
    padding: 0 12px;
    height: 100%;
  }

  /* 信息区占满剩余宽度：唱片 + 歌名/歌词副行 */
  .player-left {
    width: auto;
    flex: 1;
    min-width: 0;
  }

  .song-info {
    gap: 10px;
  }

  .cover-wrap,
  .song-info .cover {
    width: 44px;
    height: 44px;
  }

  .song-info .text {
    flex: 1;
    min-width: 0;
  }

  .song-info .text .title {
    max-width: none;
    font-size: 13.5px;
    font-weight: 700;
  }

  /* 副行改唱当前歌词（网易云惯例），歌手名让位 */
  .song-info .text .artist {
    display: none;
  }

  .mini-lyric {
    display: block;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
    max-width: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 迷你条只留「播放 + 播放列表」两个键（网易云同款），其余收进全屏播放器 */
  .fav-btn {
    display: none;
  }

  .player-center {
    width: auto;
    flex: 0 0 auto;
    gap: 0;
  }

  .controls {
    gap: 2px;
    flex-wrap: nowrap;
    justify-content: flex-end;
  }

  .mode-btn,
  .prev-btn,
  .next-btn,
  .spectrum-btn,
  .style-btn,
  .color-btn {
    display: none;
  }

  .ctrl-btn {
    width: 34px;
    height: 34px;
    color: var(--text-primary);
  }

  /* 迷你条播放键为纯图标（无圆环），与网易云迷你播放器一致 */
  .play-btn {
    width: 34px;
    height: 34px;
    border: none;
    background: transparent;
  }

  .play-btn svg {
    width: 22px;
    height: 22px;
  }

  .play-btn:hover {
    background: transparent;
    transform: none;
  }

  /* 右侧整组隐藏：睡眠/收藏/下载等已收进全屏播放器动作行与设置面板 */
  .player-right {
    display: none;
  }

  /* 手机端取消频谱设置与频谱覆盖层，唱片旋转承担「正在播放」的动效 */
  .spectrum-overlay {
    display: none;
  }

  .lyrics-panel {
    border-radius: 16px 16px 0 0;
  }

  /* ===== 全屏播放器（歌词页）：播放条展开为网易云唱盘页控制面板 =====
     高度 150px 与 LyricsView 手机端局部 --player-height 保持一致 */
  .player-bar.full-mode {
    display: flex;
    flex-direction: column;
    height: 150px;
    bottom: 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    background: color-mix(in srgb, var(--bg-secondary) 90%, transparent);
    box-shadow: 0 -10px 30px rgba(20, 20, 35, 0.12);
  }

  /* 进度行回到流内并带时间读数，置于面板最上 */
  .full-mode .progress-area {
    position: static;
    height: 26px;
    padding: 0 16px;
    gap: 8px;
    flex-shrink: 0;
  }

  .full-mode .progress-area .time {
    display: block;
    font-size: 10px;
    min-width: 32px;
  }

  .full-mode .progress-bar {
    height: 14px;
  }

  .full-mode .progress-track,
  .full-mode .progress-bar:hover .progress-track {
    height: 3px;
    border-radius: 2px;
  }

  .full-mode .progress-fill,
  .full-mode .progress-bar:hover .progress-fill {
    height: 3px;
    border-radius: 2px;
  }

  .full-mode .progress-thumb {
    display: block;
    width: 10px;
    height: 10px;
  }

  .full-mode .progress-area.dragging .progress-thumb {
    opacity: 1;
  }

  .full-mode .player-inner {
    flex: 1;
    height: auto;
    flex-direction: column;
    justify-content: center;
    gap: 4px;
    padding: 0 12px;
  }

  .full-mode .player-left,
  .full-mode .player-right {
    display: none;
  }

  /* 动作行：收藏 / 下载 / 睡眠 / 设置 */
  .full-mode .action-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 34px;
  }

  .full-mode .action-row .ctrl-btn {
    width: 34px;
    height: 34px;
    color: var(--text-secondary);
  }

  .full-mode .action-row .fav-btn {
    display: flex;
    margin-left: 0;
  }

  .full-mode .action-row .fav-btn.favorited {
    color: #ef4444;
  }

  /* 控制行：模式 / 上一首 / 圆环播放 / 下一首 / 队列 */
  .full-mode .player-center {
    width: 100%;
  }

  .full-mode .controls {
    justify-content: center;
    gap: 24px;
  }

  .full-mode .mode-btn,
  .full-mode .prev-btn,
  .full-mode .next-btn {
    display: flex;
  }

  .full-mode .ctrl-btn {
    width: 36px;
    height: 36px;
    color: var(--text-secondary);
  }

  .full-mode .mode-btn.mode-on {
    color: var(--accent);
  }

  .full-mode .play-btn {
    width: 54px;
    height: 54px;
    border: 2px solid currentColor;
    color: var(--text-primary);
  }

  .full-mode .play-btn svg {
    width: 22px;
    height: 22px;
  }

  .full-mode .play-btn:hover {
    background: var(--bg-hover);
    transform: scale(1.04);
  }

  .full-mode .sleep-menu {
    right: -40px;
  }
}

/* ===== 窄屏手机（≤420px）：收紧间距与唱片尺寸，把歌名宽度补回来 ===== */
@media (max-width: 420px) {
  .player-inner {
    gap: 8px;
    padding: 0 10px;
  }

  .song-info {
    gap: 8px;
  }

  .cover-wrap,
  .song-info .cover {
    width: 40px;
    height: 40px;
  }

  .controls {
    gap: 0;
  }

  .full-mode .controls {
    gap: 16px;
  }

  .full-mode .action-row {
    gap: 26px;
  }
}
</style>
