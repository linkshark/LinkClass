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
// 说明：自「游客可操作演示班」起 403 guest_readonly 已废弃，拦截器不再置位；
// 此处保留仅供 Home 的「先进入教师模式」按钮手动置位（Home 有 watch）。
const needTeacherAuth = ref(false)

// 身份版本号：每次 setUser / logout 后 +1。
// 页面（Home、各后台页）可 watch 它，在身份切换后重新拉班级/学生数据，
// 避免继续展示上一个身份（游客演示班 / 他人班级）缓存下来的数据。
const authVersion = ref(0)

// 全局提示文案：401 过期、403 权限类错误由拦截器写入，页面渲染成轻提示（不用 alert）。
// 空字符串表示无提示；页面消费后调用 clearAuthNotice() 关闭。
const authNotice = ref('')

/** 清空全局提示 */
function clearAuthNotice() {
  authNotice.value = ''
}

// 身份相关的本地缓存键：班级选择是按身份拉取的结果，换身份必须清掉
// （Home 用 pet-garden-current-class，后台用 admin-class-id）
const IDENTITY_CLASS_KEYS = ['pet-garden-current-class', 'admin-class-id']

/** 清掉残留的班级选择，避免换身份后仍停在旧身份的班级上 */
function resetClassSelection() {
  for (let i = 0; i < IDENTITY_CLASS_KEYS.length; i++) {
    try {
      localStorage.removeItem(IDENTITY_CLASS_KEYS[i])
    } catch {
      /* 隐私模式等禁止写 localStorage 时忽略 */
    }
  }
}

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
    const status = error.response?.status
    const data = error.response?.data || {}
    if (status === 401 && !isGuest.value) {
      // 已登录用户 token 失效：退回游客模式，并明确告知原因（不再静默，避免"数据丢了"的错觉）
      logout()
      authNotice.value = '登录已过期，请重新登录'
    } else if (status === 403) {
      // 403 只处理两类明确的业务错误，其余（如"无权修改"）保持静默，交给页面自己提示
      if (data.error === 'guest_is_demo') {
        // 游客的演示班级不允许删除
        authNotice.value = '演示班级不能删除，注册后可管理自己的班级'
      } else if (data.error === 'viewer_readonly') {
        // 协作账号只有只读权限
        authNotice.value = '协作账号只读'
      }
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
  // 游客 → 登录/注册：旧身份残留的班级选择必须清掉，否则会继续看到演示班
  resetClassSelection()
  // 旧身份待处理的教师鉴权弹窗一并作废
  needTeacherAuth.value = false
  // 重新登录成功 → 清掉上一次「登录已过期」的提示
  authNotice.value = ''
  // token 已就绪后再 +1，watch 的页面重新拉数据时用的就是新身份
  authVersion.value += 1
}

// 退出登录（回到游客模式）
function logout() {
  const guestUser = { id: 'guest', username: '游客', isGuest: true }
  user.value = guestUser
  token.value = 'guest'
  localStorage.setItem('token', 'guest')
  localStorage.setItem('user', JSON.stringify(guestUser))
  needTeacherAuth.value = false
  // 通知页面按游客身份重新拉数据
  authVersion.value += 1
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
    fetchUserInfo,
    // 新增：身份版本号 + 全局提示
    authVersion,
    authNotice,
    clearAuthNotice
  }
}
