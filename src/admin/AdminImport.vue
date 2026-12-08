<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'
import { buildTemplateCsv, decodeFileBuffer, parseStudentCsv, classifyNames } from '@/utils/csvImport'
import type { ParsedRow, RowStatus } from '@/utils/csvImport'

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5 MB
const ROWS_HINT = 1000 // 超过只提示，不截断
const IMPORT_CHUNK = 200 // 后端单次上限 MAX_IMPORT = 200，超出自动分批

// 预览行 = 解析结果 + 界面勾选状态
interface UiRow extends ParsedRow {
  id: number
  checked: boolean
  userSet: boolean // 用户手动勾/取消过，重新校验时不覆盖
}

const STATUS_META: Record<RowStatus, { label: string; cls: string }> = {
  ok: { label: '正常', cls: 'bg-emerald-50 text-emerald-600' },
  empty: { label: '空名', cls: 'bg-amber-50 text-amber-600' },
  tooLong: { label: '超长', cls: 'bg-red-50 text-red-500' },
  dupInFile: { label: '文件内重复', cls: 'bg-amber-50 text-amber-700' },
  dupExisting: { label: '已存在', cls: 'bg-slate-100 text-slate-500' }
}

const fileInput = ref<HTMLInputElement | null>(null)
const rows = ref<UiRow[]>([])
const fileName = ref('')
const encoding = ref<'utf-8' | 'gbk'>('utf-8')
const existingNames = ref<string[]>([])
const parsing = ref(false)
const importing = ref(false)
const loadingExisting = ref(false)
const dragOver = ref(false)
const errorMsg = ref('')
const notice = ref('')
let seq = 0

const okCount = computed(() => rows.value.filter((r) => r.status === 'ok').length)
const badCount = computed(() => rows.value.length - okCount.value)
const checkedCount = computed(() => rows.value.filter((r) => r.checked && r.status === 'ok').length)
const allOkChecked = computed(() => okCount.value > 0 && checkedCount.value === okCount.value)

// 读取班级现有学生，用于「已存在」判定
async function loadExisting() {
  if (!currentClassId.value) {
    existingNames.value = []
    return
  }
  loadingExisting.value = true
  try {
    const res = await api.get(`/admin/students/${currentClassId.value}`)
    const list = (res.data && res.data.students) || []
    existingNames.value = list
      .map((s: any) => String((s && s.name) || ''))
      .filter((n: string) => !!n.trim())
  } catch (e) {
    console.error(e)
    toast.error('读取班级现有名单失败，重复项可能识别不到')
    existingNames.value = []
  } finally {
    loadingExisting.value = false
  }
}

// 用与解析同一套规则重新校验所有行（编辑姓名/学号、导入成功、切班级后调用）
function revalidate() {
  if (!rows.value.length) return
  const result = classifyNames(
    rows.value.map((r) => r.name),
    { existingNames: existingNames.value }
  )
  for (let i = 0; i < rows.value.length; i++) {
    const row = rows.value[i]
    const wasOk = row.status === 'ok'
    row.status = result[i].status
    row.message = result[i].message || undefined
    if (row.status !== 'ok') row.checked = false
    else if (!wasOk && !row.userSet) row.checked = true
  }
}

function applyParsed(text: string, enc: 'utf-8' | 'gbk', name: string) {
  const parsed = parseStudentCsv(text, { existingNames: existingNames.value })
  if (!parsed.length) {
    rows.value = []
    fileName.value = ''
    errorMsg.value = '文件里没有可读取的数据行，请确认不是空文件。'
    return
  }
  seq = 0
  rows.value = parsed.map((r) => ({
    line: r.line,
    name: r.name,
    studentNo: r.studentNo,
    status: r.status,
    message: r.message,
    id: ++seq,
    checked: r.status === 'ok',
    userSet: false
  }))
  fileName.value = name
  encoding.value = enc
  if (parsed.length > ROWS_HINT) {
    notice.value = `文件共 ${parsed.length} 行，超过建议的 ${ROWS_HINT} 行，请确认是否需要拆分导入。`
  }
}

function readArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (result instanceof ArrayBuffer) resolve(result)
      else reject(new Error('读取文件失败'))
    }
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsArrayBuffer(file)
  })
}

async function handleFile(file: File | null | undefined) {
  if (!file) return
  errorMsg.value = ''
  notice.value = ''
  if (!/\.(csv|tsv|txt)$/i.test(file.name)) {
    errorMsg.value = '仅支持 .csv / .tsv / .txt 文件，请先用 Excel 另存为 CSV。'
    return
  }
  if (file.size > MAX_FILE_SIZE) {
    const mb = (file.size / 1024 / 1024).toFixed(1)
    errorMsg.value = `文件 ${mb} MB，超过 5 MB 上限，请拆分后再导入。`
    return
  }
  parsing.value = true
  try {
    const buf = await readArrayBuffer(file)
    const decoded = decodeFileBuffer(buf)
    applyParsed(decoded.text, decoded.encoding, file.name)
  } catch (e) {
    console.error(e)
    errorMsg.value = '文件解析失败，请确认文件没有损坏，或另存为 UTF-8 CSV 后重试。'
  } finally {
    parsing.value = false
  }
}

function pickFile() {
  if (parsing.value || importing.value) return
  const el = fileInput.value
  if (el) el.click()
}

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files && input.files[0] ? input.files[0] : null
  // 清空 value，允许重复选择同一个文件
  input.value = ''
  if (file) handleFile(file)
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  if (parsing.value || importing.value) return
  const dt = e.dataTransfer
  const file = dt && dt.files && dt.files.length ? dt.files[0] : null
  if (file) handleFile(file)
}

function toggleRow(row: UiRow) {
  if (row.status !== 'ok') return
  row.checked = !row.checked
  row.userSet = true
}

// 全选/全不选「可导入行」；有问题的行不参与
function toggleAllOk() {
  const next = !allOkChecked.value
  for (const row of rows.value) {
    if (row.status !== 'ok') {
      row.checked = false
      continue
    }
    row.checked = next
    row.userSet = true
  }
}

function onNameInput(row: UiRow, e: Event) {
  const target = e.target as HTMLInputElement
  row.name = target.value
  revalidate()
}

function onNoInput(row: UiRow, e: Event) {
  const target = e.target as HTMLInputElement
  row.studentNo = target.value
  revalidate()
}

function clearFile() {
  rows.value = []
  fileName.value = ''
  errorMsg.value = ''
  notice.value = ''
  encoding.value = 'utf-8'
}

function downloadTemplate() {
  const csv = buildTemplateCsv()
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = '学生名单模板.csv'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function doImport() {
  if (!currentClassId.value) {
    toast.error('请先在右上角选择班级')
    return
  }
  const picked = rows.value.filter((r) => r.checked && r.status === 'ok')
  if (!picked.length) {
    toast.error('没有勾选可导入的行')
    return
  }
  importing.value = true
  let imported = 0
  let skipped = 0
  try {
    for (let i = 0; i < picked.length; i += IMPORT_CHUNK) {
      const chunk = picked.slice(i, i + IMPORT_CHUNK).map((r) => ({
        name: r.name.trim(),
        studentNo: r.studentNo.trim()
      }))
      const res = await api.post('/students/import', {
        classId: currentClassId.value,
        students: chunk
      })
      imported += Number(res.data && res.data.imported) || 0
      skipped += Number(res.data && res.data.skipped) || 0
    }
    toast.success(`导入 ${imported} 人，跳过 ${skipped} 人`)
    const submitted = picked.map((r) => r.name.trim()).filter((n) => !!n)
    // 刷新预览：已导入的行会重新识别为「已存在」并自动取消勾选
    await loadExisting()
    // 兜底：即使重新读取名单失败，也把本次提交过的姓名并入「已存在」集合，避免重复点导入
    const merged = new Map<string, string>()
    for (const n of existingNames.value) merged.set(n.trim().toLowerCase(), n)
    for (const n of submitted) {
      const key = n.toLowerCase()
      if (!merged.has(key)) merged.set(key, n)
    }
    existingNames.value = Array.from(merged.values())
    revalidate()
  } catch (e: any) {
    console.error(e)
    toast.error((e && e.response && e.response.data && e.response.data.error) || '导入失败，请重试')
  } finally {
    importing.value = false
  }
}

onMounted(async () => {
  await loadClasses()
  await loadExisting()
})

watch(currentClassId, async () => {
  await loadExisting()
  revalidate()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 说明 + 模板下载 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <div class="flex flex-wrap items-start gap-3">
        <div class="flex-1 min-w-[240px]">
          <h2 class="font-bold text-slate-800">批量导入学生</h2>
          <p class="text-xs text-slate-500 mt-1 leading-relaxed">
            支持 CSV / TSV / TXT，UTF-8 与 GBK 自动识别（BOM 自动忽略），第一行可以是表头。
            上传后先逐行核对，确认无误再导入；文件内重复和班里已有的学生会自动标出并跳过。
          </p>
          <p class="text-[11px] text-slate-400 mt-1">
            当前班级：{{ currentClass ? currentClass.name : '未选择' }}
            <span v-if="loadingExisting"> · 正在读取现有名单…</span>
          </p>
        </div>
        <button @click="downloadTemplate"
                class="px-3 py-2 rounded-lg text-sm border border-indigo-200 text-indigo-600 hover:bg-indigo-50">
          下载模板
        </button>
      </div>
      <div v-if="!currentClassId" class="mt-3 rounded-lg bg-amber-50 text-amber-700 text-xs px-3 py-2">
        还没有选择班级，请先在右上角选择班级再导入。
      </div>
    </div>

    <!-- 上传区 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <div class="rounded-xl border-2 border-dashed px-4 py-9 text-center transition-colors"
           :class="dragOver ? 'border-indigo-400 bg-indigo-50/60' : 'border-slate-200 hover:border-indigo-300'"
           @dragover.prevent="dragOver = true"
           @dragenter.prevent="dragOver = true"
           @dragleave.prevent="dragOver = false"
           @drop.prevent="onDrop">
        <div class="text-3xl mb-2">📄</div>
        <p class="text-sm text-slate-600">把名单文件拖到这里，或</p>
        <button @click="pickFile" :disabled="parsing || importing"
                class="mt-3 px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
          {{ parsing ? '解析中…' : '选择文件' }}
        </button>
        <p class="text-[11px] text-slate-400 mt-2">
          单个文件 ≤ 5 MB，建议 ≤ 1000 行；一行一个学生，格式「姓名,学号」（学号可空）
        </p>
        <input ref="fileInput" type="file" accept=".csv,.tsv,.txt" class="hidden" @change="onPick" />
      </div>

      <div v-if="errorMsg" class="mt-3 rounded-lg bg-red-50 text-red-600 text-xs px-3 py-2">{{ errorMsg }}</div>
      <div v-if="notice" class="mt-3 rounded-lg bg-amber-50 text-amber-700 text-xs px-3 py-2">{{ notice }}</div>
      <div v-if="fileName && !importing" class="mt-3 text-right">
        <button @click="clearFile" class="text-xs text-slate-400 hover:text-slate-600">清空当前预览</button>
      </div>
    </div>

    <!-- 解析结果概览 -->
    <div v-if="fileName" class="bg-white rounded-2xl p-4 shadow-sm">
      <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span class="text-slate-700 font-medium truncate max-w-[240px]" :title="fileName">{{ fileName }}</span>
        <span class="text-xs px-2 py-0.5 rounded"
              :class="encoding === 'gbk' ? 'bg-amber-50 text-amber-600' : 'bg-slate-100 text-slate-500'">
          {{ encoding === 'gbk' ? 'GBK' : 'UTF-8' }}
        </span>
        <span class="text-xs text-slate-400">总行数 {{ rows.length }}</span>
        <span class="text-xs text-emerald-600">可导入 {{ okCount }} 行</span>
        <span class="text-xs" :class="badCount ? 'text-amber-600' : 'text-slate-400'">有问题 {{ badCount }} 行</span>
        <span v-if="encoding === 'gbk'" class="text-[11px] text-amber-600">非 UTF-8 文件，已按 GBK 解码</span>
        <div class="ml-auto flex flex-wrap gap-2">
          <button @click="toggleAllOk" :disabled="!okCount || importing"
                  class="px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-600 disabled:opacity-40">
            {{ allOkChecked ? '全不选可导入行' : '全选可导入行' }}
          </button>
          <button @click="doImport" :disabled="!checkedCount || importing"
                  class="px-3 py-1.5 rounded-lg text-xs bg-indigo-500 text-white disabled:opacity-40">
            {{ importing ? '导入中…' : '导入选中行（' + checkedCount + '）' }}
          </button>
        </div>
      </div>
      <p class="text-[11px] text-slate-400 mt-2">
        只有勾选的「正常」行会被导入；改动姓名/学号后会立刻重新校验。一次提交超过 200 行会自动分批。
      </p>
    </div>

    <!-- 逐行预览 -->
    <div v-if="rows.length" class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div class="max-h-[60vh] overflow-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-slate-500 text-xs sticky top-0 z-10">
            <tr>
              <th class="w-10 px-3 py-2"></th>
              <th class="w-14 text-left px-2 py-2">行号</th>
              <th class="text-left px-3 py-2 w-48">姓名</th>
              <th class="text-left px-3 py-2 w-44">学号</th>
              <th class="text-left px-3 py-2 w-28">状态</th>
              <th class="text-left px-3 py-2">说明</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="border-t border-slate-50"
                :class="r.status === 'ok' ? 'hover:bg-slate-50/60' : 'bg-amber-50/30'">
              <td class="px-3 py-1.5 text-center">
                <input type="checkbox" :checked="r.checked" :disabled="r.status !== 'ok'" @change="toggleRow(r)" />
              </td>
              <td class="px-2 py-1.5 text-xs text-slate-400">{{ r.line }}</td>
              <td class="px-3 py-1.5">
                <input :value="r.name" @input="onNameInput(r, $event)" maxlength="60"
                       class="w-full border rounded-md px-2 py-1 text-sm focus:outline-none focus:border-indigo-400"
                       :class="r.status === 'ok' ? 'border-slate-200' : 'border-amber-300'" />
              </td>
              <td class="px-3 py-1.5">
                <input :value="r.studentNo" @input="onNoInput(r, $event)" maxlength="20"
                       class="w-full border rounded-md px-2 py-1 text-sm focus:outline-none focus:border-indigo-400"
                       :class="r.status === 'ok' ? 'border-slate-200' : 'border-amber-300'" />
              </td>
              <td class="px-3 py-1.5">
                <span class="text-[11px] px-2 py-0.5 rounded" :class="STATUS_META[r.status].cls">
                  {{ STATUS_META[r.status].label }}
                </span>
              </td>
              <td class="px-3 py-1.5 text-xs text-slate-400">{{ r.message || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 空态 -->
    <div v-if="!rows.length && !fileName && !parsing" class="bg-white rounded-2xl p-4 shadow-sm">
      <p class="text-xs text-slate-400 leading-relaxed">
        还没有预览。第一步「下载模板」或用自己的名单文件；第二步拖到上面的虚线框；第三步核对状态标签，只勾选确认无误的行；
        第四步点「导入选中行」。
      </p>
    </div>
  </div>
</template>
