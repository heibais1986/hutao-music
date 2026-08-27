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
  { path: '/search', label: '搜索', icon: 'search' }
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
    z-index: 95; /* 低于顶栏(100)/歌词全屏页，高于普通内容 */
    height: var(--tabbar-height);
    padding-bottom: env(safe-area-inset-bottom, 0px); /* 高度含安全区，这里只做视觉兜底 */
    display: flex;
    align-items: stretch;
    background: var(--bg-secondary); /* 跟随主题：深色为深灰底、浅色为白底 */
    backdrop-filter: blur(20px);
    border-top: 1px solid var(--border-color);
  }

  .tab-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    color: var(--text-muted); /* 未选中灰字，选中态转网易云红 */
    transition: color 0.2s;
    -webkit-tap-highlight-color: transparent;
  }

  .tab-item.active {
    color: var(--accent);
  }

  .tab-icon {
    width: 22px;
    height: 22px;
  }

  .tab-label {
    font-size: 10px;
    line-height: 1;
    transform: scale(0.92); /* 微缩文字更接近原生 App 的紧凑标签观感 */
  }
}
</style>
