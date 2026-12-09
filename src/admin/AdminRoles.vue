<script setup lang="ts">
// 班委与职责：按岗位分组展示，可任命/卸任。
// 一个学生可多岗，同一岗位可多人（如多个小组长）。
// 接口：GET /roles/presets、GET /roles/:classId、POST /roles、PUT/DELETE /roles/:id
// 兼容性：只用 ES2017 以内语法与 API，照顾 Chromium 60-80 的老内核。
import { computed, onMounted, ref, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface Preset {
  position: string
  duty: string
}

interface PositionRow {
  id: string
  studentId: string
  studentName: string
  position: string
  duty: string
  startDate: string
  endDate: string
}

interface StudentLite {
  id: string
  name: string
  totalPoints: number
}

interface GroupedPosition {
  position: string
  duty: string
  items: PositionRow[]
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const saving = ref(false)
const positions = ref<PositionRow[]>([])
const presets = ref<Preset[]>([])
const students = ref<StudentLite[]>([])
const showModal = ref(false)

const CUSTOM = '__custom__'
const form = ref({
  positionPick: '',
  customPosition: '',
  duty: '',
  studentId: '',
  startDate: ''
})

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function todayStr(): string {
  const d = new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// 预设顺序即展示顺序；自定义岗位排在最后
function presetIndex(position: string): number {
  for (let i = 0; i < presets.value.length; i++) {
    if (presets.value[i].position === position) return i
  }
  return 999
}

const grouped = computed<GroupedPosition[]>(() => {
  const map: Record<string, GroupedPosition> = {}
  const order: string[] = []
  for (const row of positions.value) {
    if (!map[row.position]) {
      map[row.position] = { position: row.position, duty: '', items: [] }
      order.push(row.position)
    }
    if (!map[row.position].duty && row.duty) map[row.position].duty = row.duty
    map[row.position].items.push(row)
  }
  order.sort((a, b) => presetIndex(a) - presetIndex(b) || a.localeCompare(b, 'zh'))
  return order.map((p) => map[p])
})

const positionCount = computed(() => grouped.value.length)

const studentCount = computed(() => {
  const seen: Record<string, boolean> = {}
  let n = 0
  for (const row of positions.value) {
    if (!seen[row.studentId]) {
      seen[row.studentId] = true
      n++
    }
  }
  return n
})

const currentPositionName = computed(() => {
  return form.value.positionPick === CUSTOM ? form.value.customPosition : form.value.positionPick
})

async function loadPresets() {
  if (presets.value.length) return
  try {
    const res = await api.get('/roles/presets')
    presets.value = (res.data && res.data.presets) || []
  } catch (e) {
    console.error('岗位预设加载失败:', e)
    presets.value = []
  }
}

async function loadStudents() {
  if (!currentClassId.value) return
  try {
    const res = await api.get('/admin/students/' + currentClassId.value)
    const list = (res.data && res.data.students) || []
    students.value = list.map((s: any) => ({
      id: String(s.id),
      name: String(s.name || ''),
      totalPoints: Number(s.totalPoints) || 0
    }))
  } catch (e) {
    console.error('学生名单加载失败:', e)
    students.value = []
  }
}

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    positions.value = []
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get('/roles/' + currentClassId.value)
    const list = (res.data && res.data.positions) || []
    positions.value = list.map((p: any) => ({
      id: String(p.id),
      studentId: String(p.studentId || ''),
      studentName: String(p.studentName || ''),
      position: String(p.position || ''),
      duty: String(p.duty || ''),
      startDate: String(p.startDate || ''),
      endDate: String(p.endDate || '')
    }))
  } catch (e) {
    console.error(e)
    errorMsg.value = '班委名单加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

function openAppoint() {
  const first = presets.value.length ? presets.value[0] : null
  form.value = {
    positionPick: first ? first.position : CUSTOM,
    customPosition: '',
    duty: first ? first.duty : '',
    studentId: students.value.length ? students.value[0].id : '',
    startDate: todayStr()
  }
  showModal.value = true
}

function onPositionPick() {
  if (form.value.positionPick === CUSTOM) {
    if (!form.value.customPosition) form.value.duty = ''
    return
  }
  for (const p of presets.value) {
    if (p.position === form.value.positionPick) {
      form.value.duty = p.duty
      return
    }
  }
}

async function submit() {
  if (!currentClassId.value) return
  const position = currentPositionName.value.trim()
  if (!position) {
    toast.error('请选择或填写岗位名称')
    return
  }
  if (position.length > 20) {
    toast.error('岗位名称最多 20 个字')
    return
  }
  if (form.value.duty.trim().length > 100) {
    toast.error('职责说明最多 100 个字')
    return
  }
  if (!form.value.studentId) {
    toast.error('请选择学生')
    return
  }
  saving.value = true
  try {
    await api.post('/roles', {
      classId: currentClassId.value,
      studentId: form.value.studentId,
      position,
      duty: form.value.duty.trim(),
      startDate: form.value.startDate || todayStr()
    })
    toast.success('任命成功')
    showModal.value = false
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '任命失败')
  } finally {
    saving.value = false
  }
}

async function removePosition(row: PositionRow) {
  if (!confirm('确定卸任「' + row.position + '」·' + row.studentName + ' 吗？')) return
  try {
    await api.delete('/roles/' + row.id)
    toast.success('已卸任')
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '卸任失败')
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await loadPresets()
  await loadStudents()
  await load()
})

watch(currentClassId, async () => {
  await loadStudents()
  await load()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 概览 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-3">
      <div class="flex-1 min-w-[180px]">
        <h2 class="text-base font-bold text-slate-800">班委与职责</h2>
        <p class="text-xs text-slate-400 mt-1">
          共 <span class="text-indigo-600 font-bold">{{ positionCount }}</span> 个岗位 /
          <span class="text-indigo-600 font-bold">{{ studentCount }}</span> 名学生任职
        </p>
      </div>
      <button
        @click="openAppoint"
        :disabled="!currentClassId"
        class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40 hover:bg-indigo-600"
      >+ 任命</button>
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

    <div v-else-if="errorMsg" class="bg-white rounded-2xl p-6 shadow-sm text-center">
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">加载中…</div>

    <div v-else-if="!grouped.length" class="bg-white rounded-2xl p-8 shadow-sm text-center text-slate-400 text-sm">
      还没有任命班委。点右上角「任命」，从 12 个岗位预设里挑一个开始。
    </div>

    <!-- 按岗位分组 -->
    <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
      <div
        v-for="group in grouped"
        :key="group.position"
        class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100"
      >
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center text-sm font-bold shrink-0">
              {{ group.position.slice(0, 1) }}
            </span>
            <div class="min-w-0">
              <div class="font-bold text-slate-800 truncate">{{ group.position }}</div>
              <div class="text-[11px] text-slate-400">{{ group.items.length }} 人任职</div>
            </div>
          </div>
        </div>

        <p v-if="group.duty" class="mt-2 text-xs text-slate-500 leading-relaxed">{{ group.duty }}</p>
        <p v-else class="mt-2 text-xs text-slate-300">未填写职责</p>

        <div class="mt-3 flex flex-wrap gap-1.5">
          <span
            v-for="row in group.items"
            :key="row.id"
            class="inline-flex items-center gap-1 pl-2 pr-1 py-1 rounded-full bg-slate-50 border border-slate-100 text-xs text-slate-700"
          >
            {{ row.studentName }}
            <button
              @click="removePosition(row)"
              title="卸任"
              class="w-4 h-4 rounded-full text-slate-400 hover:text-rose-500 hover:bg-rose-50 leading-none"
            >×</button>
          </span>
        </div>
      </div>
    </div>

    <!-- 任命弹窗 -->
    <div v-if="showModal" class="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-bold text-slate-800">任命班委</h3>
          <button @click="showModal = false" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div class="space-y-3">
          <div>
            <label class="block text-xs text-slate-500 mb-1">岗位</label>
            <select
              v-model="form.positionPick"
              @change="onPositionPick"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
            >
              <option v-for="p in presets" :key="p.position" :value="p.position">{{ p.position }}</option>
              <option :value="CUSTOM">自定义岗位…</option>
            </select>
          </div>

          <div v-if="form.positionPick === CUSTOM">
            <label class="block text-xs text-slate-500 mb-1">自定义岗位名（≤20 字）</label>
            <input
              v-model="form.customPosition"
              maxlength="20"
              placeholder="例如：护眼小卫士"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">学生</label>
            <select
              v-model="form.studentId"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
            >
              <option v-if="!students.length" value="">（本班还没有学生）</option>
              <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">职责说明（≤100 字，可留空）</label>
            <textarea
              v-model="form.duty"
              rows="2"
              maxlength="100"
              placeholder="这个岗位具体做什么"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            ></textarea>
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">任职日期</label>
            <input
              v-model="form.startDate"
              type="date"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
            />
          </div>
        </div>

        <div class="mt-5 flex justify-end gap-2">
          <button
            @click="showModal = false"
            class="px-4 py-2 rounded-xl text-sm border border-slate-200 text-slate-600"
          >取消</button>
          <button
            @click="submit"
            :disabled="saving"
            class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40"
          >{{ saving ? '提交中…' : '确认任命' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
