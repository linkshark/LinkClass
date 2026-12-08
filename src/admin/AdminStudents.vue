<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAdmin, daysAgoText } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'
import { PET_TYPES, getPetLevelImage } from '@/data/pets'

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()
const router = useRouter()

// 打开学生档案（全息视图）。仅跳转，不改动本页任何数据/排序状态
function viewProfile(s: any) {
  router.push('/admin/students/' + s.id)
}

const loading = ref(true)
const rows = ref<any[]>([])
const q = ref('')
const sortKey = ref<'name' | 'totalPoints' | 'weekPoints' | 'level' | 'daysSince'>('name')
const sortAsc = ref(true)
const selected = ref<Set<string>>(new Set())

const showAdd = ref(false)
const addName = ref('')
const addNo = ref('')
const showImport = ref(false)
const importText = ref('')
const showPet = ref(false)
const petTarget = ref<any>(null)
const petSeries = ref('')
const busy = ref(false)

async function load() {
  if (!currentClassId.value) { loading.value = false; return }
  loading.value = true
  try {
    const res = await api.get(`/admin/students/${currentClassId.value}`, { params: { q: q.value } })
    rows.value = res.data.students || []
    selected.value = new Set()
  } catch (e) {
    console.error(e)
    toast.error('学生列表加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(async () => { await loadClasses(); await load() })
watch(currentClassId, load)
let timer: number | undefined
watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(load, 250)
})

const sorted = computed(() => {
  const arr = [...rows.value]
  arr.sort((a, b) => {
    const k = sortKey.value
    let av = a[k] ?? (k === 'daysSince' ? 99999 : 0)
    let bv = b[k] ?? (k === 'daysSince' ? 99999 : 0)
    if (typeof av === 'string') return sortAsc.value ? String(av).localeCompare(String(bv), 'zh') : String(bv).localeCompare(String(av), 'zh')
    return sortAsc.value ? av - bv : bv - av
  })
  return arr
})

function toggleSort(k: typeof sortKey.value) {
  if (sortKey.value === k) sortAsc.value = !sortAsc.value
  else { sortKey.value = k; sortAsc.value = true }
}

const allChecked = computed(() => rows.value.length > 0 && selected.value.size === rows.value.length)
function toggleAll() {
  selected.value = allChecked.value ? new Set() : new Set(rows.value.map((r) => r.id))
}
function toggle(id: string) {
  const s = new Set(selected.value)
  s.has(id) ? s.delete(id) : s.add(id)
  selected.value = s
}

// 批量加减分
async function batchScore(points: number, reason: string, category: string) {
  if (!selected.value.size) return toast.error('先勾选学生')
  busy.value = true
  try {
    const res = await api.post('/admin/evaluate-batch', {
      classId: currentClassId.value,
      studentIds: [...selected.value],
      points, reason, category
    })
    toast.success(`已给 ${res.data.changed} 人 ${points > 0 ? '+' : ''}${points} 分`)
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '批量操作失败')
  } finally {
    busy.value = false
  }
}

// 单个加分（快捷）
async function quickScore(stu: any, points: number) {
  try {
    await api.post('/admin/evaluate-batch', {
      classId: currentClassId.value,
      studentIds: [stu.id],
      points, reason: points > 0 ? '课堂积极发言' : '课堂提醒', category: '学习'
    })
    toast.success(`${stu.name} ${points > 0 ? '+' : ''}${points}`)
    await load()
  } catch (e) {
    toast.error('操作失败')
  }
}

async function addStudent() {
  if (!addName.value.trim()) return
  busy.value = true
  try {
    await api.post('/students', { classId: currentClassId.value, name: addName.value.trim(), studentNo: addNo.value.trim() || null })
    toast.success('已添加')
    addName.value = ''; addNo.value = ''; showAdd.value = false
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '添加失败')
  } finally { busy.value = false }
}

async function doImport() {
  const students = importText.value.trim().split('\n').map((line) => {
    const parts = line.trim().split(/[\t,\s;]+/).filter(Boolean)
    return parts.length ? { name: parts[0], studentNo: parts.slice(1).join('') } : null
  }).filter(Boolean)
  if (!students.length) return toast.error('没有识别到学生')
  busy.value = true
  try {
    const res = await api.post('/students/import', { classId: currentClassId.value, students })
    toast.success(`导入 ${res.data.imported} 人${res.data.skipped ? `，跳过重名 ${res.data.skipped}` : ''}`)
    importText.value = ''; showImport.value = false
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '导入失败')
  } finally { busy.value = false }
}

async function removeStudent(stu: any) {
  if (!await confirmUi(`删除「${stu.name}」？会同时删除 TA 的积分记录、宠物和徽章，且不能撤销。`)) return
  try {
    await api.delete(`/students/${stu.id}`)
    toast.success('已删除')
    await load()
  } catch (e) {
    toast.error('删除失败')
  }
}

function openPetPicker(stu: any) {
  petTarget.value = stu
  petSeries.value = ''
  showPet.value = true
}
const petChoices = computed(() =>
  petSeries.value ? PET_TYPES.filter((p: any) => p.series === petSeries.value) : PET_TYPES
)
const seriesList = computed(() => [...new Set(PET_TYPES.map((p: any) => p.series))])

async function choosePet(petId: string) {
  if (!petTarget.value) return
  if (petTarget.value.petType === petId) { showPet.value = false; return }
  const ok = await confirmUi(
    petTarget.value.petType
      ? `把「${petTarget.value.name}」的宠物换成新的？等级会从 Lv.1 重新开始（积分不受影响）。`
      : `给「${petTarget.value.name}」领养这只宠物？`
  )
  if (!ok) return
  try {
    await api.put(`/students/${petTarget.value.id}/pet`, { petType: petId })
    toast.success('已更新宠物')
    showPet.value = false
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '操作失败')
  }
}

async function exportCsv() {
  try {
    const res = await api.get('/evaluations/export', { params: { classId: currentClassId.value }, responseType: 'blob' })
    const url = URL.createObjectURL(new Blob([res.data]))
    const a = document.createElement('a')
    a.href = url; a.download = `评价记录-${Date.now()}.csv`; a.click()
    URL.revokeObjectURL(url)
  } catch (e) { toast.error('导出失败') }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 工具栏 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-2">
      <input v-model="q" placeholder="搜索姓名 / 学号" class="border border-slate-200 rounded-lg px-3 py-2 text-sm w-44" />
      <span class="text-xs text-slate-400">{{ rows.length }} 人<span v-if="selected.size"> · 已选 {{ selected.size }}</span></span>
      <div class="ml-auto flex flex-wrap gap-2">
        <button @click="batchScore(2, '课堂积极发言', '学习')" :disabled="!selected.size || busy"
                class="px-3 py-2 rounded-lg text-sm bg-emerald-500 text-white disabled:opacity-40">批量 +2</button>
        <button @click="batchScore(-1, '课堂提醒', '行为')" :disabled="!selected.size || busy"
                class="px-3 py-2 rounded-lg text-sm bg-red-400 text-white disabled:opacity-40">批量 -1</button>
        <button @click="exportCsv" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">导出 CSV</button>
        <button @click="showImport = true" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">导入名单</button>
        <button @click="showAdd = true" class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white">添加学生</button>
      </div>
    </div>

    <!-- 表格 -->
    <div class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div v-if="loading" class="text-center text-slate-400 py-16">加载中…</div>
      <div v-else-if="!sorted.length" class="text-center text-slate-400 py-16">
        还没有学生。点右上「导入名单」或「添加学生」。
      </div>
      <table v-else class="w-full text-sm">
        <thead class="bg-slate-50 text-slate-500 text-xs">
          <tr>
            <th class="w-10 px-3 py-2"><input type="checkbox" :checked="allChecked" @change="toggleAll" /></th>
            <th class="text-left px-3 py-2 cursor-pointer" @click="toggleSort('name')">姓名 / 学号</th>
            <th class="text-left px-3 py-2 cursor-pointer" @click="toggleSort('level')">宠物</th>
            <th class="text-right px-3 py-2 cursor-pointer" @click="toggleSort('totalPoints')">总积分</th>
            <th class="text-right px-3 py-2 cursor-pointer" @click="toggleSort('weekPoints')">本周</th>
            <th class="text-right px-3 py-2 cursor-pointer" @click="toggleSort('daysSince')">最近记录</th>
            <th class="text-right px-3 py-2">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sorted" :key="s.id" class="border-t border-slate-50 hover:bg-slate-50/60">
            <td class="px-3 py-2"><input type="checkbox" :checked="selected.has(s.id)" @change="toggle(s.id)" /></td>
            <td class="px-3 py-2">
              <div class="font-medium text-slate-800">{{ s.name }}
                <span v-if="s.isDemo" class="text-[10px] text-amber-600 bg-amber-50 px-1 rounded ml-1">演示</span>
              </div>
              <div class="text-xs text-slate-400">{{ s.studentNo || '—' }}</div>
            </td>
            <td class="px-3 py-2">
              <div v-if="s.petType" class="flex items-center gap-2">
                <img :src="getPetLevelImage(s.petType, s.level)" class="w-8 h-8 object-contain" alt="" loading="lazy" decoding="async" />
                <div>
                  <div class="text-slate-700">{{ s.petName }} <span class="text-xs text-slate-400">Lv.{{ s.level }}</span></div>
                  <div class="text-[11px] text-slate-400">{{ s.stage }}</div>
                </div>
              </div>
              <span v-else class="text-xs text-slate-400">未领养</span>
            </td>
            <td class="px-3 py-2 text-right font-medium">{{ s.totalPoints }}</td>
            <td class="px-3 py-2 text-right" :class="s.weekPoints > 0 ? 'text-emerald-600 font-medium' : (s.weekPoints < 0 ? 'text-red-500 font-medium' : 'text-slate-400')">
              {{ s.weekPoints > 0 ? '+' : '' }}{{ s.weekPoints }}
            </td>
            <td class="px-3 py-2 text-right text-xs text-slate-400">{{ daysAgoText(s.daysSince) }}</td>
            <td class="px-3 py-2">
              <div class="flex justify-end gap-1">
                <button @click="viewProfile(s)" class="px-2 py-1 rounded-md bg-slate-100 text-slate-600 text-xs hover:bg-indigo-50 hover:text-indigo-600">档案</button>
                <button @click="quickScore(s, 1)" class="px-2 py-1 rounded-md bg-emerald-50 text-emerald-600 text-xs">+1</button>
                <button @click="quickScore(s, -1)" class="px-2 py-1 rounded-md bg-red-50 text-red-500 text-xs">-1</button>
                <button @click="openPetPicker(s)" class="px-2 py-1 rounded-md bg-slate-100 text-slate-600 text-xs">换宠</button>
                <button @click="removeStudent(s)" class="px-2 py-1 rounded-md bg-slate-100 text-slate-400 text-xs hover:text-red-500">删</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 添加 -->
    <div v-if="showAdd" class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" @click.self="showAdd = false">
      <div class="bg-white rounded-2xl p-6 w-full max-w-sm">
        <h3 class="font-bold mb-4">添加学生</h3>
        <input v-model="addName" placeholder="姓名" class="w-full border rounded-lg px-3 py-2 mb-2 text-sm" />
        <input v-model="addNo" placeholder="学号（可空）" class="w-full border rounded-lg px-3 py-2 mb-4 text-sm" />
        <div class="flex justify-end gap-2">
          <button @click="showAdd = false" class="px-4 py-2 rounded-lg text-sm bg-slate-100">取消</button>
          <button @click="addStudent" :disabled="busy" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">添加</button>
        </div>
      </div>
    </div>

    <!-- 导入 -->
    <div v-if="showImport" class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" @click.self="showImport = false">
      <div class="bg-white rounded-2xl p-6 w-full max-w-lg">
        <h3 class="font-bold mb-1">导入名单</h3>
        <p class="text-xs text-slate-400 mb-3">一行一个：<code>姓名 学号</code>（学号可省）。可直接从 Excel 复制两列粘贴。</p>
        <textarea v-model="importText" rows="10" placeholder="张三 01&#10;李四 02" class="w-full border rounded-lg px-3 py-2 text-sm font-mono"></textarea>
        <div class="text-xs text-slate-400 mt-1">识别到 {{ importText.trim() ? importText.trim().split('\n').filter(l => l.trim()).length : 0 }} 行</div>
        <div class="flex justify-end gap-2 mt-4">
          <button @click="showImport = false" class="px-4 py-2 rounded-lg text-sm bg-slate-100">取消</button>
          <button @click="doImport" :disabled="busy" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">导入</button>
        </div>
      </div>
    </div>

    <!-- 换宠 -->
    <div v-if="showPet" class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" @click.self="showPet = false">
      <div class="bg-white rounded-2xl p-5 w-full max-w-2xl max-h-[85vh] overflow-auto">
        <div class="flex items-center justify-between mb-3">
          <h3 class="font-bold">给 {{ petTarget?.name }} 选宠物</h3>
          <button @click="showPet = false" class="text-slate-400">×</button>
        </div>
        <div class="flex flex-wrap gap-1.5 mb-3">
          <button @click="petSeries = ''" class="px-2.5 py-1 rounded-lg text-xs" :class="!petSeries ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'">全部</button>
          <button v-for="sr in seriesList" :key="sr" @click="petSeries = sr"
                  class="px-2.5 py-1 rounded-lg text-xs" :class="petSeries === sr ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'">{{ sr }}</button>
        </div>
        <div class="grid grid-cols-3 sm:grid-cols-5 gap-2">
          <button v-for="p in petChoices" :key="p.id" @click="choosePet(p.id)"
                  class="rounded-xl border border-slate-100 p-2 hover:border-indigo-300 text-center">
            <img :src="getPetLevelImage(p.id, 1)" class="w-full aspect-square object-contain" alt="" loading="lazy" decoding="async" />
            <div class="text-xs text-slate-700 truncate">{{ p.name }}</div>
            <div class="text-[10px] text-slate-400">{{ (p as any).rarity }}</div>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
