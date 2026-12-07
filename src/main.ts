import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import './style.css'
import { initTelemetry } from './utils/telemetry'

// 使用行为自检：错误 / 慢请求 / 断线重连 / 功能使用（只上报到自家服务器）
initTelemetry()

// PWA：注册 Service Worker（仅生产；开发环境 vite 自带模块服务，注册会干扰热更新）
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register((import.meta as any).env.BASE_URL + 'sw.js', { scope: (import.meta as any).env.BASE_URL })
      .catch(() => { /* 注册失败不影响使用 */ })
  })
}

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')