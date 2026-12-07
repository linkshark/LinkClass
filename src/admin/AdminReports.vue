<script setup lang="ts">
import { ref, onMounted, watch, computed } from 'vue'
import { useAdmin, fmtDate } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'
import { downloadCertificate } from '@/utils/certificate'

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

const weeks = ref(4)
const loading = ref(true)
const report = ref<any>(null)
const students = ref<any[]>([])

// 周报链接
const linkLoading = ref('')
const links = ref<Record<string, string>>({})
const batchRunning = ref(false)

// 奖状
const certTarget = ref<any>(null)
const certTitle = ref('本周之星')
const certReason = ref('在本周课堂表现中进步明显，特发此状，以资鼓励。')

async function loadReport() {
  if (!currentClassId.value) { loading.value = false; return }
  loading.value = true
  try {
    const [rep, stu] = await Promise.all([
      api.get(`/admin/report/${currentClassId.value}`, { params: { weeks: weeks.value } }),
      api.get(`/admin/students/${currentClassId.value}`)
    ])
    report.value = rep.data
    students.value = (stu.data.students || []).filter((s: any) => !s.isDemo)
  } catch (e) {
    toast.error('报表加载失败')
  } finally { loading.value = false }
}

onMounted(async () => { await loadClasses(); await loadReport() })
watch(currentClassId, loadReport)
watch(weeks, loadReport)

const maxRecords = computed(() => Math.max(1, ...(report.value?.weeks || []).map((w: any) => w.records)))

async function makeLink(stu: any) {
  linkLoading.value = stu.id
  try {
    const res = await api.post(`/share/student/${stu.id}`, { days: 7 })
    const base = (import.meta as any).env.BASE_URL || '/pet-garden/'
    links.value[stu.id] = window.location.origin + base + 'r/' + res.data.token
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '生成失败')
  } finally { linkLoading.value = '' }
}

async function copyLink(stu: any) {
  const url = links.value[stu.id]
  if (!url) { await makeLink(stu) }
  const finalUrl = links.value[stu.id]
  if (!finalUrl) return
  try {
    await navigator.clipboard.writeText(finalUrl)
    toast.success(`已复制 ${stu.name} 的周报链接`)
  } catch {
    toast.error('复制失败，请手动选择链接')
  }
}

async function batchLinks() {
  if (!students.value.length) return
  batchRunning.value = true
  let ok = 0
  for (const s of students.value) {
    try {
      const res = await api.post(`/share/student/${s.id}`, { days: 7 })
      const base = (import.meta as any).env.BASE_URL || '/pet-garden/'
      links.value[s.id] = window.location.origin + base + 'r/' + res.data.token
      ok++
    } catch { /* 单个失败不阻断 */ }
  }
  batchRunning.value = false
  toast.success(`已生成 ${ok} 份周报链接（点各行的「复制」发给家长）`)
}

// 期末五维评价表（政策五维 + 评语 + 考勤 + 岗位）
const termReportBusy = ref(false)
async function exportTermReport() {
  if (!currentClassId.value) return
  termReportBusy.value = true
  try {
    const res = await api.get(`/term-report/${currentClassId.value}/export.csv`, { responseType: 'blob' })
    const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `期末五维评价表-${currentClass.value?.name || '班级'}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('评价表已导出，可直接用 Excel 打开')
  } catch (e) {
    toast.error('导出失败')
  } finally {
    termReportBusy.value = false
  }
}

function makeCert(stu: any, title: string, reason: string) {
  downloadCertificate({
    name: stu.name,
    title,
    reason,
    subtitle: '班级管理平台 · ' + (currentClass.value?.name || ''),
    petName: stu.petName || null
  })
}
</script>

<template>
  <div class="space-y-4">
    <div v-if="loading" class="text-center text-slate-400 py-20">加载中…</div>

    <template v-else>
      <!-- 班级周报 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <div class="flex flex-wrap items-center gap-3 mb-4">
          <h2 class="font-bold">班级周报</h2>
          <div class="flex gap-1">
            <button v-for="n in [4, 8, 12]" :key="n" @click="weeks = n"
                    class="px-2.5 py-1 rounded-lg text-xs"
                    :class="weeks === n ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'">{{ n }} 周</button>
          </div>
          <span class="text-xs text-slate-400 ml-auto">给家长会/班会用，可直接投屏</span>
        </div>

        <div v-if="!report?.weeks?.length" class="text-sm text-slate-400">暂无数据</div>
        <div v-else class="space-y-2">
          <div v-for="(w, i) in report.weeks" :key="i" class="rounded-xl bg-slate-50 p-3">
            <div class="flex items-center justify-between text-sm mb-2">
              <span class="font-medium text-slate-700">{{ w.label }}（{{ fmtDate(w.start) }}–{{ fmtDate(w.end) }}）</span>
              <span class="text-xs text-slate-500">
                {{ w.records }} 条 · {{ w.points }} 分 · 覆盖 {{ w.coveragePct }}%
                <span v-if="w.negativeCount" class="text-red-400"> · 负向 {{ w.negativeCount }}</span>
              </span>
            </div>
            <div class="h-2 bg-white rounded-full overflow-hidden">
              <div class="h-full bg-indigo-400 rounded-full" :style="{ width: (w.records / maxRecords) * 100 + '%' }"></div>
            </div>
            <div class="flex flex-wrap gap-1.5 mt-2">
              <span v-for="c in w.categories" :key="c.category" class="text-[11px] px-1.5 py-0.5 rounded bg-white text-slate-500">
                {{ c.category }} {{ c.cnt }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 期末五维评价表 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-1">期末五维评价表</h2>
        <p class="text-xs text-slate-400 mb-3">
          按《义务教育质量评价指南》的品德/学业/身心/审美/劳动生成全班表格，含积分、考勤、期末评语与班委岗位，Excel 直接打开。
        </p>
        <button @click="exportTermReport" :disabled="termReportBusy"
                class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
          {{ termReportBusy ? '生成中…' : '导出 CSV（全班）' }}
        </button>
      </div>

      <!-- 家长周报链接 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <h2 class="font-bold">家长周报链接</h2>
          <span class="text-xs text-slate-400">家长免登录打开，7 天有效，只显示自家孩子</span>
          <button @click="batchLinks" :disabled="batchRunning"
                  class="ml-auto px-3 py-1.5 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-50">
            {{ batchRunning ? '生成中…' : '全部生成' }}
          </button>
        </div>
        <div class="grid sm:grid-cols-2 gap-2 max-h-72 overflow-auto">
          <div v-for="s in students" :key="s.id" class="flex items-center gap-2 border border-slate-100 rounded-xl px-3 py-2">
            <span class="text-sm text-slate-700 flex-1 truncate">{{ s.name }}</span>
            <button @click="copyLink(s)" :disabled="linkLoading === s.id"
                    class="text-xs px-2 py-1 rounded-md bg-indigo-50 text-indigo-600 disabled:opacity-50">
              {{ links[s.id] ? '复制' : (linkLoading === s.id ? '…' : '生成') }}
            </button>
            <button @click="makeCert(s, '本周之星', '在本周课堂表现中表现突出，特发此状，以资鼓励。')"
                    class="text-xs px-2 py-1 rounded-md bg-amber-50 text-amber-600">奖状</button>
          </div>
        </div>
      </div>

      <!-- 奖状工作台 -->
      <div class="bg-white rounded-2xl p-5 shadow-sm">
        <h2 class="font-bold mb-3">奖状生成</h2>
        <div class="grid sm:grid-cols-3 gap-3">
          <select v-model="certTarget" class="border rounded-lg px-3 py-2 text-sm">
            <option :value="null">选择学生</option>
            <option v-for="s in students" :key="s.id" :value="s">{{ s.name }}</option>
          </select>
          <select v-model="certTitle" class="border rounded-lg px-3 py-2 text-sm">
            <option>本周之星</option>
            <option>进步之星</option>
            <option>阅读之星</option>
            <option>劳动之星</option>
            <option>文明之星</option>
          </select>
          <button
            :disabled="!certTarget"
            @click="makeCert(certTarget, certTitle, certReason)"
            class="px-4 py-2 rounded-lg text-sm bg-amber-500 text-white disabled:opacity-40"
          >生成奖状图片</button>
        </div>
        <textarea v-model="certReason" rows="2" class="w-full border rounded-lg px-3 py-2 text-sm mt-3"></textarea>
      </div>
    </template>
  </div>
</template>
