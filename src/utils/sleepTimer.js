// 睡眠定时：到点后自动暂停播放。状态在本模块单例里维护，播放条与歌词页共用同一份倒计时。
//
// 计时用「到期时间戳」而不是剩余秒数：Android WebView 切后台会冻结 JS 定时器，
// 用 Date.now() 与截止时间比较，回到前台后能立即得到真实剩余时间，避免越走越慢。
// 到期时间写入 localStorage，App 被系统回收后重启也能恢复尚未到点的定时任务。
import { ref, computed } from 'vue'

const KEY = 'musichub_sleep_timer_deadline'
// 可选时长（分钟）：关闭 + 五档常用时长
export const sleepPresets = [15, 30, 45, 60, 90]

const deadline = ref(0)
const now = ref(Date.now())
let tickTimer = null
let expireHandler = null

// 保存/清除到期时间；localStorage 不可用时静默降级，定时仍在内存里运行
function persist() {
  try {
    if (deadline.value) localStorage.setItem(KEY, String(deadline.value))
    else localStorage.removeItem(KEY)
  } catch { /* 存储不可用则忽略 */ }
}

// 每秒只刷新一次 now；到期时清状态并回调（回调由播放条注册，负责真正暂停音频）
function tick() {
  now.value = Date.now()
  if (!deadline.value || now.value < deadline.value) return
  deadline.value = 0
  persist()
  stopTick()
  const handler = expireHandler
  if (handler) handler()
}

function startTick() {
  if (!tickTimer) tickTimer = setInterval(tick, 1000)
}

function stopTick() {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

// 剩余秒数（向上取整，避免刚开始就显示 14:59）
export const sleepRemainingSeconds = computed(() =>
  deadline.value ? Math.max(0, Math.ceil((deadline.value - now.value) / 1000)) : 0
)
// 是否正在倒计时（用剩余秒数判断：从后台冻结回来尚未 tick 时，到点也算已结束）
export const sleepActive = computed(() => sleepRemainingSeconds.value > 0)
// 剩余时间文本 mm:ss
export const sleepRemainingLabel = computed(() => {
  const s = sleepRemainingSeconds.value
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
})
// 当前选中的档位（分钟），未启用时为 0
export const sleepMinutes = computed(() => {
  if (!deadline.value) return 0
  return Math.ceil((deadline.value - now.value) / 60000)
})

/**
 * 启动/关闭睡眠定时。
 * @param minutes 分钟数；0 表示关闭
 */
export function setSleepTimer(minutes) {
  deadline.value = minutes > 0 ? Date.now() + minutes * 60 * 1000 : 0
  now.value = Date.now()
  persist()
  if (deadline.value) startTick()
  else stopTick()
}

/**
 * 注册到期回调（播放条挂载时调用）。传 null 可注销，避免组件销毁后残留引用。
 */
export function onSleepExpire(handler) {
  expireHandler = handler || null
}

// 模块加载时恢复上次未到点的定时；已经过期则直接清除，不在启动阶段触发暂停。
try {
  const saved = Number(localStorage.getItem(KEY))
  if (saved > Date.now()) {
    deadline.value = saved
    startTick()
  } else {
    localStorage.removeItem(KEY)
  }
} catch { /* 读取失败时按未启用处理 */ }
