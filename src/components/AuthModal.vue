<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useAuth } from '@/composables/useAuth'

type Mode = 'login' | 'register' | 'forgot' | 'teacher'
type CodePurpose = 'register' | 'forgot'

interface Props {
  show: boolean
  // 打开时直接进入的模式（403 拦截时进 'teacher'）
  initialMode?: 'login' | 'register' | 'teacher'
}

const props = defineProps<Props>()
const emit = defineEmits<{
  close: []
  login: [user: { id: string; username: string; isGuest: boolean }]
}>()

const { api, setUser, isGuest } = useAuth()

const mode = ref<Mode>('login')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const email = ref('')
const code = ref('')

const loading = ref(false)
const sendingCode = ref(false)
const error = ref('')
const notice = ref('')
// 服务端邮件未配置（dev:true）→ 提示验证码在日志里
const devTip = ref(false)

// ---------------- 验证码倒计时（60 秒） ----------------
const countdown = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

function startCountdown(sec: number) {
  stopTimer()
  countdown.value = sec
  timer = setInterval(() => {
    countdown.value = countdown.value - 1
    if (countdown.value <= 0) {
      countdown.value = 0
      stopTimer()
    }
  }, 1000)
}

const codeButtonText = computed(() => {
  if (countdown.value > 0) return '重新发送 (' + countdown.value + 's)'
  if (sendingCode.value) return '发送中…'
  return '发送验证码'
})

// 每次打开按 initialMode 重置（403 拦截 → 教师密码模式）
// 兜底：只要已经拿到教师身份，这个弹窗就必须关掉（防止个别环境事件时序导致停留）
watch(isGuest, (guest) => {
  if (!guest && props.show) {
    loading.value = false
    emit('close')
  }
})

watch(() => props.show, (v) => {
  if (v) {
    mode.value = props.initialMode || 'login'
    resetFeedback()
    stopTimer()
    countdown.value = 0
    code.value = ''
  }
})

onBeforeUnmount(() => {
  stopTimer()
})

const title = computed(() => {
  if (mode.value === 'teacher') return '🔑 教师模式'
  if (mode.value === 'login') return '登录'
  if (mode.value === 'forgot') return '找回密码'
  return '注册'
})

const submitText = computed(() => {
  if (loading.value) return '处理中…'
  if (mode.value === 'teacher') return '进入教师模式'
  if (mode.value === 'login') return '登录'
  if (mode.value === 'forgot') return '重置密码'
  return '注册'
})

// ---------------- 工具 ----------------
function apiError(err: any, fallback: string): string {
  const data = err && err.response && err.response.data
  if (data && typeof data.error === 'string' && data.error) return data.error
  return fallback
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
// 与后端一致：3-20 位 字母/数字/下划线/中文
const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{3,20}$/

function trimEmail(): string {
  return email.value.trim()
}

function validateEmailOnly(): string {
  const v = trimEmail()
  if (!v) return '请输入邮箱'
  if (!EMAIL_RE.test(v)) return '邮箱格式不正确，请检查后重试'
  return ''
}

function validateCodeOnly(): string {
  const v = code.value.trim()
  if (!v) return '请输入验证码'
  if (!/^\d{6}$/.test(v)) return '验证码为 6 位数字'
  return ''
}

function validateUsernameOnly(): string {
  const v = username.value.trim()
  if (!v) return '请输入用户名'
  if (v.length < 3 || v.length > 20) return '用户名需为 3-20 位'
  if (!USERNAME_RE.test(v)) return '用户名只能包含中文、字母、数字、下划线'
  return ''
}

function resetFeedback() {
  error.value = ''
  notice.value = ''
  devTip.value = false
}

function resetForm() {
  username.value = ''
  password.value = ''
  confirmPassword.value = ''
  email.value = ''
  code.value = ''
}

// ---------------- 发送验证码 ----------------
async function sendCode(purpose: CodePurpose) {
  if (loading.value || sendingCode.value || countdown.value > 0) return
  error.value = ''
  notice.value = ''

  const emailError = validateEmailOnly()
  if (emailError) {
    error.value = emailError
    return
  }

  sendingCode.value = true
  devTip.value = false
  try {
    const url = purpose === 'register'
      ? '/auth/register/request-code'
      : '/auth/forgot/request-code'
    const res = await api.post(url, { email: trimEmail() })
    if (res.data && res.data.success) {
      startCountdown(60)
      devTip.value = !!res.data.dev
      // dev 模式下不重复一条绿色提示，改由下方黄色提示说明验证码去哪看
      notice.value = devTip.value
        ? ''
        : (typeof res.data.message === 'string' ? res.data.message : '验证码已发送')
    } else {
      error.value = '发送失败，请稍后再试'
    }
  } catch (err: any) {
    // 429 的提示由后端给出（验证码刚发过 / 太频繁），直接展示
    error.value = apiError(err, '发送失败，请稍后再试')
  } finally {
    sendingCode.value = false
  }
}

// ---------------- 验证码输入：只收数字，最多 6 位 ----------------
function onCodeInput(e: Event) {
  const el = e.target as HTMLInputElement
  const clean = el.value.replace(/[^0-9]/g, '').slice(0, 6)
  code.value = clean
  if (el.value !== clean) el.value = clean
}

// ---------------- 模式切换：清空错误与倒计时 ----------------
function switchMode(target: Mode) {
  if (mode.value === target) return
  mode.value = target
  resetFeedback()
  stopTimer()
  countdown.value = 0
  code.value = ''
  password.value = ''
  confirmPassword.value = ''
  error.value = ''
}

// ---------------- 提交 ----------------
async function handleSubmit() {
  if (loading.value) return
  error.value = ''
  notice.value = ''

  if (mode.value === 'teacher') {
    await submitTeacher()
    return
  }
  if (mode.value === 'login') {
    await submitLogin()
    return
  }
  if (mode.value === 'register') {
    await submitRegister()
    return
  }
  await submitForgot()
}

async function submitTeacher() {
  if (!password.value) {
    error.value = '请输入教师密码'
    return
  }
  loading.value = true
  try {
    const res = await api.post('/auth/teacher', { password: password.value })
    if (res.data && res.data.success) {
      setUser(res.data.user, res.data.token)
      password.value = ''
      emit('login', res.data.user)
      emit('close')
    }
  } catch (err: any) {
    error.value = apiError(err, '教师密码不正确')
  } finally {
    loading.value = false
  }
}

async function submitLogin() {
  if (!username.value.trim() || !password.value) {
    error.value = '请输入用户名和密码'
    return
  }
  loading.value = true
  try {
    const res = await api.post('/auth/login', {
      username: username.value.trim(),
      password: password.value
    })
    if (res.data && res.data.success) {
      setUser(res.data.user, res.data.token)
      emit('login', res.data.user)
      emit('close')
      resetForm()
    }
  } catch (err: any) {
    error.value = apiError(err, '登录失败，请重试')
  } finally {
    loading.value = false
  }
}

async function submitRegister() {
  // 提交前统一校验
  const emailError = validateEmailOnly()
  if (emailError) {
    error.value = emailError
    return
  }
  const codeError = validateCodeOnly()
  if (codeError) {
    error.value = codeError
    return
  }
  const usernameError = validateUsernameOnly()
  if (usernameError) {
    error.value = usernameError
    return
  }
  if (!password.value) {
    error.value = '请输入密码'
    return
  }
  if (password.value.length < 8) {
    error.value = '密码至少 8 位'
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = '两次输入的密码不一致'
    return
  }

  loading.value = true
  try {
    const res = await api.post('/auth/register', {
      username: username.value.trim(),
      password: password.value,
      email: trimEmail(),
      code: code.value.trim()
    })
    if (res.data && res.data.success) {
      setUser(res.data.user, res.data.token)
      resetForm()
      stopTimer()
      countdown.value = 0
      emit('login', res.data.user)
      emit('close')
    } else {
      error.value = '注册失败，请重试'
    }
  } catch (err: any) {
    error.value = apiError(err, '注册失败，请重试')
  } finally {
    loading.value = false
  }
}

async function submitForgot() {
  const emailError = validateEmailOnly()
  if (emailError) {
    error.value = emailError
    return
  }
  const codeError = validateCodeOnly()
  if (codeError) {
    error.value = codeError
    return
  }
  if (!password.value) {
    error.value = '请输入新密码'
    return
  }
  if (password.value.length < 8) {
    error.value = '新密码至少 8 位'
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = '两次输入的密码不一致'
    return
  }

  loading.value = true
  try {
    const res = await api.post('/auth/forgot/reset', {
      email: trimEmail(),
      code: code.value.trim(),
      newPassword: password.value
    })
    if (res.data && res.data.success) {
      // 重置成功 → 回到登录页，用新密码登录
      switchMode('login')
      username.value = ''
      notice.value = (res.data && typeof res.data.message === 'string' && res.data.message)
        ? res.data.message
        : '密码已重置，请用新密码登录'
    } else {
      error.value = '重置失败，请重试'
    }
  } catch (err: any) {
    error.value = apiError(err, '重置失败，请重试')
  } finally {
    loading.value = false
  }
}

// ---------------- 其他入口 ----------------
function switchToTeacher() {
  switchMode('teacher')
  password.value = ''
}

function guestLogin() {
  // 游客登录使用默认 token
  const guestUser = { id: 'guest', username: '游客', isGuest: true }
  localStorage.setItem('token', 'guest')
  localStorage.setItem('user', JSON.stringify(guestUser))
  emit('login', guestUser)
  emit('close')
}
</script>

<template>
  <Transition name="modal">
    <div v-if="show" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="emit('close')">
      <div class="bg-white rounded-3xl p-8 w-full max-w-md shadow-2xl max-h-[92vh] overflow-y-auto">
        <div class="flex items-center justify-between mb-6">
          <h3 class="text-2xl font-bold text-gray-800">{{ title }}</h3>
          <button type="button" @click="emit('close')" class="text-gray-400 hover:text-gray-600 text-2xl">×</button>
        </div>

        <!-- 成功提示（发码成功 / 密码已重置） -->
        <div v-if="notice" class="bg-green-50 text-green-700 px-4 py-3 rounded-xl mb-4 text-sm">
          {{ notice }}
        </div>

        <!-- 教师密码模式的错误提示：保持原位置（表单上方） -->
        <div v-if="error && mode === 'teacher'" class="bg-red-50 text-red-600 px-4 py-3 rounded-xl mb-4 text-sm">
          {{ error }}
        </div>

        <!-- 教师密码模式：游客只读 → 输密码获得写权限（行为保持不变） -->
        <form v-if="mode === 'teacher'" novalidate @submit.prevent="handleSubmit" class="space-y-4">
          <p class="text-sm text-gray-500 leading-relaxed">
            当前为<b class="text-gray-700">游客只读模式</b>（只能看，不能改）。<br />
            输入教师密码后进入教师模式，即可建班 / 导入 / 加减分。
          </p>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">教师密码</label>
            <input
              v-model="password"
              type="password"
              placeholder="请输入教师密码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
              autofocus
            />
          </div>
          <button
            type="submit"
            class="w-full bg-gradient-to-r from-orange-400 to-pink-500 text-white py-3 rounded-xl font-bold hover:shadow-lg transition-all disabled:opacity-50"
            :disabled="loading"
          >
            {{ submitText }}
          </button>
        </form>

        <!-- 登录 -->
        <form v-else-if="mode === 'login'" novalidate @submit.prevent="handleSubmit" class="space-y-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">用户名</label>
            <input
              v-model="username"
              type="text"
              autocomplete="username"
              placeholder="请输入用户名"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">密码</label>
            <input
              v-model="password"
              type="password"
              autocomplete="current-password"
              placeholder="请输入密码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <!-- 校验 / 接口错误：按钮上方红字 -->
          <div v-if="error" class="bg-red-50 text-red-600 px-4 py-2 rounded-xl text-sm">
            {{ error }}
          </div>

          <button
            type="submit"
            class="w-full bg-gradient-to-r from-orange-400 to-pink-500 text-white py-3 rounded-xl font-bold hover:shadow-lg transition-all disabled:opacity-50"
            :disabled="loading"
          >
            {{ submitText }}
          </button>

          <div class="flex items-center justify-between text-sm pt-1">
            <button type="button" @click="switchMode('register')" class="text-orange-500 hover:text-orange-600 font-medium">
              还没有账号？注册
            </button>
            <button type="button" @click="switchMode('forgot')" class="text-gray-500 hover:text-gray-700 font-medium">
              忘记密码？
            </button>
          </div>
        </form>

        <!-- 注册 -->
        <form v-else-if="mode === 'register'" novalidate @submit.prevent="handleSubmit" class="space-y-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">邮箱</label>
            <div class="flex items-center gap-2">
              <input
                v-model="email"
                type="text"
                inputmode="email"
                autocomplete="email"
                placeholder="you@example.com"
                class="flex-1 min-w-0 border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
                :disabled="loading || sendingCode"
              />
              <button
                type="button"
                @click="sendCode('register')"
                :disabled="loading || sendingCode || countdown > 0"
                class="shrink-0 px-3 py-3 rounded-xl text-sm font-medium text-orange-600 bg-orange-50 hover:bg-orange-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {{ codeButtonText }}
              </button>
            </div>
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">验证码</label>
            <input
              :value="code"
              @input="onCodeInput"
              type="text"
              inputmode="numeric"
              maxlength="6"
              autocomplete="one-time-code"
              placeholder="6 位数字验证码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 tracking-widest focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">用户名</label>
            <input
              v-model="username"
              type="text"
              autocomplete="username"
              placeholder="3-20 位，可用中文"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
            <p class="text-xs text-gray-400 mt-1">可用中文、字母、数字、下划线</p>
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">密码</label>
            <input
              v-model="password"
              type="password"
              autocomplete="new-password"
              placeholder="至少 8 位"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">确认密码</label>
            <input
              v-model="confirmPassword"
              type="password"
              autocomplete="new-password"
              placeholder="请再次输入密码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <!-- dev 模式提示：邮件服务未配置 -->
          <div v-if="devTip" class="bg-yellow-50 text-yellow-700 px-4 py-2 rounded-xl text-sm leading-relaxed">
            邮件服务未配置：验证码在服务器日志里，请联系管理员获取
          </div>

          <div v-if="error" class="bg-red-50 text-red-600 px-4 py-2 rounded-xl text-sm">
            {{ error }}
          </div>

          <button
            type="submit"
            class="w-full bg-gradient-to-r from-orange-400 to-pink-500 text-white py-3 rounded-xl font-bold hover:shadow-lg transition-all disabled:opacity-50"
            :disabled="loading"
          >
            {{ submitText }}
          </button>

          <div class="text-center text-sm pt-1">
            <button type="button" @click="switchMode('login')" class="text-orange-500 hover:text-orange-600 font-medium">
              已有账号？返回登录
            </button>
          </div>
        </form>

        <!-- 忘记密码 -->
        <form v-else novalidate @submit.prevent="handleSubmit" class="space-y-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">注册邮箱</label>
            <div class="flex items-center gap-2">
              <input
                v-model="email"
                type="text"
                inputmode="email"
                autocomplete="email"
                placeholder="you@example.com"
                class="flex-1 min-w-0 border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
                :disabled="loading || sendingCode"
              />
              <button
                type="button"
                @click="sendCode('forgot')"
                :disabled="loading || sendingCode || countdown > 0"
                class="shrink-0 px-3 py-3 rounded-xl text-sm font-medium text-orange-600 bg-orange-50 hover:bg-orange-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {{ codeButtonText }}
              </button>
            </div>
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">验证码</label>
            <input
              :value="code"
              @input="onCodeInput"
              type="text"
              inputmode="numeric"
              maxlength="6"
              autocomplete="one-time-code"
              placeholder="6 位数字验证码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 tracking-widest focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">新密码</label>
            <input
              v-model="password"
              type="password"
              autocomplete="new-password"
              placeholder="至少 8 位"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">确认新密码</label>
            <input
              v-model="confirmPassword"
              type="password"
              autocomplete="new-password"
              placeholder="请再次输入新密码"
              class="w-full border-2 border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:border-orange-400 transition-colors"
              :disabled="loading"
            />
          </div>

          <div v-if="devTip" class="bg-yellow-50 text-yellow-700 px-4 py-2 rounded-xl text-sm leading-relaxed">
            邮件服务未配置：验证码在服务器日志里，请联系管理员获取
          </div>

          <div v-if="error" class="bg-red-50 text-red-600 px-4 py-2 rounded-xl text-sm">
            {{ error }}
          </div>

          <button
            type="submit"
            class="w-full bg-gradient-to-r from-orange-400 to-pink-500 text-white py-3 rounded-xl font-bold hover:shadow-lg transition-all disabled:opacity-50"
            :disabled="loading"
          >
            {{ submitText }}
          </button>

          <div class="text-center text-sm pt-1">
            <button type="button" @click="switchMode('login')" class="text-orange-500 hover:text-orange-600 font-medium">
              已有账号？返回登录
            </button>
          </div>
        </form>

        <div class="mt-6 text-center space-y-2">
          <button v-if="mode !== 'teacher'" type="button" @click="switchToTeacher" class="text-orange-500 hover:text-orange-600 text-sm font-medium">
            🔑 输入教师密码进入教师模式
          </button>
          <div class="text-gray-400">或</div>
          <button type="button" @click="guestLogin" class="text-gray-500 hover:text-gray-700 text-sm">
            以游客身份继续（只读）
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.modal-enter-active,
.modal-leave-active {
  transition: all 0.3s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from > div,
.modal-leave-to > div {
  transform: scale(0.95);
}
</style>
