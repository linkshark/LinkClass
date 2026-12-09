<script setup lang="ts">
// 今日工作台：打开即见「今天要做什么」。
// 纯前端组合现有接口，四块各自独立 loading / 错误降级，互不影响：
//   1. GET /attendance/:classId?date=今天
//   2. GET /duty/:classId
//   3. GET /comms/:classId?status=open + GET /warnings/class/:classId
//   4. GET /coverage/:classId
// 兼容性：只用 ES2017 以内语法与 API，照顾 Chromium 60-80 的老内核。
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'

interface AttendanceRow {
  studentId: string
  name: string
  status: string
  note: string
}

interface DutyMember {
  id: string
  name: string
}

interface DutyToday {
  groupName: string
  duty: string
  members: DutyMember[]
}

interface CommRow {
  id: string
  studentId: string
  studentName: string
  topic: string
  summary: string
  followUp: string
  nextAt: number | null
  status: string
}

interface WarningRow {
  studentId: string
  name: string
  code: string
  level: string
  message: string
}

interface FollowupItem {
  key: string
  kind: string
  studentId: string
  studentName: string
  title: string
  detail: string
  level: string
  overdue: boolean
}

interface StudentLite {
  id: string
  name: string
  daysSince: number | null
}

const STATUS_LABEL: Record<string, string> = {
  late: '迟到',
  leave: '请假',
  absent: '缺勤'
}

const STATUS_STYLE: Record<string, string> = {
  late: 'bg-amber-50 text-amber-600',
  leave: 'bg-sky-50 text-sky-600',
  absent: 'bg-rose-50 text-rose-600'
}

const { api, currentClassId, currentClass, classes, loadClasses } = useAdmin()
const router = useRouter()

const dateStr = ref('')

// 1. 今日考勤
const attLoading = ref(true)
const attError = ref('')
const abnormal = ref<AttendanceRow[]>([])
const attTotal = ref(0)

// 2. 今日值日
const dutyLoading = ref(true)
const dutyError = ref('')
const dutyToday = ref<DutyToday | null>(null)

// 3. 待跟进
const followLoading = ref(true)
const followError = ref('')
const comms = ref<CommRow[]>([])
const warnings = ref<WarningRow[]>([])

// 4. 本周没被看见
const coverLoading = ref(true)
const coverError = ref('')
const unseen = ref<StudentLite[]>([])
const coveragePct = ref(0)

const className = computed(() => (currentClass.value ? currentClass.value.name : ''))

// 今天要做什么：日期 + 星期
const dateLabel = computed(() => {
  if (!dateStr.value) return ''
  const d = new Date(dateStr.value + 'T00:00:00')
  if (isNaN(d.getTime())) return dateStr.value
  const weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + weeks[d.getDay()]
})

const followItems = computed<FollowupItem[]>(() => {
  const now = Date.now()
  const out: FollowupItem[] = []
  for (const c of comms.value) {
    const overdue = !!c.nextAt && c.nextAt < now
    out.push({
      key: 'c-' + c.id,
      kind: 'comms',
      studentId: c.studentId,
      studentName: c.studentName,
      title: c.topic,
      detail: c.summary || c.followUp || '沟通后需要继续跟进',
      level: overdue ? 'high' : 'mid',
      overdue
    })
  }
  for (const w of warnings.value) {
    out.push({
      key: 'w-' + w.studentId + '-' + w.code,
      kind: 'warning',
      studentId: w.studentId,
      studentName: w.name,
      title: w.message,
      detail: w.code || '',
      level: w.level || 'mid',
      overdue: false
    })
  }
  out.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1
    const rank = (x: string) => (x === 'high' ? 0 : x === 'mid' ? 1 : 2)
    return rank(a.level) - rank(b.level)
  })
  return out.slice(0, 6)
})

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function todayStr(): string {
  const d = new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

async function loadAttendance() {
  if (!currentClassId.value) {
    attLoading.value = false
    return
  }
  attLoading.value = true
  attError.value = ''
  try {
    const res = await api.get('/attendance/' + currentClassId.value, { params: { date: dateStr.value } })
    const records: AttendanceRow[] = ((res.data && res.data.records) || []).map((r: any) => ({
      studentId: String(r.studentId || ''),
      name: String(r.name || ''),
      status: String(r.status || 'present'),
      note: String(r.note || '')
    }))
    attTotal.value = records.length
    abnormal.value = records.filter((r) => r.status !== 'present')
  } catch (e) {
    console.error('考勤加载失败:', e)
    attError.value = '考勤加载失败'
    abnormal.value = []
  } finally {
    attLoading.value = false
  }
}

async function loadDuty() {
  if (!currentClassId.value) {
    dutyLoading.value = false
    return
  }
  dutyLoading.value = true
  dutyError.value = ''
  try {
    const res = await api.get('/duty/' + currentClassId.value)
    const t = res.data && res.data.today
    dutyToday.value = t && (t.groupId || t.duty)
      ? {
          groupName: String(t.groupName || ''),
          duty: String(t.duty || ''),
          members: ((t.members || []) as any[]).map((m) => ({ id: String(m.id || ''), name: String(m.name || '') }))
        }
      : null
  } catch (e) {
    console.error('值日加载失败:', e)
    dutyError.value = '值日安排加载失败'
    dutyToday.value = null
  } finally {
    dutyLoading.value = false
  }
}

async function loadFollowups() {
  if (!currentClassId.value) {
    followLoading.value = false
    return
  }
  followLoading.value = true
  followError.value = ''
  comms.value = []
  warnings.value = []

  // 两块数据独立容错：一块挂了，另一块仍然展示
  let okCount = 0
  try {
    const res = await api.get('/comms/' + currentClassId.value, { params: { status: 'open', limit: '50' } })
    comms.value = ((res.data && res.data.items) || []).map((i: any) => ({
      id: String(i.id),
      studentId: String(i.studentId || ''),
      studentName: String(i.studentName || '（全班）'),
      topic: String(i.topic || ''),
      summary: String(i.summary || ''),
      followUp: String(i.followUp || ''),
      nextAt: i.nextAt ? Number(i.nextAt) : null,
      status: String(i.status || 'open')
    }))
    okCount++
  } catch (e) {
    console.error('沟通待跟进加载失败:', e)
  }
  try {
    const res = await api.get('/warnings/class/' + currentClassId.value)
    warnings.value = ((res.data && res.data.warnings) || []).map((w: any) => ({
      studentId: String(w.studentId || ''),
      name: String(w.name || ''),
      code: String(w.code || ''),
      level: String(w.level || 'mid'),
      message: String(w.message || '')
    }))
    okCount++
  } catch (e) {
    console.error('预警加载失败:', e)
  }

  if (okCount === 0) followError.value = '待跟进数据加载失败'
  followLoading.value = false
}

async function loadCoverage() {
  if (!currentClassId.value) {
    coverLoading.value = false
    return
  }
  coverLoading.value = true
  coverError.value = ''
  try {
    const res = await api.get('/coverage/' + currentClassId.value)
    const data = res.data || {}
    const map: Record<string, StudentLite> = {}
    const order: string[] = []
    const push = (s: any) => {
      if (!s || !s.id) return
      const id = String(s.id)
      if (!map[id]) {
        map[id] = {
          id,
          name: String(s.name || ''),
          daysSince: s.daysSince === null || s.daysSince === undefined ? null : Number(s.daysSince)
        }
        order.push(id)
      }
    }
    for (const s of data.silentThisWeek || []) push(s)
    for (const s of data.neverRecorded || []) push(s)
    unseen.value = order.map((id) => map[id])
    coveragePct.value = Number((data.summary && data.summary.coveragePct) || 0)
  } catch (e) {
    console.error('覆盖度加载失败:', e)
    coverError.value = '覆盖度加载失败'
    unseen.value = []
  } finally {
    coverLoading.value = false
  }
}

// 开学准备清单：按真实数据判断完成度（不靠"点过按钮"，避免假完成）
const onboarding = ref<{ students: number; adopted: number; weekRecords: number; hasClass: boolean } | null>(null)
const onboardingDismissed = ref(localStorage.getItem('onboarding-dismissed') === '1')

const onboardingSteps = computed(() => {
  const o = onboarding.value
  const hasClass = !!o?.hasClass
  const students = o?.students || 0
  const adopted = o?.adopted || 0
  const records = o?.weekRecords || 0
  return [
    { key: 'class', label: '建一个班级', done: hasClass, hint: '左上角选班级 → 系统设置里新建', to: '/admin/settings' },
    { key: 'students', label: '导入学生名单', done: students >= 5, hint: `已有 ${students} 人（建议先导入全班）`, to: '/admin/import' },
    { key: 'pets', label: '给孩子们领养宠物', done: adopted > 0, hint: `已领养 ${adopted} 人`, to: '/admin/students' },
    { key: 'first', label: '在教室大屏加一次分', done: records > 0, hint: '本周已有记录', to: '/' }
  ]
})
const onboardingDone = computed(() => onboardingSteps.value.every((s) => s.done))
const showOnboarding = computed(() => !onboardingDismissed.value && !onboardingDone.value)

function dismissOnboarding() {
  onboardingDismissed.value = true
  localStorage.setItem('onboarding-dismissed', '1')
}

async function loadOnboarding() {
  if (!currentClassId.value) {
    onboarding.value = { students: 0, adopted: 0, weekRecords: 0, hasClass: classes.value.length > 0 }
    return
  }
  try {
    const res = await api.get('/admin/overview/' + currentClassId.value)
    const s = res.data.summary || {}
    onboarding.value = {
      students: Number(s.students) || 0,
      adopted: Number(s.adopted) || 0,
      weekRecords: Number(s.weekRecords) || 0,
      hasClass: true
    }
  } catch {
    onboarding.value = { students: 0, adopted: 0, weekRecords: 0, hasClass: classes.value.length > 0 }
  }
}

const lastUpdated = ref('')
function stampUpdated() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  lastUpdated.value = `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function loadAll() {
  if (!currentClassId.value) return
  Promise.all([loadAttendance(), loadDuty(), loadFollowups(), loadCoverage(), loadOnboarding()])
    .catch(() => { /* 各块内部已降级 */ })
    .finally(stampUpdated)
}

function go(path: string) {
  router.push(path)
}

function goStudent(id: string) {
  if (id) router.push('/admin/students/' + id)
  else router.push('/admin/students')
}

onMounted(async () => {
  dateStr.value = todayStr()
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  loadAll()
})

watch(currentClassId, loadAll)
</script>

<template>
  <div class="space-y-4">
    <!-- 开学准备清单（按真实数据亮灯，可关闭） -->
    <div v-if="showOnboarding" class="bg-gradient-to-r from-indigo-50 to-violet-50 rounded-2xl p-5 shadow-sm border border-indigo-100">
      <div class="flex items-start justify-between mb-3">
        <div>
          <h2 class="font-bold text-indigo-900">开学准备清单</h2>
          <p class="text-xs text-indigo-500/80 mt-0.5">四步做完，这个班就能正常用了</p>
        </div>
        <button @click="dismissOnboarding" class="text-xs text-indigo-400 hover:text-indigo-600">不再显示</button>
      </div>
      <div class="grid sm:grid-cols-2 gap-2">
        <router-link
          v-for="s in onboardingSteps"
          :key="s.key"
          :to="s.to"
          class="flex items-center gap-3 rounded-xl bg-white/80 px-3 py-2.5 hover:bg-white transition-colors"
        >
          <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold"
                :class="s.done ? 'bg-emerald-500 text-white' : 'bg-indigo-100 text-indigo-500'">
            {{ s.done ? '✓' : '·' }}
          </span>
          <span class="flex-1">
            <span class="block text-sm font-medium" :class="s.done ? 'text-slate-400 line-through' : 'text-slate-700'">{{ s.label }}</span>
            <span class="block text-[11px] text-slate-400">{{ s.hint }}</span>
          </span>
        </router-link>
      </div>
    </div>

    <!-- 顶部 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <div class="flex flex-wrap items-end gap-2">
        <div class="flex-1 min-w-[200px]">
          <h2 class="text-lg font-black text-slate-800">今天要做什么</h2>
          <p class="text-xs text-slate-400 mt-1">
            {{ className || '未选择班级' }}<span v-if="dateLabel"> · {{ dateLabel }}</span>
          </p>
        </div>
        <span v-if="lastUpdated" class="text-[11px] text-slate-400 mr-1">更新于 {{ lastUpdated }}</span>
        <button @click="loadAll" class="px-3 py-2 rounded-xl text-xs bg-slate-100 text-slate-600">刷新</button>
      </div>
    </div>

    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去大屏</router-link>
      </div>
    </div>

    <template v-else>
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <!-- 1. 今日考勤 -->
        <div class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100">
          <div class="flex items-center gap-2">
            <span class="text-base">📋</span>
            <h3 class="text-sm font-bold text-slate-800 flex-1">今日考勤</h3>
            <button @click="go('/admin/attendance')" class="text-xs text-indigo-600 hover:underline">去登记 →</button>
          </div>

          <div v-if="attLoading" class="text-slate-400 text-xs py-6 text-center">加载中…</div>
          <div v-else-if="attError" class="py-4 text-center">
            <p class="text-rose-500 text-xs mb-2">{{ attError }}</p>
            <button @click="loadAttendance" class="text-xs text-indigo-500">重试</button>
          </div>
          <div v-else-if="!abnormal.length" class="py-6 text-center">
            <p class="text-emerald-600 text-sm font-medium">全勤</p>
            <p class="text-[11px] text-slate-400 mt-1">今日 {{ attTotal }} 人，未记录迟到、请假或缺勤</p>
          </div>
          <div v-else class="mt-2 space-y-1.5">
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="r in abnormal"
                :key="r.studentId"
                class="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs"
                :class="STATUS_STYLE[r.status] || 'bg-slate-100 text-slate-600'"
              >
                {{ r.name }}
                <span class="text-[10px] opacity-70">{{ STATUS_LABEL[r.status] || r.status }}</span>
              </span>
            </div>
            <p class="text-[11px] text-slate-400">共 {{ abnormal.length }} 人异常 · 全班 {{ attTotal }} 人</p>
          </div>
        </div>

        <!-- 2. 今日值日 -->
        <div class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100">
          <div class="flex items-center gap-2">
            <span class="text-base">🧹</span>
            <h3 class="text-sm font-bold text-slate-800 flex-1">今日值日</h3>
            <button @click="go('/admin/duty')" class="text-xs text-indigo-600 hover:underline">值日表 →</button>
          </div>

          <div v-if="dutyLoading" class="text-slate-400 text-xs py-6 text-center">加载中…</div>
          <div v-else-if="dutyError" class="py-4 text-center">
            <p class="text-rose-500 text-xs mb-2">{{ dutyError }}</p>
            <button @click="loadDuty" class="text-xs text-indigo-500">重试</button>
          </div>
          <div v-else-if="!dutyToday" class="py-6 text-center">
            <p class="text-slate-400 text-sm">还没有值日方案</p>
            <button @click="go('/admin/duty')" class="mt-1 text-xs text-indigo-500">去安排 →</button>
          </div>
          <div v-else class="mt-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-slate-800">{{ dutyToday.groupName || '今日小组' }}</span>
              <span class="text-sm text-slate-500">· {{ dutyToday.duty || '值日' }}</span>
            </div>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <span
                v-for="m in dutyToday.members"
                :key="m.id"
                class="px-2 py-1 rounded-full bg-slate-50 border border-slate-100 text-xs text-slate-600"
              >{{ m.name }}</span>
              <span v-if="!dutyToday.members.length" class="text-xs text-slate-300">（这个小组还没有成员）</span>
            </div>
          </div>
        </div>

        <!-- 3. 待跟进 -->
        <div class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100">
          <div class="flex items-center gap-2">
            <span class="text-base">⏰</span>
            <h3 class="text-sm font-bold text-slate-800 flex-1">待跟进</h3>
            <span v-if="!followLoading && !followError" class="text-[11px] text-slate-400">
              沟通 {{ comms.length }} · 预警 {{ warnings.length }}
            </span>
            <button @click="go('/admin/comms')" class="text-xs text-indigo-600 hover:underline">沟通台账 →</button>
          </div>

          <div v-if="followLoading" class="text-slate-400 text-xs py-6 text-center">加载中…</div>
          <div v-else-if="followError" class="py-4 text-center">
            <p class="text-rose-500 text-xs mb-2">{{ followError }}</p>
            <button @click="loadFollowups" class="text-xs text-indigo-500">重试</button>
          </div>
          <div v-else-if="!followItems.length" class="py-6 text-center text-emerald-600 text-sm">
            暂时没有需要跟进的事项
          </div>
          <div v-else class="mt-2 divide-y divide-slate-50">
            <button
              v-for="item in followItems"
              :key="item.key"
              @click="item.kind === 'comms' ? go('/admin/comms') : goStudent(item.studentId)"
              class="w-full text-left py-2 flex items-start gap-2 hover:bg-slate-50/70 rounded-lg px-1"
            >
              <span
                class="mt-0.5 w-1.5 h-1.5 rounded-full shrink-0"
                :class="item.overdue ? 'bg-rose-500' : (item.level === 'high' ? 'bg-rose-400' : 'bg-amber-400')"
              ></span>
              <span class="min-w-0 flex-1">
                <span class="block text-xs text-slate-700">
                  <span class="font-medium">{{ item.studentName }}</span>
                  <span class="text-slate-400"> · {{ item.title }}</span>
                </span>
                <span class="block text-[11px] text-slate-400 truncate">{{ item.detail }}</span>
              </span>
              <span v-if="item.overdue" class="text-[10px] px-1.5 py-0.5 rounded bg-rose-500 text-white shrink-0">逾期</span>
            </button>
          </div>
        </div>

        <!-- 4. 本周没被看见 -->
        <div class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100">
          <div class="flex items-center gap-2">
            <span class="text-base">👀</span>
            <h3 class="text-sm font-bold text-slate-800 flex-1">本周没被看见</h3>
            <span v-if="!coverLoading && !coverError" class="text-[11px] text-slate-400">
              本周覆盖 {{ coveragePct }}%
            </span>
          </div>

          <div v-if="coverLoading" class="text-slate-400 text-xs py-6 text-center">加载中…</div>
          <div v-else-if="coverError" class="py-4 text-center">
            <p class="text-rose-500 text-xs mb-2">{{ coverError }}</p>
            <button @click="loadCoverage" class="text-xs text-indigo-500">重试</button>
          </div>
          <div v-else-if="!unseen.length" class="py-6 text-center text-emerald-600 text-sm">
            这周每个孩子都被看见过了 👍
          </div>
          <div v-else>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <button
                v-for="s in unseen.slice(0, 8)"
                :key="s.id"
                @click="goStudent(s.id)"
                class="px-2 py-1 rounded-full bg-amber-50 border border-amber-100 text-xs text-amber-700 hover:border-amber-300"
              >{{ s.name }}</button>
              <span v-if="unseen.length > 8" class="px-2 py-1 text-xs text-slate-400">等 {{ unseen.length }} 人</span>
            </div>
            <div class="mt-3 flex items-center justify-between">
              <span class="text-[11px] text-slate-400">本周没有记录的孩子 {{ unseen.length }} 人</span>
              <button
                @click="goStudent(unseen[0] ? unseen[0].id : '')"
                class="px-3 py-1.5 rounded-lg text-xs bg-indigo-500 text-white"
              >一键补记录</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 底部三大按钮 -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          @click="go('/admin/attendance')"
          class="bg-indigo-500 hover:bg-indigo-600 text-white rounded-2xl py-4 shadow-sm text-sm font-bold"
        >📋 开始点名</button>
        <button
          @click="go('/admin/students')"
          class="bg-white hover:bg-slate-50 text-slate-700 rounded-2xl py-4 shadow-sm text-sm font-bold border border-slate-100"
        >⭐ 记一次观察</button>
        <button
          @click="go('/admin/comms')"
          class="bg-white hover:bg-slate-50 text-slate-700 rounded-2xl py-4 shadow-sm text-sm font-bold border border-slate-100"
        >💬 写家长通知</button>
      </div>
    </template>
  </div>
</template>
