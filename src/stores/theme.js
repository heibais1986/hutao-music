// 主题状态管理：控制 <html> 标签上的 data-theme 属性，实现浅色/深色手动切换。
// 为什么不用 prefers-color-scheme：Capacitor 安卓 WebView 对系统配色 media query
// 支持不稳定，此前「浅色跟随系统」在 APK 里不生效。改用手动切换 + 持久化：
//   1. localStorage 存有用户选择 → 直接用（light / dark）
//   2. 首次（无记录）→ 用系统偏好作为初始值
// 全局 isDark ref 供组件读取判断，切换函数供切换按钮调用
import { ref } from 'vue'

const STORAGE_KEY = 'hutao-theme'
// 当前是否为深色主题（data-theme 缺省即浅色）
const isDark = ref(false)

// 把主题落到 <html> 标签与 localStorage
function applyTheme(dark) {
  isDark.value = dark
  const root = document.documentElement
  if (dark) root.setAttribute('data-theme', 'dark')
  else root.removeAttribute('data-theme')
  try { localStorage.setItem(STORAGE_KEY, dark ? 'dark' : 'light') } catch { /* 存储不可用则忽略 */ }
}

// 切换浅色/深色（供切换按钮使用）
export function toggleTheme() {
  applyTheme(!isDark.value)
}

// 初始化：读存储(优先)或系统偏好。需在 DOM 就绪后调用，保证 html 属性先于首帧渲染就位
export function initTheme() {
  let dark = false
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) {
      dark = saved === 'dark'
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      dark = true
    }
  } catch { /* 读取失败用默认浅色 */ }
  applyTheme(dark)
}

export { isDark }