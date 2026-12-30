// ESLint 配置（flat config）：门禁目标是拦住运行时才爆的错误，而不是统一代码风格。
// 背景：v1.7.19 修的 PlayerBar 拆分后 4 处 ReferenceError，no-undef 在提交时就能拦下。
// 因此只把「未定义变量 / 重复声明 / 不可达代码」设为 error；
// 未使用变量设 warn 提醒清理（历史遗留较多，先不阻塞合并，逐步清完再升 error）。
import js from '@eslint/js'
import globals from 'globals'
import pluginVue from 'eslint-plugin-vue'

export default [
  {
    // 构建产物、原生工程与依赖不参与检查
    ignores: ['dist/**', 'node_modules/**', 'android/**', 'ios/**', 'server/node_modules/**', 'worker/node_modules/**']
  },
  js.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    // 全仓通用规则调整
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // 空 catch 在本项目是刻意的容错写法（注释会说明），不报错
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 以下为风格/可读性类规则，历史代码存量较多，降为 warn 不阻塞门禁
      'no-useless-escape': 'warn',
      'no-useless-assignment': 'warn',
      'no-case-declarations': 'warn',
      'preserve-caught-error': 'off',
      // 路由页组件用单词名（Home/Search 等）是本项目既定约定
      'vue/multi-word-component-names': 'off'
    }
  },
  {
    // 前端与 shared 同构代码：浏览器 + Worker 全局
    files: ['src/**/*.{js,vue}', 'shared/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.worker } }
  },
  {
    // Node 服务端、Worker、测试与构建脚本：Node 全局
    files: ['server/**/*.js', 'worker/**/*.js', 'tests/**/*.js', '*.config.js', 'vite.config.*'],
    languageOptions: { globals: { ...globals.node, ...globals.worker } }
  }
]
