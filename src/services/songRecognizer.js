// 听歌识曲的前端编排：麦克风录音 → 每 15 秒切一段上传 → 合并各段候选，供识曲面板展示状态。
// 识曲思路与判定规则见 shared/recognize-core.js（Whisper 把歌声转成歌词后再搜索）。
import { ref, computed } from 'vue'
import { recognizeAudio } from './api'
import {
  WINDOW_SEC, MAX_WINDOWS, TARGET_SAMPLE_RATE,
  encodeWav, resampleLinear, mergeCandidates, isConfident
} from '../../shared/recognize-core.js'

// 取不到麦克风时，把浏览器抛出的错误名翻译成用户看得懂的提示
function micErrorMessage(e) {
  const name = e?.name || ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return '麦克风权限被拒绝，请在系统设置里允许后重试'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '没有检测到麦克风'
  if (name === 'NotReadableError' || name === 'TrackStartError') return '麦克风被其它应用占用，请关闭后重试'
  return e?.message || '无法使用麦克风'
}

export function useSongRecognizer() {
  // idle=未开始 listening=录音中 analyzing=录音已停、等最后几段的结果 done=已结束 error=出错
  const state = ref('idle')
  const elapsed = ref(0)       // 当前这段已录的秒数
  const windowIndex = ref(0)   // 已提交识别的段数
  const level = ref(0)         // 麦克风电平 0~1，驱动面板上的呼吸圈
  const heard = ref([])        // 各段听到的歌词：[{ text, usable }]
  const candidates = ref([])   // 累计投票后的候选：[{ song, score, lyricRank, titleRank, windows }]
  const confirmed = ref(false) // 是否已达到可以下结论的置信度
  const error = ref('')

  // 界面上「第 n 段」：录音中显示正在录的那段，录音停了就停在最后提交的那段
  const currentWindow = computed(() => Math.min(MAX_WINDOWS, windowIndex.value + (state.value === 'listening' ? 1 : 0)))

  let audioContext = null
  let stream = null
  let processor = null
  let session = 0               // 会话编号：停止后让迟到的回调与请求结果作废
  let recording = false
  let pending = 0               // 进行中的识别请求数
  const controllers = new Set() // 进行中请求的 AbortController，stop 时统一中断
  let buffer = new Float32Array(0) // 录音缓冲：只需容纳「一段 + 一个处理块」
  let filled = 0                // buffer 里已有的采样点数
  let failures = []             // 各段的失败信息，一段都没认出来时用来提示原因

  // 每段结果回来（或录音停下）后结算一次：录音已停且没有未完成的请求时，进入结束/出错状态
  function settle(my) {
    if (my !== session) return
    if (!recording) {
      if (pending > 0) state.value = 'analyzing'
      else if (candidates.value.length) state.value = 'done'
      else if (failures.length) { state.value = 'error'; error.value = failures[0] }
      else state.value = 'done'
    }
  }

  // 停止录音并释放麦克风。不中断已发出的识别请求——那几段的结果仍然有效
  function stopRecording() {
    recording = false
    if (processor) {
      processor.onaudioprocess = null
      try { processor.disconnect() } catch { /* 已断开 */ }
      processor = null
    }
    if (stream) {
      stream.getTracks().forEach(t => t.stop())
      stream = null
    }
    if (audioContext) {
      audioContext.close().catch(() => { /* 关闭失败不影响 */ })
      audioContext = null
    }
    settle(session)
  }

  // 全部停止：录音与未完成的请求都作废，状态回到未开始（关闭面板、组件卸载时调用）
  function stop() {
    session++
    stopRecording()
    for (const c of controllers) c.abort()
    controllers.clear()
    pending = 0
    state.value = 'idle'
  }

  // 启动阶段就失败（没有麦克风、权限被拒等）：直接进入出错状态
  function fail(message) {
    stopRecording()
    for (const c of controllers) c.abort()
    state.value = 'error'
    error.value = message
  }

  // 用户手动停止：不再录新的段，已提交的段等结果回来
  function finish() {
    stopRecording()
  }

  // 攒满一段就上传，余下的采样留给下一段
  async function submit(my, samples, rate) {
    windowIndex.value++
    // 旧 WebView（Chrome 66 以前）没有 AbortController：退化成不可中断的请求，识别功能照常
    const controller = typeof AbortController === 'function' ? new AbortController() : { abort() {} }
    controllers.add(controller)
    pending++
    // 已经提交满最大段数：不再录新的音频
    if (windowIndex.value >= MAX_WINDOWS) stopRecording()

    try {
      // 上传统一成 16k 单声道 WAV；浏览器本身按 16k 采样时降采样这一步原样返回
      const wav = encodeWav(resampleLinear(samples, rate))
      const data = await recognizeAudio(wav, controller.signal)
      if (my !== session) return
      heard.value.push({ text: String(data.text || '').replace(/\s+/g, ' ').trim(), usable: !!data.usable })
      candidates.value = mergeCandidates(candidates.value, data.candidates || [])
      // 已经可以下结论就不再往下听：省时间也省额度
      if (isConfident(candidates.value, windowIndex.value)) {
        confirmed.value = true
        stopRecording()
      }
    } catch (e) {
      if (my !== session || e?.name === 'AbortError') return
      failures.push(e?.message || '识别失败')
      // 额度用完、服务未配置：继续听也不会有结果，直接结束
      if (e?.status === 429 || e?.status === 503) {
        stopRecording()
        for (const c of controllers) if (c !== controller) c.abort()
      }
    } finally {
      // 旧会话遗留的请求不计入新会话（stop 时已清零）
      if (my === session) {
        controllers.delete(controller)
        pending--
        settle(my)
      }
    }
  }

  // 录音回调：攒够 15 秒切一段上传；同时算一下电平给面板做动效
  function onAudio(my, input) {
    if (my !== session || !recording) return
    const rate = audioContext.sampleRate
    const need = WINDOW_SEC * rate
    if (filled + input.length > buffer.length) {
      const next = new Float32Array(need + input.length)
      next.set(buffer.subarray(0, filled))
      buffer = next
    }
    buffer.set(input, filled)
    filled += input.length
    elapsed.value = Math.min(WINDOW_SEC, filled / rate)
    // 电平取本块采样的均方根。正常人声在 0.05~0.3，乘 4 后截到 0~1，再做平滑避免闪烁
    let sum = 0
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i]
    level.value = level.value * 0.6 + Math.min(1, Math.sqrt(sum / input.length) * 4) * 0.4

    if (filled < need) return
    const window = buffer.slice(0, need)
    // 余数挪到缓冲区开头留给下一段，保证各段首尾相接、不丢音频
    buffer.copyWithin(0, need, filled)
    filled -= need
    submit(my, window, rate)
  }

  // 开始识曲：申请麦克风并录音，最多连续听 MAX_WINDOWS 段
  async function start() {
    stop()
    const my = session
    state.value = 'listening'
    elapsed.value = 0
    windowIndex.value = 0
    level.value = 0
    heard.value = []
    candidates.value = []
    confirmed.value = false
    error.value = ''
    failures = []
    buffer = new Float32Array(0)
    filled = 0

    // getUserMedia 只在安全上下文（HTTPS / App 内的 localhost）下存在
    if (!navigator.mediaDevices?.getUserMedia) {
      fail('当前环境无法使用麦克风（需要 HTTPS，或使用安装版 App）')
      return
    }
    let mic
    try {
      // 识别的是外部的歌声：关闭回声消除与降噪（它们会破坏音乐），保留自动增益
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 }
      })
    } catch (e) {
      fail(micErrorMessage(e))
      return
    }
    // 申请权限期间用户已经关掉了面板
    if (my !== session) {
      mic.getTracks().forEach(t => t.stop())
      return
    }
    // 先接管麦克风流：后面任何一步失败，stopRecording 都能把它释放掉
    stream = mic
    try {
      // 让浏览器直接按 16k 采样（体积小，且与后端约定一致）；
      // 不支持指定采样率的机型退回默认采样率，上传前再手动降采样
      try { audioContext = new window.AudioContext({ sampleRate: TARGET_SAMPLE_RATE }) } catch { audioContext = new window.AudioContext() }
      await audioContext.resume()
      const source = audioContext.createMediaStreamSource(mic)
      // 麦克风被拔出或被系统回收时结束本次识曲
      mic.getAudioTracks()[0]?.addEventListener('ended', () => { if (my === session && recording) finish() })
      // ScriptProcessorNode 虽已标记废弃，但各端 WebView 都支持，且不需要额外的 worklet 文件，
      // 原型阶段优先保证兼容
      processor = audioContext.createScriptProcessor(4096, 1, 1)
      processor.onaudioprocess = e => onAudio(my, e.inputBuffer.getChannelData(0))
      // 处理节点必须接到输出端才会运行：经 0 增益节点接到扬声器，避免把麦克风声音回放出来
      const mute = audioContext.createGain()
      mute.gain.value = 0
      source.connect(processor)
      processor.connect(mute)
      mute.connect(audioContext.destination)
      buffer = new Float32Array(WINDOW_SEC * audioContext.sampleRate + 4096)
      recording = true
    } catch (e) {
      fail(`麦克风启动失败：${e?.message || e}`)
    }
  }

  return {
    state, elapsed, windowIndex, level, heard, candidates, confirmed, error, currentWindow,
    start, finish, stop
  }
}
