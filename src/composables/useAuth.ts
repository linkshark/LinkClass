import { ref, computed } from 'vue'
import axios from 'axios'
import { trackApi } from '@/utils/telemetry'

interface User {
  id: string
  username: string
  isGuest: boolean
  email?: string | null
  isAdmin?: boolean
}

// 全局状态（模块级别单例）
const user = ref<User | null>(null)
const token = ref<string>(localStorage.getItem('token') || '')
// 游客只读被拒（403）→ 置 true，Home 监听后弹教师密码框（task-18）
const needTeacherAuth = ref(false)

// 创建带认证的 axios 实例（单例）
const api = axios.create({
  baseURL: '/pet-garden/api'
})

// 请求拦截器：自动添加 Authorization header
api.interceptors.request.use((config) => {
  if (token.value) {
    config.headers.Authorization = `Bearer ${token.value}`
  }
  // 记录开始时间，响应后统计慢请求（>1.5s 上报，用于定位白板卡顿）
  ;(config as any).__startAt = Date.now()
  return config
})

// 响应拦截器：处理 401/403 错误
api.interceptors.response.use(
  (response) => {
    try {
      const cfg: any = response.config || {}
      const elapsed = Date.now() - (cfg.__startAt || Date.now())
      trackApi(elapsed, String(cfg.method || 'get').toUpperCase(), String(cfg.url || ''), response.status)
    } catch { /* 忽略 */ }
    return response
  },
  (error) => {
    if (error.response?.status === 401 && !isGuest.value) {
      // 已登录用户 token 失效，退回游客模式
      logout()
    }
    if (error.response?.status === 403 && error.response?.data?.error === 'guest_readonly' && isGuest.value) {
      // 游客写操作被拒 → 引导输入教师密码
      needTeacherAuth.value = true
    }
    return Promise.reject(error)
  }
)

// 初始化用户状态
const savedUser = localStorage.getItem('user')
if (savedUser) {
  try {
    user.value = JSON.parse(savedUser)
  } catch {
    localStorage.removeItem('user')
    localStorage.removeItem('token')
  }
}

// 如果没有用户，自动设置为游客
if (!user.value) {
  const guestUser = { id: 'guest', username: '游客', isGuest: true }
  user.value = guestUser
  token.value = 'guest'
  localStorage.setItem('token', 'guest')
  localStorage.setItem('user', JSON.stringify(guestUser))
}

// 计算属性
const isLoggedIn = computed(() => !!user.value && !user.value.isGuest)
const isGuest = computed(() => user.value?.isGuest ?? true)
const isAdmin = computed(() => !!user.value?.isAdmin)
const username = computed(() => user.value?.username || '游客')

// 设置用户
function setUser(userData: User, userToken: string) {
  user.value = userData
  token.value = userToken
  localStorage.setItem('token', userToken)
  localStorage.setItem('user', JSON.stringify(userData))
}

// 退出登录（回到游客模式）
function logout() {
  const guestUser = { id: 'guest', username: '游客', isGuest: true }
  user.value = guestUser
  token.value = 'guest'
  localStorage.setItem('token', 'guest')
  localStorage.setItem('user', JSON.stringify(guestUser))
}

// 获取用户信息（已登录用户）
async function fetchUserInfo() {
  if (isGuest.value) return
  try {
    const res = await api.get('/auth/me')
    user.value = res.data.user
  } catch {
    logout()
  }
}

export function useAuth() {
  return {
    user,
    token,
    isLoggedIn,
    isGuest,
    isAdmin,
    username,
    needTeacherAuth,
    api,
    setUser,
    logout,
    fetchUserInfo
  }
}