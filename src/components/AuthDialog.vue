<template>
  <transition name="auth-fade">
    <div v-if="modelValue" class="auth-mask" @click.self="close">
      <div class="auth-dialog">
        <div class="auth-head">
          <span class="auth-title">{{ mode === 'login' ? '登录账号' : '注册账号' }}</span>
          <button class="auth-close" type="button" @click="close">&#x2715;</button>
        </div>

        <div class="auth-body">
          <div class="auth-tabs">
            <button type="button" :class="{ active: mode === 'login' }" @click="switchMode('login')">登录</button>
            <button type="button" :class="{ active: mode === 'register' }" @click="switchMode('register')">注册</button>
          </div>
          <p class="auth-hint">登录后可把收藏同步到服务器，换设备也不丢</p>

          <form @submit.prevent="submit">
            <label class="auth-field">
              <span>用户名</span>
              <input
                v-model.trim="username"
                type="text"
                autocomplete="username"
                maxlength="20"
                placeholder="3–20 位中文、字母、数字或下划线"
              />
            </label>
            <label class="auth-field">
              <span>密码</span>
              <input
                v-model="password"
                type="password"
                :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                maxlength="64"
                placeholder="6–64 位"
              />
            </label>
            <label v-if="mode === 'register'" class="auth-field">
              <span>确认密码</span>
              <input
                v-model="confirmPassword"
                type="password"
                autocomplete="new-password"
                maxlength="64"
                placeholder="再输入一次密码"
              />
            </label>

            <p v-if="error" class="auth-error">{{ error }}</p>
            <button class="auth-submit" type="submit" :disabled="submitting">
              {{ submitting ? '请稍候…' : (mode === 'login' ? '登录' : '注册并登录') }}
            </button>
          </form>

          <p class="auth-note">
            账号仅用于同步收藏，不收集邮箱、手机号等个人信息；密码经 PBKDF2 哈希后存储，服务端不保存明文。不登录也可正常使用，收藏仅保存在本机。
          </p>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup>
import { ref, watch } from 'vue'
import { validateUsername, validatePassword } from '../../shared/account-core.js'
import { useAccountStore } from '../stores/account'

const props = defineProps({ modelValue: { type: Boolean, default: false } })
const emit = defineEmits(['update:modelValue', 'success'])

const account = useAccountStore()
const mode = ref('login')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const error = ref('')
const submitting = ref(false)

function close() { emit('update:modelValue', false) }

function switchMode(m) {
  mode.value = m
  error.value = ''
  confirmPassword.value = ''
}

watch(() => props.modelValue, (v) => {
  if (v) { error.value = ''; submitting.value = false }
})

async function submit() {
  if (submitting.value) return
  error.value = ''
  const nameErr = validateUsername(username.value)
  if (nameErr) { error.value = nameErr; return }
  const pwdErr = validatePassword(password.value)
  if (pwdErr) { error.value = pwdErr; return }
  if (mode.value === 'register' && password.value !== confirmPassword.value) {
    error.value = '两次输入的密码不一致'
    return
  }
  submitting.value = true
  try {
    if (mode.value === 'login') await account.doLogin(username.value, password.value)
    else await account.doRegister(username.value, password.value)
    emit('success')
    close()
  } catch (e) {
    error.value = e?.message || '操作失败，请稍后再试'
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.auth-mask {
  position: fixed;
  inset: 0;
  z-index: 320;
  background: var(--overlay);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.auth-dialog {
  width: 100%;
  max-width: 420px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 20px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.auth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 22px;
  border-bottom: 1px solid var(--border-color);
}

.auth-title {
  font-size: 16px;
  font-weight: 800;
  color: var(--text-primary);
}

.auth-close {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--text-muted);
  font-size: 14px;
}

.auth-close:hover { background: var(--bg-hover); }

.auth-body { padding: 20px 22px 22px; }

.auth-tabs {
  display: flex;
  gap: 6px;
  padding: 4px;
  background: var(--bg-card);
  border-radius: 999px;
  margin-bottom: 14px;
}

.auth-tabs button {
  flex: 1;
  padding: 8px 0;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-muted);
  transition: background 0.2s, color 0.2s;
}

.auth-tabs button.active {
  background: var(--gradient-accent);
  color: #fff;
}

.auth-hint {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 16px;
}

.auth-field {
  display: block;
  margin-bottom: 14px;
}

.auth-field span {
  display: block;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  margin-bottom: 6px;
}

.auth-field input {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-card);
  color: var(--text-primary);
  font-size: 14px;
  outline: none;
  transition: border-color 0.2s;
}

.auth-field input:focus { border-color: var(--accent); }
.auth-field input::placeholder { color: var(--text-muted); }

.auth-error {
  font-size: 12px;
  color: #ef4444;
  margin-bottom: 10px;
}

.auth-submit {
  width: 100%;
  padding: 12px 0;
  border-radius: 999px;
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  background: var(--gradient-accent);
  box-shadow: 0 8px 18px rgba(236, 65, 65, 0.26);
  transition: opacity 0.2s;
}

.auth-submit:disabled { opacity: 0.6; }

.auth-note {
  margin-top: 14px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-muted);
}

.auth-fade-enter-active, .auth-fade-leave-active { transition: opacity 0.2s; }
.auth-fade-enter-from, .auth-fade-leave-to { opacity: 0; }

@media (max-width: 767px) {
  .auth-mask { align-items: flex-end; padding: 0; }
  .auth-dialog { max-width: none; border-radius: 20px 20px 0 0; }
}
</style>
