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
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { usePlayerStore } from '../stores/player'
import { getFavorites, addFavorite, removeFavorite } from '../utils/storage'
import { getSongUrl, getLyrics } from '../services/api'
import { toAbsolute } from '../services/api'
import { downloadSongToLocal, resolveLocalPlayUrl } from '../utils/localMusic'
import { cloudAudioFor, cloudAudioUrl, ensureAudioCached } from '../services/audioCache'
// 下一首预缓存：起播后后台下载下一首音频，切歌时直接命中本地 blob 地址实现秒切
import { prefetchNextAudio, getCachedAudioEntry, releaseCache, releaseUsedCache } from '../services/nextSongCache'
// 睡眠定时：到点自动暂停；倒计时由模块统一维护，播放条只负责展示与暂停
import { sleepActive, sleepMinutes, sleepRemainingLabel, sleepPresets, setSleepTimer, onSleepExpire } from '../utils/sleepTimer'
import { initAudioGraph, enableSpectrumGraph, setGraphVolume, resumeAudio, setSpectrumActive, isGraphActive } from '../utils/spectrum'
import { nativeUpdateState, nativeSetPlaybackActive, nativeIsOtherAppPlaying, nativeStartResumeWatch, nativeStopResumeWatch, registerNativeMediaCommands, unregisterNativeMediaCommands, isNativeApp, isNativePlatform, nativeClearHeadsetPause, watchWebAudioOutputDisconnect, resolvePlayCommandTarget, isStartupPauseRecoverable } from '../utils/nativeMedia'
import Playlist from './Playlist.vue'
import AudioVisualizer from './AudioVisualizer.vue'
import DesktopLyrics from './DesktopLyrics.vue'

const store = usePlayerStore()
const router = useRouter()
const route = useRoute()
// 手机歌词页 = 全屏播放器：播放条在此路由展开为网易云式控制面板（样式见 .full-mode 媒体查询）
const isFullPlayer = computed(() => route.path === '/lyrics')
const progressRef = ref(null)
const volumeRef = ref(null)
const lyricsRef = ref(null)
const lyricActiveEl = ref(null)
const isFav = ref(false)
const downloadUrl = ref('')
const anim = ref('')
// 拖动时的进度百分比（独立于 store.currentTime，避免 timeupdate 覆盖拖动位置）
const dragPercent = ref(0)
// 播放条LED频谱开关，持久化到 localStorage
const showSpectrum = ref(localStorage.getItem('playerSpectrum') !== 'off')
// 歌词条是否真的占据播放栏上方槽位：与 DesktopLyrics 的 visible 条件保持一致，
// 仅在它显示时让频谱退出，避免面板展开或歌词页出现"歌词与频谱都不显示"的空白。
// 桌面歌词默认开启后频谱默认让位，用户关闭歌词即可恢复频谱。
const lyricsDockVisible = computed(() =>
  store.desktopLyrics && !!store.currentSong &&
  !store.showPlaylist && !store.showLyricsPanel && !isFullPlayer.value)
// 播放条频谱颜色，持久化到 localStorage
const spectrumColor = ref(localStorage.getItem('playerSpectrumColor') || 'rainbow')
// 播放条频谱样式：waveform=波形线条，circle=环形LED，持久化到 localStorage
const spectrumStyle = ref(localStorage.getItem('playerSpectrumStyle') || 'waveform')
// 颜色配置映射
const COLOR_PRESETS = {
  rainbow: ['#22d3ee', '#38bdf8', '#818cf8', '#c084fc', '#f472b6', '#fb923c'],
  amber: ['#fbbf24', '#f59e0b', '#d97706', '#b45309', '#f97316', '#fb923c']
}

// 切换并保存播放条频谱开关状态
function toggleSpectrum() {
  showSpectrum.value = !showSpectrum.value
  localStorage.setItem('playerSpectrum', showSpectrum.value ? 'on' : 'off')
  // 开启频谱时若图尚未接入，在此点击手势内尝试激活（手势内创建 AudioContext 才不会被挂起）
  if (showSpectrum.value && !graphEnabled) {
    const graph = enableSpectrumGraph()
    if (graph) {
      graphEnabled = true
      if (audio) audio.volume = 1
      setGraphVolume(store.volume)
    }
  }
}

// 切换并保存播放条频谱颜色
function setSpectrumColor(color) {
  spectrumColor.value = color
  localStorage.setItem('playerSpectrumColor', color)
}

// 切换并保存播放条频谱样式
function setSpectrumStyle(style) {
  spectrumStyle.value = style
  localStorage.setItem('playerSpectrumStyle', style)
}
let animTimer = null
const isDragging = ref(false)

const favClass = computed(() => {
  const c = { favorited: isFav.value }
  if (anim.value) c[anim.value] = true
  return c
})

// 音质档位：standard=标准 high=高音质 lossless=无损（本地持久化，切换时重新获取播放地址）
const qualityOptions = [
  { value: 'standard', label: '标准' },
  { value: 'high', label: '高音质' },
  { value: 'lossless', label: '无损' }
]
const quality = ref(localStorage.getItem('playQuality') || 'standard')
const showQualityMenu = ref(false)
const qualityWrap = ref(null)
// 音量弹出面板
const showVolumePopup = ref(false)
const volumeWrapRef = ref(null)
// 睡眠定时菜单展开状态
const showSleepMenu = ref(false)
const sleepWrap = ref(null)
// 全屏动作行里的第二份睡眠菜单入口：与右侧共用 showSleepMenu，外部点击关闭需同时认两个容器
const sleepWrapFull = ref(null)

// 全屏动作行的设置按钮：通知歌词页打开它的播放器设置面板（样式/频谱/睡眠等都在那里）
function openPlayerSettings() {
  window.dispatchEvent(new CustomEvent('hutao-open-player-settings'))
}

function toggleVolumePopup() {
  showVolumePopup.value = !showVolumePopup.value
}
// 当前歌曲实际可用的音质档位（播放时探测得到），没有的音质不显示在菜单里
const availableQualities = ref(['standard'])

const qualityLabel = computed(() => {
  const o = qualityOptions.find(o => o.value === quality.value)
  return o ? o.label : '标准'
})

// 菜单只展示当前歌曲实际可用的音质
const menuOptions = computed(() => {
  return qualityOptions.filter(o => availableQualities.value.includes(o.value))
})

function toggleQualityMenu() {
  showQualityMenu.value = !showQualityMenu.value
}

// 展开/收起睡眠定时菜单
function toggleSleepMenu() {
  showSleepMenu.value = !showSleepMenu.value
}

// 选择定时时长：0 表示关闭；选完即收起菜单
function selectSleepMinutes(minutes) {
  setSleepTimer(Number(minutes) || 0)
  showSleepMenu.value = false
}

// 点击音质/音量/睡眠菜单外部时关闭对应菜单
function onDocClick(e) {
  if (qualityWrap.value && !qualityWrap.value.contains(e.target)) showQualityMenu.value = false
  if (volumeWrapRef.value && !volumeWrapRef.value.contains(e.target)) showVolumePopup.value = false
  const inSleep = (sleepWrap.value && sleepWrap.value.contains(e.target)) || (sleepWrapFull.value && sleepWrapFull.value.contains(e.target))
  if (!inSleep) showSleepMenu.value = false
}

// 切换音质：保存偏好，若正在播放则重新获取当前歌曲的对应音质地址并保持进度
async function setQuality(q) {
  showQualityMenu.value = false
  if (q === quality.value) return
  quality.value = q
  localStorage.setItem('playQuality', q)
  const song = store.currentSong
  // 本地歌曲只有一个固定文件，无音质可切换
  if (song?.local) return
  if (song && audio && audio.src) {
    const t = audio.currentTime
    const wasPlaying = store.isPlaying
    const seq = loadSeq // 记录当前切歌世代，await 期间若发生切歌则世代变化
    const res = await getSongUrl(song, q)
    // 地址迟到时可能已切歌，丢弃结果，避免旧歌地址覆盖新歌
    if (seq !== loadSeq || store.currentSong?.id !== song.id) return
    const playUrl = res.directUrl || res.url
    if (playUrl) {
      // 与切歌一致：优先直链并登记代理回退；直链失败由 onAudioError 换回代理续播
      audio.src = playUrl
      fallbackProxyUrl = res.directUrl && res.url !== res.directUrl ? res.url : ''
      fallbackSeq = loadSeq
      // 先设 src 再取 currentTime：赋值后媒体重置，进度需元数据就绪才能恢复
      audio.addEventListener('loadedmetadata', () => {
        if (seq === loadSeq && t > 0) audio.currentTime = t
      }, { once: true })
      downloadUrl.value = (res.directUrl && res.url) || playUrl
      // 切音质也要经过焦点门禁；等待或失败由统一播放入口同步状态。
      if (wasPlaying) playAudio()
    }
  }
}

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

// 迷你播放条副行：当前唱到的歌词（网易云惯例）；还没唱到或无歌词时回退歌手名
const lyricLine = computed(() => {
  const line = parsedLyrics.value[store.currentLyricIndex]
  const text = line ? line.text.trim() : ''
  return text || store.currentSong?.artist || ''
})

// 点击封面：先关闭播放列表，再打开歌词界面
function onCoverClick() {
  if (store.showPlaylist) {
    store.closePlaylist()
  }
  goLyrics()
}

// 点击播放条区域：如果点击的不是播放列表内部或播放列表按钮，关闭播放列表
function onPlayerBarClick(e) {
  if (!store.showPlaylist) return
  // 检查点击目标是否在播放列表内部
  const playlistEl = document.querySelector('.playlist-panel')
  if (playlistEl && playlistEl.contains(e.target)) return
  // 检查点击目标是否是播放列表按钮（包含 ☰ 图标的按钮）
  if (e.target.closest('.playlist-toggle-btn')) return
  // 点击的是播放列表外部，关闭播放列表
  store.closePlaylist()
}

function goLyrics() {
  if (router.currentRoute.value.path === '/lyrics') {
    router.back()
  } else {
    router.push('/lyrics')
  }
}

function seekTo(time) {
  store.seekTime = time
}

const durationSec = computed(() => {
  if (!store.currentSong) return 0
  // 恢复出的歌曲可能缺少 duration 字符串，优先用元数据时长，避免渲染期 split 抛错。
  const raw = store.currentSong.duration
  if (typeof raw === 'string' && raw.includes(':')) {
    const parts = raw.split(':')
    const sec = parseInt(parts[0]) * 60 + parseInt(parts[1])
    if (Number.isFinite(sec) && sec > 0) return sec
  }
  return Number.isFinite(store.duration) && store.duration > 0 ? store.duration : 0
})

const progressPercent = computed(() => {
  if (durationSec.value === 0) return 0
  return (store.currentTime / durationSec.value) * 100
})

// 进度条显示值：拖动时用 dragPercent，否则用 progressPercent
const displayPercent = computed(() => isDragging.value ? dragPercent.value : progressPercent.value)

const playModeText = computed(() => {
  switch (store.playMode) {
    case 'sequence': return '顺序播放'
    case 'loop': return '单曲循环'
    case 'random': return '随机播放'
    default: return ''
  }
})

const playFailedToast = ref(false)
let playFailedTimer = null
let audio = null
// 区分用户主动暂停与电话/其他应用触发的音频暂停；程序主动 pause 产生的事件不能误判为中断
let intentionalPausePending = false
let resumeAfterInterruption = false
let resumeRetryTimer = null
let resumeStableTimer = null
// 等待其他应用停止出声的轮询定时器：自动续播前的安全检查用（见 resumeInterruptedAudio）
let resumePollTimer = null
// 轮询已进行的秒数：超过上限自动停止（对方长时间播放时不再每秒打扰系统，
// 用户回到前台/点播放仍可续播），避免无限轮询耗电
let resumePollTicks = 0
const RESUME_POLL_MAX_TICKS = 90
let resumeRetryAttempt = 0
// 原生音频焦点是否允许发声；网页端没有该桥接时恒为 true
let nativeAudioFocusGranted = true
// 【修复】不缓存「焦点是否只是临时丢失」的标记（删除了原来的 nativeFocusTransient）：
// 插件自己的焦点请求只在起播窗口内存在，稳定播放期间焦点条目由 Chromium 持有，
// 它收到的 LOSS 与「这次 pause 是不是永久性打断」并无对应关系；起播瞬间被暂停时
// 这种标记会被误置为「永久丢失」并一直残留，之后每次真实中断都被判为不续播。
// 是否续播统一在 pause 事件里按系统真实播放状态（isOtherAppPlaying）门控决定。
// 焦点回调可能早于 Plugin Promise 返回：用序号丢弃过时的获焦结果，避免把已归还的焦点误置为 false
let nativeFocusRequestSeq = 0
// 通知栏/锁屏显式播放后的短窗口：原生插件与 WebView 里的 Chromium 是两个独立焦点
// 客户端，起播瞬间的焦点交接可能让刚 play 的媒体立刻收到一次 pause。这里只允许
// 一次「系统里没有其他应用在出声」的安全重试，不覆盖耳机断开、来电等真实暂停；
// 重试条件不满足时按普通中断处理（见 onAudioPause）。
let explicitPlayUntil = 0
let explicitPlayRetried = false
const EXPLICIT_PLAY_GUARD_MS = 1500
const RESUME_RETRY_DELAYS = [600, 1400, 3000, 5000]
const RESUME_MAX_ATTEMPTS = 10
// 「等系统归还焦点」的兜底重试：
// 系统通常在对方彻底放弃焦点后把焦点还给本应用；但对方若只是暂停却仍持有焦点
// （不少视频/音乐应用如此），焦点可能一直不回来，等待就成了死路，
// 表现为「被其他 app 打断后再也恢复不了播放」。这里每 3 秒重新走一次门控：
// 确认对方确实不再出声就重新申请焦点并播放，否则继续等。
const RESUME_WAIT_RETRY_MS = 3000
const RESUME_WAIT_MAX_RETRIES = 20
let resumeWaitTimer = null
let resumeWaitRetries = 0
// 【1.7.2】正在等待系统归还焦点：既包括被打断后的自动续播，也包括用户手动点播放
// 却被系统延迟授予的情况。
// 原实现只在续播场景挂兜底重试，手动点播放遇到延迟获焦时没人再问一次，
// 而系统排队中的延迟请求可能早已失效（对方重新申请焦点会把它顶掉），
// 于是永远等不到 AUDIOFOCUS_GAIN，表现为「点了播放没反应，必须切回 App」。
let waitingForFocus = false
// 网页版「耳机/蓝牙断开」监听的卸载函数（App 内由原生插件负责，返回空函数）
let unwatchHeadset = null
// 进度落盘节流：timeupdate 约每秒 4 次，不必每次都写 localStorage。
let lastPersistAt = 0

// 拿不到真实音频时：提示"无法获取"，2 秒后自动跳下一首
function showPlayFailed() {
  if (playFailedTimer) clearTimeout(playFailedTimer)
  store.isPlaying = false
  // 播放地址失效不是可自动恢复的焦点中断，清掉续播标记避免失败后反复抢焦点
  clearInterruptionResume()
  playFailedToast.value = true
  // 趁这 2 秒把下一首的地址与音频预取起来：跳过时能立刻接上，
  // 不会「跳过去又再等一次取址」造成二次静默
  prefetchNextUrl()
  playFailedTimer = setTimeout(() => {
    playFailedToast.value = false
    if (store.currentSong) store.playNext()
  }, 2000)
}

// 播放中断线后的重连预算：连续失败几次就放弃重连，改判「无法获取」并跳下一首。
// 只统计「同一首歌播放过程中连接被切断」的次数，换歌时清零。
const STREAM_RETRY_DELAYS = [600, 1500, 3000]
// 上限直接取间隔表长度：以后加档位时不用再同步改第二个常量
const STREAM_MAX_RETRIES = STREAM_RETRY_DELAYS.length
let streamRetryAttempt = 0
// 本轮重连的续播起点：续播后 audio.currentTime 会直接回到旧位置（如 30s），
// 只有相对这个起点又播了 10s 以上，才说明这一轮重连真的成功了
let streamRetryResumeAt = 0
let streamRetryTimer = null

// 1.0.8 直连加速：优先用后端返回的 CDN 直链（秒开），并记下同源代理地址作回退。
// fallbackProxyUrl 非空 = 当前 src 是直链且尚未回退过；回退一次后置空避免死循环
let fallbackProxyUrl = ''
// 回退地址所属的切歌世代：换歌后旧直链的报错不得触发新歌曲的回退/跳过
let fallbackSeq = 0
// 当前播放用的是服务器副本：副本读取失败时先退回原解析链重播，而不是直接跳下一首
let cloudRetryPending = false

// 给 https 直链生成代理回退地址（与后端 /api/proxy/audio 包装逻辑一致）；非 https 返回空
function toProxyFallback(u) {
  if (!u || !u.startsWith('https://')) return ''
  return toAbsolute(`/api/proxy/audio?url=${encodeURIComponent(u)}`)
}

// 直链播放失败（域名挂了/链接过期/无 CORS/Referer 防盗链被拒）时自动回退代理重试一次，
// 代理也失败才提示"无法播放"并跳下一首——直连负责快，代理负责稳
function onAudioError() {
  if (!audio || fallbackSeq !== loadSeq) return
  const code = audio.error ? audio.error.code : 0
  // 0=无错误 1=主动 abort（切歌拆台 removeAttribute+load 触发），均忽略
  if (code === 1 || code === 0) return
  if (cloudRetryPending) {
    cloudRetryPending = false
    const song = store.currentSong
    if (song) {
      // 副本不可用（对象被清理/后端切换）：按原解析链重播，并强制重新固化一份副本
      const t = store.currentTime
      loadSong(song, { resumeTime: t, autoplay: true, forceRefresh: true })
      ensureAudioCached(song, quality.value, true)
      return
    }
  }
  // 已经播出一段后才报错 = 连接中途断开（网络抖动 / 直链过期），
  // 先重新取址在原位置续播，不要直接判「无法获取」把正在听的歌跳掉。
  // 单曲电台连播时最容易撞上这条：官方接口从 Worker 出口常 8s 超时、
  // 第三方解析线路又随时会挂，一断就跳歌会让人以为电台坏了。
  if (audio.currentTime > 0.5 && streamRetryAttempt < STREAM_MAX_RETRIES) {
    // 只有相对本轮续播起点确实又播了 10s 以上，才说明上一轮重连成功，重置预算；
    // 不能直接用 currentTime > 10 判断——续播会把 currentTime 直接拉回旧位置，
    // 长歌每次断线都会被误判成「刚正常播了很久」，预算永远清零、重连上限失效
    if (audio.currentTime > 10 && audio.currentTime - streamRetryResumeAt > 10) streamRetryAttempt = 0
    retryStreamAfterError()
    return
  }
  if (!fallbackProxyUrl) {
    showPlayFailed()
    return
  }
  const proxy = fallbackProxyUrl
  fallbackProxyUrl = '' // 只回退一次
  const t = store.currentTime
  const seq = loadSeq
  audio.src = proxy
  downloadUrl.value = proxy // 直链已不可用，下载也改用代理通道
  // 代理响应可能已缓存整曲或支持 Range，元数据就绪后续播断点
  audio.addEventListener('loadedmetadata', () => {
    if (seq === loadSeq && t > 0) audio.currentTime = t
  }, { once: true })
  // 回退地址同样先确认音频焦点，避免网络恢复时与通话/其他播放器抢声音。
  playAudio()
}

// 连接断开后的重连续播：重新向后端取一份地址（直链多半已经失效），
// 并在原来的秒数继续播。重试期间不弹「无法获取」提示，
// 连续失败到上限才交给 showPlayFailed 跳下一首。
// 重试间隔按已重试次数从 STREAM_RETRY_DELAYS 递增取用。
function retryStreamAfterError() {
  const song = store.currentSong
  if (!song) {
    showPlayFailed()
    return
  }
  const delay = STREAM_RETRY_DELAYS[Math.min(streamRetryAttempt, STREAM_RETRY_DELAYS.length - 1)]
  streamRetryAttempt++
  if (streamRetryTimer) clearTimeout(streamRetryTimer)
  streamRetryTimer = setTimeout(() => {
    streamRetryTimer = null
    // 重试期间可能已切歌或用户暂停，状态对不上就不再动播放器
    if (!store.currentSong || store.currentSong.id !== song.id) return
    if (!store.isPlaying) return
    // 记录本轮续播起点，供 onAudioError 区分「续播回到旧位置」与「重连后又真的播了一段」
    streamRetryResumeAt = store.currentTime
    // 重新取址：forceRefresh 跳过失效直链与预取缓存，从原位置续播；
    // resolveRetries 传 0：重试预算由 STREAM_MAX_RETRIES 统一管，避免与取址层的重试相乘
    loadSong(song, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true, resolveRetries: 0 })
  }, delay)
}

function initAudio() {
  audio = new Audio()
  // 1.0.8：网页版浏览器里频谱经 AudioContext 分析，跨域媒体不带 CORS 头会静音，
  // 声明匿名 CORS 让网易/QQ 等带 ACAO:* 的 CDN 直连也有频谱数据。
  // App 内不设置：spectrum.js 的 IS_WEBVIEW 逻辑在 App 中恒不接管 WebAudio（频谱走
  // 模拟数据），crossOrigin 没有任何收益；反而会拦掉不带跨域响应头的 CDN——
  // 实测咪咕 freetyst CDN 因此整源无法播放（媒体加载被浏览器 CORS 策略拦截）。
  // App 内各平台 CDN 直连一律放行，保证一定有声音。
  // 注意：这里按「是否在原生容器里」判断，不能用 isNativeApp()（那是「有没有 Android
  // 通知栏插件」）：iOS 没有那个插件，但同样是原生容器，同样不能开 crossOrigin，
  // 否则 iOS 上咪咕这类不带 CORS 头的 CDN 同样整源播不了。
  if (!isNativePlatform()) audio.crossOrigin = 'anonymous'
  // 默认不接管 Web Audio：先按原生 audio 直出（audio.volume 控音量），保证一定有声音。
  // 仅当用户开启频谱且首次手势成功激活图时才切换为 GainNode 控音（见 onFirstGesture / enableSpectrumGraph）
  initAudioGraph(audio)
  audio.volume = store.volume
  setGraphVolume(store.volume)
  setSpectrumActive(store.isPlaying)
  audio.addEventListener('timeupdate', updateLyrics)
  audio.addEventListener('play', onAudioPlay)
  audio.addEventListener('pause', onAudioPause)
  audio.addEventListener('ended', onEnded)
  audio.addEventListener('error', onAudioError)
  audio.addEventListener('loadedmetadata', () => {
    store.duration = audio.duration
  })
  // 后台回来时若状态是播放中但音频暂停/失效，自动恢复或重新取址。
  document.addEventListener('visibilitychange', onVisibilityChange)
  // App 从电话/其他应用返回时，部分 WebView 只触发 focus/pageshow，不触发 visibilitychange
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('pageshow', onWindowFocus)
  // pagehide/beforeunload 覆盖 WebView 重载、页面跳转等 visibilitychange 不一定触发的场景。
  window.addEventListener('pagehide', saveProgressOnHide)
  window.addEventListener('beforeunload', saveProgressOnHide)
  window.addEventListener('online', onNetworkOnline)
}

// 是否希望显示频谱：播放条频谱开关 或 歌词页环形频谱 任一开启都视为需要频谱
function spectrumWanted() {
  return showSpectrum.value || localStorage.getItem('lyricsSpectrum') !== 'off'
}

// 首次用户手势（click/touchstart 捕获阶段）内同步处理：
// 1) 若用户开启频谱 → 此刻创建 AudioContext 并接入（手势内创建默认为 running，频谱才有数据，不静音）；
// 2) 若创建/恢复失败（部分 Android WebView 不支持）→ 不接管，音频继续原生直出，保证一定有声音
let graphEnabled = false
function onFirstGesture() {
  if (!graphEnabled && spectrumWanted()) {
    const graph = enableSpectrumGraph()
    if (graph) {
      graphEnabled = true
      // 图接管后音量走 GainNode，原生 volume 置 1 避免双重衰减
      if (audio) audio.volume = 1
      setGraphVolume(store.volume)
    }
  }
  resumeAudio()
}

// 清除中断续播标记与所有重试定时器；用户主动暂停/切歌/播放失败时调用
function clearInterruptionResume() {
  resumeAfterInterruption = false
  resumeRetryAttempt = 0
  // 用户主动暂停/切歌/失败收尾时，显式播放保护窗口一并失效
  explicitPlayUntil = 0
  explicitPlayRetried = false
  if (resumeRetryTimer) {
    clearTimeout(resumeRetryTimer)
    resumeRetryTimer = null
  }
  if (resumeStableTimer) {
    clearTimeout(resumeStableTimer)
    resumeStableTimer = null
  }
  // 「等系统归还焦点」的兜底重试一并作废：续播意图已清，重试没有意义
  if (resumeWaitTimer) {
    clearTimeout(resumeWaitTimer)
    resumeWaitTimer = null
  }
  resumeWaitRetries = 0
  // 等待焦点的标记同样作废：用户已主动暂停/切歌，不再需要自动拿焦点
  waitingForFocus = false
  stopResumePolling()
  // 原生看门狗同步停止：续播意图已不存在，后台不再需要等待打断方结束
  if (isNativeApp()) nativeStopResumeWatch()
  // 把「续播意图已清除」同步给原生：它据此决定后台还要不要保持出声保活。
  // 不通知的话原生会一直以为用户还想听歌，白白占着音频通道耗电。
  pushNativeState()
}

// 停止"等其他应用出声结束"的轮询
function stopResumePolling() {
  if (resumePollTimer) {
    clearInterval(resumePollTimer)
    resumePollTimer = null
  }
  resumePollTicks = 0
}

// 程序主动暂停音频：pause 事件异步派发，用短时标记抵消；清空 src 时若事件未派发也会自动复位
function pauseAudioInternally() {
  if (!audio || audio.paused) return
  intentionalPausePending = true
  audio.pause()
  setTimeout(() => { intentionalPausePending = false }, 0)
}

// 媒体元素此刻是否真的在出声。通知栏按钮的图标来自推送状态，可能在焦点交接的
// 几十毫秒内与 audio 元素不一致；播控命令必须以媒体真实状态为准，否则一次点击
// 会被当成第二次切换，表现为「点播放响一下就停」。
function isMediaPlaying() {
  return !!(audio && audio.src && !audio.paused && !audio.ended && !audio.error)
}

// 处理播放类播控命令（原生通知栏/锁屏/线控 与 浏览器媒体会话共用）：
// 幂等，且以媒体元素真实状态为准收敛到「播放」或「暂停」。
function handlePlayPauseCommand(cmd) {
  if (!store.currentSong) return
  const playing = isMediaPlaying()
  // playPause 的语义由媒体真实状态决定，不能用 Pinia 标志判断——通知栏图标
  // 与它可能在焦点交接期短暂错位（判定逻辑放在 nativeMedia 便于单测）。
  const target = resolvePlayCommandTarget(cmd, playing)
  if (!target) return
  if (target === 'pause') {
    if (store.isPlaying || playing) {
      clearInterruptionResume()
      if (store.isPlaying) store.togglePlay()
      else {
        pauseAudioInternally()
        store.persistPlayback()
      }
    }
    pushNativeState()
    return
  }
  // play / playPause：已经在出声就不重复发起，避免重复申请焦点把 Chromium 顶掉
  if (store.isPlaying && playing) {
    pushNativeState()
    return
  }
  clearInterruptionResume()
  explicitPlayUntil = Date.now() + EXPLICIT_PLAY_GUARD_MS
  explicitPlayRetried = false
  if (!store.isPlaying) {
    store.togglePlay()
  }
  // 【1.7.4 关键修复】显式播放必须有一条「不依赖原生回包」的出声路径。
  // 原因：App 长时间待在后台时，Android WebView 里的 JS 定时器会被 Chromium 冻结
  // （原生 eval 进来的任务照常执行，但 setTimeout/setInterval 不再触发），
  // 原生插件的调用回包同样要靠这套调度才能送达。此时 playAudio() 会永远卡在
  // `await nativeSetPlaybackActive(true)` 上——既等不到回包，也等不到 settleWith
  // 里那个基于定时器的超时兜底，媒体元素一次 play() 都没被调用。
  // 症状正是「通知栏按播放没反应，必须切回 App 才继续播」。
  // 这里直接让媒体元素起播；原生焦点申请并行发起，只用于原生侧的状态簿记与保活。
  const seq = loadSeq
  playAudioDirectly().then(status => {
    if (seq !== loadSeq) return
    if (status === 'playing') {
      pushNativeState()
      return
    }
    if (status === 'failed' && store.currentSong) {
      store.isPlaying = false
      loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
    }
  })
  pushNativeState()
}

/**
 * 显式播放的兜底发声入口：不等待原生音频焦点的回包，直接让媒体元素起播。
 *
 * 为什么需要这条「不依赖原生回包」的路径：
 * App 长时间待在后台时，Android WebView 里的 JS 定时器会被 Chromium 冻结
 * （原生 eval 进来的任务照常执行，但 setTimeout/setInterval 不再触发），
 * 原生插件的调用回包也要靠同一套调度才能送达。此时 playAudio() 会永远卡在
 * `await nativeSetPlaybackActive(true)` 上——既等不到回包，也等不到 settleWith
 * 里那个基于定时器的超时兜底，媒体元素一次 play() 都没被调用。
 * 症状就是「通知栏按播放没反应，必须切回 App 才继续播」。
 *
 * 安全性：真正的守门人仍是系统——媒体元素起播时 Chromium 自己会向系统申请音频焦点；
 * 若此刻有来电/其他应用占着焦点，系统会挡住（而不是夺走）焦点，声音出不来，
 * 随后照常派发 pause 事件，仍走既有的中断续播链路，不会抢别人的声音。
 *
 * @returns playing | failed | cancelled | interrupted
 */
async function playAudioDirectly() {
  if (!audio) return 'failed'
  const seq = loadSeq
  // 原生焦点申请并行发起：只用于让原生侧知道「用户要播」并维护保活与焦点簿记，
  // 这里不等待结果——等待正是后台久置时卡死的根源。
  try {
    nativeSetPlaybackActive(true)
  } catch {
    // 原生调用同步抛错（如插件方法缺失）不影响网页侧起播
  }
  // 等待期间用户可能已暂停或切歌，不能再把旧请求恢复出声
  if (seq !== loadSeq || (!store.isPlaying && !resumeAfterInterruption)) return 'cancelled'
  try {
    await audio.play()
    return 'playing'
  } catch (e) {
    // AbortError：play() 被随后的 pause()/load() 打断，不是地址问题
    return e && e.name === 'AbortError' ? 'interrupted' : 'failed'
  }
}

// 所有发声入口统一先申请原生焦点；延迟获焦时只等待回调，绝不反复 play 抢占其他应用。
// 返回 playing/waiting/focus-denied/failed/interrupted/stale/cancelled，供加载与续播路径区分处理。
// interrupted：play() 被随后的 pause()/load() 打断，不是播放地址有问题，调用方不应据此重新取址。
async function playAudio() {
  if (!audio) return 'failed'
  const seq = loadSeq
  if (isNativeApp()) {
    const focusSeq = ++nativeFocusRequestSeq
    const focus = await nativeSetPlaybackActive(true)
    if (seq !== loadSeq || focusSeq !== nativeFocusRequestSeq) return 'stale'
    console.log('[hutao] 焦点结果 granted=' + !!focus.granted + ' delayed=' + !!focus.delayed)
    if (!focus.granted) {
      nativeAudioFocusGranted = false
      // 【修复】系统拒绝焦点时不再直接清掉续播意图。
      // 原实现调用 clearInterruptionResume()，把续播意图连同原生看门狗一起拆掉，
      // 此后再没有任何东西会触发续播 —— 表现为「被其他 app 打断后就再也恢复不了，
      // 只能手动点播放」。Android 16 上系统拒绝（而不是延迟授予）焦点的概率更高，
      // 一旦拒绝就彻底断链是这里最主要的死路。
      // 现在：续播场景下保留意图并继续等待，看门狗会在对方静默后再次唤醒本流程；
      // 只有用户主动操作（暂停/切歌）才允许清除意图。
      const resumePending = resumeAfterInterruption
      if (!focus.delayed && !resumePending) {
        clearInterruptionResume()
        if (store.isPlaying) store.isPlaying = false
        pushNativeState()
        return 'focus-denied'
      }
      if (!focus.delayed) {
        console.log('[hutao] 焦点被拒但处于续播场景，保留续播意图并等待看门狗')
        startResumePolling()
        nativeStartResumeWatch()
      }
      // 延迟获焦（或被拒但仍在等待）：系统说「稍后给焦点」。
      // 若正处于自动续播场景，必须挂上兜底重试——对方若一直不放弃焦点，
      // 系统的 AUDIOFOCUS_GAIN 回调就永远不来，等待会变成死路。
      // 这里统一在 playAudio 内部收口：本函数既可能被续播流程直接调用，
      // 也可能被 store.isPlaying 的监听器调用，两条路径都要能兜住。
      // 【1.7.2】手动点播放遇到延迟获焦同样要挂重试：原生侧在「对方已静默」时
      // 会丢弃陈旧的延迟请求重新申请，网页这边必须再问一次才能拿到 GRANTED。
      waitingForFocus = true
      scheduleResumeWaitRetry()
      return 'waiting'
    }
    nativeAudioFocusGranted = true
    // 焦点已到手：不再需要「等焦点」的兜底重试
    waitingForFocus = false
  }
  // 等待焦点期间用户可能已暂停或切歌，不能再把旧请求恢复出声。
  if (seq !== loadSeq || (!store.isPlaying && !resumeAfterInterruption)) return 'cancelled'
  try {
    await audio.play()
    return 'playing'
  } catch (e) {
    // 【修复】AbortError 表示 play() 被随后的 pause()/load() 打断（起播瞬间被其他应用
    // 或焦点交接暂停），播放地址本身没有问题。原实现一律当成 failed，调用方会把
    // isPlaying 置回 false 并重新取址重载；而 play() 的 rejected 回调先于 pause 事件到达，
    // 等真正的 pause 事件到来时已「不想播放」，中断就这样被丢弃。
    // 这里单独标记为 interrupted，交给随后的 pause 事件走中断续播。
    return e && e.name === 'AbortError' ? 'interrupted' : 'failed'
  }
}

// 音频真正开始播放：以媒体元素为准纠正 UI，并确认自动续播已经稳定成功
function onAudioPlay() {
  if (!audio || !store.currentSong || audio.ended) return
  // 【修复】play 事件是异步派发的：play() 之后紧跟 pause()（快速点暂停、切歌拆台）时它仍会
  // 补发，而此时媒体其实已经暂停。照常处理会把 isPlaying 置回 true，等于把刚做的暂停重新
  // 拉起播放，这种过期事件直接忽略。
  if (audio.paused) return
  // 媒体确实起播：此前「程序主动暂停」的一次性抵消标记已无意义，立即复位。
  // 该标记原本只靠随后的 pause 事件或 setTimeout(0) 复位；切歌时 pause 事件可能被 load()
  // 取消，而后台 WebView 的定时器又被节流，标记会长时间残留，把之后真实的中断 pause 事件
  // 当成主动暂停吞掉，表现为被打断后不自动续播。
  intentionalPausePending = false
  if (!store.isPlaying) store.isPlaying = true
  // 媒体确实起播：等焦点的兜底重试使命完成
  waitingForFocus = false
  // 媒体确实起播：原生看门狗的使命（等待打断方结束）已经完成，立刻停掉。
  // 不能等下面的 800ms 稳定期——后台时该定时器会被 Chromium 节流到秒级甚至分钟级，
  // 看门狗会在这段时间里反复向网页派发恢复指令，白白消耗 IPC 与电量。
  // 续播意图本身仍由下面的稳定期负责清除（避免刚恢复就再次被打断时过早判定成功）。
  if (resumeAfterInterruption && isNativeApp()) nativeStopResumeWatch()
  if (resumeAfterInterruption && !resumeStableTimer) {
    // 焦点刚恢复时 play 可能立刻再次被打断，延迟确认，避免过早清除重试标记
    resumeStableTimer = setTimeout(() => {
      resumeStableTimer = null
      if (audio && !audio.paused && !audio.ended && store.currentSong) {
        clearInterruptionResume()
        store.isPlaying = true
        store.persistPlayback()
        pushNativeState()
      }
    }, 800)
  }
  pushNativeState()
}

// 电话/其他应用夺走音频焦点时，WebView 会暂停媒体元素但未必修改 Pinia 状态。
// 这里监听真实 pause 事件，立即把 UI 和 Android 通知改为暂停，并保留断点等待自动续播。
function onAudioPause() {
  if (!audio) return
  if (intentionalPausePending) {
    intentionalPausePending = false
    return
  }
  // 显式播放后极短时间内被暂停：先当作焦点交接处理，确认系统里没有别的播放器
  // 或通话后无痕重试一次。耳机断开会先清掉保护窗口，不会被这里救回来。
  const recoverable = (otherPlaying) => isStartupPauseRecoverable({
    now: Date.now(), until: explicitPlayUntil,
    interruptionPending: resumeAfterInterruption, wantsPlay: store.isPlaying,
    ended: !!audio.ended, error: !!audio.error, otherPlaying
  })
  if (!explicitPlayRetried && recoverable(false)) {
    explicitPlayRetried = true
    nativeIsOtherAppPlaying().then(other => {
      // 【修复】不满足重试条件（多半是确有其他应用在出声）时是真实打断，不能直接返回。
      // 原实现到此就结束：既不保存续播意图也不启动看门狗，媒体已停而界面仍显示播放中，
      // 对方结束后不会自动续播，通知栏按钮再点一次也只是把它翻成暂停。
      if (!recoverable(!!(other && other.playing))) {
        explicitPlayUntil = 0
        handleInterruptedPause()
        return
      }
      explicitPlayUntil = 0
      const seq = loadSeq
      playAudio().then(status => {
        if (seq === loadSeq && status === 'playing') pushNativeState()
      })
    })
    return
  }
  explicitPlayUntil = 0
  handleInterruptedPause()
}

// 【修复】非用户主动的 pause 事件统一收口：保存断点、建立续播意图，再走门控续播。
// 任何「不是用户暂停」的 pause 都必须走到这里，否则会留下
// 「媒体已停、既不出声也没有任何等待/重试」的状态，后台只能切回 App 手动恢复。
function handleInterruptedPause() {
  // 媒体元素被系统暂停时 Pinia 可能仍为 true；以真实 pause 事件为准立即同步 UI 与通知
  if (!markPlaybackInterrupted()) return
  console.log('[hutao] 媒体被打断，建立续播意图')
  // 不按缓存的「是否临时丢焦」决定续播还是放弃（见 nativeFocusRequestSeq 处说明）：
  // 一律进入门控续播——对方仍在出声就等待，对方已停才续播，通话中不会抢声音。
  if (isNativeApp()) resumeInterruptedAudio()
  else scheduleInterruptionResume()
}

// 等待其他应用停止出声的轮询：每秒查一次系统真实播放状态，对方结束即自动续播。
// 为什么轮询而不是等焦点回调：vivo 等厂商会冻结后台进程，音频焦点的 GAIN 回调
// 可能在冻结期间丢失；且本应用正常播放期间焦点条目会被 Chromium 接管（打断时被
// 打断方顶掉），打断方释放焦点后系统不会再通知本应用，轮询是前台阶段唯一可靠的触发源。
// App 切后台时轮询自动停止（冻结环境下定时器也不会执行），回前台由 onWindowFocus 再检查。
function startResumePolling() {
  if (resumePollTimer) return
  resumePollTicks = 0
  resumePollTimer = setInterval(() => {
    if (!resumeAfterInterruption || document.hidden || !audio
        || (!audio.paused && !audio.ended)) {
      // 意图被清除/切后台/媒体已在播（Chromium 自动续播）：轮询完成使命
      stopResumePolling()
      return
    }
    // 达到上限：停止轮询，保留续播意图，交给用户手动播放或下次回前台检查
    if (++resumePollTicks > RESUME_POLL_MAX_TICKS) {
      stopResumePolling()
      return
    }
    nativeIsOtherAppPlaying().then(other => {
      if (!resumeAfterInterruption) return
      if (other && other.playing) return
      stopResumePolling()
      resumeInterruptedAudio()
    })
  }, 1000)
}

// 按递增间隔重试续播：仅网页端在焦点事件缺失时兜底；原生端必须等 AudioManager 明确归还焦点
function scheduleInterruptionResume() {
  if (!resumeAfterInterruption || resumeRetryTimer || resumeStableTimer) return
  if (isNativeApp() || document.hidden || resumeRetryAttempt >= RESUME_MAX_ATTEMPTS) return
  const delay = RESUME_RETRY_DELAYS[Math.min(resumeRetryAttempt, RESUME_RETRY_DELAYS.length - 1)]
  resumeRetryTimer = setTimeout(() => {
    resumeRetryTimer = null
    resumeInterruptedAudio()
  }, delay)
}

/**
 * 「等系统归还焦点」的兜底重试。
 *
 * 为什么需要：playAudio() 返回 waiting（系统说「稍后给你焦点」）后，前端只能干等系统的
 * AUDIOFOCUS_GAIN 回调。但焦点归还是有条件的——对方必须**放弃**焦点；若对方只是暂停却仍
 * 持有焦点（不少视频/音乐应用暂停后仍占着焦点），系统不会归还，等待就变成了死路，
 * 表现为「被其他 app 打断后再也恢复不了播放，必须切回 App 手动点」。
 * 这里定时重新走一次门控：确认对方确实不出声了就重新申请焦点并播放。
 */
function scheduleResumeWaitRetry() {
  if (resumeWaitTimer) return
  resumeWaitTimer = setTimeout(() => {
    resumeWaitTimer = null
    // 续播意图已被清除（用户暂停/切歌）且不是「手动点播放等焦点」：不必再试
    if (!resumeAfterInterruption && !waitingForFocus) return
    // 媒体已经在播说明已经恢复，不必重试
    if (audio && !audio.paused && !audio.ended && !audio.error) {
      waitingForFocus = false
      return
    }
    if (resumeWaitRetries >= RESUME_WAIT_MAX_RETRIES) {
      // 反复拿不到焦点：网页侧不再自己重试（继续重试只是在反复读同一个陈旧状态），
      // 把原生看门狗留着兜底——它会在对方真正静默后再次派发恢复指令，
      // 且原生侧的「焦点保鲜」会在通道空闲时丢弃陈旧请求重新申请焦点。
      console.log('[hutao] 等待焦点重试次数用尽，交给原生看门狗兜底')
      waitingForFocus = false
      nativeStartResumeWatch()
      return
    }
    resumeWaitRetries++
    if (resumeAfterInterruption) {
      resumeInterruptedAudio(true)
    } else {
      // 手动点播放被系统延迟授予：重新走一次发声入口。
      // 原生侧此时会做「焦点保鲜」——确认系统里已无人出声就丢弃陈旧的延迟请求
      // 并重新申请，通道空闲时立刻拿到 GRANTED，媒体随即出声。
      const seq = loadSeq
      playAudio().then(status => {
        if (seq === loadSeq && status === 'playing') waitingForFocus = false
      })
    }
  }, RESUME_WAIT_RETRY_MS)
}

// 从保存的断点继续播放。恢复前先做安全检查：系统里是否还有其他应用在出声？
// 原因：vivo 等厂商会冻结后台进程，音频焦点的 GAIN 回调可能丢失，"已获焦"标志过期不可信；
// 若此时还有通话/视频在播就贸然申请焦点，会把对方打断。因此：
// - 没有其他应用出声 → 焦点冲突事实上已消失，立即续播（同时纠正过期的 granted 标志）；
// - 仍有应用在出声 → 保持暂停，由原生看门狗每秒查询，对方结束并静默 5 秒后自动续播
//   （前台可见时 JS 轮询并行工作，响应更快；切后台后只有原生看门狗能继续运行）。
// 注意：这里不再拦截 document.hidden——切后台后自动续播正是需求本身，
// 播放安全性由门控检查（isOtherAppPlaying）保证，与页面可见性无关。
// focusReturned：本次续播由「焦点已归还」的回调触发——原生看门狗已确认对方静默满 5 秒，
// 或系统在通话结束后归还了焦点。只有这种情况下的查询超时才按「对方已停」处理，见下方门控处。
// 恢复尝试是否已在进行中。
// 【1.7.4 新增】原生侧在等待/交接期间会连续派发「已获焦」回调与「媒体已停止」指令，
// 每次都进来重试会互相作废（playAudio 用序号丢弃在途请求），结果每次都是 stale、
// 声音始终起不来。这里限制同一时间只跑一轮恢复。
let resumeInFlight = false

async function resumeInterruptedAudio(focusReturned = false) {
  // 已有恢复尝试在跑：不重复发起，避免与在途请求互相作废
  if (resumeInFlight) return
  resumeInFlight = true
  try {
    await doResumeInterruptedAudio(focusReturned)
  } finally {
    resumeInFlight = false
  }
}

// 真正的中断续播流程（由 resumeInterruptedAudio 加锁调用）
async function doResumeInterruptedAudio(focusReturned = false) {
  if (!resumeAfterInterruption || !audio || !store.currentSong) return
  // 媒体已经在播就不必再恢复：可能是 Chromium 在焦点归还后自动续播，或上一轮恢复已成功。
  // 此时若再走 playAudio 重新申请原生焦点，会把 Chromium 刚拿到的焦点顶掉，
  // 系统随即把刚恢复的媒体元素又暂停，形成"恢复→马上暂停"的振荡。这里只纠正 UI 即可。
  if (audio.src && !audio.paused && !audio.ended && !audio.error) {
    if (!store.isPlaying) store.isPlaying = true
    return
  }
  if (isNativeApp()) {
    // 【修复】门控查询带超时兜底：进程被厂商冻结再解冻的窗口里，原生回包可能到不了网页，
    // 原先的 Promise 会永远不结束，续播就卡死在这一行。超时后的取值分两种：
    // 焦点已归还的回调入口按「对方已停」（看门狗已确认静默，正是要在这个窗口里把播放拉起来）；
    // 其余入口按「对方仍在播」保守等待，之后交给看门狗。
    const other = await nativeIsOtherAppPlaying(!focusReturned)
    // 等待期间续播意图可能已被清除（用户暂停/切歌/播完）
    if (!resumeAfterInterruption) return
    // 【修复】等待期间媒体可能已被另一条路径拉起（看门狗、轮询、通知栏播放与本函数并发）。
    // 此时再走 playAudio 会重新申请焦点，把 Chromium 刚拿到的焦点顶掉，
    // 刚恢复的媒体随即又被系统暂停，所以这里与函数入口一样再确认一次。
    if (audio.src && !audio.paused && !audio.ended && !audio.error) return
    console.log('[hutao] 续播门控检查：对方仍在出声 =', !!(other && other.playing))
    if (other && other.playing) {
      nativeAudioFocusGranted = false
      startResumePolling()
      // 原生看门狗：切后台后 JS 轮询会被节流停摆，由原生 Handler 接管等待
      nativeStartResumeWatch()
      return
    }
    nativeAudioFocusGranted = true
  }
  resumeRetryAttempt++
  if (audio.error || !audio.src) {
    loadSong(store.currentSong, {
      resumeTime: store.currentTime,
      autoplay: true,
      forceRefresh: true
    })
    return
  }
  resumeAudio()
  if (store.isPlaying) {
    playAudio().then(status => {
      console.log('[hutao] 续播尝试结果 =', status)
      // 'waiting'（延迟获焦）的兜底重试已在 playAudio 内部统一挂好，这里不重复处理
      if (status !== 'failed' || !resumeAfterInterruption) return
      store.isPlaying = false
      pushNativeState()
      // 恢复失败（如网络抖动）：重新拉起原生看门狗，等条件满足后再试；
      // 网页端用有界重试兜底。
      nativeStartResumeWatch()
      scheduleInterruptionResume()
    })
  } else {
    // 交给 isPlaying 监听统一发起播放，避免焦点回调与监听器重复调用 play。
    store.isPlaying = true
  }
}

// 媒体真实暂停后保存断点并标记续播；不主动调用 pause，避免与系统焦点交接互相触发
function markPlaybackInterrupted() {
  if (!audio || !store.currentSong || audio.ended || audio.error) return false
  // 用户主动暂停后即使收到焦点回调也不能被重新标记为“待续播”；加载中则允许保留续播意图。
  if (!store.isPlaying && !resumeAfterInterruption) return false
  store.currentTime = audio.currentTime
  resumeAfterInterruption = true
  // 新一轮中断：重置「等焦点」的重试预算
  resumeWaitRetries = 0
  if (resumeStableTimer) {
    clearTimeout(resumeStableTimer)
    resumeStableTimer = null
  }
  if (store.isPlaying) store.isPlaying = false
  store.persistPlayback()
  pushNativeState()
  return true
}

// 原生焦点变化回调：来源是系统音频焦点回调，或原生续播看门狗（对方静默满 5 秒后派发）。
// 焦点回调不等于媒体中断：Chromium 自己也会申请焦点，加载/起播阶段插件会收到一次「假丢失」
// （起播/续播瞬间 Chromium 再申请焦点并把原生侧请求顶掉），只有真实 pause 事件才代表被打断。
function onNativeAudioFocusChange(change) {
  const granted = typeof change === 'object' && change !== null ? !!change.granted : !!change
  // 【1.7.4 修复】只有「丢焦」才作废在途的播放请求。
  // 原实现对任何焦点回调都递增 nativeFocusRequestSeq，结果原生侧成串派发
  // 「已获焦」回调时（看门狗等待、焦点交接会连续派发），
  // 在途的 playAudio 全被判成 stale 丢弃，音频始终起不来：
  // 界面/通知显示「播放中」但没有声音，通知栏再点播放也只会被翻成暂停，
  // 必须切回 App 由 onWindowFocus 重新拉起 —— 正是「按播放没反应、切回 App 才继续」。
  // 丢焦仍然要作废：焦点已被收回，此时发声会立刻被系统再次暂停。
  if (!granted) nativeFocusRequestSeq++
  nativeAudioFocusGranted = granted
  console.log('[hutao] 收到原生焦点回调 granted =', granted)
  // 丢焦时也刷新通知：此刻的播放态以 pause 事件同步过的 store 为准
  if (!granted) pushNativeState()
  // 「想播但媒体已停」统一建立续播意图并交给门控续播，获焦与丢焦两种回调共用：
  // - 获焦：延迟获焦可能发生在首次播放阶段，此时没有 pause 事件，但 store 仍希望播放；
  // - 丢焦：上面的序号已让在途的 playAudio 作废（返回 stale）。若丢焦发生在
  //   「已申请焦点、还没调用 play()」的窗口内（被其他应用抢先），不会再有任何一方发起播放，
  //   界面却显示播放中；原实现在这种时候还会把续播意图清掉，只能切回 App 手动恢复。
  //   这里接手后是否真的出声仍由 resumeInterruptedAudio 的门控决定：对方还在出声就只是等待。
  // 用 markPlaybackInterrupted 建立意图：它会把界面与通知同步为暂停，等待期间不残留「播放中」。
  if (!resumeAfterInterruption && audio && audio.paused && !audio.ended && !audio.error
      && audio.src && store.currentSong) {
    markPlaybackInterrupted()
  }
  if (!resumeAfterInterruption) return
  // 不再因页面在后台而拦截：切后台后"对方结束即自动续播"正是需求本身，
  // 播放安全性由 resumeInterruptedAudio 里的门控检查（isOtherAppPlaying）保证。
  resumeRetryAttempt = 0
  // 走到这里说明本轮回调是「焦点已归还」（原生看门狗确认静默，或系统归还焦点）：
  // 让门控查询超时时按「对方已停」处理，见 resumeInterruptedAudio
  resumeInterruptedAudio(granted)
}

// App 恢复前台时优先处理音频中断；visibilitychange/focus/pageshow 三种信号互为补充
function onWindowFocus() {
  if (!audio || document.hidden) return
  if (resumeAfterInterruption) {
    // 真正重新获得前台焦点后重置退避，确保长时间电话结束后能立即重试
    resumeRetryAttempt = 0
    resumeInterruptedAudio()
    return
  }
  if (store.isPlaying && audio.paused && !audio.ended && !audio.error && audio.src) {
    // 兜底：系统暂停事件丢失时，先建立统一的中断标记，再受原生焦点门禁控制续播。
    if (markPlaybackInterrupted()) resumeInterruptedAudio()
  }
}

function onVisibilityChange() {
  if (!audio) return
  if (document.hidden) {
    // 切到后台立即落盘进度，WebView 随后被系统回收也能恢复。
    store.currentTime = audio.currentTime
    store.persistPlayback()
    return
  }
  resumeAudio()
  // 与 focus/pageshow 共用同一恢复入口，避免绕过焦点门禁直接调用 play。
  onWindowFocus()
}

// 页面隐藏/卸载前保存进度；网络恢复时若正在播放但音频已失效，重新取址续播。
function saveProgressOnHide() {
  if (!audio) return
  store.currentTime = audio.currentTime
  store.persistPlayback()
}

function onNetworkOnline() {
  if (!audio || !store.isPlaying || !store.currentSong) return
  if (audio.error || !audio.src || audio.readyState === 0) {
    loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
  }
}

function updateLyrics() {
  store.currentTime = audio.currentTime
  // 顺带把播放进度同步给 Android 通知栏（nativeUpdateState 内部按签名节流，约 15 秒一次）
  pushNativeState()
  // 每 5 秒落盘一次进度，兼顾后台被回收后的续播精度与 localStorage 写入频率。
  const now = Date.now()
  if (now - lastPersistAt > 5000) {
    lastPersistAt = now
    store.persistPlayback()
  }
  if (!parsedLyrics.value.length) return
  const t = audio.currentTime
  let idx = -1
  for (let i = parsedLyrics.value.length - 1; i >= 0; i--) {
    if (t >= parsedLyrics.value[i].time) { idx = i; break }
  }
  if (idx !== store.currentLyricIndex) {
    store.currentLyricIndex = idx
    if (idx >= 0) {
      nextTick(() => {
        lyricActiveEl.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    }
  }
}

function onEnded() {
  // 自然结束不是焦点中断，先清掉续播任务，避免 ended 后又被自动拉回播放
  clearInterruptionResume()
  // 单曲循环只重置进度；其他模式先明确通知系统“已结束”，再决定是否自动切下一首。
  // 不能只依赖 isPlaying：自然结束时它可能仍为 true，必须结合 audio.ended 推送停止态。
  store.currentTime = store.duration
  if (store.playMode === 'loop') {
    audio.currentTime = 0
    store.isPlaying = true
    pushNativeState()
    // 单曲循环重新发声也必须服从焦点门禁；失败时由统一入口把 UI 拉回暂停。
    playAudio().then(status => {
      if (status === 'failed') store.isPlaying = false
    })
  } else {
    store.isPlaying = false
    pushNativeState()
    store.persistPlayback()
    // 单曲循环由 loop 模式负责；顺序/随机列表只有一首时自然结束应停止，不能把同一首当“下一首”
    if (store.playlist.length > 1) store.playNext()
  }
}

// 预取下一首播放地址：后台切歌时不发起网络请求，直接秒切，规避手机浏览器后台 JS 冻结
// 同时缓存代理地址与直链：直链负责秒开，代理负责兜底。
// CDN 直链带时效签名，缓存超过 5 分钟视为过期，播放时重新取址，避免长时间后台后下一首也放不出。
// 缓存按音质隔离：用户中途切了音质，旧音质的地址不能拿来播。
const NEXT_URL_TTL = 5 * 60 * 1000
const nextUrlCache = { id: null, quality: '', url: '', directUrl: '', availableQualities: null, cachedAt: 0 }

// 取走后台预取好的播放地址：歌曲对得上、音质一致、且未过期才作数。
// 命中后缓存作废，避免下一轮又拿到同一份已经过期的地址。
// @param song 要播的歌曲
// @returns {object|null} { url, directUrl, availableQualities }；未命中返回 null
function takePrefetchedUrl(song) {
  if (!song || nextUrlCache.id !== song.id) return null
  if (nextUrlCache.quality !== quality.value) return null
  if (!nextUrlCache.url || Date.now() - nextUrlCache.cachedAt >= NEXT_URL_TTL) return null
  const hit = {
    url: nextUrlCache.url,
    directUrl: nextUrlCache.directUrl,
    availableQualities: nextUrlCache.availableQualities
  }
  nextUrlCache.id = null
  nextUrlCache.quality = ''
  nextUrlCache.url = ''
  nextUrlCache.directUrl = ''
  nextUrlCache.availableQualities = null
  nextUrlCache.cachedAt = 0
  return hit
}

function getNextSong() {
  // 下一首是哪首由 store 统一预览：随机模式下就是洗牌队列的队首，
  // 预取的歌和实际切到的歌一致（原先预取和切歌各自随机取，几乎永远预取不中）
  return store.peekNextSong()
}

// 预取序号：每次触发预取递增，旧预取返回时序号对不上就丢弃结果，
// 避免「失败提示 2 秒内自动跳歌」与「起播后常规预取」并发时互相覆盖 nextUrlCache
let prefetchSeq = 0

// 起播后后台预取下一首：先准备播放地址（供切歌时无网络请求地解析），再把整曲音频缓存为 blob。
async function prefetchNextUrl() {
  // 每次调用都推进序号：此前在途的旧预取（队列已变/被新预取取代）结果作废
  const seq = ++prefetchSeq
  const next = getNextSong()
  if (!next || next.id === store.currentSong?.id) return
  // 固定本次预取的音质档位：取址与写缓存必须用同一档，避免 await 期间用户切档后缓存混档
  const q = quality.value
  // 本地歌曲播放时直接解析文件/blob，无需网络预取
  if (next.local) return

  if (next.audioUrl || next.sourceUrl) {
    // 自带直链的歌曲（抖音/汽水）无法通过后端刷新，跳过地址预取，但仍可整曲预缓存。
    prefetchNextAudio(next, q)
    return
  }
  // 地址缓存有效时直接复用；prefetchNextAudio 内部按 id+音质去重，不会重复下载整曲。
  if (nextUrlCache.id === next.id && nextUrlCache.quality === q
      && Date.now() - nextUrlCache.cachedAt < NEXT_URL_TTL && nextUrlCache.url) {
    prefetchNextAudio(next, q, {
      url: nextUrlCache.url,
      directUrl: nextUrlCache.directUrl
    }, nextUrlCache.availableQualities)
    return
  }
  try {
    // 一并探测可用音质：切歌时直接复用这份结果，省掉切歌瞬间的一次探测往返。
    const res = await getSongUrl(next, q, true)
    // 返回时复核：序号已更新（有更新的预取）或下一首已换人（电台续拉/跳歌）→ 旧结果作废
    if (seq !== prefetchSeq || getNextSong()?.id !== next.id) return
    // 只在成功时同时写 id 与 url：失败时若单独清 url 会把上一轮有效缓存作废（原实现的笔误）
    if (res.url) {
      nextUrlCache.id = next.id
      nextUrlCache.quality = q
      nextUrlCache.url = res.url
      nextUrlCache.directUrl = res.directUrl || ''
      nextUrlCache.availableQualities = res.availableQualities || null
      nextUrlCache.cachedAt = Date.now()
    }
  } catch { /* 预取失败不影响正常播放 */ }
  if (seq !== prefetchSeq) return
  // 地址预取完成后立刻用同一份地址后台下载音频，省去再次解析的往返。
  if (nextUrlCache.id === next.id && nextUrlCache.quality === q) {
    prefetchNextAudio(next, q, {
      url: nextUrlCache.url,
      directUrl: nextUrlCache.directUrl
    }, nextUrlCache.availableQualities)
  }
}

// 媒体会话：锁屏/通知栏显示歌曲信息与播放控制，也是 iOS Safari 后台持续播放的必要条件
function setupMediaSession() {
  if ('mediaSession' in navigator) {
    const update = () => {
      if (!store.currentSong) return
      const cover = store.currentSong.cover
      navigator.mediaSession.metadata = new MediaMetadata({
        title: store.currentSong.title || '未知歌曲',
        artist: store.currentSong.artist || '未知歌手',
        album: store.currentSong.album || '胡桃音悦',
        artwork: cover ? [{ src: toAbsolute(cover), sizes: '512x512', type: 'image/jpeg' }] : []
      })
      navigator.mediaSession.playbackState = store.isPlaying ? 'playing' : 'paused'
    }
    try {
      // 【1.7.4】播控按「目标状态」执行，不再简单翻转播放标志。
      // 原因：播放标志与媒体元素真实状态可能不同步（例如系统暂停了媒体但没派发 pause 事件），
      // 这时按播放键若只翻转标志，就会把「播放」翻成「暂停」，表现为按了没反应；
      // 而切回页面时 onWindowFocus 会按真实状态自动续播，于是又出现
      // 「任务栏按播放没用、切到 App 才继续播」的现象。
      // 这里与原生通知栏命令共用同一套判定（以媒体元素真实状态为准）。
      navigator.mediaSession.setActionHandler('play', () => handlePlayPauseCommand('play'))
      navigator.mediaSession.setActionHandler('pause', () => handlePlayPauseCommand('pause'))
      navigator.mediaSession.setActionHandler('nexttrack', () => store.playNext())
      navigator.mediaSession.setActionHandler('previoustrack', () => store.playPrev())
    } catch { /* 个别平台不支持个别 action，忽略 */ }
    // cover 也要进依赖：设备媒体库的封面是异步回填的，歌曲对象不变但封面变了，
    // 不监听这个属性锁屏/媒体会话的 artwork 不会刷新
    watch(() => [store.currentSong, store.currentSong?.cover, store.isPlaying], update)
  }
  // Android 原生播控桥：Capacitor 的 WebView 不桥接 mediaSession，
  // 需要把同样的状态推给前台服务，才能显示带 上一首/播放暂停/下一首 的 MediaStyle 通知
  setupNativeMedia()
}

// 把当前歌曲与播放状态推给 Android 通知栏（nativeUpdateState 内部按内容签名节流，可高频调用）
function pushNativeState() {
  const song = store.currentSong
  nativeUpdateState({
    title: song ? song.title || '未知歌曲' : '',
    artist: song ? song.artist || '未知歌手' : '',
    album: song ? song.album || '胡桃音悦' : '',
    cover: song && song.cover ? toAbsolute(song.cover) : '',
    playing: store.isPlaying,
    // audio.ended 才能区分“自然播完”和“用户暂停”，原生据此切 STOPPED/PAUSED 及状态栏图标
    ended: !!audio?.ended,
    // 被系统打断、正等着自动续播：原生据此判断「用户还想听歌」，
    // 后台时保持出声防止被国产 ROM 冻结进程（冻结会抢在 pause 事件之前，网页就收不到中断信号了）
    interrupted: resumeAfterInterruption,
    // 【1.7.5 新增】真实出声状态：与「界面播放标志」分开报。
    // 后台久置时 WebView 渲染进程可能被冻结，界面显示「播放中」但实际一点声音都没有；
    // 原生侧靠这个字段判断「用户点了播放到底有没有响」，没响就把 App 拉回前台唤醒渲染进程。
    audible: isMediaPlaying(),
    // 元数据未就绪时 audio.currentTime 还是 0，用已恢复的 store.currentTime 兜底，
    // 避免通知栏/锁屏在后台恢复瞬间把进度显示成 0。
    position: audio && audio.readyState > 0 ? audio.currentTime : store.currentTime,
    // 总时长（秒）：原生用它填 MediaMetadata 的 DURATION，锁屏进度条与 vivo 原子岛才能显示总时长
    // store.duration 来自 audio.duration，metadata 未就绪时是 NaN/Infinity，由 nativeMedia 过滤
    duration: store.duration
  })
}

/**
 * 耳机 / 蓝牙断开：按「用户主动暂停」处理，绝不按「被其他应用临时打断」处理。
 *
 * 根因：onAudioPause 会把任何媒体 pause 事件都建立成「待自动续播」的中断意图，
 * 原生还有 5 秒静默看门狗；系统因拔耳机暂停媒体后，这套机制会在几秒内把音乐
 * 又从扬声器放出来，用户看到的就是「耳机断了 App 还在播」。所以这里必须先
 * clearInterruptionResume() 掐断续播链路，再走用户主动暂停路径落盘并释放焦点。
 */
function handleHeadsetDisconnect() {
  if (!store.currentSong && !resumeAfterInterruption) return
  clearInterruptionResume()
  // isPlaying 为真时走 togglePlay：它的 watch 会同步释放原生焦点、暂停媒体并落盘；
  // 为假（例如系统已先暂停媒体、前端刚建立续播意图）时不能 toggle，否则会翻成播放，
  // 需按用户主动暂停收尾，避免残留的音频焦点请求挡住下一次手动播放。
  if (store.isPlaying) {
    store.togglePlay()
  } else {
    if (audio && !audio.paused) pauseAudioInternally()
    if (isNativeApp()) nativeSetPlaybackActive(false)
    store.persistPlayback()
  }
  pushNativeState()
  // 通知原生解除自动续播抑制（旧版 APK 无此方法时 nativeMedia 内部静默跳过）
  nativeClearHeadsetPause()
}

/**
 * 原生侧确认「系统里已经没有任何媒体在出声」，但本应用仍处于「用户想听歌」状态。
 *
 * 触发来源：原生后台监督器。国产 ROM 会在 App 静默后用 cgroup 冻结进程，冻结可能抢在
 * WebView 派发「媒体被暂停」的 pause 事件之前——网页侧完全不知情，
 * 「检测中断 → 建立续播意图 → 门控续播」那条链路根本没机会跑。
 * 原生侧能独立判断「我们还想听歌，但系统里已经没人出声」，所以由它来兜底。
 *
 * 处理：不管媒体元素自称什么状态，都强制走一次「重新出声」：
 * - 元素已是暂停态：走正常的中断续播路径；
 * - 元素自称在播（Chromium 只挂起了输出、没把元素置为 paused）：play() 对「在播」的
 *   元素是空操作（不会重新出声），必须先 pause 再 play。
 */
function handleNativeMediaStopped() {
  if (!store.currentSong || !audio) return
  // 用户已主动暂停或切歌：不打扰
  if (!store.isPlaying && !resumeAfterInterruption) return
  console.log('[hutao] 收到原生「媒体已停止」通知，强制恢复播放')
  const claimsPlaying = !!(audio.src && !audio.paused && !audio.ended && !audio.error)
  if (claimsPlaying) {
    // Chromium 只挂起输出、没把元素置为 paused 时，play() 对「在播」的元素是空操作，
    // 必须先暂停再播。这里同步重播、不用 setTimeout 延后——后台久置时网页定时器
    // 被冻结，延后的重播永远排不上队，刚恢复的声音会被自己掐断，
    // 表现为「按播放键响一下就没声」。
    resumeAfterInterruption = true
    pauseAudioInternally()
    const seq = loadSeq
    playAudioDirectly().then(status => {
      if (seq !== loadSeq) return
      if (status === 'playing') {
        resumeAfterInterruption = false
        pushNativeState()
      }
    })
    return
  }
  // 媒体确实已暂停，但网页侧明确想播：直接重新起播。
  // 不能走门控续播——它要先等原生回答「别人是否在出声」，而后台久置时那个回包
  // 与它的超时兜底都指望不上，等下去只会一直不出声。
  if (store.isPlaying) {
    resumeAfterInterruption = false
    const seq = loadSeq
    playAudioDirectly().then(status => {
      if (seq === loadSeq && status === 'playing') pushNativeState()
    })
    return
  }
  // 正常路径：媒体确实已暂停，建立续播意图并走门控续播
  if (!markPlaybackInterrupted()) return
  resumeInterruptedAudio(true)
}

// 注册原生命令入口：通知按钮/锁屏/线控/耳机断开由原生 eval 回调到这里，交给 store 执行真正的播控
function setupNativeMedia() {
  registerNativeMediaCommands((cmd, arg) => {
    // 焦点回调由原生直接通知，处理函数内部已同步 UI/通知，不能再走后面的旧状态推送。
    if (cmd === 'audioFocusChange') {
      onNativeAudioFocusChange(arg)
      return
    }
    // 耳机断开是独立语义：清续播意图 + 用户主动暂停，处理完立即返回
    if (cmd === 'headsetDisconnect') {
      handleHeadsetDisconnect()
      return
    }
    // 原生确认「系统里已无任何媒体出声」：强制重新出声（网页可能压根没收到 pause 事件）
    if (cmd === 'mediaStopped') {
      handleNativeMediaStopped()
      return
    }
    switch (cmd) {
      case 'play':
      case 'pause':
      case 'playPause':
        handlePlayPauseCommand(cmd)
        break
      case 'next':
        store.playNext()
        break
      case 'prev':
        store.playPrev()
        break
      default:
        // seek / 未知命令暂不支持（歌词点击跳转由界面操作），忽略即可
        break
    }
    // 命令落地后立即同步一次状态，保证通知栏按钮图标与实际播放一致
    pushNativeState()
  })
  // 切歌/播放暂停/时长就绪都是关键状态变化，立即刷新通知（进度由 timeupdate 顺带低频同步）
  // duration 入 watch：audio loadedmetadata 后原生才拿得到总时长，锁屏进度条与原子岛需要它
  // cover 进依赖：设备歌曲封面异步回填后按 id patch 进队列/当前歌曲，
  // 歌曲引用没变，不监听 cover 通知栏与锁屏就不会换成真封面（nativeUpdateState 内部有签名节流）
  watch(() => [store.currentSong, store.currentSong?.cover, store.isPlaying, store.duration], pushNativeState)
  // 歌词页设置面板切换「原子岛」开关后广播该事件：开关值已进入推送签名，立即重推即可生效
  window.addEventListener('hutao-native-refresh', pushNativeState)
  pushNativeState()
}

// 切歌异步令牌：loadSong 内有多个 await（取播放地址/歌词），
// 慢请求返回时用户可能已切到其他歌/歌单；每次加载递增令牌，await 后校验令牌已变即丢弃过期结果。
let loadSeq = 0
// 网页版本地歌曲的 blob 地址：切歌时回收上一个，避免内存堆积
let localBlobUrl = ''

// 同步可用音质列表，并把当前音质档位对齐到实际可用档（只改状态，不发请求）。
// 整曲 blob / 后台预取地址都是「按请求时的档位取好、服务端不支持已自动回落」的结果，
// 命中它们时直接播即可，但菜单与 quality.value 必须跟着降到实际可用档，
// 否则会出现「标着无损、播的是标准」的错位，且下次切歌仍按不可用档位缓存。
// @param list 可用音质档位列表；为空时不改动
// @returns {boolean} 是否因当前档位不可用而改了 quality.value（调用方若手里是未取好的地址，需按新档重取）
function applyAvailableQualities(list) {
  if (!list?.length) return false
  availableQualities.value = list
  if (list.includes(quality.value)) return false
  const prefer = ['lossless', 'high', 'standard'].find(q => list.includes(q))
  if (!prefer || prefer === quality.value) return false
  quality.value = prefer
  return true
}

// 加载/重建当前歌曲的音频源。
// resumeTime：后台恢复或失败重试时续播的秒数；autoplay：是否立即出声；
// forceRefresh：忽略自带直链/预取缓存，重新向后端取址，解决长时间后台后 CDN 签名过期；
// resolveRetries：单次取址失败后的重试次数（默认 1；断线重连路径传 0，避免与重连预算相乘）。
async function loadSong(song, { resumeTime = 0, autoplay = true, forceRefresh = false, resolveRetries = 1 } = {}) {
  if (!audio) return
  const seq = ++loadSeq
  if (playFailedTimer) { clearTimeout(playFailedTimer); playFailedTimer = null }
  playFailedToast.value = false
  store.showLyricsPanel = false
  store.rawLyrics = ''
  store.rawTransLyrics = ''
  store.currentLyricIndex = -1
  downloadUrl.value = ''
  // 先停掉旧音频并清空 src，中断旧歌缓冲，避免恢复/暂停后再播时把旧歌播出来。
  pauseAudioInternally()
  audio.removeAttribute('src')
  audio.load()
  // 旧歌的预缓存 blob 到这里才真正没人用了（媒体元素已换源），此时回收它的内存。
  // 提前回收会让正在播的那份 blob 失效，表现为「歌播到一半突然停住」。
  releaseUsedCache()
  if (localBlobUrl) {
    URL.revokeObjectURL(localBlobUrl)
    localBlobUrl = ''
  }
  fallbackProxyUrl = ''
  fallbackSeq = 0
  cloudRetryPending = false
  store.currentTime = resumeTime
  store.duration = 0
  if (!song) {
    store.isPlaying = false
    store.persistPlayback()
    return
  }

  getFavorites().then(list => {
    if (store.currentSong?.id === song.id) isFav.value = list.some(s => s.id === song.id)
  }).catch(() => {})

  let url = ''
  let direct = ''

  if (song.local) {
    // 本地歌曲：解析磁盘文件（APK）或 IndexedDB blob（网页）地址直接播，不依赖网络取址。
    // forceRefresh 对本地歌同样适用——重新解析一次即可，文件不存在才判失败。
    const localUrl = await resolveLocalPlayUrl(song)
    if (seq !== loadSeq) return
    if (!localUrl) {
      showPlayFailed()
      return
    }
    url = localUrl
    // 网页版 blob 地址用完要回收，避免长时间使用后内存堆积
    if (localUrl.startsWith('blob:')) localBlobUrl = localUrl
    availableQualities.value = ['standard']
  } else {
    const embedded = toAbsolute(song.audioUrl || song.sourceUrl || '')
    const cloud = cloudAudioFor(song, quality.value)

    // 1) 下一首整曲预缓存命中：直接用本地 blob 播放，跳过 CDN 解析与缓冲。
    //    电台连播时下一首几乎都会命中这份缓存。原实现是「先解析地址、再被 blob 覆盖」，
    //    白等一次网络往返（Worker 出口的网易云官方接口常 8s 超时），
    //    表现为「切歌后长时间没声音、然后才突然响起」。
    const cached = !forceRefresh ? getCachedAudioEntry(song, quality.value) : null
    if (cached) {
      url = cached.blobUrl
      direct = ''
      // 只同步菜单与档位：blob 已按原档位下载好，不额外取址
      applyAvailableQualities(cached.availableQualities)
    } else if (cloud && !forceRefresh) {
      // 已固化到服务器：直接加载副本，不再解析会失效的第三方直链。
      // 播放、拖动进度（Range）、下载都由这份副本承担。
      url = cloudAudioUrl(cloud)
      direct = ''
      cloudRetryPending = true
      // 副本只对应固化时的那一档音质，切换到其它档位会重新走解析链并按需再固化
      availableQualities.value = [quality.value]
    } else if (!forceRefresh && embedded) {
      // 歌曲自带直链（抖音/汽水等）：沿用，保持秒开
      url = embedded
    } else {
      // 2) 后台预取的播放地址：命中且未过期就直接用，切歌时不必再等一次取址往返
      const pre = !forceRefresh ? takePrefetchedUrl(song) : null
      if (pre) {
        url = pre.url
        direct = pre.directUrl
        // 只同步菜单与档位：地址已按原档位取好，不额外取址
        applyAvailableQualities(pre.availableQualities)
      } else {
        // 3) 现场取址：恢复/重试时优先重新取址（直链可能已过期），重试次数跟随调用方预算
        const res = await getSongUrl(song, quality.value, true, resolveRetries)
        if (seq !== loadSeq) return
        // 当前档位取不到时按可用档降级，并用新档位重取一次地址
        if (applyAvailableQualities(res.availableQualities || ['standard'])) {
          const r2 = await getSongUrl(song, quality.value, false, resolveRetries)
          if (seq !== loadSeq) return
          url = r2.url
          direct = r2.directUrl
        } else {
          url = res.url
          direct = res.directUrl
        }
      }
      // 后端暂时取不到时，自带直链仍可能有效，作为兜底而不是直接判失败。
      if (!url && embedded) url = embedded
    }
    if (!cloud && url && !direct && url.startsWith('https://') && !url.includes('/api/proxy/')) {
      // 后端未提供 directUrl 但地址本身是 https 跨域直链：包装同源代理作回退。
      direct = url
      url = toProxyFallback(url)
    }
  }
  if (seq !== loadSeq) return
  if (!url) {
    showPlayFailed()
    return
  }

  pauseAudioInternally()
  const playUrl = direct || url
  fallbackProxyUrl = direct && url !== direct ? url : ''
  fallbackSeq = seq
  audio.src = playUrl
  // 续播必须等元数据就绪后再 seek，否则 currentTime 会被媒体重置冲掉。
  if (resumeTime > 0) {
    audio.addEventListener('loadedmetadata', () => {
      if (seq !== loadSeq) return
      const d = audio.duration
      const target = Number.isFinite(d) && d > 0 ? Math.min(resumeTime, Math.max(0, d - 0.25)) : resumeTime
      try { audio.currentTime = target } catch { /* 个别流不支持 seek，忽略 */ }
      store.currentTime = audio.currentTime
    }, { once: true })
  }
  resumeAudio()
  setSpectrumActive(autoplay)
  // 本地歌曲已在「我的-本地音乐」，不再显示下载按钮
  downloadUrl.value = song.local ? '' : ((direct && url) || playUrl)
  if (autoplay) {
    store.isPlaying = true
    const status = await playAudio()
    // 播放被拒绝/失败时把状态置回暂停；若正处于中断续播，保留标记交给焦点恢复重试。
    if (seq === loadSeq && status === 'failed') {
      store.isPlaying = false
      if (resumeAfterInterruption) scheduleInterruptionResume()
    }
  } else {
    store.isPlaying = false
  }
  store.persistPlayback()
  // 每次起播都刷新「下一首」的地址预取与整曲预缓存；切到别的歌后旧缓存会在命中校验时被淘汰。
  prefetchNextUrl()

  // 设备媒体库的歌曲没有平台来源（id 形如 media:123），线上查不到歌词，直接跳过这次请求
  const lrc = song.source === 'device' ? { lyrics: '', transLyrics: '' } : await getLyrics(song)
  if (seq !== loadSeq) return
  if (lrc) {
    store.rawLyrics = lrc.lyrics || ''
    store.rawTransLyrics = lrc.transLyrics || ''
  }
}

watch(() => store.currentSong, (song) => {
  // 用户切歌/清空列表时，上一首的中断续播任务立即失效
  clearInterruptionResume()
  // 换歌即重置「连接断开重连」的预算与续播起点：新的一首歌重新算
  streamRetryAttempt = 0
  streamRetryResumeAt = 0
  if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null }
  loadSong(song, { autoplay: true })
}, { immediate: true })

watch(() => store.isPlaying, (playing) => {
  if (!audio) return
  if (playing) {
    resumeAudio()
    setSpectrumActive(true)
    // 音频源缺失或已报错时，不能只 play()；重新取址并续播，修复后台恢复后点播放无反应。
    if ((!audio.src || audio.error) && store.currentSong) {
      loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
    } else if (audio.src) {
      const seq = loadSeq
      playAudio().then(status => {
        if (seq !== loadSeq || status !== 'failed') return
        store.isPlaying = false
        // 中断续播失败时保留断点等焦点回调/网页重试，不反复重新取地址。
        if (resumeAfterInterruption) {
          scheduleInterruptionResume()
          return
        }
        if (store.currentSong) {
          loadSong(store.currentSong, { resumeTime: store.currentTime, autoplay: true, forceRefresh: true })
        }
      })
    }
  } else {
    // 中断回调会先把 isPlaying 置 false 并设置续播标记，这里不能把它当作用户主动暂停清掉
    if (!resumeAfterInterruption) clearInterruptionResume()
    if (isNativeApp() && !resumeAfterInterruption) nativeSetPlaybackActive(false)
    setSpectrumActive(false)
    pauseAudioInternally()
    store.persistPlayback()
  }
})

watch(() => store.volume, (v) => {
  // 接入 Web Audio 后音量由 GainNode 控制，audio.volume 保持 1（避免双重衰减）
  if (audio && !isGraphActive()) audio.volume = v
  setGraphVolume(v)
})

watch(() => store.seekTime, (t) => {
  if (t >= 0 && audio && audio.src) {
    audio.currentTime = t
    store.currentTime = t
    store.seekTime = -1
  }
})

// 下载当前歌曲到「我的-本地音乐」：与列表下载按钮走同一工具，
// APK 存真实文件、网页版存 IndexedDB 并触发浏览器下载。
const dlBusy = ref(false)
const dlToast = ref('')
let dlToastTimer = null

function showDlToast(msg) {
  dlToast.value = msg
  clearTimeout(dlToastTimer)
  dlToastTimer = setTimeout(() => { dlToast.value = '' }, 2200)
}

async function downloadSong() {
  if (!store.currentSong || dlBusy.value) return
  dlBusy.value = true
  try {
    await downloadSongToLocal(store.currentSong, quality.value)
    store.touchDlVersion()
    showDlToast('已保存到「我的-本地音乐」')
  } catch (e) {
    showDlToast(`下载失败：${e.message || '网络异常'}`)
  } finally {
    dlBusy.value = false
  }
}

// 单曲电台：以当前播放的歌为种子，拉一批相似歌曲接管播放队列
const radioToast = ref('')
let radioToastTimer = null

function showRadioToast(msg) {
  radioToast.value = msg
  clearTimeout(radioToastTimer)
  radioToastTimer = setTimeout(() => { radioToast.value = '' }, 2200)
}

async function onRadio() {
  if (!store.currentSong) return
  // 正在生成电台时不再重复触发（store 侧已按代次丢弃旧请求，这里只是避免无谓的请求）
  if (store.radioLoadingId) return
  // 电台开始后当前播放的歌就是种子歌，标题在播放前先取一份，避免中途切歌导致文案对不上
  const seedTitle = store.currentSong.title
  const res = await store.startRadio(store.currentSong)
  if (res.ok) {
    showRadioToast(`电台已开启 · 基于《${seedTitle}》`)
  } else {
    showRadioToast(res.message || '电台启动失败')
  }
}

// 进度条点击跳转：点击位置转换为播放进度
function seekProgress(e) {
  if (!progressRef.value || !durationSec.value || isDragging.value) return
  const rect = progressRef.value.getBoundingClientRect()
  const pct = (e.clientX - rect.left) / rect.width
  store.currentTime = pct * durationSec.value
  if (audio && audio.src) {
    audio.currentTime = store.currentTime
  }
}

// 进度条拖动：mousedown 时开始拖动，监听全局 mousemove/mouseup
function startDrag(e) {
  if (!progressRef.value || !durationSec.value) return
  isDragging.value = true
  updateDrag(e)
  document.addEventListener('mousemove', onDragMove)
  document.addEventListener('mouseup', stopDrag)
}

// 手机端触摸拖动：touchstart 时开始拖动，监听全局 touchmove/touchend
function startDragTouch(e) {
  if (!progressRef.value || !durationSec.value) return
  isDragging.value = true
  updateDrag(e.touches[0])
  document.addEventListener('touchmove', onDragMoveTouch, { passive: false })
  document.addEventListener('touchend', stopDragTouch)
}

function onDragMove(e) {
  if (!isDragging.value) return
  updateDrag(e)
}

function onDragMoveTouch(e) {
  if (!isDragging.value) return
  e.preventDefault()
  updateDrag(e.touches[0])
}

// 更新拖动位置：将鼠标/触摸位置转换为播放进度（仅更新拖动百分比，不立即跳转音频）
function updateDrag(e) {
  if (!progressRef.value || !durationSec.value) return
  const rect = progressRef.value.getBoundingClientRect()
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  dragPercent.value = pct * 100
  store.currentTime = pct * durationSec.value
}

// 停止拖动：移除全局事件监听，并跳转音频到拖动位置
function stopDrag() {
  isDragging.value = false
  if (audio && audio.src) {
    audio.currentTime = store.currentTime
  }
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', stopDrag)
}

function stopDragTouch() {
  isDragging.value = false
  if (audio && audio.src) {
    audio.currentTime = store.currentTime
  }
  document.removeEventListener('touchmove', onDragMoveTouch)
  document.removeEventListener('touchend', stopDragTouch)
}

function seekVolume(e) {
  if (!volumeRef.value) return
  const rect = volumeRef.value.getBoundingClientRect()
  // 垂直音量条：从下往上计算（底部0，顶部1）
  const pct = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height))
  store.setVolume(pct)
}

// 音量条拖动
let isVolumeDragging = false
function onVolumeDrag(e) {
  if (!isVolumeDragging) return
  seekVolume(e)
}
function onVolumeDragEnd() {
  isVolumeDragging = false
  document.removeEventListener('mousemove', onVolumeDrag)
  document.removeEventListener('mouseup', onVolumeDragEnd)
}
function startVolumeDrag(e) {
  isVolumeDragging = true
  seekVolume(e)
  document.addEventListener('mousemove', onVolumeDrag)
  document.addEventListener('mouseup', onVolumeDragEnd)
}
function onVolumeDragTouch(e) {
  if (!isVolumeDragging) return
  e.preventDefault()
  seekVolume(e.touches[0])
}
function onVolumeDragTouchEnd() {
  isVolumeDragging = false
  document.removeEventListener('touchmove', onVolumeDragTouch)
  document.removeEventListener('touchend', onVolumeDragTouchEnd)
}
function startVolumeDragTouch(e) {
  isVolumeDragging = true
  seekVolume(e.touches[0])
  document.addEventListener('touchmove', onVolumeDragTouch, { passive: false })
  document.addEventListener('touchend', onVolumeDragTouchEnd)
}

function toggleMute() {
  store.setVolume(store.volume > 0 ? 0 : 0.7)
}

async function toggleFav() {
  if (!store.currentSong) return
  isFav.value = !isFav.value
  anim.value = isFav.value ? 'fav-anim-love' : 'fav-anim-break'
  clearTimeout(animTimer)
  animTimer = setTimeout(() => { anim.value = '' }, 800)
  try {
    if (isFav.value) {
      await addFavorite(store.currentSong)
    } else {
      await removeFavorite(store.currentSong.id)
    }
    // 通知首页刷新"我的喜欢"列表
    store.touchFavVersion()
  } catch { /* 忽略落盘失败，UI 已即时反馈 */ }
}

function formatTime(t) {
  if (!t || isNaN(t)) return '0:00'
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function onImgError(e) {
  e.target.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect fill="%23333" width="200" height="200"/><text fill="%23666" font-size="14" text-anchor="middle" x="100" y="105">暂无图片</text></svg>'
}

onMounted(() => {
  initAudio()
  setupMediaSession()
  // 睡眠定时到点：只在播放中才暂停（用户可能已在倒计时期间手动暂停），
  // 走 togglePlay 让 isPlaying 监听统一处理暂停媒体、释放原生焦点并落盘进度。
  onSleepExpire(() => {
    if (store.isPlaying) store.togglePlay()
  })
  // 网页版浏览器：音频输出设备被移除（拔耳机 / 蓝牙断开）时暂停；
  // App 内由原生 MusicControlPlugin 处理，这里返回空函数
  unwatchHeadset = watchWebAudioOutputDisconnect(handleHeadsetDisconnect)
  document.addEventListener('click', onDocClick)
  // 捕获阶段注册一次性手势解锁：确保首次点击/触摸在用户手势栈内恢复 AudioContext
  document.addEventListener('click', onFirstGesture, { capture: true, once: true })
  document.addEventListener('touchstart', onFirstGesture, { capture: true, once: true })
  // 启动恢复：watcher immediate 在 audio 初始化前被跳过，这里补加载上次歌曲。
  // 不自动出声，只重新取址并定位到保存的进度，用户点播放即可续播。
  if (store.currentSong) {
    loadSong(store.currentSong, {
      resumeTime: store.currentTime,
      autoplay: false,
      forceRefresh: true
    })
  }
})

onUnmounted(() => {
  // 销毁时取消所有续播任务并释放原生焦点，防止延迟回调引用已销毁组件。
  clearInterruptionResume()
  if (isNativeApp()) nativeSetPlaybackActive(false)
  if (playFailedTimer) clearTimeout(playFailedTimer)
  // 连接断开后的重连定时器同样要清：回调里会碰已销毁的播放器
  if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null }
  if (unwatchHeadset) { unwatchHeadset(); unwatchHeadset = null }
  // 组件销毁前保存进度，避免路由切换/WebView 重载丢失续播位置。
  saveProgressOnHide()
  // 回收预缓存的 blob 地址，避免路由切换后残留内存占用（待命 + 正在使用两份都回收）。
  releaseCache()
  releaseUsedCache()
  // 注销睡眠定时到期回调，避免组件销毁后残留闭包引用。
  onSleepExpire(null)
  // 移除原生播控命令入口，避免残留回调引用已销毁组件
  unregisterNativeMediaCommands()
  // 成对移除「原子岛开关变更」监听（pushNativeState 是组件内稳定引用，可直接移除）
  window.removeEventListener('hutao-native-refresh', pushNativeState)
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('pageshow', onWindowFocus)
  window.removeEventListener('pagehide', saveProgressOnHide)
  window.removeEventListener('beforeunload', saveProgressOnHide)
  window.removeEventListener('online', onNetworkOnline)
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', stopDrag)
  document.removeEventListener('touchmove', onDragMoveTouch)
  document.removeEventListener('touchend', stopDragTouch)
  document.removeEventListener('click', onFirstGesture)
  document.removeEventListener('touchstart', onFirstGesture)
  if (audio) {
    pauseAudioInternally()
    audio = null
  }
})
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
