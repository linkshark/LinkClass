<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api, classes, currentClassId, currentClass, loadClasses, selectClass } = useAdmin()
const toast = useToast()

const newClassName = ref('')
const renaming = ref(false)
const renameValue = ref('')
const busy = ref(false)

onMounted(loadClasses)

async function createClass() {
  if (!newClassName.value.trim()) return toast.error('班级名不能为空')
  busy.value = true
  try {
    const res = await api.post('/classes', { name: newClassName.value.trim() })
    await loadClasses(true)
    if (res.data?.id) selectClass(res.data.id)
    newClassName.value = ''
    toast.success('班级已创建')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '创建失败')
  } finally { busy.value = false }
}

async function renameClass() {
  if (!currentClassId.value || !renameValue.value.trim()) return
  busy.value = true
  try {
    await api.put(`/classes/${currentClassId.value}`, { name: renameValue.value.trim() })
    await loadClasses(true)
    renaming.value = false
    toast.success('已重命名')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '重命名失败')
  } finally { busy.value = false }
}

async function removeClass() {
  if (!currentClassId.value || !currentClass.value) return
  const ok = window.confirm(
    `删除班级「${currentClass.value.name}」？\n\n会同时删除这个班的所有学生、积分记录、宠物与徽章，不能撤销。\n建议先做一次「备份导出」。`
  )
  if (!ok) return
  busy.value = true
  try {
    await api.delete(`/classes/${currentClassId.value}`)
    await loadClasses(true)
    toast.success('班级已删除')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '删除失败')
  } finally { busy.value = false }
}

async function clearStudents() {
  if (!currentClassId.value) return
  const ok = window.confirm(
    `清空「${currentClass.value?.name}」里的全部学生？\n\n班级和评价规则会保留；学生、记录、宠物、徽章会被删除。\n服务器会先自动存一份快照。`
  )
  if (!ok) return
  busy.value = true
  try {
    const res = await api.delete(`/classes/${currentClassId.value}/students`)
    toast.success(`已清空 ${res.data.cleared} 名学生`)
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '清空失败')
  } finally { busy.value = false }
}

async function exportBackup() {
  try {
    const res = await api.get('/backup', { responseType: 'blob' })
    const url = URL.createObjectURL(new Blob([res.data]))
    const a = document.createElement('a')
    a.href = url
    a.download = `pet-garden-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('备份已导出')
  } catch { toast.error('导出失败') }
}

const importFile = ref<HTMLInputElement | null>(null)
async function onRestoreFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const ok = window.confirm('从备份恢复会覆盖当前账号下的全部班级与学生。服务器会自动存快照。继续？')
  if (!ok) { input.value = ''; return }
  try {
    const text = await file.text()
    const data = JSON.parse(text)
    const res = await api.post('/restore', data)
    toast.success(res.data?.message || '恢复成功')
    await loadClasses(true)
  } catch (err: any) {
    toast.error(err?.response?.data?.error || '恢复失败')
  } finally { input.value = '' }
}
</script>

<template>
  <div class="space-y-4 max-w-3xl">
    <!-- 班级 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-3">班级</h2>
      <div class="space-y-2 mb-4">
        <div v-for="c in classes" :key="c.id"
             class="flex items-center gap-3 border rounded-xl px-3 py-2"
             :class="c.id === currentClassId ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-100'">
          <span class="flex-1 text-sm font-medium text-slate-700">{{ c.name }}</span>
          <span v-if="c.id === currentClassId" class="text-xs text-indigo-500">当前</span>
          <button @click="selectClass(c.id)" v-if="c.id !== currentClassId" class="text-xs px-2 py-1 rounded bg-slate-100 text-slate-600">切换</button>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <input v-model="newClassName" placeholder="新班级名" class="border rounded-lg px-3 py-2 text-sm w-40" />
        <button @click="createClass" :disabled="busy" class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">新建班级</button>
        <button v-if="currentClass" @click="renaming = !renaming; renameValue = currentClass.name"
                class="px-3 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">重命名当前班级</button>
      </div>
      <div v-if="renaming" class="flex gap-2 mt-2">
        <input v-model="renameValue" class="border rounded-lg px-3 py-2 text-sm flex-1" />
        <button @click="renameClass" :disabled="busy" class="px-3 py-2 rounded-lg text-sm bg-emerald-500 text-white">保存</button>
        <button @click="renaming = false" class="px-3 py-2 rounded-lg text-sm bg-slate-100">取消</button>
      </div>
    </div>

    <!-- 数据 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-1">数据备份与恢复</h2>
      <p class="text-xs text-slate-400 mb-3">系统每天凌晨 3:10 自动备份到服务器（保留 14 份）。这里可以随时手动导出一份存到自己电脑。</p>
      <div class="flex flex-wrap gap-2">
        <button @click="exportBackup" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">导出备份（JSON）</button>
        <button @click="importFile?.click()" class="px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">从备份恢复</button>
        <input ref="importFile" type="file" accept=".json" class="hidden" @change="onRestoreFile" />
      </div>
    </div>

    <!-- 危险区 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm border border-red-100">
      <h2 class="font-bold text-red-600 mb-1">危险操作</h2>
      <p class="text-xs text-slate-400 mb-3">这两个操作不可撤销（服务器会留快照，但需要找管理员恢复）。</p>
      <div class="flex flex-wrap gap-2">
        <button @click="clearStudents" :disabled="busy"
                class="px-4 py-2 rounded-lg text-sm bg-amber-500 text-white disabled:opacity-40">清空本班学生（保留班级）</button>
        <button @click="removeClass" :disabled="busy"
                class="px-4 py-2 rounded-lg text-sm bg-red-500 text-white disabled:opacity-40">删除整个班级</button>
      </div>
    </div>

    <!-- 关于 -->
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-2">关于</h2>
      <ul class="text-sm text-slate-500 space-y-1">
        <li>· 数据全部保存在家里这台服务器上，不上传任何第三方，无广告、无注册。</li>
        <li>· 教室大屏用同一份数据：<code class="text-xs bg-slate-100 px-1 rounded">/pet-garden/</code></li>
        <li>· 家长周报链接 7 天自动失效，只显示单个孩子。</li>
      </ul>
    </div>
  </div>
</template>
