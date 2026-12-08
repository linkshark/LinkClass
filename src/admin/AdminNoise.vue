<script setup lang="ts">
// 班级噪音管理：只测音量、不录音、不自动加分。老师可以调节"多吵算吵"，看每天哪节课最吵。
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'
import { NoiseStateMachine, startMicrophoneSampler, playChime, classify, checkMicrophoneEnv, explainMicError, describeMicEnv, type NoiseState, type SamplerHandle } from '@/utils/noiseMeter'

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const error = ref('')
const settings = ref<any>({ enabled: true, threshold: 62, sustainSec: 4, chime: true, autoRecord: true })
const summary = ref<any>(null)
const events = ref<any[]>([])
const achievements = ref<any[]>([])
const eventTotal = ref(0)

// 实时检测
const running = ref(false)
const micPending = ref(false)
const micError = ref('')
const micSteps = ref<string[]>([])
const micDiag = ref('')
const micRawError = ref('')
const level = ref(0)
const state = ref<NoiseState>('quiet')
const stateForUi = computed(() => state.value)
const peakToday = ref(0)
let sampler: SamplerHandle | null = null
let sm: NoiseStateMachine | null = null
let timer: number | undefined

const threshold = computed(() => Number(settings.value.threshold) || 62)

async function load() {
  if (!currentClassId.value) { loading.value = false; return }
  loading.value = true
  error.value = ''
  try {
    const [sRes, eRes, aRes] = await Promise.all([
      api.get(`/noise/summary/${currentClassId.value}`),
      api.get(`/noise/events/${currentClassId.value}?limit=30`),
      api.get(`/noise/achievements/${currentClassId.value}`)
    ])
    summary.value = sRes.data
    settings.value = { ...settings.value, ...(sRes.data.settings || {}) }
    events.value = eRes.data.items || []
    achievements.value = aRes.data.items || []
    eventTotal.value = eRes.data.total || 0
  } catch (e: any) {
    error.value = e?.response?.data?.error || '加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(async () => { await loadClasses(); await load() })
onBeforeUnmount(stop)

async function saveSettings() {
  try {
    const res = await api.put(`/noise/settings/${currentClassId.value}`, {
      enabled: settings.value.enabled,
      threshold: settings.value.threshold,
      sustainSec: settings.value.sustainSec,
      chime: settings.value.chime,
      autoRecord: settings.value.autoRecord
    })
    settings.value = res.data.settings
    toast.success('设置已保存')
  } catch {
    toast.error('保存失败')
  }
}

async function start() {
  micError.value = ''
  micSteps.value = []
  micPending.value = true
  try {
    sm = new NoiseStateMachine({ threshold: threshold.value, sustainMs: Number(settings.value.sustainSec) * 1000, releaseMs: 1500 })
    sampler = await startMicrophoneSampler((lv) => {
      level.value = Math.round(lv)
      peakToday.value = Math.max(peakToday.value, level.value)
      state.value = classify(level.value, threshold.value, state.value)
    }, 120)
    running.value = true
    timer = window.setInterval(() => {
      if (!sm) return
      const action = sm.push(level.value, Date.now())
      if (action?.type === 'loudStart') {
        if (settings.value.chime) playChime()
      } else if (action?.type === 'loudEnd' && action.event) {
        recordEvent(action.event)
      }
    }, 250)
  } catch (e: any) {
    try {
      const diag = await checkMicrophoneEnv()
      diag.errorName = e?.name || ''
      diag.errorMessage = e?.message || ''
      micDiag.value = describeMicEnv(diag)
      const info = explainMicError(e, diag)
      micError.value = info.message
      micSteps.value = info.steps
      micRawError.value = e?.message || ''
    } catch {
      micError.value = micMessage(e)
      micSteps.value = []
    }
  } finally {
    micPending.value = false
  }
}

function stop() {
  running.value = false
  if (timer) { window.clearInterval(timer); timer = undefined }
  if (sampler) { sampler.stop(); sampler = null }
  sm = null
  level.value = 0
  state.value = 'quiet'
}

async function recordEvent(ev: any) {
  if (!settings.value.autoRecord || !currentClassId.value) return
  try {
    await api.post('/noise/events', {
      classId: currentClassId.value,
      startedAt: ev.startedAt,
      endedAt: ev.endedAt,
      maxLevel: ev.maxLevel,
      avgLevel: ev.samples ? Math.round(ev.sumLevel / ev.samples) : ev.maxLevel,
      threshold: ev.threshold,
      source: 'admin'
    })
    await load()
  } catch { /* 记录失败不影响检测 */ }
}

function micMessage(e: any): string {
  const name = e?.name || ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '麦克风权限被拒绝：请点浏览器地址栏左侧的图标 → 允许麦克风 → 再点开始'
  }
  if (name === 'NotFoundError') return '没找到麦克风设备，请检查是否插好'
  return e?.message || '无法启动麦克风'
}

const levelColor = computed(() => {
  if (stateForUi.value === 'loud') return 'bg-red-500'
  if (stateForUi.value === 'normal') return 'bg-amber-400'
  return 'bg-emerald-500'
})
const stateText = computed(() => ({ quiet: '很安静', normal: '正常', loud: '有点吵' } as Record<string, string>)[stateForUi.value] || '')

const maxHourCount = computed(() => Math.max(1, ...(summary.value?.byHour || []).map((h: any) => h.count)))

function fmtDuration(ms: number): string {
  const s = Math.round((ms || 0) / 1000)
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分 ${s % 60} 秒`
}
</script>

<template>
  <div class="space-y-4 max-w-4xl">
    <!-- 空态：还没有班级 -->
    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">看看演示班级</router-link>
      </div>
    </div>
    <div v-else-if="loading" class="text-center text-slate-400 py-16">加载中…</div>
    <div v-else-if="error" class="bg-red-50 text-red-600 rounded-2xl p-4">{{ error }}</div>

    <template v-else>
      <!-- 实时检测 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <h2 class="font-bold">实时噪音计</h2>
          <span class="text-xs px-2 py-0.5 rounded-full"
                :class="running ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'">
            {{ running ? '检测中' : '未开启' }}
          </span>
          <button v-if="!running" @click="start" class="ml-auto px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">开始检测</button>
          <button v-else @click="stop" class="ml-auto px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">停止</button>
        </div>

        <div v-if="micPending" class="mb-3 text-xs text-indigo-700 bg-indigo-50 rounded-xl px-3 py-2">
          正在请求麦克风权限…看到浏览器弹窗请点「允许」（最多等 15 秒）
        </div>
        <div class="flex items-center gap-3">
          <div class="text-5xl font-black tabular-nums" :class="stateForUi === 'loud' ? 'text-red-500' : stateForUi === 'normal' ? 'text-amber-500' : 'text-emerald-500'">
            {{ level }}
          </div>
          <div class="flex-1">
            <div class="h-4 bg-slate-100 rounded-full overflow-hidden relative">
              <div class="h-full transition-all duration-200" :class="levelColor" :style="{ width: level + '%' }"></div>
              <div class="absolute top-0 bottom-0 w-0.5 bg-slate-400/70" :style="{ left: threshold + '%' }" title="吵闹阈值"></div>
            </div>
            <div class="flex justify-between text-[11px] text-slate-400 mt-1">
              <span>安静</span>
              <span>阈值 {{ threshold }}</span>
              <span>吵闹</span>
            </div>
          </div>
          <div class="w-20 text-center">
            <div class="text-sm font-bold" :class="stateForUi === 'loud' ? 'text-red-500' : 'text-slate-700'">{{ stateText }}</div>
            <div class="text-[11px] text-slate-400">今日峰值 {{ peakToday || summary?.today?.peak || 0 }}</div>
          </div>
        </div>

        <div v-if="micError" class="mt-3 text-xs bg-amber-50 text-amber-800 rounded-xl px-3 py-2">
          <div class="font-bold mb-1">⚠️ {{ micError }}</div>
          <ol v-if="micSteps.length" class="list-decimal list-inside space-y-0.5">
            <li v-for="(st, i) in micSteps" :key="i">{{ st }}</li>
          </ol>
          <div v-if="micDiag" class="mt-1.5 text-[10px] text-amber-600/80">排查：{{ micDiag }}</div>
          <div v-if="micRawError" class="mt-1 text-[10px] text-amber-600/60 break-all">原始：{{ micRawError }}</div>
          <button @click="start" class="mt-2 px-3 py-1.5 rounded-lg bg-amber-500 text-white">重试</button>
        </div>
        <p class="mt-3 text-[11px] text-slate-400 leading-relaxed">
          🔒 只分析音量大小，<b>不录音、不上传、不留存任何声音</b>；记录里只有"几点、多响、持续多久"。
        </p>
      </div>

      <!-- 设置 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-3">检测设置</h2>
        <div class="grid sm:grid-cols-2 gap-4">
          <label class="text-xs text-slate-500">
            多响算"吵"：<b class="text-slate-700">{{ threshold }}</b>
            <input v-model.number="settings.threshold" type="range" min="20" max="95" class="w-full mt-2" />
            <span class="text-[11px] text-slate-400">数字越大越宽松。一般教室安静时 20-35，正常交流 40-60，吵闹 65+</span>
          </label>
          <label class="text-xs text-slate-500">
            连续超过多少秒才记录
            <select v-model.number="settings.sustainSec" class="mt-2 w-full border rounded-lg px-3 py-2 text-sm">
              <option :value="2">2 秒（敏感）</option>
              <option :value="4">4 秒（推荐）</option>
              <option :value="8">8 秒（宽松）</option>
              <option :value="15">15 秒（只看长时间吵）</option>
            </select>
          </label>
        </div>
        <div class="flex flex-wrap gap-4 mt-3 text-sm text-slate-600">
          <label class="flex items-center gap-2"><input v-model="settings.chime" type="checkbox" /> 超标时响提示音</label>
          <label class="flex items-center gap-2"><input v-model="settings.autoRecord" type="checkbox" /> 自动记录事件</label>
        </div>
        <button @click="saveSettings" class="mt-4 px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">保存设置</button>
      </div>

      <!-- 统计 -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">今日噪音次数</div>
          <div class="text-3xl font-black text-slate-800">{{ summary?.today?.count || 0 }}</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">今日吵了多久</div>
          <div class="text-2xl font-black text-slate-800">{{ fmtDuration(summary?.today?.durationMs || 0) }}</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">近 7 天次数</div>
          <div class="text-3xl font-black text-slate-800">{{ summary?.week?.count || 0 }}</div>
        </div>
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div class="text-xs text-slate-400">近 7 天峰值</div>
          <div class="text-3xl font-black text-slate-800">{{ summary?.week?.peak || 0 }}</div>
        </div>
      </div>

      <!-- 今日时段分布 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-3">今天哪节课最吵</h2>
        <div v-if="!summary?.byHour?.length" class="text-sm text-slate-400 py-4 text-center">今天还没有噪音记录</div>
        <div v-else class="space-y-1.5">
          <div v-for="h in summary.byHour" :key="h.hour" class="flex items-center gap-3 text-sm">
            <span class="w-14 text-slate-500">{{ String(h.hour).padStart(2, '0') }}:00</span>
            <div class="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full bg-rose-400" :style="{ width: Math.min(100, (h.count / maxHourCount) * 100) + '%' }"></div>
            </div>
            <span class="w-16 text-right text-xs text-slate-400">{{ h.count }} 次</span>
          </div>
        </div>
      </div>

      <!-- 事件列表 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <div class="flex items-center justify-between mb-3">
          <h2 class="font-bold">最近噪音事件</h2>
          <span class="text-xs text-slate-400">共 {{ eventTotal }} 条</span>
        </div>
        <div v-if="!events.length" class="text-sm text-slate-400 py-4 text-center">
          还没有噪音记录。开启检测后，持续吵闹会自动记一条。
          <div class="mt-3">
            <button v-if="!running" type="button" @click="start" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">开始检测</button>
          </div>
        </div>
        <div v-else class="space-y-1.5">
          <div v-for="e in events" :key="e.id" class="flex items-center gap-3 text-sm border-b border-slate-50 last:border-0 py-1.5">
            <span class="text-xs text-slate-400 w-24">{{ fmtDateTime(e.startedAt) }}</span>
            <span class="flex-1 text-slate-600">持续 {{ fmtDuration(e.durationMs) }}</span>
            <span class="text-xs px-2 py-0.5 rounded-full"
                  :class="e.maxLevel >= (e.threshold || 62) + 10 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'">
              峰值 {{ e.maxLevel }}
            </span>
          </div>
        </div>
      </div>

      <!-- 安静挑战历史 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-3">安静挑战记录</h2>
        <div v-if="!summary?.challenges?.length" class="text-sm text-slate-400 py-4 text-center">
          还没有安静挑战记录。在教室大屏点「🔇 噪音」→「安静挑战」即可开始。
          <div class="mt-3">
            <router-link to="/" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去大屏开始挑战</router-link>
          </div>
        </div>
        <div v-else class="space-y-1.5">
          <div v-for="c in summary.challenges" :key="c.id" class="flex items-center gap-3 text-sm border-b border-slate-50 last:border-0 py-1.5">
            <span class="text-xs text-slate-400 w-24">{{ fmtDateTime(c.startedAt) }}</span>
            <span class="flex-1 text-slate-600">目标 {{ Math.round(c.targetSeconds / 60) }} 分钟 · 超标 {{ c.overCount }} 次</span>
            <span class="text-xs px-2 py-0.5 rounded-full"
                  :class="c.status === 'done' ? (c.overCount === 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600') : 'bg-slate-100 text-slate-500'">
              {{ c.status === 'done' ? (c.overCount === 0 ? '安静达成' : '完成') : c.status === 'cancelled' ? '已取消' : '进行中' }}
            </span>
          </div>
        </div>
      </div>
      <!-- 班级荣誉 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-3">班级荣誉</h2>
        <div v-if="!achievements.length" class="text-sm text-slate-400 py-4 text-center">
          还没有班级荣誉。安静挑战达成后，在大屏点「记一次班级荣誉」即可。
          <div class="mt-3">
            <router-link to="/" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去大屏记录荣誉</router-link>
          </div>
        </div>
        <div v-else class="flex flex-wrap gap-2">
          <div v-for="a in achievements" :key="a.id" class="px-3 py-2 rounded-xl bg-amber-50 text-amber-700 text-sm">
            🏅 {{ a.title }}
            <span class="text-[11px] text-amber-500 ml-1">{{ fmtDateTime(a.achievedAt) }}</span>
            <span v-if="a.note" class="block text-[11px] text-amber-600/80">{{ a.note }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
