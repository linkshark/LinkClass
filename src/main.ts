import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import './style.css'
import { initTelemetry } from './utils/telemetry'

// 使用行为自检：错误 / 慢请求 / 断线重连 / 功能使用（只上报到自家服务器）
initTelemetry()

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')