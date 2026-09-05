import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import './styles/global.css'
import { initTheme } from './stores/theme'

// 在 Vue 挂载前应用主题 class，保证首帧即为用户上次选择的配色，避免闪烁
initTheme()

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
