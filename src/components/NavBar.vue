<template>
  <nav class="navbar">
    <div class="nav-inner">
      <router-link to="/" class="logo">
        <span class="logo-icon">&#x266B;</span>
        <span class="logo-text">胡桃音悦</span>
      </router-link>
      <div class="nav-links">
        <router-link v-for="item in navItems" :key="item.path" :to="item.path" class="nav-link" active-class="active">
          {{ item.name }}
        </router-link>
        <a v-if="!isApp" href="/downloads/胡桃音悦-1.0.4.apk" download class="nav-link download-link">下载安卓版</a>
      </div>
      <!-- 主题切换按钮：太阳=切换到浅色，月亮=切换到深色，桌面和手机 NavBar 均保留 -->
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
  </nav>
</template>

<script setup>
import { computed } from 'vue'
import { isDark, toggleTheme } from '../stores/theme'

const navItems = [
  { path: '/', name: '首页' },
  { path: '/charts', name: '排行榜' },
  { path: '/search', name: '搜索' }
]

// APK 内不显示下载按钮（用户已在用 APK）
const isApp = computed(() => typeof window !== 'undefined' && !!window.Capacitor)
</script>

<style scoped>
.navbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: var(--nav-height);
  background: color-mix(in srgb, var(--bg-secondary) 95%, transparent); /* 跟随主题的半透明顶栏 */
  backdrop-filter: blur(20px);
  border-bottom: 1px solid var(--border-color);
  z-index: 100;
}

.nav-inner {
  max-width: 1400px;
  margin: 0 auto;
  padding: 0 32px;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 32px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

/* 网易云标志性元素：红色圆角方块内嵌白色音符，替代旧版纯文字图标 */
.logo-icon {
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--accent), var(--accent-dark));
  color: #fff;
  font-size: 19px;
  line-height: 1;
  border-radius: 9px;
  box-shadow: 0 2px 8px rgba(236, 65, 65, 0.35);
}

/* 标题改纯白粗体：去掉旧版蓝紫渐变字，贴近网易云的简洁白标 */
.logo-text {
  font-size: 20px;
  font-weight: 800;
  color: var(--text-primary);
  letter-spacing: 1px;
}

.nav-links {
  display: flex;
  gap: 4px;
  height: 100%;
}

/* 导航项：网易云桌面风格——文字导航 + 激活态底部红色短横线指示条 */
.nav-link {
  position: relative;
  display: flex;
  align-items: center;
  padding: 8px 16px;
  border-radius: var(--radius-sm) var(--radius-sm) 0 0;
  font-size: 15px;
  color: var(--text-secondary);
  transition: color 0.2s, background 0.2s;
}

.nav-link:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.nav-link.active {
  color: var(--accent-light);
  background: transparent;
  font-weight: 600;
}

/* 激活态指示条：贴住导航栏底边（与网易云顶栏一致） */
.nav-link.active::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: 0;
  transform: translateX(-50%);
  width: 24px;
  height: 3px;
  border-radius: 3px 3px 0 0;
  background: var(--accent);
}

/* APK 下载按钮：网易云红实底胶囊 */
.download-link {
  align-self: center;
  height: auto;
  padding: 7px 18px !important; /* 覆盖上方 16px 上下内边距，避免撑破单行高度 */
  border-radius: 999px;
  color: #fff !important;
  background: linear-gradient(135deg, var(--accent), var(--accent-dark));
  font-weight: 600;
  white-space: nowrap;
  transition: opacity 0.2s;
}

.download-link::after {
  display: none;
}

.download-link:hover {
  opacity: 0.85;
  color: #fff;
  background: linear-gradient(135deg, var(--accent), var(--accent-dark));
}

/* 主题切换按钮：右对齐，无背景圆形图标钮，hover 淡灰即可 */
.theme-toggle {
  margin-left: auto;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 0.2s, background 0.2s;
}

.theme-toggle:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.theme-toggle svg {
  width: 19px;
  height: 19px;
}

/* 手机端（≤767px）：页面切换已由底部 TabBar 承担，隐藏链接行只留 logo，
   配合 global.css 把 --nav-height 收紧为单行 56px */
@media (max-width: 767px) {
  .nav-inner {
    padding: 0 12px;
    gap: 12px;
  }

  .logo-icon {
    width: 30px;
    height: 30px;
    font-size: 17px;
    border-radius: 8px;
  }

  .logo-text {
    font-size: 17px;
  }

  .nav-links,
  .download-link {
    display: none;
  }
}
</style>
