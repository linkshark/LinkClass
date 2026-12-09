<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, nextTick, watch } from 'vue'
import { getPetType, getLevelProgress, calculateLevel, getPetLevelImage, getPetLevel1Image, getStageName, SERIES_LIST } from '@/data/pets'
import StudentCard, { type CardFx } from '@/components/StudentCard.vue'
import MobileQuickBar from '@/components/MobileQuickBar.vue'
import SeatBoard from '@/components/SeatBoard.vue'
import GroupBoard from '@/components/GroupBoard.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import AuthModal from '@/components/AuthModal.vue'
import { useToast } from '@/composables/useToast'
import { useAuth } from '@/composables/useAuth'
import { useRealtime, type ScoreEvent } from '@/composables/useRealtime'
import { track } from '@/utils/telemetry'
import { NoiseStateMachine, startMicrophoneSampler, playChime, classify as classifyNoise, checkMicrophoneEnv, explainMicError, describeMicEnv, type NoiseState, type SamplerHandle } from '@/utils/noiseMeter'
import { unlockAudio, playScoreUp, playScoreDown, playLevelUp, playGraduated } from '@/utils/sfx'

// Types
interface Class {
  id: string
  name: string
  created_at: number
}

interface Student {
  id: string
  class_id: string
  name: string
  student_no: string | null
  total_points: number
  pet_type: string | null
  pet_level: number
  pet_exp: number
}

// Toast 提示
const toast = useToast()

// 用户认证
const { isGuest, username, logout, api, needTeacherAuth, isAdmin, user } = useAuth()
// 演示班标记：班级名含「演示」且当前是游客身份（双条件，避免误伤名字里带"演示"的真实班级）
const isDemoClass = (c: any) => !!c && isGuest.value && String(c.name || '').indexOf('演示') >= 0
// 管理员在大屏也能切到任意班级，标注归属避免投错屏
const classOptionLabel = (c: any) => {
  const name = String(c.name || '')
  // 演示班在选项里也带 🎭：老师一眼能看出这是示例班级，不是自己的班
  const label = isDemoClass(c) ? (name.indexOf('演示') >= 0 ? name + ' 🎭' : name + ' · 演示 🎭') : name
  if (!isAdmin.value) return label
  return c.user_id === user.value?.id ? label : `${label}（${c.owner_name || '他人'}）`
}
const showAuthModal = ref(false)
// 打开 AuthModal 的模式（需要操作权限时统一走登录）
const authModalMode = ref<'login' | 'register'>('login')
watch(needTeacherAuth, (v) => {
  if (v) {
    authModalMode.value = 'login'
    showAuthModal.value = true
  }
})

// 用户菜单
const showUserMenu = ref(false)

interface Rule {
  id: string
  name: string
  points: number
  category: string
  is_custom?: boolean
}

// State
const classes = ref<Class[]>([])
const currentClass = ref<Class | null>(null)
const students = ref<Student[]>([])
const rules = ref<Rule[]>([])
const searchQuery = ref('')

// Modals
const showClassModal = ref(false)
const showStudentModal = ref(false)
const showImportModal = ref(false)
const showAddModal = ref(false)
const showPetModal = ref(false)
// 领养图鉴：按系列分组（默认系列排第一，task-15 适配）
const activeSeries = ref('')
const activeSeriesPets = computed(() => SERIES_LIST.find(sr => sr.name === activeSeries.value)?.pets || [])
const activeSeriesDesc = computed(() => SERIES_LIST.find(sr => sr.name === activeSeries.value)?.desc || '')
function openPetSeriesModal() {
  activeSeries.value = SERIES_LIST.find(sr => sr.isDefault)?.name || SERIES_LIST[0]?.name || ''
}
function rarityClass(rarity?: string): string {
  switch (rarity) {
    case '传说': return 'bg-gradient-to-r from-amber-200 to-yellow-100 text-amber-700'
    case '史诗': return 'bg-gradient-to-r from-purple-200 to-fuchsia-100 text-purple-700'
    case '精良': return 'bg-gradient-to-r from-blue-200 to-cyan-100 text-blue-700'
    default: return 'bg-gray-100 text-gray-500'
  }
}
const showRecordsModal = ref(false)
const newClassName = ref('')
const editingClass = ref<Class | null>(null)
const newStudentName = ref('')
const newStudentNo = ref('')
const importText = ref('')
const selectedStudent = ref<Student | null>(null)
const evaluationRecords = ref<any[]>([])
const selectedEvalTab = ref('学习')
const showRulesModal = ref(false)
const newRuleName = ref('')
const newRulePoints = ref(1)
const newRuleCategory = ref('学习')
const batchMode = ref(false)
const selectedStudents = ref<Set<string>>(new Set())
const showClassMenu = ref(false)
const showStudentMenu = ref(false)
const showEvalMenu = ref(false)
const showDeleteStudentMode = ref(false)
const deleteStudentList = ref<string[]>([])
const recordsPage = ref(1)
const recordsPageSize = 20
const totalRecords = ref(0)
const sortBy = ref<'name' | 'studentNo' | 'progress'>('name')
const sortOrder = ref<'asc' | 'desc'>('asc')
const showSortMenu = ref(false)
const showPetMenu = ref(false)

// 确认对话框状态
const confirmDialog = ref({
  show: false,
  title: '确认',
  message: '',
  confirmText: '确认',
  cancelText: '取消',
  type: 'info' as 'info' | 'warning' | 'danger',
  onConfirm: () => {}
})

// 通用确认函数
function showConfirm(options: {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  type?: 'info' | 'warning' | 'danger'
  onConfirm: () => void
}) {
  confirmDialog.value = {
    show: true,
    title: options.title,
    message: options.message,
    confirmText: options.confirmText || '确认',
    cancelText: options.cancelText || '取消',
    type: options.type || 'info',
    onConfirm: () => {
      options.onConfirm()
      confirmDialog.value.show = false
    }
  }
}

// 进化过场（task-16 一等公民）：白光闪 → 屏幕抖动 → 剪影 → 现形 + 音效
const evoCine = ref<{ name: string; oldLevel: number; newLevel: number; petType: string; stageName: string } | null>(null)
const evoPhase = ref<'flash' | 'shake' | 'silhouette' | 'reveal'>('flash')
let evoTimers: ReturnType<typeof setTimeout>[] = []

const isLoaded = ref(false)
const isLoading = ref(true)

// 图片加载状态
const imageLoaded = ref<Record<string, boolean>>({})

// 详情面板
const showDetailPanel = ref(false)
const detailStudent = ref<Student | null>(null)
const detailEvalTab = ref('学习')

// v2.0 排行榜：客户端排序（学生全量在内存，无需新后端接口）
const showLeaderboard = ref(false)
const leaderboardAll = ref(false)
// 演示/测试学生由后端 is_demo 字段标记（取代原来按姓名 /^测试/ 的硬编码，避免误伤真实学生）
const isDemoStudent = (s: any) => !!(s && (s.is_demo === 1 || s.is_demo === true || s.is_demo === '1'))
const rankedStudents = computed(() =>
  [...students.value].filter((s) => !isDemoStudent(s)).sort((a, b) => b.total_points - a.total_points)
)
const leaderboard = computed(() =>
  leaderboardAll.value ? rankedStudents.value : rankedStudents.value.slice(0, 10)
)

// v2.0 今日动态流：拉最近评价 + WS 实时前置追加
const showFeed = ref(false)
const feedLoading = ref(false)
// evaluation_records 列：points/reason/category/timestamp + JOIN 出 student_name
interface FeedItem { id: string; studentName: string; ruleName: string; points: number; createdAt: number }
const feedItems = ref<FeedItem[]>([])
async function fetchFeed() {
  feedLoading.value = true
  try {
    const res = await api.get('/evaluations', { params: { classId: currentClass.value?.id, page: 1, pageSize: 50 } })
    feedItems.value = ((res.data.records || []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      studentName: String(r.student_name ?? ''),
      ruleName: String(r.reason ?? ''),
      points: Number(r.points ?? 0),
      createdAt: Number(r.timestamp ?? 0)
    }))
  } catch (error) {
    console.error('动态流加载失败:', error)
    toast.error('动态流加载失败，请重试')
  } finally {
    feedLoading.value = false
  }
}
function openFeed() {
  showFeed.value = true
  fetchFeed()
}
// 离开页面时把计时器/点名定时器收干净，避免后台空转
onUnmounted(() => {
  if (timerHandle) window.clearInterval(timerHandle)
  if (pickerHandle) window.clearInterval(pickerHandle)
})

// ===================== P0 课堂工具 / 光荣榜 / 家长周报 =====================

// 随机点名
const showPicker = ref(false)
const pickerResult = ref<Student | null>(null)
const pickerRolling = ref(false)
const pickerHistory = ref<string[]>([])
function openPicker() {
  pickerResult.value = null
  showPicker.value = true
}
let pickerHandle: number | undefined
function rollPick() {
  const pool = students.value
  if (!pool.length) return
  pickerRolling.value = true
  let ticks = 0
  if (pickerHandle) window.clearInterval(pickerHandle)
  const spin = window.setInterval(() => {
    pickerResult.value = pool[Math.floor(Math.random() * pool.length)]
    ticks++
    if (ticks > 14) {
      window.clearInterval(spin)
      pickerHandle = undefined
      const final = pool[Math.floor(Math.random() * pool.length)]
      pickerResult.value = final
      pickerRolling.value = false
      if (final && !pickerHistory.value.includes(final.name)) pickerHistory.value.unshift(final.name)
      pickerHistory.value = pickerHistory.value.slice(0, 6)
    }
  }, 70)
  pickerHandle = spin
}

// 点名后可直接加分的快捷规则（取正分且最常用的几条）
const quickRules = computed(() => rules.value.filter((r) => r.points > 0).slice(0, 4))
async function awardQuick(stu: Student, ruleId: string) {
  const rule = rules.value.find((r) => r.id === ruleId)
  if (!rule || !currentClass.value) return
  try {
    await api.post('/evaluations', {
      classId: currentClass.value.id,
      studentId: stu.id,
      points: rule.points,
      reason: rule.name,
      category: rule.category,
      ruleId: rule.id
    })
    toast.success(`${stu.name} ${rule.name} +${rule.points}`)
  } catch (error) {
    console.error('加分失败:', error)
    toast.error('加分失败，请重试')
  }
}

// 计时器
const showTimer = ref(false)
const timerTotal = ref(60)
const timerLeft = ref(60)
const timerRunning = ref(false)
let timerHandle: number | undefined
function setTimer(sec: number) {
  stopTimer()
  timerTotal.value = sec
  timerLeft.value = sec
}
function startTimer() {
  if (timerRunning.value) return
  if (timerLeft.value <= 0) timerLeft.value = timerTotal.value
  timerRunning.value = true
  timerHandle = window.setInterval(() => {
    timerLeft.value -= 1
    if (timerLeft.value <= 0) {
      stopTimer()
      toast.success('⏰ 时间到！')
    }
  }, 1000)
}
function stopTimer() {
  timerRunning.value = false
  if (timerHandle) { window.clearInterval(timerHandle); timerHandle = undefined }
}
const timerDisplay = computed(() => {
  const m = Math.floor(timerLeft.value / 60)
  const s = timerLeft.value % 60
  return `${m}:${String(s).padStart(2, '0')}`
})

// 随机分组
const showGroups = ref(false)
const groupCount = ref(6)
const groups = ref<Student[][]>([])
function makeGroups() {
  const pool = students.value.slice()
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  const n = Math.max(2, Math.min(12, groupCount.value))
  const out: Student[][] = Array.from({ length: n }, () => [])
  pool.forEach((st, i) => out[i % n].push(st))
  groups.value = out
}

// 光荣榜
const showHonor = ref(false)
const honorLoading = ref(false)
const honor = ref<any>(null)
async function openHonor() {
  showHonor.value = true
  honorLoading.value = true
  try {
    const res = await api.get(`/share/honor/${currentClass.value?.id}`)
    honor.value = res.data
  } catch (error) {
    console.error('光荣榜加载失败:', error)
    toast.error('光荣榜加载失败')
  } finally {
    honorLoading.value = false
  }
}

// ===================== 覆盖度体检（A：让每个孩子都被看见） =====================
const showCoverage = ref(false)
const coverageLoading = ref(false)
const coverage = ref<any>(null)
// 一键补关注用的规则：优先"课堂积极发言"，否则取第一条正分规则
const careRule = computed(() => {
  const preferred = rules.value.find((r) => r.name.includes('积极') && r.points > 0)
  return preferred || rules.value.filter((r) => r.points > 0)[0] || null
})

async function openCoverage() {
  showCoverage.value = true
  track('action', 'coverage_open')
  await loadCoverage()
}

// 静默刷新摘要（只为了顶栏红点，不打开面板）
async function refreshCoverageBadge() {
  if (!currentClass.value) return
  try {
    const res = await api.get(`/coverage/${currentClass.value.id}`, { params: { days: 7 } })
    coverage.value = res.data
  } catch { /* 拉不到就保持原样，不打扰老师 */ }
}

async function loadCoverage() {
  if (!currentClass.value) return
  coverageLoading.value = true
  try {
    const res = await api.get(`/coverage/${currentClass.value.id}`, { params: { days: 7 } })
    coverage.value = res.data
  } catch (error) {
    console.error('覆盖度统计失败:', error)
    toast.error('覆盖度统计失败，请重试')
  } finally {
    coverageLoading.value = false
  }
}

// 给一个孩子补一次关注（复用评价接口，走 WS 广播，白板同步弹分）
async function careOne(stu: { id: string; name: string }) {
  const rule = careRule.value
  if (!rule || !currentClass.value) {
    toast.error('没有可用的加分规则，请先添加一条')
    return
  }
  try {
    await api.post('/evaluations', {
      classId: currentClass.value.id,
      studentId: stu.id,
      points: rule.points,
      reason: rule.name,
      category: rule.category,
      ruleId: rule.id
    })
    toast.success(`${stu.name}：${rule.name} +${rule.points}`)
    await loadCoverage()
  } catch (error) {
    console.error('补关注失败:', error)
    toast.error('操作失败，请重试')
  }
}

// 随机抽 N 位"本周没被看见"的孩子，各补一次关注（均衡注意力的最省事做法）
async function careBatch(n = 5) {
  if (!coverage.value) return
  const pool = [...(coverage.value.silentThisWeek || [])]
  if (!pool.length) {
    toast.success('本周每个孩子都被看见过啦')
    return
  }
  const picked: { id: string; name: string }[] = []
  while (picked.length < Math.min(n, pool.length)) {
    picked.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
  }
  for (const stu of picked) {
    await careOne(stu)
  }
  toast.success(`已给 ${picked.map((p) => p.name).join('、')} 各补一次关注`)
}

// ---------------- 课堂噪音计（只测音量，不录音） ----------------
const showNoise = ref(false)
const noiseLevel = ref(0)
const noiseState = ref<NoiseState>('quiet')
const noiseRunning = ref(false)
const noisePending = ref(false)
const noiseError = ref('')
const noiseSteps = ref<string[]>([])
const noiseDiag = ref('')
const noiseRawError = ref('')
const noiseThreshold = ref(62)
const noiseChime = ref(true)
const noiseAutoRecord = ref(true)
const noisePeak = ref(0)
let noiseSampler: SamplerHandle | null = null
let noiseMachine: NoiseStateMachine | null = null
let noiseTimer: number | undefined

// 安静挑战
const challenge = ref<{ id: string; targetSeconds: number; endsAt: number; overCount: number; maxLevel: number } | null>(null)
const challengeLeft = ref(0)
const challengeResult = ref<{ overCount: number; maxLevel: number } | null>(null)
let challengeTicker: number | undefined

async function loadNoiseSettings() {
  if (!currentClass.value) return
  try {
    const res = await api.get(`/noise/settings/${currentClass.value.id}`)
    const st = res.data.settings || {}
    noiseThreshold.value = Number(st.threshold) || 62
    noiseChime.value = !!st.chime
    noiseAutoRecord.value = !!st.autoRecord
  } catch { /* 用默认值 */ }
}

async function openNoise() {
  showNoise.value = true
  await loadNoiseSettings()
}

// 演示模式：不占用麦克风，用一条模拟曲线走一遍界面（老师想先看看效果、或设备没麦克风时用）
let demoTimer: number | undefined
function startNoiseDemo() {
  stopNoise()
  noiseRunning.value = true
  noiseMachine = new NoiseStateMachine({ threshold: noiseThreshold.value, sustainMs: 4000, releaseMs: 1500 })
  let t = 0
  demoTimer = window.setInterval(() => {
    t += 1
    // 30 秒一循环：安静 → 逐渐变吵 → 回落
    const phase = (t % 60) / 60
    const base = 24 + Math.sin(phase * Math.PI * 2) * 22 + (phase > 0.45 && phase < 0.7 ? 28 : 0)
    const jitter = (Math.random() - 0.5) * 8
    noiseLevel.value = Math.max(0, Math.min(100, Math.round(base + jitter)))
    noisePeak.value = Math.max(noisePeak.value, noiseLevel.value)
    noiseState.value = classifyNoise(noiseLevel.value, noiseThreshold.value, noiseState.value)
    if (!noiseMachine) return
    const action = noiseMachine.push(noiseLevel.value, Date.now())
    if (action?.type === 'loudStart') {
      if (noiseChime.value) playChime()
      if (challenge.value) challenge.value.overCount += 1
    } else if (action?.type === 'loudEnd' && action.event) {
      if (challenge.value) challenge.value.maxLevel = Math.max(challenge.value.maxLevel, action.event.maxLevel)
    }
  }, 400)
}

async function startNoise() {
  if (demoTimer) { window.clearInterval(demoTimer); demoTimer = undefined }
  noisePending.value = true
  noiseError.value = ''
  noiseSteps.value = []
  noiseError.value = ''
  try {
    noiseMachine = new NoiseStateMachine({
      threshold: noiseThreshold.value,
      sustainMs: 4000,
      releaseMs: 1500
    })
    noiseSampler = await startMicrophoneSampler((lv) => {
      noiseLevel.value = Math.round(lv)
      noisePeak.value = Math.max(noisePeak.value, noiseLevel.value)
      noiseState.value = classifyNoise(noiseLevel.value, noiseThreshold.value, noiseState.value)
    }, 120)
    noiseRunning.value = true
    noiseError.value = ''
    noiseSteps.value = []
    noiseDiag.value = describeMicEnv(await checkMicrophoneEnv())
    noiseTimer = window.setInterval(() => {
      if (!noiseMachine) return
      const action = noiseMachine.push(noiseLevel.value, Date.now())
      if (action?.type === 'loudStart') {
        if (noiseChime.value) playChime()
        if (challenge.value) challenge.value.overCount += 1
      } else if (action?.type === 'loudEnd' && action.event) {
        if (challenge.value) challenge.value.maxLevel = Math.max(challenge.value.maxLevel, action.event.maxLevel)
        if (noiseAutoRecord.value) recordNoiseEvent(action.event, challenge.value ? 'challenge' : 'screen')
      }
    }, 250)
  } catch (e: any) {
    // 失败时先自检环境，再给出"照着做就能解决"的步骤，而不是一句权限被拒
    try {
      const diag = await checkMicrophoneEnv()
      diag.errorName = e?.name || ''
      diag.errorMessage = e?.message || ''
      noiseDiag.value = describeMicEnv(diag)
      const info = explainMicError(e, diag)
      noiseError.value = info.message
      noiseSteps.value = info.steps
      noiseRawError.value = e?.message || ''
    } catch {
      noiseError.value = e?.message || '无法启动麦克风'
      noiseSteps.value = []
    }
  } finally {
    noisePending.value = false
  }
}

function stopNoise() {
  noiseRunning.value = false
  if (demoTimer) { window.clearInterval(demoTimer); demoTimer = undefined }
  if (noiseTimer) { window.clearInterval(noiseTimer); noiseTimer = undefined }
  if (noiseSampler) { noiseSampler.stop(); noiseSampler = null }
  noiseMachine = null
  noiseLevel.value = 0
  noiseState.value = 'quiet'
}

async function copyMicInfo() {
  const text = [
    '【课堂噪音计排查】',
    '环境：' + (noiseDiag.value || '未知'),
    '错误：' + (noiseRawError.value || '无'),
    '地址：' + location.href,
    '浏览器：' + navigator.userAgent
  ].join('\n')
  try {
    await navigator.clipboard.writeText(text)
    toast.success('排查信息已复制，直接发给管理员即可')
  } catch {
    toast.error('复制失败，请手动截图')
  }
}

async function recordNoiseEvent(ev: any, source: string) {
  if (!currentClass.value) return
  try {
    await api.post('/noise/events', {
      classId: currentClass.value.id,
      startedAt: ev.startedAt,
      endedAt: ev.endedAt,
      maxLevel: ev.maxLevel,
      avgLevel: ev.samples ? Math.round(ev.sumLevel / ev.samples) : ev.maxLevel,
      threshold: ev.threshold,
      source
    })
  } catch { /* 静默 */ }
}

async function startChallenge(minutes: number) {
  if (!currentClass.value) return
  try {
    if (!noiseRunning.value) await startNoise()
    const targetSeconds = minutes * 60
    const res = await api.post(`/noise/challenge/${currentClass.value.id}/start`, { targetSeconds })
    challenge.value = {
      id: res.data.challenge.id,
      targetSeconds,
      endsAt: Date.now() + targetSeconds * 1000,
      overCount: 0,
      maxLevel: 0
    }
    challengeResult.value = null
    if (challengeTicker) window.clearInterval(challengeTicker)
    challengeTicker = window.setInterval(() => {
      if (!challenge.value) return
      const left = Math.max(0, Math.round((challenge.value.endsAt - Date.now()) / 1000))
      challengeLeft.value = left
      if (left <= 0) finishChallenge(false)
    }, 500)
    track('action', 'quiet_challenge_start', String(minutes))
  } catch {
    toast.error('开始安静挑战失败')
  }
}

async function finishChallenge(cancelled: boolean) {
  if (!challenge.value) return
  const c = challenge.value
  if (challengeTicker) { window.clearInterval(challengeTicker); challengeTicker = undefined }
  try {
    await api.post(`/noise/challenge/${c.id}/finish`, {
      overCount: c.overCount,
      maxLevel: c.maxLevel || noisePeak.value,
      cancelled
    })
  } catch { /* 静默 */ }
  challengeResult.value = { overCount: c.overCount, maxLevel: c.maxLevel || noisePeak.value }
  challenge.value = null
  challengeLeft.value = 0
  stopNoise()
  track('action', cancelled ? 'quiet_challenge_cancel' : 'quiet_challenge_done', String(c.overCount))
}

// 安静达成后记一次班级荣誉（老师确认才记，不自动）
async function saveAchievement() {
  if (!currentClass.value || !challengeResult.value) return
  try {
    await api.post('/noise/achievements', {
      classId: currentClass.value.id,
      kind: 'quiet',
      title: '安静小达人',
      note: `安静挑战 ${challengeLeft.value ? Math.round(challengeLeft.value / 60) : ''} 分钟全程达成`
    })
    toast.success('已记入班级荣誉')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '记录失败')
  }
}

// 挑战完成后老师手动给全班加分（不自动加分是设计边界）
async function awardQuietClass() {
  if (!currentClass.value || !students.value.length) return
  const ids = students.value.filter((s) => !isDemoStudent(s)).map((s) => s.id)
  if (!ids.length) return
  try {
    await api.post('/admin/evaluate-batch', {
      classId: currentClass.value.id,
      studentIds: ids,
      points: 1,
      reason: '安静挑战达成',
      category: '行为'
    })
    toast.success(`已给全班 ${ids.length} 人各加 1 分`)
    challengeResult.value = null
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '加分失败')
  }
}

// 今日考勤角标（迟到/请假/缺勤才显示）
const todayAttendance = ref<any[]>([])
const showAttendance = ref(false)
const attendanceLoaded = ref(false)
async function loadTodayAttendance(force = false) {
  if (!currentClass.value) return
  if (attendanceLoaded.value && !force) return
  try {
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const res = await api.get(`/attendance/${currentClass.value.id}`, { params: { date: today } })
    const records = (res.data.records || []) as any[]
    todayAttendance.value = records.filter((r) => r.status && r.status !== 'present')
    attendanceLoaded.value = true
  } catch {
    // 拿不到就当没有考勤，不影响上课
  }
}
const attendanceText = computed(() => {
  const c: Record<string, number> = { late: 0, leave: 0, absent: 0 }
  for (const r of todayAttendance.value) c[r.status] = (c[r.status] || 0) + 1
  const parts: string[] = []
  if (c.late) parts.push(`迟到${c.late}`)
  if (c.leave) parts.push(`请假${c.leave}`)
  if (c.absent) parts.push(`缺勤${c.absent}`)
  return parts.join(' ')
})
const statusLabel = (s: string) => ({ late: '迟到', leave: '请假', absent: '缺勤' } as Record<string, string>)[s] || s

// 家长周报：生成只读分享链接
const showWeekReport = ref(false)
const reportLoading = ref(false)
const reportLink = ref('')
const reportStudent = ref<Student | null>(null)
// 学生档案（全息视图）入口：带部署 base 前缀，新窗口打开后台档案页
const adminProfileBase = `${(import.meta as any).env.BASE_URL || '/pet-garden/'}admin/students/`
async function createWeekReport(stu: Student) {
  reportStudent.value = stu
  reportLink.value = ''
  showWeekReport.value = true
  reportLoading.value = true
  try {
    const res = await api.post(`/share/student/${stu.id}`, { days: 7 })
    reportLink.value = window.location.origin + (import.meta as any).env.BASE_URL + 'r/' + res.data.token
    track('action', 'report_link')
  } catch (error) {
    console.error('生成周报失败:', error)
    toast.error('生成周报失败，请重试')
  } finally {
    reportLoading.value = false
  }
}
async function copyReportLink() {
  try {
    await navigator.clipboard.writeText(reportLink.value)
    toast.success('链接已复制，可以发到家长群了')
  } catch {
    toast.error('复制失败，请手动长按选择链接')
  }
}

// 奖状生成（纯 canvas，无第三方依赖）
async function makeCertificate(stu: { id: string; name: string; petName?: string | null }, title: string, reason: string) {
  const W = 1000, H = 700
  const cv = document.createElement('canvas')
  cv.width = W; cv.height = H
  const ctx = cv.getContext('2d')
  if (!ctx) return
  // 背景
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, '#fff7ed'); g.addColorStop(0.5, '#ffe4e6'); g.addColorStop(1, '#fef3c7')
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
  // 边框
  ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 10; ctx.strokeRect(28, 28, W - 56, H - 56)
  ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.strokeRect(48, 48, W - 96, H - 96)
  // 标题
  ctx.textAlign = 'center'
  ctx.fillStyle = '#b45309'
  ctx.font = 'bold 58px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(title, W / 2, 150)
  ctx.font = '24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = '#92400e'
  ctx.fillText('班级管理平台 · ' + (currentClass.value?.name || ''), W / 2, 196)
  // 姓名
  ctx.fillStyle = '#7c2d12'
  ctx.font = 'bold 84px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(stu.name, W / 2, 330)
  // 事由
  ctx.fillStyle = '#78350f'
  ctx.font = '30px "PingFang SC", "Microsoft YaHei", sans-serif'
  wrapText(ctx, reason, W / 2, 400, W - 260, 44)
  // 宠物
  if (stu.petName) {
    ctx.fillStyle = '#a16207'
    ctx.font = '26px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText('TA 的伙伴：' + stu.petName, W / 2, 520)
  }
  // 日期与落款
  const d = new Date()
  ctx.fillStyle = '#92400e'
  ctx.font = '24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(`${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`, W / 2, 610)
  const link = document.createElement('a')
  link.download = `${title}-${stu.name}.png`
  link.href = cv.toDataURL('image/png')
  link.click()
  toast.success('奖状已生成，可直接打印')
}
function wrapText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
  let line = ''
  let yy = y
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      ctx.fillText(line, x, yy)
      line = ch
      yy += lineHeight
    } else {
      line += ch
    }
  }
  if (line) ctx.fillText(line, x, yy)
}

function feedTime(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

// 评分动效：WS 事件驱动的按卡 FX（key=ts 保证快速连击也能触发）
const cardFx = ref<Record<string, CardFx | null>>({})

// 加分后就地反馈条（学生 + 原因 + 分值 + 撤回），5s 自动消失，可被下一次加分覆盖
interface ScoreFeedback {
  id: string
  studentName: string
  ruleName: string
  delta: number
}
const scoreFeedback = ref<ScoreFeedback | null>(null)
let scoreFeedbackTimer: ReturnType<typeof setTimeout> | null = null

function hideScoreFeedback() {
  if (scoreFeedbackTimer) {
    clearTimeout(scoreFeedbackTimer)
    scoreFeedbackTimer = null
  }
  scoreFeedback.value = null
}

function showScoreFeedback(e: ScoreEvent) {
  hideScoreFeedback()
  scoreFeedback.value = {
    id: e.id,
    studentName: e.studentName,
    ruleName: e.ruleName,
    delta: e.delta
  }
  scoreFeedbackTimer = setTimeout(() => {
    scoreFeedback.value = null
    scoreFeedbackTimer = null
  }, 5000)
}

// 撤回本次加分：优先按记录 id，缺失时退回「撤回最新一条」
async function revokeScoreFeedback() {
  const fb = scoreFeedback.value
  if (!fb) return
  try {
    if (fb.id) {
      await api.delete(`/evaluations/${fb.id}`)
    } else if (currentClass.value) {
      await api.delete(`/evaluations/latest?classId=${currentClass.value.id}`)
    } else {
      toast.error('撤回失败')
      return
    }
    track('action', 'score_undo')
    toast.success('已撤回')
    hideScoreFeedback()
    await loadEvaluationRecords()
  } catch (error) {
    console.error('撤回失败:', error)
    toast.error('撤回失败，请重试')
  }
}

// 学生评价记录
const studentRecords = ref<any[]>([])



function toggleSortMenu() {
  showSortMenu.value = !showSortMenu.value
}

function setSort(by: 'name' | 'studentNo' | 'progress', order: 'asc' | 'desc') {
  sortBy.value = by
  sortOrder.value = order
  showSortMenu.value = false
}

// Computed
const filteredStudents = computed(() => {
  let result = [...students.value]
  if (searchQuery.value) {
    result = result.filter(s => s.name.includes(searchQuery.value))
  }
  
  result.sort((a, b) => {
    let comparison = 0
    switch (sortBy.value) {
      case 'name':
        comparison = a.name.localeCompare(b.name)
        break
      case 'studentNo':
        const noA = a.student_no || ''
        const noB = b.student_no || ''
        comparison = noA.localeCompare(noB)
        break
      case 'progress':
        const levelA = calculateLevel(a.pet_exp || 0)
        const levelB = calculateLevel(b.pet_exp || 0)
        if (levelA !== levelB) {
          comparison = levelA - levelB
        } else {
          comparison = (a.pet_exp || 0) - (b.pet_exp || 0)
        }
        break
    }
    return sortOrder.value === 'asc' ? comparison : -comparison
  })
  
  return result
})

const categories = ['学习', '行为', '健康', '其他']

const currentCategoryRules = computed(() => {
  return rules.value.filter(r => r.category === selectedEvalTab.value)
})





// 计算显示等级（基于经验值实时计算，修复数据不一致问题）
function getDisplayLevel(student: Student): number {
  return calculateLevel(student.pet_exp)
}

// ===================== 上次使用的正式班级 =====================
// 按老师账号分别记录（pet-garden-last-class:<userId>）：
// 1. 游客切班一律不记，演示班才不会被带进老师的登录态；
// 2. 登录时 useAuth 会清掉 pet-garden-current-class / admin-class-id，
//    所以恢复位置必须存在一个不受身份切换清理的键里，否则每次登录都回到第一个班。
function lastUsedClassKey(): string {
  const uid = user.value && user.value.id ? String(user.value.id) : ''
  return uid ? 'pet-garden-last-class:' + uid : ''
}

function rememberCurrentClass(id: string) {
  if (isGuest.value || !id) return
  try {
    localStorage.setItem('pet-garden-current-class', id)
    const key = lastUsedClassKey()
    if (key) localStorage.setItem(key, id)
  } catch { /* 隐私模式等禁止写 localStorage 时忽略 */ }
}

function recallCurrentClassId(): string {
  try {
    const key = lastUsedClassKey()
    if (key) {
      const byUser = localStorage.getItem(key)
      if (byUser) return byUser
    }
    // 游客不读单键：单键里可能是别的老师（或演示班）留下的位置
    if (!isGuest.value) return localStorage.getItem('pet-garden-current-class') || ''
  } catch { /* 忽略存储异常 */ }
  return ''
}

// API calls
async function loadClasses() {
  try {
    const res = await api.get('/classes')
    classes.value = res.data.classes
    if (classes.value.length > 0) {
      const savedClassId = recallCurrentClassId()
      const savedClass = savedClassId ? classes.value.find(c => c.id === savedClassId) : null

      if (savedClass) {
        // 上次的班级还在自己的列表里 → 直接恢复
        await selectClass(savedClass)
      } else if (!currentClass.value || !classes.value.find(c => c.id === currentClass.value?.id)) {
        // 不在了（被删 / 换了账号）→ 回落到第一个班
        await selectClass(classes.value[0])
      }
    } else {
      currentClass.value = null
      students.value = []
    }
  } catch (error) {
    console.error('加载班级失败:', error)
  }
}

async function selectClass(cls: Class) {
  currentClass.value = cls
  // 游客切班不写「上次使用的班级」，否则老师登录后会被带回演示班
  rememberCurrentClass(cls.id)
  await loadStudents()
  refreshCoverageBadge()
  loadTodayAttendance(true)
}

async function loadStudents() {
  if (!currentClass.value) return
  const res = await api.get(`/students/classes/${currentClass.value.id}/students`)
  students.value = res.data.students
}

async function loadRules() {
  const res = await api.get('/rules')
  rules.value = res.data.rules
}

const isCreatingClass = ref(false)
async function createClass() {
  if (!newClassName.value.trim() || isCreatingClass.value) return
  isCreatingClass.value = true
  try {
    const res = await api.post('/classes', { name: newClassName.value.trim() })
    const createdId = res.data.id
    newClassName.value = ''
    showClassModal.value = false
    await loadClasses()
    // 切换到刚创建的班级（task-20：不再停在旧班）
    const created = classes.value.find(c => c.id === createdId)
    if (created) await selectClass(created)
    toast.success('班级创建成功！')
  } catch (error: any) {
    console.error('创建班级失败:', error)
    toast.error(error.response?.data?.error || '创建班级失败，请重试')
  } finally {
    isCreatingClass.value = false
  }
}

async function updateClass() {
  if (!newClassName.value.trim()) {
    toast.warning('请输入班级名称')
    return
  }
  const classToEdit = editingClass.value
  if (!classToEdit) return
  try {
    const newName = newClassName.value.trim()
    await api.put(`/classes/${classToEdit.id}`, { name: newName })
    // 如果当前选中的班级被修改，更新当前班级名称
    if (currentClass.value?.id === classToEdit.id) {
      currentClass.value = { ...currentClass.value, name: newName } as Class
    }
    newClassName.value = ''
    editingClass.value = null
    showClassModal.value = false
    await loadClasses()
  } catch (error) {
    console.error('更新班级失败:', error)
    toast.error('更新班级失败，请重试')
  }
}

function openCreateClassModal() {
  editingClass.value = null
  newClassName.value = ''
  showClassMenu.value = false
  showClassModal.value = true
}

function openEditClassModal() {
  if (!currentClass.value) return
  editingClass.value = currentClass.value
  newClassName.value = currentClass.value.name
  showClassMenu.value = false
  showClassModal.value = true
}

async function deleteClass(id: string) {
  showClassMenu.value = false
  showConfirm({
    title: '删除班级',
    message: '确定删除该班级？所有学生数据将一并删除！',
    confirmText: '删除',
    cancelText: '取消',
    type: 'danger',
    onConfirm: async () => {
      try {
        await api.delete(`/classes/${id}`, { data: { confirm: (classes.value.find(c => c.id === id) || {}).name || '' } })
        if (currentClass.value?.id === id) {
          currentClass.value = null
          students.value = []
        }
        await loadClasses()
        toast.success('班级删除成功！')
      } catch (error: any) {
        console.error('删除班级失败:', error)
        toast.error(error.response?.data?.error || '删除失败，请重试')
      }
    }
  })
}

async function addStudent() {
  if (!newStudentName.value.trim() || !currentClass.value) return
  try {
    await api.post('/students', {
      classId: currentClass.value.id,
      name: newStudentName.value.trim(),
      studentNo: newStudentNo.value.trim() || null
    })
    newStudentName.value = ''
    newStudentNo.value = ''
    showStudentModal.value = false
    await loadStudents()
  } catch (error) {
    console.error('添加学生失败:', error)
    toast.error('添加学生失败，请重试')
  }
}

function openImportModal() {
  importText.value = ''
  showImportModal.value = true
}

// 解析导入文本：一行一个学生，行内第一段=姓名，其余=学号（task-21：与预览共用）
function parseImportText(text: string): Array<{ name: string; studentNo: string }> {
  const out: Array<{ name: string; studentNo: string }> = []
  for (const line of text.trim().split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/[\t,\s;]+/)
    if (parts.length >= 2) {
      out.push({ name: parts[0], studentNo: parts.slice(1).join('') })
    } else if (parts.length === 1) {
      out.push({ name: parts[0], studentNo: '' })
    }
  }
  return out
}

// 导入预览：粘贴后即时显示将导入多少人（防"照示例丢 2/3"）
const importPreview = computed(() => parseImportText(importText.value))

async function importStudents() {
  if (!importText.value.trim() || !currentClass.value) return

  const students = parseImportText(importText.value)

  if (students.length === 0) {
    toast.warning('没有识别到学生信息')
    return
  }
  
  try {
    const res = await api.post('/students/import', {
      classId: currentClass.value.id,
      students
    })
    const skipped = res.data.skipped || 0
    toast.success(`成功导入 ${res.data.imported} 名学生${skipped ? `，跳过重名 ${skipped} 名` : ''}`)
    showImportModal.value = false
    importText.value = ''
    await loadStudents()
  } catch (error) {
    console.error('导入失败:', error)
    toast.error('导入失败，请重试')
  }
}

// 清空本班学生（开学换真实名单用）：二次确认 + 服务端自动快照
async function clearClassStudents() {
  if (!currentClass.value) return
  const count = students.value.length
  if (!count) {
    toast.warning('这个班还没有学生')
    return
  }
  showConfirm({
    title: '清空本班学生？',
    message: `将删除「${currentClass.value.name}」里的全部 ${count} 名学生，以及他们的积分记录、宠物、徽章和家长分享链接。\n\n班级本身和评价规则会保留。服务器会先自动存一份快照，可以找回。`,
    confirmText: `确认清空 ${count} 人`,
    cancelText: '取消',
    type: 'danger',
    onConfirm: async () => {
      try {
        const res = await api.delete(`/classes/${currentClass.value!.id}/students`)
        toast.success(`已清空 ${res.data.cleared} 名学生${res.data.snapshot ? '（快照：' + res.data.snapshot + '）' : ''}`)
        await loadStudents()
        await refreshCoverageBadge()
      } catch (error) {
        console.error('清空失败:', error)
        toast.error('清空失败，请重试')
      }
    }
  })
}

async function openPetSelect(student: Student) {
  selectedStudent.value = student
  openPetSeriesModal()
  showPetModal.value = true
}

async function selectPet(petId: string) {
  if (!selectedStudent.value) return
  const stu = selectedStudent.value
  // 同宠重选：后端会 400，本地先拦住并提示
  if (stu.pet_type === petId) {
    toast.error('已经是这只宠物啦，换一只试试吧')
    return
  }
  // 已有宠物再换 = 等级归零（PUT 接口语义），必须二次确认，防误触把孩子的等级点没
  if (stu.pet_type) {
    const oldPet = getPetType(stu.pet_type)
    const newPet = getPetType(petId)
    showConfirm({
      title: '确认更换宠物？',
      message: `${stu.name} 现在养的是「${oldPet?.name || stu.pet_type}」Lv.${stu.pet_level}（成长值 ${stu.pet_exp}）。换成「${newPet?.name || petId}」后，宠物要从 Lv.1 重新养起，累积的成长值和等级会清空，但孩子的积分不受影响。`,
      confirmText: '确认更换',
      cancelText: '再想想',
      type: 'warning',
      onConfirm: () => doSelectPet(petId)
    })
    return
  }
  await doSelectPet(petId)
}

async function doSelectPet(petId: string) {
  if (!selectedStudent.value) return
  try {
    await api.put(`/students/${selectedStudent.value.id}/pet`, { petType: petId })
    track('action', 'pet_change', petId)
    const pet = getPetType(petId)
    toast.success(`🎉 ${selectedStudent.value.name} 领养了一只 ${pet?.name || '宠物'}！`)
    showPetModal.value = false
    selectedStudent.value = null
    await loadStudents()
    // 更新详情面板中的学生信息
    if (detailStudent.value) {
      detailStudent.value = students.value.find(s => s.id === detailStudent.value?.id) || null
    }
  } catch (error) {
    console.error('领养宠物失败:', error)
    toast.error('领养失败，请重试')
  }
}

// 打开详情面板
async function openDetailPanel(student: Student) {
  if (!student.pet_type) {
    confirmDialog.value = {
      show: true,
      title: '领养宠物',
      message: `${student.name} 还没有领养宠物，是否现在领养？`,
      confirmText: '去领养',
      cancelText: '暂不',
      type: 'info',
      onConfirm: () => {
        selectedStudent.value = student
        openPetSeriesModal()
        showPetModal.value = true
        confirmDialog.value.show = false
      }
    }
    return
  }
  detailStudent.value = student
  detailEvalTab.value = '学习'
  showDetailPanel.value = true
  
  // 加载该学生的评价记录
  await loadStudentRecords(student.id)
}

// 加载学生评价记录
async function loadStudentRecords(studentId: string) {
  try {
    const res = await api.get(`/evaluations?studentId=${studentId}&pageSize=20`)
    studentRecords.value = res.data.records || []
  } catch (error) {
    console.error('加载记录失败:', error)
    studentRecords.value = []
  }
}

// 关闭详情面板
function closeDetailPanel() {
  showDetailPanel.value = false
  detailStudent.value = null
  studentRecords.value = []
}

function startBatchMode() {
  batchMode.value = true
  selectedStudents.value = new Set()
}

function cancelBatchMode() {
  batchMode.value = false
  selectedStudents.value = new Set()
}

function toggleStudentSelect(studentId: string) {
  const newSet = new Set(selectedStudents.value)
  if (newSet.has(studentId)) {
    newSet.delete(studentId)
  } else {
    newSet.add(studentId)
  }
  selectedStudents.value = newSet
}

function toggleDeleteStudent(studentId: string) {
  const index = deleteStudentList.value.indexOf(studentId)
  if (index > -1) {
    deleteStudentList.value.splice(index, 1)
  } else {
    deleteStudentList.value.push(studentId)
  }
}

function cancelDeleteMode() {
  showDeleteStudentMode.value = false
  deleteStudentList.value = []
}

async function batchDeleteStudents() {
  if (deleteStudentList.value.length === 0) return
  
  showConfirm({
    title: '删除学生',
    message: `确定删除 ${deleteStudentList.value.length} 名学生？此操作不可恢复！`,
    confirmText: '删除',
    cancelText: '取消',
    type: 'danger',
    onConfirm: async () => {
      let successCount = 0
      for (const studentId of deleteStudentList.value) {
        try {
          await api.delete(`/students/${studentId}`)
          successCount++
        } catch (error) {
          console.error('删除失败:', error)
        }
      }
      
      toast.success(`已删除 ${successCount} 名学生`)
      cancelDeleteMode()
      await loadStudents()
    }
  })
}

async function batchAddPoints() {
  if (selectedStudents.value.size === 0) return
  selectedStudent.value = null
  selectedEvalTab.value = '学习'
  showAddModal.value = true
}

async function batchSubPoints() {
  if (selectedStudents.value.size === 0) return
  selectedStudent.value = null
  selectedEvalTab.value = '行为'
  showAddModal.value = true
}

// 进化过场（task-16）：白光闪 → 屏幕抖动 → 剪影 → 现形 + 音效，WS 事件驱动双窗同播
function startEvolutionCinematic(studentName: string, oldLevel: number, newLevel: number, petType: string) {
  if (!petType || evoCine.value) return
  evoCine.value = { name: studentName, oldLevel, newLevel, petType, stageName: getStageName(petType, newLevel) }
  evoPhase.value = 'flash'
  evoTimers.forEach(clearTimeout)
  evoTimers = [
    setTimeout(() => { evoPhase.value = 'shake' }, 320),
    setTimeout(() => { evoPhase.value = 'silhouette' }, 820),
    setTimeout(() => { evoPhase.value = 'reveal' }, 1800),
    setTimeout(() => { evoCine.value = null }, 3800)
  ]
}

function skipEvolutionCinematic() {
  evoTimers.forEach(clearTimeout)
  evoCine.value = null
}

// WS 计分事件统一入口（score/revoke 同构）：按学生粒度更新 + 卡片 FX + 音效
function applyScoreEvent(e: ScoreEvent, opts?: { revoke?: boolean }) {
  const idx = students.value.findIndex(s => s.id === e.studentId)
  if (idx >= 0) {
    const updated: Student = {
      ...students.value[idx],
      total_points: e.totalPoints,
      pet_exp: e.exp,
      pet_level: e.newLevel
    }
    students.value[idx] = updated
    track('action', 'score_add', `${e.delta >= 0 ? '+' : ''}${e.delta}`)
    if (detailStudent.value?.id === e.studentId) detailStudent.value = updated
    // v2.0 动态流：WS 实时前置追加（面板开着就是活的）
    if (showFeed.value) {
      feedItems.value = [{ id: e.id, studentName: e.studentName, ruleName: e.ruleName, points: e.delta, createdAt: Date.now() }, ...feedItems.value].slice(0, 50)
    }
    if (selectedStudent.value?.id === e.studentId) selectedStudent.value = updated
  }
  // 卡片动效（key 用 ts，快速连击也能重复触发）
  cardFx.value[e.studentId] = {
    key: e.ts,
    delta: e.delta,
    levelChanged: e.levelChanged,
    graduated: e.graduated,
    ts: e.ts
  }
  // 音效：升级庆祝 > 毕业 > 加分/扣分
  if (e.graduated) {
    playGraduated()
    startEvolutionCinematic(e.studentName, e.oldLevel, e.newLevel, students.value[idx]?.pet_type || '')
  } else if (e.levelChanged && e.delta > 0) {
    playLevelUp()
    startEvolutionCinematic(e.studentName, e.oldLevel, e.newLevel, students.value[idx]?.pet_type || '')
  } else if (e.delta > 0) {
    playScoreUp()
  } else {
    playScoreDown()
  }
  // 就地反馈条：仅本次计分（非撤回）；撤回同名学生时收起残留反馈
  if (!opts?.revoke && e.delta !== 0) {
    showScoreFeedback(e)
  } else if (opts?.revoke && scoreFeedback.value && scoreFeedback.value.studentName === e.studentName) {
    hideScoreFeedback()
  }
}

// 实时同步：(重)连接全量重拉 + 增量事件驱动（事件驱动，不做轮询）
const { connected: wsConnected } = useRealtime({
  onResync: () => {
    // 断线期间可能发生的变更：计分/换宠/学生增删/班级变更 → 全量重拉（quality P1 确认）
    loadClasses()
    loadStudents()
    loadEvaluationRecords()
  },
  onScore: applyScoreEvent,
  onRevoke: (e) => applyScoreEvent(e, { revoke: true }),
  onPetChanged: (e) => {
    const idx = students.value.findIndex(s => s.id === e.studentId)
    if (idx >= 0) {
      students.value[idx] = { ...students.value[idx], pet_type: e.petType, pet_level: e.level, pet_exp: e.exp }
    }
    if (detailStudent.value?.id === e.studentId) {
      detailStudent.value = { ...detailStudent.value, pet_type: e.petType, pet_level: e.level, pet_exp: e.exp }
    }
  },
  onStudentsChanged: () => {
    loadStudents()
    loadEvaluationRecords()
  },
  onClassChanged: () => {
    loadClasses()
  }
})

// 详情面板中快速评分
async function detailQuickAdd(rule: Rule) {
  if (!detailStudent.value) return

  const student = detailStudent.value

  try {
    const res = await api.post('/evaluations', {
      classId: currentClass.value?.id,
      studentId: student.id,
      points: rule.points,
      reason: rule.name,
      category: rule.category,
      ruleId: rule.id
    })

    // 动效/音效/等级庆祝由 WS 广播统一驱动（本窗口 + 大屏同步）
    if (res.data.graduated) {
      toast.success(`🎓 恭喜！${student.name} 的宠物毕业了，获得了专属徽章！`)
    }

    // 关闭详情面板
    closeDetailPanel()
  } catch (error) {
    console.error('评价失败:', error)
    toast.error('评价失败，请重试')
  }
}

async function quickAdd(student: Student | null, rule: Rule) {
  if (!student) {
    const studentIds = Array.from(selectedStudents.value)
    let successCount = 0

    for (const studentId of studentIds) {
      try {
        await api.post('/evaluations', {
          classId: currentClass.value?.id,
          studentId: studentId,
          points: rule.points,
          reason: rule.name,
          category: rule.category,
          ruleId: rule.id
        })
        successCount++
      } catch (error) {
        console.error('评价失败:', error)
      }
    }

    showAddModal.value = false
    toast.success(`已为 ${successCount} 名学生${rule.points > 0 ? '加' : '扣'}${Math.abs(rule.points)}分`)
    cancelBatchMode()
    return
  }

  try {
    const res = await api.post('/evaluations', {
      classId: currentClass.value?.id,
      studentId: student.id,
      points: rule.points,
      reason: rule.name,
      category: rule.category,
      ruleId: rule.id
    })

    if (res.data.graduated) {
      toast.success(`🎓 恭喜！${student.name} 的宠物毕业了，获得了专属徽章！`)
    }
  } catch (error) {
    console.error('评价失败:', error)
    toast.error('评价失败，请重试')
  }
}

async function loadEvaluationRecords() {
  if (!currentClass.value) return
  const res = await api.get(`/evaluations?classId=${currentClass.value.id}&page=${recordsPage.value}&pageSize=${recordsPageSize}`)
  evaluationRecords.value = res.data.records
  totalRecords.value = res.data.total
}

const paginatedRecords = computed(() => {
  return evaluationRecords.value
})

const totalPages = computed(() => {
  return Math.ceil(totalRecords.value / recordsPageSize)
})

function prevPage() {
  if (recordsPage.value > 1) {
    recordsPage.value--
    loadEvaluationRecords()
  }
}

function nextPage() {
  if (recordsPage.value < totalPages.value) {
    recordsPage.value++
    loadEvaluationRecords()
  }
}

function goToPage(page: number) {
  if (page >= 1 && page <= totalPages.value) {
    recordsPage.value = page
    loadEvaluationRecords()
  }
}

async function undoLastEvaluation(recordId?: string) {
  if (!currentClass.value) return
  
  showConfirm({
    title: '撤回评价',
    message: '确定要撤回这条评价吗？',
    confirmText: '撤回',
    cancelText: '取消',
    type: 'warning',
    onConfirm: async () => {
      try {
        let res
        if (recordId) {
          // 撤回指定记录
          res = await api.delete(`/evaluations/${recordId}`)
        } else {
          // 撤回最新记录
          res = await api.delete(`/evaluations/latest?classId=${currentClass.value!.id}`)
        }
        
        if (res.data.success) {
          track('action', 'score_undo')
          toast.success(`已撤回：${res.data.undone.student_name} ${res.data.undone.points > 0 ? '+' : ''}${res.data.undone.points}分`)
          // 学生分数/经验/等级由 WS revoke 事件驱动更新，记录列表本地刷新
          await loadEvaluationRecords()
        }
      } catch (error) {
        console.error('撤回失败:', error)
        toast.error('撤回失败')
      }
    }
  })
}

async function addRule() {
  if (!newRuleName.value.trim()) {
    toast.warning('请输入规则名称')
    return
  }
  try {
    await api.post('/rules', {
      name: newRuleName.value.trim(),
      points: newRulePoints.value,
      category: newRuleCategory.value
    })
    newRuleName.value = ''
    newRulePoints.value = 1
    toast.success('添加成功！')
    await loadRules()
  } catch (error) {
    console.error('添加规则失败:', error)
    alert('添加失败，请重试')
  }
}

async function deleteRule(id: string) {
  showConfirm({
    title: '删除规则',
    message: '确定删除该规则？',
    confirmText: '删除',
    cancelText: '取消',
    type: 'warning',
    onConfirm: async () => {
      try {
        await api.delete(`/rules/${id}`)
        await loadRules()
        toast.success('删除成功！')
      } catch (error) {
        console.error('删除失败:', error)
        toast.error('删除失败')
      }
    }
  })
}

// 导出评价记录 CSV（Excel 直接打开，BOM 由服务端处理）
async function exportEvaluationsCsv() {
  if (!currentClass.value) return
  showStudentMenu.value = false
  try {
    const res = await api.get(`/evaluations/export?classId=${currentClass.value.id}`, { responseType: 'blob' })
    const url = window.URL.createObjectURL(new Blob([res.data]))
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `评价记录-${currentClass.value.name}.csv`)
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(url)
    toast.success('评价记录 CSV 已导出')
  } catch (error) {
    console.error('导出失败:', error)
    toast.error('导出失败')
  }
}

async function exportBackup() {
  try {
    const res = await api.get('/backup', { responseType: 'blob' })
    const url = window.URL.createObjectURL(new Blob([res.data]))
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `pet-garden-backup-${Date.now()}.json`)
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(url)
    toast.success('备份导出成功！')
  } catch (error) {
    console.error('导出失败:', error)
    toast.error('导出失败')
  }
}

async function importBackup(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  let data: Record<string, unknown>
  try {
    const text = await file.text()
    data = JSON.parse(text)
  } catch (error) {
    console.error('备份文件解析失败:', error)
    toast.error('这个文件不是有效的备份 JSON，请确认文件没损坏')
    input.value = ''
    return
  }

  // 先做本地预检：不合格的文件不弹确认框，别让老师以为要覆盖了
  const cls = Array.isArray(data.classes) ? data.classes : []
  const stu = Array.isArray(data.students) ? data.students : []
  if (cls.length === 0) {
    toast.error('备份里没有任何班级，看起来不是本系统的完整备份')
    input.value = ''
    return
  }
  const withPet = stu.filter((x: any) => x && x.pet_type).length
  const records = Array.isArray(data.records) ? data.records.length : 0
  const exportedAt = typeof data.exportedAt === 'string' ? data.exportedAt.slice(0, 10) : '未知日期'

  showConfirm({
    title: '覆盖导入？',
    message: `备份导出时间：${exportedAt}\n包含 ${cls.length} 个班级、${stu.length} 名学生（${withPet} 名已领养宠物）、${records} 条评价记录。\n\n导入会【替换】当前账号下全部班级与学生（现有 ${classes.value.length} 个班级、${students.value.length} 名学生将被覆盖）。\n\n服务器会在覆盖前自动存一份快照，可以救回来。`,
    confirmText: '确认覆盖导入',
    cancelText: '取消',
    type: 'danger',
    onConfirm: async () => {
      try {
        const res = await api.post('/restore', data)
        const msg = res.data?.message || '导入成功'
        const snap = res.data?.snapshot ? `，导入前快照：${res.data.snapshot}` : ''
        toast.success(`${msg}${snap}`)
        await loadClasses()
        await loadRules()
      } catch (error: any) {
        console.error('导入失败:', error)
        const serverMsg = error?.response?.data?.error
        toast.error(serverMsg || '导入失败：服务器拒绝或数据异常（已回滚，未改动现有数据）')
      }
      input.value = ''
    }
  })
}

function getStudentPetImage(student: Student): string {
  if (!student.pet_type) return ''
  // 根据学生当前等级显示对应等级的宠物图片
  return getPetLevelImage(student.pet_type, student.pet_level)
}

// ===================== 教室大屏三视图：卡片 / 座位 / 小组 =====================
// 纯追加：默认 'cards'，卡片分支与原行为完全一致；切到座位/小组才发请求（懒加载，切回不重拉）。
type HomeView = 'cards' | 'seats' | 'groups'

interface SeatItem {
  index: number
  studentId: string | null
}
interface GroupMemberItem {
  id: string
  name: string
  weekPoints: number
}
interface GroupCard {
  id: string
  name: string
  weekPoints: number
  memberCount: number
  members: GroupMemberItem[]
}

const activeView = ref<HomeView>('cards')
const viewTabs: Array<{ key: HomeView; label: string; title: string }> = [
  { key: 'cards', label: '🗂 卡片', title: '卡片视图（默认）' },
  { key: 'seats', label: '🪑 座位', title: '座位视图：点座位直接加分' },
  { key: 'groups', label: '👥 小组榜', title: '小组榜：后台建的小组，本周积分排行' }
]

// 座位视图数据（GET /api/seats/:classId → { rows, cols, seats:[{index,studentId}] }）
const seatRows = ref(0)
const seatCols = ref(0)
const seatItems = ref<SeatItem[]>([])
const seatsLoading = ref(false)
const seatsLoaded = ref(false)
const seatsError = ref('')
const seatsCacheClassId = ref('')

// 小组视图数据（GET /api/groups/:classId → { groups:[{id,name,members,weekPoints,memberCount}] }）
const groupCards = ref<GroupCard[]>([])
const groupsLoading = ref(false)
const groupsLoaded = ref(false)
const groupsError = ref('')
const groupsCacheClassId = ref('')

// 白板 Chromium 60-80 没有 AbortSignal.timeout：统一 Promise.race 兜底，防止请求悬挂一直转圈
function withTimeout<T>(p: Promise<T>, ms = 8000): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error('timeout')), ms)
    })
  ])
}

function isNotFoundError(error: any): boolean {
  return !!(error && error.response && error.response.status === 404)
}

// 座位：懒加载 + 按班级缓存；force=true 时强制重拉（刷新按钮）
async function loadSeats(force = false) {
  const cls = currentClass.value
  if (!cls || seatsLoading.value) return
  if (!force && seatsLoaded.value && seatsCacheClassId.value === cls.id) return
  const classId = cls.id
  seatsLoading.value = true
  seatsError.value = ''
  try {
    const res = await withTimeout(api.get(`/seats/${classId}`))
    const data: any = res.data || {}
    const rawSeats: any[] = Array.isArray(data.seats) ? data.seats : []
    seatRows.value = Number(data.rows) || 0
    seatCols.value = Number(data.cols) || 0
    seatItems.value = rawSeats.map((s: any) => ({
      index: Number(s && s.index) || 0,
      studentId: s && s.studentId ? String(s.studentId) : null
    }))
    seatsLoaded.value = true
    seatsCacheClassId.value = classId
  } catch (error) {
    // 后端未建座位表/接口未就绪时按"没有座位数据"处理，给老师指路去后台
    if (isNotFoundError(error)) {
      seatRows.value = 0
      seatCols.value = 0
      seatItems.value = []
      seatsLoaded.value = true
      seatsCacheClassId.value = classId
    } else {
      console.error('座位表加载失败:', error)
      seatsError.value = '座位表加载失败'
      seatsLoaded.value = false
    }
  } finally {
    seatsLoading.value = false
  }
}

// 小组：懒加载 + 按班级缓存
async function loadGroups(force = false) {
  const cls = currentClass.value
  if (!cls || groupsLoading.value) return
  if (!force && groupsLoaded.value && groupsCacheClassId.value === cls.id) return
  const classId = cls.id
  groupsLoading.value = true
  groupsError.value = ''
  try {
    const res = await withTimeout(api.get(`/groups/${classId}`))
    const data: any = res.data || {}
    const rawGroups: any[] = Array.isArray(data.groups) ? data.groups : []
    groupCards.value = rawGroups.map((g: any) => {
      const members: any[] = g && Array.isArray(g.members) ? g.members : []
      return {
        id: String(g && g.id),
        name: String((g && g.name) || '小组'),
        weekPoints: Number(g && g.weekPoints) || 0,
        memberCount: Number(g && g.memberCount) || members.length,
        members: members.map((m: any) => ({
          id: String(m && m.id),
          name: String((m && m.name) || ''),
          weekPoints: Number(m && m.weekPoints) || 0
        }))
      }
    })
    groupsLoaded.value = true
    groupsCacheClassId.value = classId
  } catch (error) {
    if (isNotFoundError(error)) {
      groupCards.value = []
      groupsLoaded.value = true
      groupsCacheClassId.value = classId
    } else {
      console.error('小组数据加载失败:', error)
      groupsError.value = '小组数据加载失败'
      groupsLoaded.value = false
    }
  } finally {
    groupsLoading.value = false
  }
}

// 切换视图：卡片不发请求；座位/小组首次进入才拉
function switchView(view: HomeView) {
  activeView.value = view
  if (view === 'seats') loadSeats()
  else if (view === 'groups') loadGroups()
}

// 班级切换：清空三视图缓存，若正停在座位/小组则重新拉（卡片视图自身由 loadStudents 负责）
watch(
  () => currentClass.value?.id,
  () => {
    seatsLoaded.value = false
    seatsCacheClassId.value = ''
    seatRows.value = 0
    seatCols.value = 0
    seatItems.value = []
    seatsError.value = ''
    groupsLoaded.value = false
    groupsCacheClassId.value = ''
    groupCards.value = []
    groupsError.value = ''
    if (activeView.value === 'seats') loadSeats()
    else if (activeView.value === 'groups') loadGroups()
  }
)

// 批量/删除模式下无法点座位，自动回到卡片视图（只影响新增视图，原卡片行为不变）
watch([batchMode, showDeleteStudentMode], () => {
  if ((batchMode.value || showDeleteStudentMode.value) && activeView.value !== 'cards') {
    activeView.value = 'cards'
  }
})

// 点座位 → 复用现有详情面板（与卡片点击同一路径，加分/撤销/WS 全部沿用）
function onSeatPick(seat: SeatItem) {
  if (!seat.studentId) return
  const stu = students.value.find((s) => s.id === seat.studentId)
  if (!stu) {
    toast.warning('这位同学不在当前班级名单里，请刷新一下')
    return
  }
  openDetailPanel(stu)
}

// 点小组组员 → 同样复用详情面板
function onGroupMemberPick(member: GroupMemberItem) {
  const stu = students.value.find((s) => s.id === member.id)
  if (!stu) {
    toast.warning(`${member.name} 不在当前班级名单里，请刷新一下`)
    return
  }
  openDetailPanel(stu)
}

// Initialize
onMounted(async () => {
  // 首次交互解锁 WebAudio（浏览器自动播放策略），之后升级/计分音效可用
  window.addEventListener('pointerdown', unlockAudio, { once: true })
  window.addEventListener('keydown', unlockAudio, { once: true })
  isLoading.value = true
  try {
    await loadClasses()
    await loadRules()
    // 顶栏覆盖度红点：进入页面就静默拉一次（不打开面板）
    refreshCoverageBadge()
    loadTodayAttendance()
  } finally {
    isLoading.value = false
    nextTick(() => {
      isLoaded.value = true
    })
  }
})

// ===================== 手机端（<768px）：一屏加分布局 =====================
// 只追加、不改动上面的任何现有函数：宽屏走原卡片/座位/小组逻辑，窄屏才用这里的状态。
const isNarrow = ref(false)
function syncNarrow() {
  isNarrow.value = typeof window !== 'undefined' && window.innerWidth < 768
}
syncNarrow()
onMounted(() => {
  syncNarrow()
  window.addEventListener('resize', syncNarrow)
})
onUnmounted(() => {
  window.removeEventListener('resize', syncNarrow)
})

// 窄屏「更多」菜单
const mobileMore = ref(false)

// 最近交互过的学生 id（底部快捷条优先展示，不足 8 个用名单补足）
const mobileRecentIds = ref<string[]>([])
function rememberRecentStudent(id: string) {
  if (!id) return
  const next = [id]
  for (let i = 0; i < mobileRecentIds.value.length && next.length < 8; i++) {
    const item = mobileRecentIds.value[i]
    if (item !== id) next.push(item)
  }
  mobileRecentIds.value = next
}
const mobileRecentStudents = computed(() => {
  const map: Record<string, Student> = {}
  const all: Student[] = students.value
  for (let i = 0; i < all.length; i++) map[all[i].id] = all[i]
  const out: Student[] = []
  for (let i = 0; i < mobileRecentIds.value.length; i++) {
    const hit = map[mobileRecentIds.value[i]]
    if (hit && out.indexOf(hit) < 0) out.push(hit)
  }
  for (let i = 0; i < all.length && out.length < 8; i++) {
    if (out.indexOf(all[i]) < 0) out.push(all[i])
  }
  return out.slice(0, 8)
})

// 窄屏点学生：复用详情面板（未领养宠物时仍走原确认流程）
// 入参用快捷条的最小学生形状，运行时拿到的就是完整 Student（这里只做类型收窄）
interface QuickStudentLike {
  id: string
  name: string
  total_points: number
  student_no?: string | null
}
function mobileOpenDetail(student: QuickStudentLike) {
  rememberRecentStudent(student.id)
  openDetailPanel(student as Student)
}

// 窄屏一屏加分：复用 quickAdd（优先套用同分值的内置规则，没有就按快捷加分记）
function mobileQuickAward(student: Student, points: number) {
  rememberRecentStudent(student.id)
  let rule: Rule | null = null
  for (let i = 0; i < rules.value.length; i++) {
    const r = rules.value[i]
    if (r.points === points && r.points > 0) { rule = r; break }
  }
  if (!rule) rule = { id: 'quick-' + points, name: '快捷加分', points: points, category: '行为' }
  quickAdd(student, rule)
}

// MobileQuickBar 事件：{ student, points }
function onMobileQuick(payload: { student: QuickStudentLike; points: number }) {
  mobileQuickAward(payload.student as Student, payload.points)
}
</script>

<template>
  <div class="min-h-screen bg-gradient-to-br from-orange-50 via-pink-50 to-purple-50 flex flex-col" :class="{ 'screen-shake': evoPhase === 'shake' }">
    
    <!-- 加载动画（不用 Transition：窗口被遮挡时 rAF 暂停，CSS leave 会卡在 DOM 里） -->
    <div v-if="isLoading" class="fixed inset-0 bg-gradient-to-br from-orange-50 via-pink-50 to-purple-50 flex items-center justify-center z-[200]">
      <div class="text-center">
        <div class="text-8xl mb-6 animate-bounce">🐕</div>
        <div class="text-xl font-bold text-gray-600">加载中...</div>
        <div class="mt-4 flex justify-center gap-2">
          <span class="w-3 h-3 bg-orange-400 rounded-full animate-bounce" style="animation-delay: 0ms"></span>
          <span class="w-3 h-3 bg-pink-400 rounded-full animate-bounce" style="animation-delay: 150ms"></span>
          <span class="w-3 h-3 bg-purple-400 rounded-full animate-bounce" style="animation-delay: 300ms"></span>
        </div>
      </div>
    </div>
    
    <!-- 进化过场（task-16）：白光闪 → 屏幕抖动 → 剪影 → 现形 + 音效 -->
    <div v-if="evoCine" class="fixed inset-0 z-[300] evolution-cine" @click="skipEvolutionCinematic">
      <div class="evo-flash" :class="{ on: evoPhase === 'flash' }"></div>
      <div class="evo-stage">
        <div
          v-if="evoPhase === 'silhouette' || evoPhase === 'reveal'"
          class="evo-pet"
          :class="{ revealed: evoPhase === 'reveal' }"
        >
          <div class="evo-glow"></div>
          <img :src="getPetLevelImage(evoCine.petType, evoCine.newLevel)" :alt="evoCine.stageName" loading="lazy" decoding="async" />
        </div>
        <div class="evo-text" :class="{ show: evoPhase === 'reveal' }">
          <div class="evo-level">{{ evoCine.name }} · Lv.{{ evoCine.oldLevel }} ➜ Lv.{{ evoCine.newLevel }}</div>
          <div class="evo-name">进化为「{{ evoCine.stageName }}」</div>
          <div v-if="evoCine.newLevel >= 8" class="evo-grad">🎓 毕业 · 获得专属徽章</div>
        </div>
        <div v-if="evoPhase !== 'flash'" class="evo-hint">点按任意处跳过</div>
      </div>
    </div>

    <!-- 顶部导航栏 -->
    <header class="bg-gradient-to-r from-amber-400 via-orange-400 to-rose-400 shadow-lg px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 sticky top-0 z-30">
      <!-- Left -->
      <div class="flex items-center gap-3 shrink-0">
        <h1 class="text-xl font-bold text-white drop-shadow-lg flex items-center gap-2 shrink-0 whitespace-nowrap">
          <span class="text-2xl animate-bounce-slow">🐾</span>
          <span class="text-white drop-shadow" :class="isNarrow ? 'hidden' : ''">班级管理平台</span>
        </h1>
        <select 
          v-if="classes.length > 0"
          class="border-0 rounded-xl px-3 py-2 text-sm bg-white/95 hover:bg-white shadow-md backdrop-blur cursor-pointer font-medium max-w-[9rem] truncate shrink-0"
          :value="currentClass?.id"
          @change="selectClass(classes.find(c => c.id === ($event.target as HTMLSelectElement).value)!)"
        >
          <option v-for="cls in classes" :key="cls.id" :value="cls.id">
            {{ classOptionLabel(cls) }}
          </option>
        </select>
        <!-- 演示班徽章：班级名含「演示」且是游客身份才显示，避免老师以为进错了班 -->
        <span
          v-if="isDemoClass(currentClass)"
          class="shrink-0 text-[11px] font-bold bg-sky-100 text-sky-700 px-2 py-0.5 rounded-full shadow"
          title="当前是游客演示班；登录或切换班级后才会进入自己的班"
        >🎭 演示班</span>
        <span class="text-sm text-white/90 font-medium bg-white/20 px-3 py-1 rounded-full" :class="isNarrow ? 'hidden' : ''">
          {{ students.length }} 人
        </span>
        <!-- 实时连接状态：WS 掉线/连接中提示（校园网波动可见） -->
        <span
          v-if="!wsConnected"
          class="text-xs font-medium bg-red-500/90 text-white px-3 py-1 rounded-full animate-pulse"
        >
          📡 连接中…
        </span>
      </div>
      
      <!-- Right -->
      <div class="flex flex-wrap items-center justify-end gap-1.5">
        <!-- 宽屏工具栏（窄屏折叠为 视图切换 + 搜索 + 更多，见下方） -->
        <div v-if="!isNarrow" class="contents">
        <!-- 视图切换：卡片 / 座位 / 小组（批量模式下隐藏） -->
        <div
          v-if="!batchMode && currentClass"
          class="flex items-center gap-0.5 bg-white/95 rounded-xl p-0.5 shadow-md"
        >
          <button
            v-for="tab in viewTabs"
            :key="tab.key"
            @click="switchView(tab.key)"
            class="px-2.5 py-1.5 rounded-lg text-sm font-medium transition-all"
            :class="activeView === tab.key ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white shadow' : 'text-gray-600 hover:bg-orange-50'"
            :title="tab.title"
          >
            {{ tab.label }}
          </button>
        </div>

        <!-- Search -->
        <input 
          v-model="searchQuery"
          type="text" 
          placeholder="🔍 搜索..."
          class="border-0 rounded-lg px-3 py-1.5 text-sm w-28 bg-white/95 hover:bg-white shadow-md focus:outline-none focus:ring-2 focus:ring-white/50 transition-all"
        />
        
        <!-- 覆盖度体检：本周有多少孩子没被看见 -->
        <button
          @click="openCoverage"
          class="relative px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="覆盖度体检：哪些孩子本周还没被记录"
        >
          🔍 覆盖
          <span
            v-if="coverage && coverage.summary.coveragePct < 70"
            class="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse"
          ></span>
        </button>

        <!-- P0 课堂工具 -->
        <button
          @click="openPicker"
          class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="随机点名"
        >
          🎲 点名
        </button>
        <button
          @click="showTimer = true"
          class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium tabular-nums"
          title="课堂计时器"
        >
          ⏱ {{ timerDisplay }}
        </button>
        <button
          @click="showGroups = true; makeGroups()"
          class="hidden md:inline-flex px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="随机分组"
        >
          🎯 分组
        </button>
        <button
          @click="openHonor"
          class="hidden lg:inline-flex px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="本周光荣榜"
        >
          🏅 光荣榜
        </button>

        <!-- 今日考勤角标：只有异常才显示 -->
        <button
          v-if="attendanceText"
          @click="showAttendance = true"
          class="px-3 py-1.5 rounded-lg text-sm bg-amber-100 text-amber-700 shadow-md font-medium"
          title="今日考勤异常"
        >
          📋 {{ attendanceText }}
        </button>

        <!-- 课堂噪音计 -->
        <button
          @click="openNoise"
          class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="课堂噪音计"
        >
          🔇<span class="hidden sm:inline"> 噪音</span>
        </button>

        <!-- 教师后台入口（管理学生/看数据/出报告） -->
        <router-link
          to="/admin"
          class="hidden md:inline-flex px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="教师后台"
        >
          ⚙️ 后台
        </router-link>

        <!-- v2.0 排行榜 -->
        <button
          @click="showLeaderboard = true"
          class="hidden xl:inline-flex px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="积分排行榜"
        >
          🏆 排行
        </button>

        <!-- v2.0 今日动态流 -->
        <button
          @click="openFeed"
          class="hidden xl:inline-flex px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium"
          title="今日动态"
        >
          📰 动态
        </button>

        <!-- Pet Menu -->
        <div class="relative hidden 2xl:block" v-if="!batchMode">
          <button @click="showPetMenu = !showPetMenu" class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium">
            🐕 宠物 ▾
          </button>
          <div v-if="showPetMenu" @click="showPetMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showPetMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-40 z-50 overflow-hidden">
              <router-link to="/preview" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors flex items-center gap-2">
                📖 图鉴
              </router-link>
            </div>
          </Transition>
        </div>
        
        <!-- Sort Menu -->
        <div class="relative hidden 2xl:block" v-if="!batchMode">
          <button @click="toggleSortMenu" class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium">
            📊 排序 ▾
          </button>
          <div v-if="showSortMenu" @click="showSortMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showSortMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-40 z-50 overflow-hidden">
              <button @click="setSort('name', 'asc')" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors" :class="sortBy === 'name' && sortOrder === 'asc' ? 'bg-gradient-to-r from-orange-50 to-pink-50 text-orange-600 font-medium' : ''">🔤 A-Z</button>
              <button @click="setSort('name', 'desc')" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors" :class="sortBy === 'name' && sortOrder === 'desc' ? 'bg-gradient-to-r from-orange-50 to-pink-50 text-orange-600 font-medium' : ''">🔤 Z-A</button>
              <button @click="setSort('studentNo', 'asc')" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors" :class="sortBy === 'studentNo' ? 'bg-gradient-to-r from-orange-50 to-pink-50 text-orange-600 font-medium' : ''">🔢 学号</button>
              <button @click="setSort('progress', 'desc')" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors" :class="sortBy === 'progress' ? 'bg-gradient-to-r from-orange-50 to-pink-50 text-orange-600 font-medium' : ''">⭐ 进度</button>
            </div>
          </Transition>
        </div>
        
        <!-- Class Menu -->
        <div class="relative hidden 2xl:block" v-if="!batchMode">
          <button @click="showClassMenu = !showClassMenu" class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium">
            📚 班级 ▾
          </button>
          <div v-if="showClassMenu" @click="showClassMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showClassMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-40 z-50 overflow-hidden">
              <button @click="openCreateClassModal" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">➕ 新建</button>
              <button v-if="currentClass" @click="openEditClassModal" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">✏️ 重命名</button>
              <button v-if="currentClass" @click="showClassMenu = false; openImportModal()" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">📥 导入名单</button>
              <button v-if="currentClass" @click="showClassMenu = false; clearClassStudents()" class="w-full text-left px-3 py-2 text-sm text-amber-600 hover:bg-amber-50 transition-colors">🧹 清空学生</button>
              <button v-if="currentClass" @click="deleteClass(currentClass.id)" class="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50 transition-colors">🗑️ 删除</button>
              <hr class="my-1.5 border-gray-100">
              <button @click="exportBackup" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">💾 备份导出</button>
              <label class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors cursor-pointer block">
                📥 从备份恢复
                <input type="file" accept=".json,application/json" @change="importBackup" class="hidden" />
              </label>
            </div>
          </Transition>
        </div>
        
        <!-- Student Menu -->
        <div class="relative hidden 2xl:block" v-if="currentClass && !batchMode">
          <button @click="showStudentMenu = !showStudentMenu" class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium">
            👤 学生 ▾
          </button>
          <div v-if="showStudentMenu" @click="showStudentMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showStudentMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-40 z-50 overflow-hidden">
              <button @click="showStudentModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">➕ 添加</button>
              <button @click="openImportModal" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">📥 导入</button>
              <hr class="my-1.5 border-gray-100">
              <button @click="exportEvaluationsCsv" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">📊 导出评价(Excel)</button>
              <button @click="exportBackup" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">💾 导出数据(JSON)</button>
              <label class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors cursor-pointer block">
                📥 导入数据(JSON)
                <input type="file" accept=".json" @change="importBackup" class="hidden" />
              </label>
              <button @click="showDeleteStudentMode = true; deleteStudentList = []" class="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50 transition-colors">🗑️ 删除</button>
            </div>
          </Transition>
        </div>
        
        <!-- Eval Menu -->
        <div class="relative hidden 2xl:block" v-if="!batchMode">
          <button @click="showEvalMenu = !showEvalMenu" class="px-3 py-1.5 rounded-lg text-sm bg-white/95 hover:bg-white shadow-md transition-all font-medium">
            ⭐ 评价 ▾
          </button>
          <div v-if="showEvalMenu" @click="showEvalMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showEvalMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-40 z-50 overflow-hidden">
              <button @click="startBatchMode" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">✅ 批量</button>
              <button @click="showLeaderboard = true" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">🏆 排行</button>
              <button @click="loadEvaluationRecords(); showRecordsModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">📋 记录</button>
              <hr class="my-1.5 border-gray-100">
              <button @click="showRulesModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">⚙️ 规则</button>
            </div>
          </Transition>
        </div>
        
        <!-- User Menu -->
        <div class="relative">
          <button @click="showUserMenu = !showUserMenu" class="w-9 h-9 rounded-full bg-white/95 hover:bg-white shadow-md transition-all flex items-center justify-center overflow-hidden">
            <span v-if="isGuest" class="text-lg">👤</span>
            <span v-else class="w-full h-full rounded-full bg-gradient-to-r from-orange-400 to-pink-500 flex items-center justify-center text-white text-sm font-bold">
              {{ username.charAt(0).toUpperCase() }}
            </span>
          </button>
          <div v-if="showUserMenu" @click="showUserMenu = false" class="fixed inset-0 z-40"></div>
          <Transition name="dropdown">
            <div v-if="showUserMenu" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-44 z-50 overflow-hidden">
              <div v-if="isGuest" class="px-3 py-2 text-sm text-gray-500 border-b border-gray-100">
                当前为游客模式
              </div>
              <div v-else class="px-3 py-2 text-sm text-gray-500 border-b border-gray-100">
                已登录: {{ username }}
              </div>
              <template v-if="isGuest">
                <button @click="authModalMode = 'login'; showAuthModal = true; showUserMenu = false" class="w-full text-left px-3 py-2 text-sm hover:bg-gradient-to-r hover:from-orange-50 hover:to-pink-50 transition-colors">
                  🔑 登录 / 注册
                </button>
              </template>
              <template v-else>
                <button @click="logout(); showUserMenu = false; loadClasses(); toast.success('已退出登录')" class="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50 transition-colors">
                  🚪 退出登录
                </button>
              </template>
            </div>
          </Transition>
        </div>
        </div>
        <!-- 窄屏工具栏：工作台快捷入口 + 视图切换 + 搜索 + 更多 -->
        <div v-if="isNarrow" class="flex items-center gap-1 min-w-0">
          <!-- 手机端显眼入口：老师上课最常去「今日工作台」（一屏看班级、马上加分） -->
          <router-link
            to="/admin/workbench"
            class="shrink-0 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white/95 hover:bg-white shadow-md whitespace-nowrap leading-none"
            title="今日工作台"
          >☀️ 工作台</router-link>
          <div
            v-if="!batchMode && currentClass"
            class="flex items-center gap-0.5 bg-white/95 rounded-lg p-0.5 shadow-md"
          >
            <button
              v-for="tab in viewTabs"
              :key="'m-' + tab.key"
              @click="switchView(tab.key)"
              class="px-2 py-1 rounded text-xs font-medium transition-all"
              :class="activeView === tab.key ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white shadow' : 'text-gray-600'"
            >
              {{ tab.label }}
            </button>
          </div>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="🔍 搜索"
            class="border-0 rounded-lg px-2 py-1.5 text-sm w-20 bg-white/95 shadow-md focus:outline-none focus:ring-2 focus:ring-white/50"
          />
          <div class="relative">
            <button
              @click="mobileMore = !mobileMore"
              class="px-2.5 py-1.5 rounded-lg text-sm bg-white/95 shadow-md font-bold leading-none"
              title="更多功能"
            >⋯</button>
            <div v-if="mobileMore" @click="mobileMore = false" class="fixed inset-0 z-40"></div>
            <Transition name="dropdown">
              <div v-if="mobileMore" class="absolute right-0 top-full mt-1.5 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-48 z-50 overflow-hidden max-h-[70vh] overflow-y-auto">
                <button @click="mobileMore = false; openCoverage()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🔍 覆盖度体检</button>
                <button @click="mobileMore = false; openPicker()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🎲 随机点名</button>
                <button @click="mobileMore = false; showTimer = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">⏱ 课堂计时</button>
                <button @click="mobileMore = false; showAttendance = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">📋 今日考勤</button>
                <button @click="mobileMore = false; showLeaderboard = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🏆 积分排行</button>
                <button @click="mobileMore = false; openFeed()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">📰 今日动态</button>
                <button @click="mobileMore = false; showGroups = true; makeGroups()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🎯 随机分组</button>
                <button @click="mobileMore = false; openHonor()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🏅 本周光荣榜</button>
                <hr class="my-1 border-gray-100">
                <button @click="mobileMore = false; startBatchMode()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">✅ 批量加分</button>
                <button @click="mobileMore = false; loadEvaluationRecords(); showRecordsModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">📋 评价记录</button>
                <button @click="mobileMore = false; showRulesModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">⚙️ 评价规则</button>
                <hr class="my-1 border-gray-100">
                <button v-if="currentClass" @click="mobileMore = false; showStudentModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">➕ 添加学生</button>
                <button v-if="currentClass" @click="mobileMore = false; openImportModal()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">📥 导入名单</button>
                <button v-if="currentClass" @click="mobileMore = false; clearClassStudents()" class="w-full text-left px-3 py-2 text-sm text-amber-600 hover:bg-amber-50">🧹 清空学生</button>
                <button v-if="currentClass" @click="mobileMore = false; deleteClass(currentClass.id)" class="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50">🗑️ 删除班级</button>
                <button @click="mobileMore = false; exportBackup()" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">💾 备份导出</button>
                <router-link to="/admin" class="block px-3 py-2 text-sm hover:bg-orange-50" @click="mobileMore = false">⚙️ 教师后台</router-link>
                <button v-if="isGuest" @click="mobileMore = false; authModalMode = 'login'; showAuthModal = true" class="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">🔑 登录 / 注册</button>
                <button v-else @click="mobileMore = false; logout(); loadClasses(); toast.success('已退出登录')" class="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50">🚪 退出登录</button>
              </div>
            </Transition>
          </div>
        </div>
      </div>
    </header>
    
    <!-- Main Content -->
    <main class="flex-1 overflow-auto p-6">
      <Transition name="fade">
        <!-- 无班级状态 -->
        <div v-if="isLoaded && classes.length === 0" key="no-class" class="flex flex-col items-center justify-center min-h-[60vh]">
          <div class="text-8xl mb-6 animate-float">🏫</div>
          <h3 class="text-2xl font-bold text-gray-700 mb-3">还没有班级</h3>
          <p class="text-gray-500 mb-6 text-lg">创建一个班级，开启你的宠物园之旅吧！</p>
          <button 
            @click="showClassModal = true"
            class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-2xl hover:shadow-lg hover:scale-105 transition-all font-bold text-lg"
          >
            ✨ 创建第一个班级
          </button>
        </div>

        <!-- 无学生状态 -->
        <div v-else-if="isLoaded && students.length === 0" key="no-student" class="flex flex-col items-center justify-center min-h-[60vh]">
          <div class="text-8xl mb-6 animate-float">👨‍🎓</div>
          <h3 class="text-2xl font-bold text-gray-700 mb-3">还没有学生</h3>
          <p class="text-gray-500 mb-6 text-lg">添加学生，让他们领养可爱的宠物吧！</p>
          <div class="flex gap-3">
            <button 
              @click="showStudentModal = true"
              class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-6 py-3 rounded-2xl hover:shadow-lg hover:scale-105 transition-all font-bold"
            >
              ➕ 添加学生
            </button>
            <button 
              @click="openImportModal()"
              class="bg-white text-orange-600 border-2 border-orange-200 px-6 py-3 rounded-2xl hover:shadow-lg hover:scale-105 transition-all font-bold"
            >
              📥 导入名单
            </button>
            <button 
              @click="openImportModal"
              class="bg-white text-gray-700 px-6 py-3 rounded-2xl hover:shadow-lg hover:scale-105 transition-all font-bold border border-gray-200"
            >
              📥 批量导入
            </button>
          </div>
        </div>

        <!-- 搜索无结果：关键词非空且过滤后 0 人 -->
        <div
          v-else-if="isLoaded && students.length > 0 && activeView === 'cards' && searchQuery.trim() !== '' && filteredStudents.length === 0"
          key="no-search-result"
          class="flex flex-col items-center justify-center min-h-[40vh] text-center"
        >
          <div class="text-6xl mb-4">🔍</div>
          <h3 class="text-xl font-bold text-gray-700 mb-2">没有找到「{{ searchQuery.trim() }}」的同学</h3>
          <p class="text-gray-500 mb-5">检查一下名字有没有写错，或者换个字试试</p>
          <button
            type="button"
            @click="searchQuery = ''"
            class="bg-white text-orange-600 border-2 border-orange-200 px-6 py-2.5 rounded-2xl hover:shadow-lg hover:scale-105 transition-all font-bold"
          >
            清空搜索
          </button>
        </div>

        <!-- 手机端紧凑列表：姓名 + 积分 + 两个大按钮（一屏加分），宽屏不渲染 -->
        <div v-else-if="activeView === 'cards' && isNarrow" key="students-mobile" class="space-y-2.5 pb-48">
          <div
            v-for="student in filteredStudents"
            :key="'m-' + student.id"
            class="flex items-center gap-2.5 bg-white rounded-2xl px-3 py-2.5 shadow-sm border border-gray-100"
            :class="[
              batchMode && selectedStudents.has(student.id) ? 'ring-2 ring-orange-400' : '',
              showDeleteStudentMode && deleteStudentList.includes(student.id) ? 'ring-2 ring-red-400' : ''
            ]"
          >
            <button
              type="button"
              class="flex-1 min-w-0 text-left py-1 active:opacity-70"
              @click="
                batchMode ? toggleStudentSelect(student.id) :
                showDeleteStudentMode ? toggleDeleteStudent(student.id) :
                mobileOpenDetail(student)
              "
            >
              <div class="flex items-center gap-2">
                <span class="font-bold text-gray-800 truncate">{{ student.name }}</span>
                <span class="shrink-0 text-xs font-black text-orange-600 bg-orange-50 rounded-full px-2 py-0.5">⭐ {{ student.total_points }}</span>
              </div>
              <div class="text-[11px] text-gray-400 mt-0.5 truncate">
                Lv.{{ getDisplayLevel(student) }}<span v-if="student.student_no"> · 学号 {{ student.student_no }}</span>
              </div>
            </button>
            <button
              type="button"
              class="shrink-0 w-12 h-12 rounded-xl bg-gradient-to-br from-green-400 to-emerald-500 text-white text-xl font-black shadow active:scale-95 transition-transform"
              @click="mobileQuickAward(student, 1)"
            >+1</button>
            <button
              type="button"
              class="shrink-0 w-12 h-12 rounded-xl bg-gradient-to-br from-orange-400 to-rose-500 text-white text-xl font-black shadow active:scale-95 transition-transform"
              @click="mobileQuickAward(student, 2)"
            >+2</button>
          </div>
        </div>

        <!-- 学生列表（卡片视图 = 默认，渲染与原行为完全一致） -->
        <div v-else-if="activeView === 'cards'" key="students" class="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
          <StudentCard
            v-for="student in filteredStudents"
            :key="student.id"
            :student="student"
            :selected="batchMode && selectedStudents.has(student.id)"
            :delete-marked="showDeleteStudentMode && deleteStudentList.includes(student.id)"
            :show-select-mark="batchMode || showDeleteStudentMode"
            :fx="cardFx[student.id] ?? null"
            @click="
              batchMode ? toggleStudentSelect(student.id) :
              showDeleteStudentMode ? toggleDeleteStudent(student.id) :
              openDetailPanel(student)
            "
          />
        </div>

        <!-- 座位视图（懒加载 GET /api/seats/:classId，点座位复用详情面板加分） -->
        <SeatBoard
          v-else-if="activeView === 'seats'"
          key="seats"
          :rows="seatRows"
          :cols="seatCols"
          :seats="seatItems"
          :students="students"
          :loading="seatsLoading"
          :error="seatsError"
          @pick="onSeatPick"
          @refresh="loadSeats(true)"
        />

        <!-- 小组视图（懒加载 GET /api/groups/:classId，点组员复用详情面板加分） -->
        <GroupBoard
          v-else
          key="groups"
          :groups="groupCards"
          :loading="groupsLoading"
          :error="groupsError"
          @pick="onGroupMemberPick"
          @refresh="loadGroups(true)"
        />
      </Transition>
      
      <!-- 批量操作栏 -->
      <Transition name="slide-up">
        <div v-if="batchMode && selectedStudents.size > 0" class="fixed bottom-6 left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur-lg rounded-2xl shadow-2xl p-4 flex gap-4 z-40 border border-gray-100">
          <button 
            @click="batchAddPoints"
            class="bg-gradient-to-r from-green-400 to-emerald-500 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg hover:scale-105 transition-all flex items-center gap-2"
          >
            <span class="text-xl">⬆️</span> 统一加分
          </button>
          <button 
            @click="batchSubPoints"
            class="bg-gradient-to-r from-red-400 to-pink-500 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg hover:scale-105 transition-all flex items-center gap-2"
          >
            <span class="text-xl">⬇️</span> 统一扣分
          </button>
        </div>
      </Transition>
      
      <!-- 删除学生操作栏 -->
      <Transition name="slide-up">
        <div v-if="showDeleteStudentMode" class="fixed bottom-6 left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur-lg rounded-2xl shadow-2xl p-4 flex gap-4 z-40 border border-gray-100">
          <span class="text-gray-600 py-3 font-medium">已选 <span class="text-red-500 font-bold">{{ deleteStudentList.length }}</span> 人</span>
          <button 
            @click="batchDeleteStudents"
            :disabled="deleteStudentList.length === 0"
            class="bg-gradient-to-r from-red-500 to-pink-600 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg hover:scale-105 transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100 flex items-center gap-2"
          >
            <span class="text-xl">🗑️</span> 确认删除
          </button>
          <button 
            @click="cancelDeleteMode"
            class="bg-gray-100 text-gray-700 px-8 py-3 rounded-xl font-bold hover:bg-gray-200 transition-all"
          >
            取消
          </button>
        </div>
      </Transition>
    </main>

    <!-- 加分后就地反馈条：学生 + 原因 + 分值 + 撤回（移动端在快捷条上方） -->
    <Transition name="slide-up">
      <div
        v-if="scoreFeedback"
        class="fixed bottom-24 md:bottom-6 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-2rem)]"
      >
        <div class="flex items-center gap-3 bg-white rounded-2xl shadow-2xl border border-gray-100 px-4 py-3">
          <span class="font-bold text-gray-800 truncate">{{ scoreFeedback.studentName }}</span>
          <span class="text-gray-500 text-sm truncate max-w-[10rem]">{{ scoreFeedback.ruleName }}</span>
          <span
            class="font-black text-lg shrink-0"
            :class="scoreFeedback.delta > 0 ? 'text-green-600' : 'text-red-500'"
          >{{ scoreFeedback.delta > 0 ? '+' : '' }}{{ scoreFeedback.delta }}</span>
          <button
            type="button"
            class="text-indigo-600 underline text-sm font-medium shrink-0 hover:text-indigo-700"
            @click="revokeScoreFeedback"
          >撤回</button>
        </div>
      </div>
    </Transition>

    <!-- 创建/编辑班级模态框 -->
    <Transition name="modal">
      <div v-if="showClassModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-md shadow-2xl animate-scale-in">
          <h3 class="text-xl font-bold mb-6 flex items-center gap-2">
            <span class="text-2xl">🏫</span> {{ editingClass ? '编辑班级' : '创建班级' }}
          </h3>
          <input 
            v-model="newClassName"
            type="text" 
            placeholder="输入班级名称..."
            class="w-full border-2 border-gray-200 rounded-xl px-5 py-3 mb-6 text-lg focus:outline-none focus:border-orange-400 transition-colors"
            @keyup.enter="editingClass ? updateClass() : createClass()"
          />
          <div class="flex gap-3 justify-end">
            <button @click="showClassModal = false; editingClass = null; newClassName = ''" class="px-6 py-3 text-gray-500 hover:text-gray-700 font-medium transition-colors">取消</button>
            <button @click="editingClass ? updateClass() : createClass()" :disabled="isCreatingClass" class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg transition-all disabled:opacity-60">
              {{ isCreatingClass ? '创建中...' : (editingClass ? '保存' : '创建') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- v2.0 排行榜模态框 -->
    <Transition name="modal">
      <div v-if="showLeaderboard" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showLeaderboard = false">
        <div class="bg-white rounded-3xl p-8 w-full max-w-md shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-6">
            <h3 class="text-xl font-bold flex items-center gap-2">
              <span class="text-2xl">🏆</span> 积分排行榜
            </h3>
            <div class="flex items-center gap-2">
              <button
                @click="leaderboardAll = !leaderboardAll"
                class="px-2.5 py-1 rounded-lg text-xs border"
                :class="leaderboardAll ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-gray-500 border-gray-200'"
              >{{ leaderboardAll ? '全班' : '前 10' }}</button>
              <button @click="showLeaderboard = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 transition-colors text-lg">×</button>
            </div>
          </div>
          <p v-if="students.some(s => isDemoStudent(s))" class="-mt-3 mb-3 text-xs text-gray-400">已自动排除测试账号</p>
          <div v-if="leaderboard.length === 0" class="text-center text-gray-400 py-8">还没有积分记录</div>
          <div class="space-y-2 max-h-[60vh] overflow-y-auto custom-scrollbar">
            <div
              v-for="(s, i) in leaderboard"
              :key="s.id"
              class="flex items-center gap-3 rounded-2xl px-4 py-2.5 transition-colors"
              :class="i === 0 ? 'bg-gradient-to-r from-yellow-50 to-amber-50 ring-1 ring-yellow-200' : i === 1 ? 'bg-gray-50' : i === 2 ? 'bg-orange-50/60' : ''"
            >
              <span class="text-2xl w-8 text-center">{{ i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1 }}</span>
              <img v-if="s.pet_type" :src="getStudentPetImage(s)" class="w-9 h-9 object-contain" alt="" />
              <span v-else class="w-9 text-center text-xl">❓</span>
              <div class="flex-1 min-w-0">
                <div class="font-bold text-gray-800 truncate">{{ s.name }}</div>
                <div class="text-xs text-gray-500 truncate">
                  {{ s.pet_type ? getStageName(s.pet_type, getDisplayLevel(s)) : '未领养' }} · Lv.{{ getDisplayLevel(s) }}
                </div>
              </div>
              <span class="font-black text-lg" :class="i === 0 ? 'text-amber-500' : 'text-gray-700'">⭐ {{ s.total_points }}</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- v2.0 今日动态流模态框 -->
    <Transition name="modal">
      <div v-if="showFeed" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showFeed = false">
        <div class="bg-white rounded-3xl p-8 w-full max-w-md shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-xl font-bold flex items-center gap-2">
              <span class="text-2xl">📰</span> 最近动态
              <span v-if="!feedLoading" class="text-xs font-normal text-green-500 bg-green-50 px-2 py-0.5 rounded-full">● 实时</span>
            </h3>
            <button @click="showFeed = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 transition-colors text-lg">×</button>
          </div>
          <div v-if="feedLoading" class="text-center text-gray-400 py-8">加载中…</div>
          <div v-else-if="feedItems.length === 0" class="text-center text-gray-400 py-8">还没有评价记录</div>
          <div v-else class="space-y-1.5 max-h-[60vh] overflow-y-auto custom-scrollbar">
            <div v-for="f in feedItems" :key="f.id" class="flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-gray-50 transition-colors">
              <span
                class="font-black text-base w-12 text-center rounded-lg py-0.5"
                :class="f.points >= 0 ? 'text-green-600 bg-green-50' : 'text-red-500 bg-red-50'"
              >
                {{ f.points >= 0 ? '+' : '' }}{{ f.points }}
              </span>
              <div class="flex-1 min-w-0">
                <span class="font-bold text-gray-800">{{ f.studentName }}</span>
                <span class="text-gray-500 text-sm ml-1.5 truncate inline-block max-w-full align-bottom">{{ f.ruleName }}</span>
              </div>
              <span class="text-xs text-gray-400 whitespace-nowrap">{{ feedTime(f.createdAt) }}</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 今日考勤异常名单 -->
    <Transition name="modal">
      <div v-if="showAttendance" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showAttendance = false">
        <div class="bg-white rounded-3xl p-6 w-full max-w-md shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">📋</span> 今日考勤</h3>
            <button @click="showAttendance = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
          </div>
          <div class="space-y-2 max-h-72 overflow-auto">
            <div v-for="(r, i) in todayAttendance" :key="i" class="flex items-center gap-3 rounded-xl bg-gray-50 px-3 py-2">
              <span class="font-medium text-gray-800 flex-1">{{ r.name }}</span>
              <span class="text-xs px-2 py-0.5 rounded-full"
                    :class="r.status === 'late' ? 'bg-amber-100 text-amber-700' : r.status === 'leave' ? 'bg-sky-100 text-sky-700' : 'bg-rose-100 text-rose-700'">
                {{ statusLabel(r.status) }}
              </span>
            </div>
          </div>
          <p v-if="!todayAttendance.length" class="text-sm text-emerald-600 bg-emerald-50 rounded-xl px-4 py-3 text-center">今天全班都在</p>
          <div class="mt-4 text-center">
            <router-link to="/admin/attendance" class="text-sm text-indigo-500 hover:underline">去后台登记考勤 →</router-link>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 覆盖度体检 -->
    <Transition name="modal">
      <div v-if="showCoverage" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showCoverage = false">
        <div class="bg-white rounded-3xl p-6 w-full max-w-2xl max-h-[90vh] overflow-auto shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-1">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">🔍</span> 覆盖度体检</h3>
            <div class="flex items-center gap-2">
              <button @click="loadCoverage" class="text-xs px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600">刷新</button>
              <button @click="showCoverage = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
            </div>
          </div>
          <p class="text-xs text-gray-400 mb-4">关心的是"这套激励照到了多少孩子"，不是分数和排名</p>

          <div v-if="coverageLoading" class="text-center text-gray-400 py-10">统计中…</div>
          <template v-else-if="coverage">
            <div class="grid grid-cols-3 gap-3 mb-5">
              <div class="rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 p-3 text-center">
                <div class="text-2xl font-black text-emerald-600">{{ coverage.summary.recordedThisWeek }}/{{ coverage.summary.students }}</div>
                <div class="text-xs text-gray-500 mt-0.5">本周被看见</div>
                <div class="text-[11px] mt-1" :class="coverage.summary.coveragePct < 70 ? 'text-red-500' : 'text-emerald-500'">覆盖 {{ coverage.summary.coveragePct }}%</div>
              </div>
              <div class="rounded-2xl bg-gradient-to-br from-amber-50 to-orange-50 p-3 text-center">
                <div class="text-2xl font-black text-amber-600">{{ coverage.summary.silentThisWeek }}</div>
                <div class="text-xs text-gray-500 mt-0.5">本周没被记录</div>
                <div class="text-[11px] text-gray-400 mt-1">其中从未记录 {{ coverage.summary.neverRecorded }}</div>
              </div>
              <div class="rounded-2xl bg-gradient-to-br from-purple-50 to-fuchsia-50 p-3 text-center">
                <div class="text-2xl font-black text-purple-600">{{ coverage.summary.top10Share }}%</div>
                <div class="text-xs text-gray-500 mt-0.5">前 10% 学生占比</div>
                <div class="text-[11px] text-gray-400 mt-1">越集中越需要校长关注</div>
              </div>
            </div>

            <div class="flex items-center justify-between mb-2">
              <div class="text-sm font-bold text-gray-700">本周还没被看见的孩子（{{ coverage.silentThisWeek.length }}）</div>
              <button
                v-if="coverage.silentThisWeek.length"
                @click="careBatch(5)"
                class="px-3 py-1.5 rounded-xl bg-gradient-to-r from-orange-400 to-pink-500 text-white text-xs font-bold"
              >🎲 随机补 5 位</button>
            </div>
            <div v-if="!coverage.silentThisWeek.length" class="text-sm text-emerald-600 bg-emerald-50 rounded-xl px-4 py-3 mb-4">
              ✅ 本周每个孩子都被看见过，很均衡
            </div>
            <div v-else class="space-y-1.5 mb-5 max-h-64 overflow-auto">
              <div v-for="s2 in coverage.silentThisWeek" :key="s2.id" class="flex items-center gap-3 rounded-xl bg-gray-50 px-3 py-2">
                <span class="font-bold text-gray-800 flex-1 truncate">{{ s2.name }}</span>
                <span class="text-xs text-gray-400">
                  {{ s2.daysSince === null ? '从未记录' : s2.daysSince + ' 天前' }}
                </span>
                <button
                  @click="careOne(s2)"
                  class="px-2.5 py-1 rounded-lg bg-white border border-orange-200 text-orange-600 text-xs font-medium hover:bg-orange-50"
                >
                  {{ careRule ? careRule.name + ' +' + careRule.points : '加一次' }}
                </button>
              </div>
            </div>

            <div class="text-xs text-gray-400 mb-1">本周记录分类</div>
            <div class="flex flex-wrap gap-2">
              <span v-for="c in coverage.byCategory" :key="c.category" class="px-2.5 py-1 rounded-lg bg-gray-100 text-gray-600 text-xs">
                {{ c.category }} {{ c.cnt }} 条
              </span>
              <span v-if="!coverage.byCategory.length" class="text-xs text-gray-400">本周还没有记录</span>
            </div>
            <p v-if="coverage.summary.demoExcluded" class="text-[11px] text-gray-400 mt-3">已排除 {{ coverage.summary.demoExcluded }} 个测试账号</p>
          </template>
        </div>
      </div>
    </Transition>

    <!-- 随机点名 -->
    <Transition name="modal">
      <div v-if="showPicker" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showPicker = false">
        <div class="bg-gradient-to-b from-orange-500 to-pink-500 rounded-3xl p-8 w-full max-w-lg shadow-2xl animate-scale-in text-white text-center">
          <div class="text-sm opacity-80 mb-2">🎲 随机点名</div>
          <div class="h-40 flex items-center justify-center">
            <div v-if="!pickerResult" class="text-5xl opacity-70">准备好了吗？</div>
            <div v-else class="text-7xl font-black" :class="{ 'blur-[1px] opacity-80': pickerRolling }">{{ pickerResult.name }}</div>
          </div>
          <div v-if="pickerResult?.pet_type" class="flex items-center justify-center gap-2 mb-3 opacity-90">
            <img :src="getStudentPetImage(pickerResult)" class="w-12 h-12 object-contain" alt="" />
            <span class="text-sm">{{ getStageName(pickerResult.pet_type, getDisplayLevel(pickerResult)) }} · Lv.{{ getDisplayLevel(pickerResult) }}</span>
          </div>
          <div class="flex gap-3 justify-center mt-4">
            <button @click="rollPick" class="px-8 py-3 rounded-2xl bg-white text-orange-600 font-black text-lg hover:scale-105 transition-transform">
              {{ pickerResult ? '再抽一次' : '抽一位' }}
            </button>
            <button @click="showPicker = false" class="px-6 py-3 rounded-2xl bg-white/20 hover:bg-white/30 font-medium">关闭</button>
          </div>
          <div v-if="pickerResult && !pickerRolling" class="mt-5 flex gap-2 justify-center flex-wrap">
            <button
              v-for="p in quickRules.slice(0, 4)"
              :key="p.id"
              @click="awardQuick(pickerResult!, p.id)"
              class="px-3 py-1.5 rounded-full bg-white/20 hover:bg-white/35 text-sm"
            >
              {{ p.name }} {{ p.points > 0 ? '+' : '' }}{{ p.points }}
            </button>
          </div>
          <div v-if="pickerHistory.length" class="mt-4 text-xs opacity-60">刚抽到：{{ pickerHistory.join('、') }}</div>
        </div>
      </div>
    </Transition>

    <!-- 计时器 -->
    <Transition name="modal">
      <div v-if="showTimer" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="stopTimer(); showTimer = false">
        <div class="bg-white rounded-3xl p-8 w-full max-w-sm shadow-2xl animate-scale-in text-center">
          <div class="text-sm text-gray-400 mb-2">⏱ 课堂计时</div>
          <div class="text-7xl font-black tabular-nums mb-4" :class="timerLeft <= 10 && timerRunning ? 'text-red-500 animate-pulse' : 'text-gray-800'">
            {{ timerDisplay }}
          </div>
          <div class="flex gap-2 justify-center mb-5">
            <button v-for="sec in [60, 180, 300]" :key="sec" @click="setTimer(sec)"
                    class="px-3 py-1.5 rounded-full text-sm border"
                    :class="timerTotal === sec ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-gray-600 border-gray-200'">
              {{ sec / 60 }} 分钟
            </button>
          </div>
          <div class="flex gap-3 justify-center">
            <button @click="timerRunning ? stopTimer() : startTimer()"
                    class="px-8 py-3 rounded-2xl font-black text-white text-lg"
                    :class="timerRunning ? 'bg-gray-400' : 'bg-gradient-to-r from-orange-400 to-pink-500'">
              {{ timerRunning ? '暂停' : '开始' }}
            </button>
            <button @click="setTimer(timerTotal)" class="px-5 py-3 rounded-2xl bg-gray-100 text-gray-600 font-medium">重置</button>
            <button @click="stopTimer(); showTimer = false" class="px-5 py-3 rounded-2xl bg-gray-100 text-gray-600 font-medium">关闭</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 随机分组 -->
    <Transition name="modal">
      <div v-if="showGroups" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showGroups = false">
        <div class="bg-white rounded-3xl p-6 w-full max-w-3xl max-h-[90vh] overflow-auto shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">🎯</span> 随机分组</h3>
            <div class="flex items-center gap-2">
              <span class="text-sm text-gray-500">组数</span>
              <select v-model.number="groupCount" @change="makeGroups()" class="border rounded-xl px-3 py-1.5 text-sm">
                <option v-for="n in [4, 5, 6, 7, 8]" :key="n" :value="n">{{ n }} 组</option>
              </select>
              <button @click="makeGroups()" class="px-4 py-1.5 rounded-xl bg-gradient-to-r from-orange-400 to-pink-500 text-white text-sm font-bold">重新分</button>
              <button @click="showGroups = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
            </div>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
            <div v-for="(g, gi) in groups" :key="gi" class="rounded-2xl border-2 border-orange-100 bg-orange-50/50 p-3">
              <div class="font-black text-orange-600 mb-2">第 {{ gi + 1 }} 组 <span class="text-xs font-normal text-orange-400">{{ g.length }} 人</span></div>
              <div class="flex flex-wrap gap-1.5">
                <span v-for="st in g" :key="st.id" class="px-2 py-1 rounded-lg bg-white text-sm text-gray-700 shadow-sm">{{ st.name }}</span>
              </div>
            </div>
          </div>
          <p class="text-center text-xs text-gray-400 mt-4">这是临时的课堂分组，不会保存到后台；要做长期小组请去「⚙️ 后台 → 小组」</p>
        </div>
      </div>
    </Transition>

    <!-- 光荣榜 -->
    <Transition name="modal">
      <div v-if="showHonor" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showHonor = false">
        <div class="bg-white rounded-3xl p-6 w-full max-w-2xl max-h-[90vh] overflow-auto shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">🏅</span> 本周光荣榜</h3>
            <button @click="showHonor = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
          </div>
          <div v-if="honorLoading" class="text-center text-gray-400 py-10">统计中…</div>
          <template v-else-if="honor">
            <div class="mb-5">
              <div class="text-sm font-bold text-gray-700 mb-2">⭐ 本周积分之星</div>
              <div class="space-y-2">
                <div v-for="(r, i) in honor.topPoints" :key="r.id" class="flex items-center gap-3 bg-gradient-to-r from-amber-50 to-orange-50 rounded-2xl px-4 py-2.5">
                  <span class="text-2xl">{{ ['🥇','🥈','🥉'][i] }}</span>
                  <span class="font-bold text-gray-800 flex-1">{{ r.name }}</span>
                  <span class="font-black text-amber-600">+{{ r.value }}</span>
                  <button @click="makeCertificate(r, '本周积分之星', '在本周课堂表现中积分领先，特发此状，以资鼓励。')"
                          class="text-xs px-2 py-1 rounded-lg bg-white border border-amber-200 text-amber-600">生成奖状</button>
                </div>
                <div v-if="!honor.topPoints.length" class="text-sm text-gray-400 px-2">本周还没有人得分</div>
              </div>
            </div>
            <div class="mb-5">
              <div class="text-sm font-bold text-gray-700 mb-2">📈 本周进步之星</div>
              <div class="space-y-2">
                <div v-for="r in honor.topProgress" :key="r.id" class="flex items-center gap-3 bg-gradient-to-r from-emerald-50 to-teal-50 rounded-2xl px-4 py-2.5">
                  <span class="text-xl">🌱</span>
                  <span class="font-bold text-gray-800 flex-1">{{ r.name }}</span>
                  <span class="font-black text-emerald-600">比上周 +{{ r.value }}</span>
                  <button @click="makeCertificate(r, '本周进步之星', '本周比上周进步显著，特发此状，继续加油。')"
                          class="text-xs px-2 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-600">生成奖状</button>
                </div>
                <div v-if="!honor.topProgress.length" class="text-sm text-gray-400 px-2">本周暂无明显进步（下周继续努力）</div>
              </div>
            </div>
            <div v-if="honor.graduates.length">
              <div class="text-sm font-bold text-gray-700 mb-2">🎓 宠物毕业</div>
              <div class="flex flex-wrap gap-2">
                <span v-for="g in honor.graduates" :key="g.id" class="px-3 py-1.5 rounded-xl bg-purple-50 text-purple-700 text-sm font-medium">
                  {{ g.name }} · {{ g.petName }} 已毕业
                </span>
              </div>
            </div>
          </template>
        </div>
      </div>
    </Transition>

    <!-- 课堂噪音计 -->
    <Transition name="modal">
      <div v-if="showNoise" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showNoise = false; stopNoise()">
        <div class="bg-white rounded-3xl p-6 w-full max-w-lg shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">🔇</span> 课堂噪音计</h3>
            <button @click="showNoise = false; stopNoise()" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
          </div>

          <div v-if="noisePending" class="mb-3 text-xs text-indigo-700 bg-indigo-50 rounded-xl px-3 py-2">
            正在请求麦克风权限…看到浏览器弹窗请点「允许」（最多等 15 秒）
          </div>

          <!-- 指针 -->
          <div class="flex items-end gap-4 mb-3">
            <div class="text-6xl font-black tabular-nums leading-none"
                 :class="noiseState === 'loud' ? 'text-red-500' : noiseState === 'normal' ? 'text-amber-500' : 'text-emerald-500'">
              {{ noiseLevel }}
            </div>
            <div class="flex-1">
              <div class="h-5 bg-gray-100 rounded-full overflow-hidden relative">
                <div class="h-full transition-all duration-200"
                     :class="noiseState === 'loud' ? 'bg-red-500' : noiseState === 'normal' ? 'bg-amber-400' : 'bg-emerald-500'"
                     :style="{ width: noiseLevel + '%' }"></div>
                <div class="absolute top-0 bottom-0 w-0.5 bg-gray-400/70" :style="{ left: noiseThreshold + '%' }"></div>
              </div>
              <div class="flex justify-between text-[11px] text-gray-400 mt-1">
                <span>安静</span><span>阈值 {{ noiseThreshold }}</span><span>吵</span>
              </div>
            </div>
            <div class="text-center w-16">
              <div class="text-sm font-bold" :class="noiseState === 'loud' ? 'text-red-500' : 'text-gray-700'">
                {{ noiseState === 'loud' ? '有点吵' : noiseState === 'normal' ? '正常' : '很安静' }}
              </div>
              <div class="text-[11px] text-gray-400">峰值 {{ noisePeak }}</div>
            </div>
          </div>

          <div v-if="noiseError" class="mb-3 text-xs bg-amber-50 text-amber-800 rounded-xl px-3 py-2">
            <div class="font-bold mb-1">⚠️ {{ noiseError }}</div>
            <ol v-if="noiseSteps.length" class="list-decimal list-inside space-y-0.5">
              <li v-for="(st, i) in noiseSteps" :key="i">{{ st }}</li>
            </ol>
            <div v-if="noiseDiag" class="mt-1.5 text-[10px] text-amber-600/80">排查：{{ noiseDiag }}</div>
            <div v-if="noiseRawError" class="mt-1 text-[10px] text-amber-600/60 break-all">原始：{{ noiseRawError }}</div>
            <div class="mt-2 flex gap-2">
              <button @click="startNoise" class="px-3 py-1.5 rounded-lg bg-amber-500 text-white">重试</button>
              <button @click="copyMicInfo" class="px-3 py-1.5 rounded-lg bg-white text-amber-700 border border-amber-200">复制排查信息</button>
            </div>
          </div>

          <!-- 控制 -->
          <div v-if="!challenge" class="flex flex-wrap gap-2">
            <button v-if="!noiseRunning" @click="startNoise"
                    class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white font-medium">开始检测</button>
            <button v-if="!noiseRunning" @click="startNoiseDemo"
                    class="px-3 py-2 rounded-xl text-sm bg-gray-100 text-gray-500" title="不占用麦克风，先看看效果">演示</button>
            <button v-else @click="stopNoise"
                    class="px-4 py-2 rounded-xl text-sm bg-gray-100 text-gray-600">停止</button>
            <span class="text-xs text-gray-400 self-center">安静挑战：</span>
            <button @click="startChallenge(3)" :disabled="isGuest" :title="isGuest ? '需要教师模式' : ''"
                    class="px-3 py-2 rounded-xl text-sm bg-amber-100 text-amber-700 disabled:opacity-40">3 分钟</button>
            <button @click="startChallenge(5)" :disabled="isGuest" :title="isGuest ? '需要教师模式' : ''"
                    class="px-3 py-2 rounded-xl text-sm bg-amber-100 text-amber-700 disabled:opacity-40">5 分钟</button>
            <button @click="startChallenge(10)" :disabled="isGuest" :title="isGuest ? '需要教师模式' : ''"
                    class="px-3 py-2 rounded-xl text-sm bg-amber-100 text-amber-700 disabled:opacity-40">10 分钟</button>
            <button v-if="isGuest" @click="needTeacherAuth = true"
                    class="px-3 py-2 rounded-xl text-sm bg-gray-100 text-gray-500">先进入教师模式</button>
          </div>

          <!-- 挑战进行中 -->
          <div v-else class="rounded-2xl bg-amber-50 p-4">
            <div class="flex items-center justify-between mb-1">
              <span class="text-sm font-bold text-amber-700">安静挑战进行中</span>
              <span class="text-xs text-amber-600">超标 {{ challenge.overCount }} 次</span>
            </div>
            <div class="text-4xl font-black text-amber-600 tabular-nums">
              {{ String(Math.floor(challengeLeft / 60)).padStart(2, '0') }}:{{ String(challengeLeft % 60).padStart(2, '0') }}
            </div>
            <div class="flex gap-2 mt-3">
              <button @click="finishChallenge(true)" class="px-3 py-2 rounded-xl text-sm bg-white text-gray-500">取消</button>
              <button @click="finishChallenge(false)" class="px-3 py-2 rounded-xl text-sm bg-amber-500 text-white">提前结束</button>
            </div>
          </div>

          <!-- 挑战结果 -->
          <div v-if="challengeResult" class="mt-3 rounded-2xl bg-emerald-50 p-4">
            <div class="text-sm font-bold text-emerald-700">
              {{ challengeResult.overCount === 0 ? '🎉 全程很安静，达成挑战！' : `结束时共超标 ${challengeResult.overCount} 次` }}
            </div>
            <div class="flex gap-2 mt-2">
              <button v-if="challengeResult.overCount === 0" @click="awardQuietClass"
                      class="px-3 py-2 rounded-xl text-sm bg-emerald-500 text-white">给全班各加 1 分</button>
              <button v-if="challengeResult.overCount === 0" @click="saveAchievement"
                      class="px-3 py-2 rounded-xl text-sm bg-white text-emerald-600 border border-emerald-200">记一次班级荣誉</button>
              <button @click="challengeResult = null" class="px-3 py-2 rounded-xl text-sm bg-white text-gray-500">关闭</button>
            </div>
          </div>

          <p class="mt-3 text-[11px] text-gray-400 leading-relaxed">
            🔒 只分析音量大小，不录音、不上传声音；超标时可选提示音。加不加分由老师决定。
          </p>
        </div>
      </div>
    </Transition>

    <!-- 家长周报 -->
    <Transition name="modal">
      <div v-if="showWeekReport" class="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="showWeekReport = false">
        <div class="bg-white rounded-3xl p-6 w-full max-w-lg shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-xl font-bold flex items-center gap-2"><span class="text-2xl">📄</span> {{ reportStudent?.name }} 的家长周报</h3>
            <button @click="showWeekReport = false" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500">×</button>
          </div>
          <div v-if="reportLoading" class="text-center text-gray-400 py-10">生成中…</div>
          <template v-else>
            <p class="text-sm text-gray-500 mb-3">把这个链接发到家长群或私聊，家长无需登录即可查看孩子最近 7 天的表现（只含这一个孩子，不显示其他同学，7 天后自动失效）。</p>
            <div class="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-xs break-all text-gray-700 mb-4">{{ reportLink }}</div>
            <div class="flex gap-2 flex-wrap">
              <button @click="copyReportLink" class="px-4 py-2.5 rounded-xl bg-gradient-to-r from-orange-400 to-pink-500 text-white font-bold text-sm">复制链接</button>
              <a :href="reportLink" target="_blank" class="px-4 py-2.5 rounded-xl bg-white border border-gray-200 text-gray-700 font-medium text-sm">预览效果</a>
            </div>
            <p class="text-xs text-gray-400 mt-4">重新生成会撤销上一个链接（家长之前收到的会失效）</p>
          </template>
        </div>
      </div>
    </Transition>

    <!-- 添加学生模态框 -->
    <Transition name="modal">
      <div v-if="showStudentModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-md shadow-2xl animate-scale-in">
          <h3 class="text-xl font-bold mb-6 flex items-center gap-2">
            <span class="text-2xl">👨‍🎓</span> 添加学生
          </h3>
          <input 
            v-model="newStudentName"
            type="text" 
            placeholder="学生姓名"
            class="w-full border-2 border-gray-200 rounded-xl px-5 py-3 mb-4 text-lg focus:outline-none focus:border-orange-400 transition-colors"
          />
          <input 
            v-model="newStudentNo"
            type="text" 
            placeholder="学号（可选）"
            class="w-full border-2 border-gray-200 rounded-xl px-5 py-3 mb-6 focus:outline-none focus:border-orange-400 transition-colors"
          />
          <div class="flex gap-3 justify-end">
            <button @click="showStudentModal = false" class="px-6 py-3 text-gray-500 hover:text-gray-700 font-medium transition-colors">取消</button>
            <button @click="addStudent" class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg transition-all">
              添加
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 批量导入模态框 -->
    <Transition name="modal">
      <div v-if="showImportModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-xl shadow-2xl animate-scale-in">
          <h3 class="text-xl font-bold mb-2 flex items-center gap-2">
            <span class="text-2xl">📥</span> 批量导入学生
          </h3>
          <p class="text-sm text-gray-500 mb-4">
            <b class="text-gray-700">一行一个学生</b>：姓名（空格或逗号后跟学号，可省略）
          </p>
          <div v-if="importPreview.length > 0" class="mb-3 rounded-xl bg-green-50 border border-green-200 px-4 py-2.5 text-sm text-green-700">
            将导入 <b class="text-base">{{ importPreview.length }}</b> 人：
            {{ importPreview.slice(0, 8).map(x => x.name).join('、') }}{{ importPreview.length > 8 ? '…' : '' }}
          </div>
          <div v-else-if="importText.trim()" class="mb-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-sm text-amber-700">
            ⚠️ 已输入 {{ importText.split('\n').filter(l => l.trim()).length }} 行，未识别到学生——请检查是否为「一行一个姓名」
          </div>
          <textarea 
            v-model="importText"
            placeholder="张三 20240001&#10;李四, 20240002&#10;王五；20240003"
            class="w-full border-2 border-gray-200 rounded-xl px-5 py-4 mb-4 h-48 text-sm font-mono focus:outline-none focus:border-orange-400 transition-colors"
          ></textarea>
          <div class="bg-gradient-to-r from-orange-50 to-pink-50 rounded-xl p-4 mb-6 text-sm text-gray-600">
            <p class="font-medium mb-2 flex items-center gap-2"><span>💡</span> 示例格式（每行一个学生，可直接复制）：</p>
            <pre class="text-xs bg-white px-3 py-2 rounded-lg text-gray-500 whitespace-pre-wrap font-mono">张三 20240001
李四, 20240002
王五；20240003</pre>
          </div>
          <div class="flex gap-3 justify-end">
            <button @click="showImportModal = false" class="px-6 py-3 text-gray-500 hover:text-gray-700 font-medium transition-colors">取消</button>
            <button @click="importStudents" class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-xl font-bold hover:shadow-lg transition-all">
              导入
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 评价模态框 -->
    <Transition name="modal">
      <div v-if="showAddModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-3xl max-h-[85vh] overflow-auto shadow-2xl animate-scale-in">
          <h3 class="text-xl font-bold mb-6 flex items-center gap-2">
            <span class="text-2xl">⭐</span>
            <template v-if="selectedStudent">
              为 <span class="text-gradient">{{ selectedStudent?.name }}</span> 评价
            </template>
            <template v-else>
              批量评价 <span class="text-purple-500">{{ selectedStudents.size }}</span> 名学生
            </template>
          </h3>
          
          <!-- 分类标签 -->
          <div class="flex gap-2 mb-6 flex-wrap">
            <button 
              v-for="cat in categories" 
              :key="cat"
              @click="selectedEvalTab = cat"
              class="px-5 py-2.5 rounded-xl text-sm font-bold transition-all"
              :class="selectedEvalTab === cat 
                ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white shadow-lg' 
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
            >
              {{ cat }}
            </button>
          </div>
          
          <!-- 规则网格 - 固定5行高度，超出显示滚动条 -->
          <div class="h-[590px] overflow-y-auto pr-2 custom-scrollbar">
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3 content-start">
              <button 
                v-for="rule in currentCategoryRules" 
                :key="rule.id"
                @click="quickAdd(selectedStudent, rule); showAddModal = false"
                class="rounded-2xl p-4 text-left transition-all border-2 hover:scale-105 hover:shadow-lg active:scale-95 h-[110px]"
                :class="rule.points > 0 
                  ? 'bg-gradient-to-br from-green-50 to-emerald-50 border-green-200 hover:border-green-400' 
                  : 'bg-gradient-to-br from-red-50 to-pink-50 border-red-200 hover:border-red-400'"
              >
                <div class="flex items-center justify-between mb-2">
                  <span 
                    class="font-bold text-2xl"
                    :class="rule.points > 0 ? 'text-green-500' : 'text-red-500'"
                  >
                    {{ rule.points > 0 ? '+' : '' }}{{ rule.points }}
                  </span>
                  <span 
                    class="text-xs px-2 py-1 rounded-full font-medium"
                    :class="rule.points > 0 ? 'bg-green-100 text-green-600' : 'bg-red-100 text-red-600'"
                  >
                    {{ rule.points > 0 ? '加分' : '扣分' }}
                  </span>
                </div>
                <div class="text-sm text-gray-700 font-medium leading-tight line-clamp-2">{{ rule.name }}</div>
              </button>
            </div>
          </div>

          <div class="flex justify-end mt-6">
            <button @click="showAddModal = false" class="px-6 py-3 text-gray-500 hover:text-gray-700 font-medium transition-colors">取消</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 选择宠物模态框 -->
    <Transition name="modal">
      <div v-if="showPetModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-6 w-full max-w-3xl max-h-[90vh] overflow-auto shadow-2xl animate-scale-in">
          <h3 class="text-2xl font-bold mb-2 flex items-center gap-3">
            <span class="text-3xl">🐾</span>
            <span>为 <span class="text-gradient bg-gradient-to-r from-orange-500 to-pink-500 bg-clip-text text-transparent">{{ selectedStudent?.name }}</span> 选择宠物伙伴</span>
          </h3>
          <!-- 已有宠物时提示换宠代价，避免误触 -->
          <p v-if="selectedStudent?.pet_type" class="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mb-3">
            ⚠️ 当前养着「{{ getPetType(selectedStudent.pet_type)?.name || selectedStudent.pet_type }}」Lv.{{ selectedStudent.pet_level }}（成长值 {{ selectedStudent.pet_exp }}）；换新宠会从 Lv.1 重新开始，孩子的积分不受影响。
          </p>
          
          <!-- 系列 tab（默认系列排第一） -->
          <div class="flex gap-2 mb-3 flex-wrap">
            <button
              v-for="sr in SERIES_LIST"
              :key="sr.name"
              @click="activeSeries = sr.name"
              class="px-3.5 py-2 rounded-xl text-sm font-bold transition-all border-2"
              :class="activeSeries === sr.name
                ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white border-transparent shadow-lg'
                : 'bg-white text-gray-600 border-gray-200 hover:border-orange-300'"
            >
              {{ sr.emoji }} {{ sr.name }}<span class="text-xs opacity-60 ml-1">{{ sr.pets.length }}</span>
            </button>
          </div>
          <p v-if="activeSeriesDesc" class="text-xs text-gray-400 mb-3">{{ activeSeriesDesc }}</p>

          <!-- 宠物网格 - 当前系列 -->
          <div class="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            <button
              v-for="pet in activeSeriesPets"
              :key="pet.id"
              @click="selectPet(pet.id)"
              class="relative bg-gradient-to-br from-white to-gray-50 rounded-2xl p-2.5 hover:shadow-xl hover:scale-105 transition-all text-center group border-2 border-transparent hover:border-orange-300 hover:from-orange-50 hover:to-pink-50 overflow-hidden"
            >
              <!-- 图片容器 -->
              <div class="relative w-full aspect-square mx-auto mb-1.5">
                <div
                  v-if="!imageLoaded[pet.id]"
                  class="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-orange-100/80 to-pink-100/80 rounded-xl"
                >
                  <div class="flex gap-1.5">
                    <span class="w-2 h-2 bg-orange-400 rounded-full animate-bounce" style="animation-delay: 0ms"></span>
                    <span class="w-2 h-2 bg-pink-400 rounded-full animate-bounce" style="animation-delay: 150ms"></span>
                    <span class="w-2 h-2 bg-purple-400 rounded-full animate-bounce" style="animation-delay: 300ms"></span>
                  </div>
                </div>
                <img
                  :src="getPetLevel1Image(pet.id)"
                  class="w-full h-full object-contain group-hover:scale-110 transition-all duration-300 rounded-xl p-1"
                  :class="imageLoaded[pet.id] ? 'opacity-100' : 'opacity-0'"
                  @load="imageLoaded[pet.id] = true"
                />
                <!-- 终形预告：角标显示 lv8，让孩子一眼看到"会长成什么样" -->
                <div class="absolute bottom-0 right-0 w-9 h-9 rounded-lg bg-white/95 shadow-md border border-orange-100 overflow-hidden">
                  <img :src="getPetLevelImage(pet.id, 8)" class="w-full h-full object-contain p-0.5" loading="lazy" alt="" />
                </div>
                <span class="absolute bottom-0 right-0 -translate-y-9 text-[9px] text-orange-400 font-bold bg-white/80 px-1 rounded">终极</span>
              </div>

              <!-- 宠物名称 + 稀有度 -->
              <div class="flex items-center justify-center gap-1 flex-wrap">
                <span class="text-sm font-bold text-gray-800 group-hover:text-orange-600 transition-colors leading-tight">{{ pet.name }}</span>
                <span v-if="pet.rarity" class="text-[10px] px-1.5 rounded-full" :class="rarityClass(pet.rarity)">{{ pet.rarity }}</span>
              </div>
              <!-- 当前持有标记：避免老师误换 -->
              <span v-if="selectedStudent?.pet_type === pet.id" class="absolute top-1 left-1 text-[10px] font-bold bg-green-500 text-white px-1.5 py-0.5 rounded-full shadow">当前</span>
            </button>
          </div>

          <div class="mt-6 p-4 bg-gradient-to-r from-orange-50 via-pink-50 to-purple-50 rounded-xl text-sm text-gray-600 text-center border border-orange-100">
            <span class="text-lg">💡</span> 点击宠物即可领养，宠物会陪伴学生一起成长！
          </div>

          <div class="flex justify-end mt-6">
            <button @click="showPetModal = false" class="px-6 py-3 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-xl font-medium transition-colors">取消</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 排行榜模态框 -->
    

    <!-- 评价记录模态框 -->
    <Transition name="modal">
      <div v-if="showRecordsModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-4xl max-h-[85vh] overflow-auto shadow-2xl animate-scale-in">
          <div class="flex items-center justify-between mb-6">
            <h3 class="text-xl font-bold flex items-center gap-2">
              <span class="text-2xl">📋</span> 评价记录
            </h3>
            <button 
              @click="undoLastEvaluation(); loadEvaluationRecords()"
              class="px-4 py-2 text-sm text-orange-500 hover:bg-orange-50 rounded-xl font-medium transition-colors flex items-center gap-1"
            >
              ↩️ 撤回最新
            </button>
          </div>
          
          <div v-if="evaluationRecords.length === 0" class="text-center py-16 text-gray-500">
            <div class="text-5xl mb-4">📝</div>
            暂无记录
          </div>
          
          <div v-else class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div 
              v-for="record in paginatedRecords" 
              :key="record.id"
              class="p-4 bg-white border border-gray-100 rounded-2xl shadow-sm hover:shadow-md transition-shadow"
            >
              <!-- 头部 -->
              <div class="flex items-center justify-between mb-3">
                <div class="flex items-center gap-2">
                  <span class="w-8 h-8 rounded-full bg-gradient-to-br from-orange-400 to-pink-500 text-white flex items-center justify-center text-sm font-bold">
                    {{ record.student_name.charAt(0) }}
                  </span>
                  <span class="font-bold text-gray-800">{{ record.student_name }}</span>
                </div>
                <span 
                  class="px-3 py-1 rounded-full text-sm font-bold"
                  :class="record.points > 0 ? 'bg-green-100 text-green-600' : 'bg-red-100 text-red-600'"
                >
                  {{ record.points > 0 ? '+' : '' }}{{ record.points }}
                </span>
              </div>
              
              <!-- 原因 -->
              <div class="text-sm text-gray-600 mb-3 line-clamp-2">
                {{ record.reason }}
              </div>
              
              <!-- 底部 -->
              <div class="flex items-center justify-between text-xs text-gray-400">
                <span class="px-2 py-1 bg-gray-100 rounded-lg">{{ record.category }}</span>
                <div class="flex items-center gap-2">
                  <span>{{ new Date(record.timestamp).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</span>
                  <button 
                    @click="undoLastEvaluation(record.id)"
                    class="text-orange-500 hover:text-orange-600 hover:bg-orange-50 px-2 py-1 rounded transition-colors"
                    title="撤回"
                  >
                    ↩️
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- 分页 -->
          <div v-if="totalPages > 1" class="flex items-center justify-between mt-6 pt-6 border-t border-gray-100">
            <div class="text-sm text-gray-500">
              共 <span class="font-medium">{{ totalRecords }}</span> 条记录
            </div>
            <div class="flex gap-2">
              <button 
                @click="prevPage"
                :disabled="recordsPage <= 1"
                class="px-4 py-2 rounded-xl border border-gray-200 text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50 transition-colors"
              >
                ← 上一页
              </button>
              <div class="flex gap-1">
                <button 
                  v-for="page in Math.min(totalPages, 5)" 
                  :key="page"
                  @click="goToPage(page)"
                  class="px-4 py-2 rounded-xl text-sm min-w-[40px] font-medium transition-all"
                  :class="recordsPage === page ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white shadow-lg' : 'border border-gray-200 hover:bg-gray-50'"
                >
                  {{ page }}
                </button>
              </div>
              <button 
                @click="nextPage"
                :disabled="recordsPage >= totalPages"
                class="px-4 py-2 rounded-xl border border-gray-200 text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50 transition-colors"
              >
                下一页 →
              </button>
            </div>
          </div>

          <div class="flex justify-end mt-6">
            <button @click="showRecordsModal = false" class="px-6 py-3 bg-gray-100 text-gray-700 rounded-xl font-medium hover:bg-gray-200 transition-colors">关闭</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 管理规则模态框 -->
    <Transition name="modal">
      <div v-if="showRulesModal" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
        <div class="bg-white rounded-3xl p-8 w-full max-w-4xl max-h-[85vh] overflow-auto shadow-2xl animate-scale-in">
          <h3 class="text-xl font-bold mb-6 flex items-center gap-2">
            <span class="text-2xl">⚙️</span> 管理评价规则
          </h3>
          
          <!-- 添加规则表单 -->
          <div class="bg-gradient-to-r from-orange-50 to-pink-50 rounded-2xl p-6 mb-6">
            <h4 class="font-bold mb-4 flex items-center gap-2">
              <span>➕</span> 添加自定义规则
            </h4>
            <div class="flex flex-wrap gap-3 mb-4">
              <input 
                v-model="newRuleName"
                type="text" 
                placeholder="规则名称"
                class="flex-1 min-w-[200px] border-2 border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:border-orange-400 transition-colors"
              />
              <select v-model="newRuleCategory" class="border-2 border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:border-orange-400 transition-colors cursor-pointer">
                <option>学习</option>
                <option>行为</option>
                <option>健康</option>
                <option>其他</option>
              </select>
              <input 
                v-model.number="newRulePoints"
                type="number" 
                placeholder="分值"
                class="w-24 border-2 border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:border-orange-400 transition-colors"
              />
            </div>
            <button 
              @click="addRule"
              class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-6 py-2.5 rounded-xl font-bold hover:shadow-lg transition-all"
            >
              添加规则
            </button>
          </div>
          
          <!-- 规则列表 -->
          <div class="space-y-6">
            <template v-for="cat in categories" :key="cat">
              <div v-if="rules.filter(r => r.category === cat).length > 0">
                <h4 class="font-bold text-gray-700 mb-3 flex items-center gap-2">
                  <span>{{ cat === '学习' ? '📚' : cat === '行为' ? '🎯' : cat === '健康' ? '💪' : '📌' }}</span>
                  {{ cat }}
                </h4>
                <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div 
                    v-for="rule in rules.filter(r => r.category === cat)" 
                    :key="rule.id"
                    class="flex items-center justify-between p-4 rounded-xl border-2"
                    :class="rule.points > 0 ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'"
                  >
                    <div class="flex items-center gap-2">
                      <span 
                        class="font-bold text-lg"
                        :class="rule.points > 0 ? 'text-green-500' : 'text-red-500'"
                      >
                        {{ rule.points > 0 ? '+' : '' }}{{ rule.points }}
                      </span>
                      <span class="text-sm font-medium">{{ rule.name }}</span>
                    </div>
                    <button 
                      v-if="rule.is_custom"
                      @click="deleteRule(rule.id)"
                      class="text-red-400 hover:text-red-600 text-sm font-medium transition-colors"
                    >
                      删除
                    </button>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <div class="flex justify-end mt-6">
            <button @click="showRulesModal = false" class="px-6 py-3 bg-gray-100 text-gray-700 rounded-xl font-medium hover:bg-gray-200 transition-colors">关闭</button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 学生详情面板 -->
    <Transition name="modal">
      <div v-if="showDetailPanel && detailStudent" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4" @click.self="closeDetailPanel">
        <div class="bg-white rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-auto shadow-2xl animate-scale-in">
          <!-- 头部 -->
          <div class="relative bg-gradient-to-r from-orange-400 via-pink-400 to-purple-400 p-6 rounded-t-3xl">
            <!-- 顶部操作按钮 -->
            <div class="absolute top-4 right-4 flex gap-2">
              <button @click="createWeekReport(detailStudent!)" class="px-3 py-2 bg-white/20 hover:bg-white/30 rounded-full flex items-center gap-1.5 text-white text-sm transition-colors" title="生成家长周报">
                <span class="text-base">📄</span>
                <span class="font-medium">家长周报</span>
              </button>
              <button @click="showDetailPanel = false; openPetSelect(detailStudent!)" class="px-3 py-2 bg-white/20 hover:bg-white/30 rounded-full flex items-center gap-1.5 text-white text-sm transition-colors" title="更换宠物">
                <span>🐾</span>
                <span class="font-medium">换宠物</span>
              </button>
              <a :href="adminProfileBase + detailStudent.id" target="_blank" rel="noopener" class="px-3 py-2 bg-white/20 hover:bg-white/30 rounded-full flex items-center gap-1.5 text-white text-sm transition-colors" title="查看学生档案">
                <span>🧭</span>
                <span class="font-medium">查看档案</span>
              </a>
              <button @click="closeDetailPanel" class="w-10 h-10 bg-white/20 hover:bg-white/30 rounded-full flex items-center justify-center text-white text-xl transition-colors" title="关闭">
                ×
              </button>
            </div>
            <div class="flex items-center gap-4">
              <div class="w-20 h-20 rounded-2xl overflow-hidden bg-white/20 backdrop-blur-sm flex items-center justify-center shadow-lg">
                <img 
                  v-if="detailStudent.pet_type" 
                  :src="getStudentPetImage(detailStudent)" 
                  class="w-16 h-16 object-contain"
                />
                <span v-else class="text-4xl">❓</span>
              </div>
              <div class="text-white">
                <h3 class="text-2xl font-bold">{{ detailStudent.name }}</h3>
                <p class="text-white/80 text-sm">
                  {{ detailStudent.pet_type ? getStageName(detailStudent.pet_type, getDisplayLevel(detailStudent)) : '未领养' }}
                  · Lv.{{ getDisplayLevel(detailStudent) }}
                  · ⭐ {{ detailStudent.total_points }}
                </p>
              </div>
            </div>
            <!-- 进度条 -->
            <div class="mt-4">
              <div class="flex justify-between text-white/90 text-sm mb-1">
                <span>成长值</span>
                <span v-if="getLevelProgress(detailStudent.pet_exp).isMaxLevel" class="flex items-center gap-1">
                  <span class="text-yellow-300 font-medium">🏆 已毕业，获得专属徽章</span>
                </span>
                <span v-else>
                  {{ getLevelProgress(detailStudent.pet_exp).current }}/{{ getLevelProgress(detailStudent.pet_exp).required }}
                </span>
              </div>
              <div class="bg-white/20 rounded-full h-3 overflow-hidden">
                <div
                  class="h-full rounded-full transition-all duration-500 bg-gradient-to-r from-yellow-300 via-amber-300 to-orange-300"
                  :style="{ width: `${getLevelProgress(detailStudent.pet_exp).percentage}%` }"
                ></div>
              </div>
            </div>

            <!-- v2.0 进化链：8 级命名阶段横览，当前级高亮呼吸灯 -->
            <div v-if="detailStudent.pet_type" class="mt-4">
              <div class="flex gap-1">
                <div
                  v-for="lv in 8"
                  :key="lv"
                  class="flex-1 rounded-lg p-1 text-center transition-all"
                  :class="lv === getDisplayLevel(detailStudent)
                    ? 'bg-yellow-300/25 ring-2 ring-yellow-300 animate-pulse'
                    : lv < getDisplayLevel(detailStudent) ? 'bg-white/15' : 'bg-white/5 opacity-60'"
                >
                  <img
                    :src="getPetLevelImage(detailStudent.pet_type!, lv)"
                    class="w-full aspect-square object-contain"
                    loading="lazy"
                    :alt="getStageName(detailStudent.pet_type, lv)"
                  />
                  <div class="text-[10px] leading-tight mt-0.5 truncate" :class="lv <= getDisplayLevel(detailStudent) ? 'text-white font-medium' : 'text-white/50'">
                    {{ getStageName(detailStudent.pet_type, lv) }}
                  </div>
                  <div class="text-[9px] text-white/60">Lv.{{ lv }}</div>
                </div>
              </div>
              <p class="text-white/60 text-xs mt-1.5 text-center">
                {{ getDisplayLevel(detailStudent) >= 8 ? '🏆 已到最终形态' : '下一形态：' + getStageName(detailStudent.pet_type, Math.min(getDisplayLevel(detailStudent) + 1, 8)) }}
              </p>
            </div>
          </div>
          
          <!-- 快速评分 -->
          <div class="p-6 border-b border-gray-100">
            <h4 class="font-bold text-gray-700 mb-3 flex items-center gap-2">
              <span>⚡</span> 快速评价
            </h4>
            <!-- 分类标签 -->
            <div class="flex gap-2 mb-4 flex-wrap">
              <button 
                v-for="cat in categories" 
                :key="cat"
                @click="detailEvalTab = cat"
                class="px-4 py-1.5 rounded-xl text-sm font-bold transition-all"
                :class="detailEvalTab === cat 
                  ? 'bg-gradient-to-r from-orange-400 to-pink-500 text-white shadow-lg' 
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
              >
                {{ cat }}
              </button>
            </div>
            <!-- 规则按钮 - 每行5个，固定5行高度 -->
            <div class="h-[400px] overflow-y-auto pr-1 custom-scrollbar">
              <div class="grid grid-cols-5 gap-2 content-start">
                <button 
                  v-for="rule in rules.filter(r => r.category === detailEvalTab)" 
                  :key="rule.id"
                  @click="detailQuickAdd(rule)"
                  class="rounded-xl p-2 text-center transition-all border-2 hover:scale-105 active:scale-95 h-[70px]"
                  :class="rule.points > 0 
                    ? 'bg-gradient-to-br from-green-50 to-emerald-50 border-green-200 hover:border-green-400' 
                    : 'bg-gradient-to-br from-red-50 to-pink-50 border-red-200 hover:border-red-400'"
                >
                  <div 
                    class="text-base font-bold"
                    :class="rule.points > 0 ? 'text-green-500' : 'text-red-500'"
                  >
                    {{ rule.points > 0 ? '+' : '' }}{{ rule.points }}
                  </div>
                  <div class="text-xs text-gray-600 leading-tight line-clamp-2">{{ rule.name }}</div>
                </button>
              </div>
            </div>
          </div>
          
          <!-- 最近记录 -->
          <div class="p-6">
            <h4 class="font-bold text-gray-700 mb-3 flex items-center gap-2">
              <span>📋</span> 最近记录
            </h4>
            <div v-if="studentRecords.length === 0" class="text-center py-8 text-gray-400">
              <div class="text-4xl mb-2">📝</div>
              暂无评价记录
            </div>
            <div v-else class="space-y-2 max-h-60 overflow-auto">
              <div 
                v-for="record in studentRecords" 
                :key="record.id"
                class="flex items-center gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors"
              >
                <div 
                  class="w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm"
                  :class="record.points > 0 ? 'bg-green-100 text-green-600' : 'bg-red-100 text-red-600'"
                >
                  {{ record.points > 0 ? '+' : '' }}{{ record.points }}
                </div>
                <div class="flex-1">
                  <div class="font-medium text-gray-800">{{ record.reason }}</div>
                  <div class="text-xs text-gray-400">
                    <span class="px-1.5 py-0.5 bg-gray-200 rounded mr-2">{{ record.category }}</span>
                    {{ new Date(record.timestamp).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>
    
    <!-- 手机端底部快捷加分条：最近 8 名学生 + 搜索 + 一屏 +1/+2（复用现有 quickAdd / openDetailPanel） -->
    <MobileQuickBar
      v-if="isNarrow && isLoaded && activeView === 'cards' && students.length > 0"
      :recent="mobileRecentStudents"
      :all="students"
      @pick="mobileOpenDetail"
      @quick="onMobileQuick"
    />

    <!-- 确认对话框 -->
    <ConfirmDialog
      :show="confirmDialog.show"
      :title="confirmDialog.title"
      :message="confirmDialog.message"
      :confirm-text="confirmDialog.confirmText"
      :cancel-text="confirmDialog.cancelText"
      :type="confirmDialog.type"
      @confirm="confirmDialog.onConfirm"
      @cancel="confirmDialog.show = false"
    />
    
    <!-- 登录/注册模态框 -->
    <AuthModal
      :show="showAuthModal"
      :initial-mode="authModalMode"
      @close="showAuthModal = false"
      @login="(user) => { needTeacherAuth = false; authModalMode = 'login'; toast.success(`欢迎，${user.username}！`); loadClasses() }"
    />
  </div>
</template>

<style scoped>

/* 进化过场（task-16） */
.screen-shake {
  animation: screenShake 0.5s ease-in-out;
}
@keyframes screenShake {
  0%, 100% { transform: translate(0, 0); }
  20% { transform: translate(-7px, 4px); }
  40% { transform: translate(6px, -5px); }
  60% { transform: translate(-5px, -4px); }
  80% { transform: translate(4px, 5px); }
}
.evolution-cine {
  background: rgba(16, 10, 32, 0.84);
  backdrop-filter: blur(4px);
  cursor: pointer;
}
.evo-flash {
  position: absolute;
  inset: 0;
  background: #fff;
  opacity: 0;
  pointer-events: none;
}
.evo-flash.on {
  animation: evoFlash 0.5s ease-out;
}
@keyframes evoFlash {
  0% { opacity: 0.95; }
  100% { opacity: 0; }
}
.evo-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.evo-pet {
  position: relative;
  width: 340px;
  height: 340px;
  display: flex;
  align-items: center;
  justify-content: center;
  animation: evoRise 0.7s ease-out;
}
@keyframes evoRise {
  from { transform: translateY(46px); opacity: 0; }
  to { transform: translateY(0); opacity: 1; }
}
.evo-pet img {
  width: 320px;
  height: 320px;
  object-fit: contain;
  /* 剪影：纯黑 + 微光轮廓 */
  filter: brightness(0) blur(1.5px) drop-shadow(0 0 34px rgba(255, 236, 190, 0.65));
  opacity: 0.92;
  transform: scale(0.86);
  transition: filter 0.65s ease, transform 0.65s cubic-bezier(0.22, 1.4, 0.36, 1), opacity 0.4s ease;
}
.evo-pet.revealed img {
  filter: none;
  opacity: 1;
  transform: scale(1);
}
.evo-glow {
  position: absolute;
  inset: -50px;
  background: radial-gradient(circle, rgba(255, 214, 120, 0.6), transparent 70%);
  opacity: 0;
}
.evo-pet.revealed .evo-glow {
  animation: evoGlow 1.3s ease-out forwards;
}
@keyframes evoGlow {
  0% { opacity: 0; transform: scale(0.5); }
  30% { opacity: 1; }
  100% { opacity: 0; transform: scale(1.35); }
}
.evo-text {
  margin-top: 26px;
  text-align: center;
  opacity: 0;
  transform: translateY(16px);
  transition: opacity 0.5s ease 0.12s, transform 0.5s ease 0.12s;
}
.evo-text.show {
  opacity: 1;
  transform: translateY(0);
}
.evo-level {
  color: rgba(255, 255, 255, 0.72);
  font-size: 18px;
  letter-spacing: 2px;
}
.evo-name {
  color: #ffd76e;
  font-size: 44px;
  font-weight: 800;
  margin-top: 12px;
  text-shadow: 0 2px 20px rgba(255, 180, 60, 0.55);
}
.evo-grad {
  color: #b9f6ca;
  font-size: 18px;
  margin-top: 10px;
  font-weight: 600;
}
.evo-hint {
  position: absolute;
  bottom: 30px;
  width: 100%;
  text-align: center;
  color: rgba(255, 255, 255, 0.35);
  font-size: 13px;
}

/* 过渡动画 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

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
  transform: scale(0.9);
}

.dropdown-enter-active,
.dropdown-leave-active {
  transition: all 0.2s ease;
}

.dropdown-enter-from,
.dropdown-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.3s ease;
}

.slide-up-enter-from,
.slide-up-leave-to {
  opacity: 0;
  transform: translate(-50%, 100%);
}

.pop-enter-active,
.pop-leave-active {
  transition: all 0.2s ease;
}

.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: scale(0.5);
}

/* 评分动效 */
.score-pop-enter-active {
  animation: scorePopIn 0.5s ease-out;
}

.score-pop-leave-active {
  transition: all 0.3s ease;
}

.score-pop-leave-to {
  opacity: 0;
  transform: scale(0.5);
}

@keyframes scorePopIn {
  0% {
    opacity: 0;
    transform: scale(0.5);
  }
  50% {
    transform: scale(1.2);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes sparkle {
  0% {
    opacity: 0;
    transform: scale(0) rotate(0deg);
  }
  50% {
    opacity: 1;
    transform: scale(1.5) rotate(180deg);
  }
  100% {
    opacity: 0;
    transform: scale(0) rotate(360deg);
  }
}

.animate-sparkle {
  animation: sparkle 0.8s ease-out forwards;
}

.animate-bounce-in {
  animation: bounceIn 0.5s ease-out;
}

@keyframes scaleIn {
  from {
    opacity: 0;
    transform: scale(0.9);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.animate-bounce-in {
  animation: bounceIn 0.5s ease-out;
}

@keyframes bounceIn {
  0% {
    opacity: 0;
    transform: scale(0.3);
  }
  50% {
    transform: scale(1.05);
  }
  70% {
    transform: scale(0.9);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

/* 自定义滚动条 */
.custom-scrollbar::-webkit-scrollbar {
  width: 6px;
}

.custom-scrollbar::-webkit-scrollbar-track {
  background: #f1f1f1;
  border-radius: 3px;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
  background: linear-gradient(to bottom, #fb923c, #f472b6);
  border-radius: 3px;
}

.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: linear-gradient(to bottom, #f97316, #ec4899);
}
</style>