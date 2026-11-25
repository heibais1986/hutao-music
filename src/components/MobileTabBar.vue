<template>
  <!-- 仿网易云音乐移动端底部导航栏：仅手机端（≤767px）显示，桌面/平板不渲染 -->
  <nav class="mobile-tabbar">
    <router-link
      v-for="tab in tabs"
      :key="tab.path"
      :to="tab.path"
      class="tab-item"
      :class="{ active: isActive(tab) }"
    >
      <!-- 内联 SVG 图标：描边风格与整体 UI 一致，active 时跟随红色主题 -->
      <svg class="tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <template v-if="tab.icon === 'discover'">
          <!-- 发现页（首页）：指南针造型，网易云「发现」的标志性图形 -->
          <circle cx="12" cy="12" r="9" />
          <polygon points="15.5,8.5 13.2,13.2 8.5,15.5 10.8,10.8" fill="currentColor" stroke="none" />
        </template>
        <template v-else-if="tab.icon === 'charts'">
          <!-- 排行榜：三根柱状条，中柱最高 -->
          <line x1="6" y1="20" x2="6" y2="12" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="18" y1="20" x2="18" y2="9" />
        </template>
        <template v-else-if="tab.icon === 'mine'">
          <!-- 我的：人形轮廓，网易云「我的」页签造型 -->
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 20.5c0-3.9 3.4-6 7.5-6s7.5 2.1 7.5 6" />
        </template>
        <template v-else>
          <!-- 搜索：放大镜 -->
          <circle cx="11" cy="11" r="7" />
          <line x1="16.5" y1="16.5" x2="21" y2="21" />
        </template>
      </svg>
      <span class="tab-label">{{ tab.label }}</span>
    </router-link>
  </nav>
</template>

<script setup>
// 底部三个 Tab 与路由一一对应；网易云移动端形态为「图标+文字」纵向排列
import { useRoute } from 'vue-router'

const route = useRoute()

const tabs = [
  { path: '/', label: '发现', icon: 'discover' },
  { path: '/charts', label: '排行榜', icon: 'charts' },
  { path: '/search', label: '搜索', icon: 'search' },
  // 我的放最右侧：本地音乐与收藏入口
  { path: '/mine', label: '我的', icon: 'mine' }
]

// 首页路径 '/' 需要精确匹配，避免所有路由都命中前缀导致全亮
function isActive(tab) {
  return tab.path === '/' ? route.path === '/' : route.path.startsWith(tab.path)
}
</script>

<style scoped>
.mobile-tabbar {
  /* 桌面/平板隐藏：只在 ≤767px 媒体查询内改为 flex 展示 */
  display: none;
}

/* 手机端样式全部收在媒体查询内，不影响桌面默认表现（AGENTS.md 约定） */
@media (max-width: 767px) {
  .mobile-tabbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 95; /* 低于顶栏(120)/播放条(200)，高于普通内容 */
    height: var(--tabbar-height);
    padding: 0 18px env(safe-area-inset-bottom, 0px);
    display: flex;
    align-items: stretch;
    background: color-mix(in srgb, var(--bg-secondary) 90%, transparent);
    backdrop-filter: blur(24px) saturate(160%);
    border-top: 1px solid var(--border-color);
  }

  .tab-item {
    flex: 1;
    max-width: 130px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    color: var(--text-muted);
    transition: color 0.2s;
    -webkit-tap-highlight-color: transparent;
  }

  /* 图标胶囊：选中时出现淡红底，像网易云底栏的高亮块 */
  .tab-icon {
    width: 23px;
    height: 23px;
    padding: 3px 11px;
    box-sizing: content-box;
    border-radius: 999px;
    transition: background 0.22s var(--ease), color 0.2s, transform 0.22s var(--ease);
  }

  .tab-item.active {
    color: var(--accent);
  }

  .tab-item.active .tab-icon {
    background: var(--accent-soft);
    transform: translateY(-1px);
  }

  .tab-label {
    font-size: 10px;
    line-height: 1;
    transform: scale(0.94);
  }

  .tab-item.active .tab-label {
    font-weight: 700;
  }
}
</style>
