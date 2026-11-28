import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      // server/services 的平台适配层要打进 App 包，需要把 Node 内置模块
      // 和 axios 换成浏览器可用的垫片（与 worker 的 wrangler alias 同思路）：
      // - axios：fetch 实现的子集垫片，原生环境内走 CapacitorHttp 无 CORS 直连
      // - crypto/vm/https：services 里仅 md5 签名/歌词求值/Agent 构造用到，
      //   垫片提供等价能力，避免整个 Node 标准库进入浏览器包
      axios: path.resolve(__dirname, 'src/shims/axios.js'),
      crypto: path.resolve(__dirname, 'src/shims/crypto.js'),
      'node:crypto': path.resolve(__dirname, 'src/shims/crypto.js'),
      vm: path.resolve(__dirname, 'src/shims/vm.js'),
      'node:vm': path.resolve(__dirname, 'src/shims/vm.js'),
      https: path.resolve(__dirname, 'src/shims/https-stub.js'),
      'node:https': path.resolve(__dirname, 'src/shims/https-stub.js')
    }
  },
  build: {
    // 构建目标降至 es2015，确保 Android 9（Chrome 60~70）能正常解析可选链等语法
    target: 'es2015'
  },
  server: {
    // host: true 让 dev server 监听局域网，手机连同一 WiFi 可通过 电脑IP:5173 访问
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  }
})
