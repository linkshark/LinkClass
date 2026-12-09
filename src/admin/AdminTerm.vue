<script setup lang="ts">
// 学期归档：保存全班快照 / 查看 / 下载 / 删除，以及新学期重置
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface ArchiveItem {
  id: string
  name: string
  createdAt: number
  studentCount: number
}

interface SnapshotStudent {
  id: string
  name: string
  studentNo?: string
  total_points: number
  pet_type: string | null
  pet_level: number
  pet_exp: number
  evaluationCount: number
  weekPoints: number
}

interface AttendanceSummary {
  present: number
  late: number
  leave: number
  absent: number
  total: number
  firstDate?: string
  lastDate?: string
}

interface ArchiveSnapshot {
  classId?: string
  className?: string
  archivedAt?: number
  studentCount?: number
  students?: SnapshotStudent[]
  attendance?: AttendanceSummary | null
}

interface ArchiveDetail {
  id: string
  name: string
  createdAt: number
  snapshot: ArchiveSnapshot
}

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(false)
const errorMsg = ref('')
const archives = ref<ArchiveItem[]>([])
const newName = ref('')
const creating = ref(false)

const detail = ref<ArchiveDetail | null>(null)
const detailLoading = ref(false)

const deleteTarget = ref<ArchiveItem | null>(null)
const deleting = ref(false)

const resetOpen = ref(false)
const archiveFirst = ref(true)
const resetting = ref(false)

const archiveCount = computed(() => archives.value.length)
const detailStudents = computed<SnapshotStudent[]>(() => {
  if (!detail.value || !detail.value.snapshot) return []
  const list = detail.value.snapshot.students
  return Array.isArray(list) ? list : []
})
const detailAttendance = computed<AttendanceSummary | null>(() => {
  if (!detail.value || !detail.value.snapshot) return null
  return detail.value.snapshot.attendance || null
})

async function load() {
  if (!currentClassId.value) {
    archives.value = []
    loading.value = false
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get(`/term/${currentClassId.value}`)
    const list = (res.data && res.data.archives) || []
    archives.value = list.map((a: any) => ({
      id: String(a.id),
      name: a.name || '未命名归档',
      createdAt: Number(a.createdAt) || 0,
      studentCount: Number(a.studentCount) || 0
    }))
  } catch (e: any) {
    console.error('归档列表加载失败:', e)
    errorMsg.value = e && e.response && e.response.data && e.response.data.error
      ? String(e.response.data.error)
      : '归档列表加载失败，请稍后重试'
    archives.value = []
  } finally {
    loading.value = false
  }
}

async function createArchive() {
  if (!currentClassId.value || creating.value) return
  const name = newName.value.trim()
  if (!name) {
    toast.warning('请先填写归档名称')
    return
  }
  creating.value = true
  try {
    const res = await api.post(`/term/${currentClassId.value}/archive`, { name })
    const data = res.data || {}
    toast.success(`已归档「${data.name || name}」，共 ${Number(data.studentCount) || 0} 名学生`)
    newName.value = ''
    await load()
  } catch (e: any) {
    toast.error(e && e.response && e.response.data && e.response.data.error
      ? String(e.response.data.error)
      : '归档失败，请稍后重试')
  } finally {
    creating.value = false
  }
}

async function openDetail(a: ArchiveItem) {
  if (detailLoading.value) return
  detailLoading.value = true
  try {
    const res = await api.get(`/term/archive/${a.id}`)
    detail.value = (res.data && res.data.archive) || null
  } catch (e: any) {
    console.error('归档详情加载失败:', e)
    toast.error(e && e.response && e.response.data && e.response.data.error
      ? String(e.response.data.error)
      : '归档详情加载失败')
  } finally {
    detailLoading.value = false
  }
}

function closeDetail() {
  detail.value = null
}

function safeFileName(name: string): string {
  // Chromium 60 兼容：仅用 replace 正则，不用 replaceAll
  return String(name || 'archive').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'archive'
}

async function downloadJson(a: { id: string; name: string }) {
  try {
    const res = await api.get(`/term/archive/${a.id}`)
    const text = JSON.stringify(res.data, null, 2)
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = safeFileName(a.name) + '.json'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    toast.success('已开始下载 JSON')
  } catch (e: any) {
    console.error('下载归档失败:', e)
    toast.error('下载失败，请稍后重试')
  }
}

function askDelete(a: ArchiveItem) {
  deleteTarget.value = a
}

function closeDelete() {
  deleteTarget.value = null
}

async function doDelete() {
  if (!deleteTarget.value || deleting.value) return
  const target = deleteTarget.value
  deleting.value = true
  try {
    await api.delete(`/term/archive/${target.id}`)
    toast.success(`已删除归档「${target.name}」`)
    deleteTarget.value = null
    await load()
  } catch (e: any) {
    toast.error(e && e.response && e.response.data && e.response.data.error
      ? String(e.response.data.error)
      : '删除失败，请稍后重试')
  } finally {
    deleting.value = false
  }
}

function openReset() {
  archiveFirst.value = true
  resetOpen.value = true
}

function closeReset() {
  if (resetting.value) return
  resetOpen.value = false
}

async function doReset() {
  if (!currentClassId.value || resetting.value) return
  resetting.value = true
  try {
    const res = await api.post(`/term/${currentClassId.value}/reset`, {
      archiveFirst: archiveFirst.value
    })
    const data = res.data || {}
    const archivedHint = data.archived ? '（已自动归档）' : ''
    toast.success(`新学期重置完成${archivedHint}，共清零 ${Number(data.resetStudents) || 0} 名学生`)
    resetOpen.value = false
    await load()
  } catch (e: any) {
    const code = e && e.response && e.response.data && e.response.data.error
    if (code === 'guest_readonly') {
      toast.error('游客模式只读，请先输入教师密码')
    } else {
      toast.error(code ? String(code) : '重置失败，请稍后重试')
    }
  } finally {
    resetting.value = false
  }
}

function petLabel(s: SnapshotStudent): string {
  if (!s.pet_type) return '未选宠物'
  return `${s.pet_type} Lv.${s.pet_level || 1}`
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await load()
})

watch(currentClassId, () => {
  closeDetail()
  closeDelete()
  closeReset()
  load()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 新建归档 -->
    <div class="bg-white rounded-2xl p-4 md:p-5 shadow-sm">
      <div class="flex flex-wrap items-end gap-3">
        <div class="flex-1 min-w-[220px]">
          <label class="block text-sm font-medium text-slate-700 mb-1">归档名称</label>
          <input
            v-model="newName"
            :disabled="!currentClassId || creating"
            type="text"
            maxlength="60"
            placeholder="如：2026 秋季学期期末"
            class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:bg-slate-50"
            @keyup.enter="createArchive"
          />
        </div>
        <button
          @click="createArchive"
          :disabled="creating || !currentClassId"
          class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-40"
        >{{ creating ? '归档中…' : '新建归档' }}</button>
      </div>
      <p class="mt-2 text-xs text-slate-400">
        归档会保存当前全班积分 / 宠物 / 出勤快照，不影响现有数据。
        <span v-if="currentClass" class="text-slate-500">当前班级：{{ currentClass.name }}</span>
      </p>
    </div>

    <!-- 归档列表 -->
    <div class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div class="flex items-center gap-2 px-4 md:px-5 py-3 border-b border-slate-100">
        <h3 class="font-semibold text-slate-800">归档列表</h3>
        <span class="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">{{ archiveCount }}</span>
        <button
          @click="load"
          :disabled="loading || !currentClassId"
          class="ml-auto px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
        >刷新</button>
      </div>

      <div v-if="!currentClassId" class="px-4 py-10 text-center">
        <div class="text-4xl mb-2">📚</div>
        <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
        <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
        <div class="mt-4 flex flex-wrap items-center justify-center">
          <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
          <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去大屏</router-link>
        </div>
      </div>

      <div v-else-if="loading" class="px-4 py-10 text-center text-sm text-slate-400">
        加载中…
      </div>

      <div v-else-if="errorMsg" class="px-4 py-10 text-center">
        <p class="text-sm text-red-500">{{ errorMsg }}</p>
        <button @click="load" class="mt-3 px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-600">重试</button>
      </div>

      <div v-else-if="!archives.length" class="px-4 py-12 text-center">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-indigo-50 text-indigo-400 grid place-items-center text-xl">📦</div>
        <p class="mt-3 text-sm text-slate-500">还没有归档</p>
        <p class="mt-1 text-xs text-slate-400">学期结束时新建一次归档，积分与宠物记录都会留档。</p>
      </div>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-slate-400 bg-slate-50/70">
              <th class="px-4 md:px-5 py-2 font-medium">名称</th>
              <th class="px-3 py-2 font-medium whitespace-nowrap">归档时间</th>
              <th class="px-3 py-2 font-medium whitespace-nowrap">学生数</th>
              <th class="px-3 py-2 font-medium text-right whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in archives" :key="a.id" class="border-t border-slate-100 hover:bg-slate-50/50">
              <td class="px-4 md:px-5 py-3 text-slate-800 font-medium">{{ a.name }}</td>
              <td class="px-3 py-3 text-slate-500 whitespace-nowrap">{{ fmtDateTime(a.createdAt) }}</td>
              <td class="px-3 py-3 text-slate-500 whitespace-nowrap">{{ a.studentCount }} 人</td>
              <td class="px-3 py-3 text-right whitespace-nowrap">
                <button
                  @click="openDetail(a)"
                  :disabled="detailLoading"
                  class="px-2.5 py-1.5 rounded-lg text-xs text-indigo-600 hover:bg-indigo-50 disabled:opacity-40"
                >查看详情</button>
                <button
                  @click="downloadJson(a)"
                  class="px-2.5 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100"
                >下载 JSON</button>
                <button
                  @click="askDelete(a)"
                  class="px-2.5 py-1.5 rounded-lg text-xs text-red-500 hover:bg-red-50"
                >删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 危险区 -->
    <div class="bg-white rounded-2xl p-4 md:p-5 shadow-sm border border-red-200">
      <div class="flex flex-wrap items-start gap-3">
        <div class="w-9 h-9 rounded-xl bg-red-50 text-red-500 grid place-items-center font-bold shrink-0">!</div>
        <div class="flex-1 min-w-[200px]">
          <h3 class="font-semibold text-slate-800">危险区 · 新学期重置</h3>
          <p class="mt-1 text-xs text-slate-500 leading-5">
            把本班所有学生的积分与宠物经验清零，宠物不收回，评价历史记录保留。操作不可撤销，建议先归档。
          </p>
        </div>
        <button
          @click="openReset"
          :disabled="!currentClassId"
          class="px-4 py-2 rounded-lg text-sm bg-red-500 text-white hover:bg-red-600 disabled:opacity-40"
        >新学期重置</button>
      </div>
    </div>

    <!-- 详情弹窗 -->
    <div v-if="detail" class="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" @click.self="closeDetail">
      <div class="bg-white rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        <div class="flex items-start gap-3 px-5 py-4 border-b border-slate-100">
          <div class="flex-1">
            <h3 class="font-bold text-slate-800">{{ detail.name }}</h3>
            <p class="mt-0.5 text-xs text-slate-400">
              {{ fmtDateTime(detail.createdAt) }} · {{ detailStudents.length }} 名学生
              <span v-if="detail.snapshot.className"> · {{ detail.snapshot.className }}</span>
            </p>
          </div>
          <button @click="closeDetail" class="px-2 py-1 rounded-lg text-slate-400 hover:bg-slate-100">✕</button>
        </div>

        <div class="p-5 overflow-y-auto space-y-4">
          <!-- 出勤汇总 -->
          <div v-if="detailAttendance" class="rounded-xl bg-slate-50 p-3">
            <div class="text-xs font-medium text-slate-500 mb-2">出勤汇总（{{ detailAttendance.firstDate }} ~ {{ detailAttendance.lastDate }}，共 {{ detailAttendance.total }} 条）</div>
            <div class="flex flex-wrap gap-2 text-xs">
              <span class="px-2 py-1 rounded-full bg-green-50 text-green-600">出勤 {{ detailAttendance.present }}</span>
              <span class="px-2 py-1 rounded-full bg-amber-50 text-amber-600">迟到 {{ detailAttendance.late }}</span>
              <span class="px-2 py-1 rounded-full bg-sky-50 text-sky-600">请假 {{ detailAttendance.leave }}</span>
              <span class="px-2 py-1 rounded-full bg-red-50 text-red-500">缺勤 {{ detailAttendance.absent }}</span>
            </div>
          </div>

          <!-- 学生快照 -->
          <div v-if="!detailStudents.length" class="text-sm text-slate-400 text-center py-6">该归档中没有学生数据</div>
          <div v-else class="border border-slate-100 rounded-xl overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-xs text-slate-400 bg-slate-50/70">
                  <th class="px-3 py-2 font-medium">姓名</th>
                  <th class="px-3 py-2 font-medium whitespace-nowrap">积分</th>
                  <th class="px-3 py-2 font-medium whitespace-nowrap">宠物</th>
                  <th class="px-3 py-2 font-medium whitespace-nowrap">评价条数</th>
                  <th class="px-3 py-2 font-medium whitespace-nowrap">本周积分</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in detailStudents" :key="s.id" class="border-t border-slate-100">
                  <td class="px-3 py-2 text-slate-800">
                    {{ s.name }}
                    <span v-if="s.studentNo" class="text-xs text-slate-400">（{{ s.studentNo }}）</span>
                  </td>
                  <td class="px-3 py-2 text-slate-700">{{ s.total_points }}</td>
                  <td class="px-3 py-2 text-slate-500 whitespace-nowrap">{{ petLabel(s) }}</td>
                  <td class="px-3 py-2 text-slate-500">{{ s.evaluationCount }}</td>
                  <td class="px-3 py-2" :class="s.weekPoints > 0 ? 'text-green-600' : 'text-slate-400'">
                    {{ s.weekPoints > 0 ? '+' : '' }}{{ s.weekPoints }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button @click="downloadJson(detail)" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">下载 JSON</button>
          <button @click="closeDetail" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">关闭</button>
        </div>
      </div>
    </div>

    <!-- 删除确认 -->
    <div v-if="deleteTarget" class="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" @click.self="closeDelete">
      <div class="bg-white rounded-2xl w-full max-w-md p-5">
        <h3 class="font-bold text-slate-800">删除归档</h3>
        <p class="mt-2 text-sm text-slate-500 leading-5">
          确定删除归档「<span class="font-medium text-slate-700">{{ deleteTarget.name }}</span>」吗？删除后快照无法恢复。
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <button @click="closeDelete" :disabled="deleting" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">取消</button>
          <button @click="doDelete" :disabled="deleting" class="px-4 py-2 rounded-lg text-sm bg-red-500 text-white disabled:opacity-40">
            {{ deleting ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 重置确认 -->
    <div v-if="resetOpen" class="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" @click.self="closeReset">
      <div class="bg-white rounded-2xl w-full max-w-md p-5">
        <h3 class="font-bold text-slate-800">新学期重置</h3>
        <p class="mt-2 text-sm text-slate-600 leading-5">将清零当前班级所有学生的：</p>
        <ul class="mt-2 text-sm text-slate-500 leading-6 list-disc pl-5">
          <li>总积分 → 0</li>
          <li>宠物经验 → 0（宠物不收回）</li>
          <li>宠物等级 → Lv.1</li>
        </ul>
        <p class="mt-2 text-xs text-red-500">评价历史记录保留（不删除）；操作不可撤销。</p>

        <label class="mt-4 flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" v-model="archiveFirst" class="w-4 h-4 accent-indigo-500" />
          先自动归档当前数据（推荐）
        </label>

        <div class="mt-4 flex justify-end gap-2">
          <button @click="closeReset" :disabled="resetting" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">取消</button>
          <button @click="doReset" :disabled="resetting" class="px-4 py-2 rounded-lg text-sm bg-red-500 text-white disabled:opacity-40">
            {{ resetting ? '重置中…' : '确认重置' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
