import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { getToken, clearToken, fetchMe, login, register, logout, setUnauthorizedHook } from '../services/accountApi'
import { syncNow } from '../services/favoriteSync'
import { resetAudioCacheIndex } from '../services/audioCache'

// 账号状态：未登录时所有收藏行为保持纯本地，登录后才启用云端同步
export const useAccountStore = defineStore('account', () => {
  const user = ref(null)
  const syncing = ref(false)
  const lastSyncedAt = ref(0)
  const error = ref('')
  const isLoggedIn = computed(() => !!user.value)

  // App 启动时用本地 token 恢复登录态，并立即同步一次云端收藏
  async function restore() {
    if (!getToken()) return
    try {
      user.value = await fetchMe()
      await syncNow()
    } catch {
      user.value = null
      resetAudioCacheIndex()
    }
  }

  async function doLogin(username, password) {
    resetAudioCacheIndex()
    user.value = await login(username, password)
    error.value = ''
    await syncNow()
  }

  async function doRegister(username, password) {
    resetAudioCacheIndex()
    user.value = await register(username, password)
    error.value = ''
    await syncNow()
  }

  async function doLogout() {
    try { await logout() } catch { /* 退出接口失败也要清本地登录态 */ }
    clearToken()
    user.value = null
    lastSyncedAt.value = 0
    error.value = ''
    resetAudioCacheIndex()
  }

  // token 过期/无效时由 accountApi 统一回调
  function onUnauthorized() {
    clearToken()
    user.value = null
    error.value = '登录已过期，请重新登录'
    resetAudioCacheIndex()
  }

  // store 首次实例化时把失效回调注册给 API 层（模块顶层不互相 import，无循环依赖）
  setUnauthorizedHook(onUnauthorized)

  return {
    user, syncing, lastSyncedAt, error, isLoggedIn,
    restore, doLogin, doRegister, doLogout, onUnauthorized
  }
})
