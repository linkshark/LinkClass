<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
// 多教师协同：主账号给班级添加协作者（副班可写 / 科任只读）
import { ref, onMounted } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const { api } = useAdmin()
const toast = useToast()

const loading = ref(true)
const teachers = ref<any[]>([])
const form = ref({ username: '', password: '', displayName: '', role: 'editor' })
const busy = ref(false)

async function load() {
  loading.value = true
  try {
    const res = await api.get('/teachers')
    teachers.value = res.data.teachers || []
  } catch (e) {
    toast.error('加载协作者失败')
  } finally {
    loading.value = false
  }
}

async function create() {
  if (!form.value.username || !form.value.password) return toast.error('账号和密码都要填')
  busy.value = true
  try {
    await api.post('/teachers', form.value)
    toast.success('已添加协作者')
    form.value = { username: '', password: '', displayName: '', role: 'editor' }
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '添加失败')
  } finally {
    busy.value = false
  }
}

async function toggleRole(t: any) {
  try {
    await api.put(`/teachers/${t.id}`, { role: t.role === 'editor' ? 'viewer' : 'editor' })
    await load()
  } catch {
    toast.error('修改失败')
  }
}

async function resetPassword(t: any) {
  const pw = window.prompt(`给「${t.displayName}」设置新密码（至少 6 位）`)
  if (!pw) return
  try {
    await api.put(`/teachers/${t.id}`, { password: pw })
    toast.success('密码已重置')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '重置失败')
  }
}

async function remove(t: any) {
  if (!await confirmUi(`删除协作者「${t.displayName}」？TA 将无法再登录。`)) return
  try {
    await api.delete(`/teachers/${t.id}`)
    toast.success('已删除')
    await load()
  } catch {
    toast.error('删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="space-y-4 max-w-3xl">
    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-1">协作者账号</h2>
      <p class="text-xs text-slate-400 mb-4">
        副班/搭档可以一起加分记录（可写）；科任老师可以看情况但改不了（只读）。
        协作者用自己的账号登录，看到的是同一批班级数据；操作记录里会区分是谁做的。
      </p>

      <div v-if="loading" class="text-sm text-slate-400 py-6 text-center">加载中…</div>
      <div v-else-if="!teachers.length" class="text-sm text-slate-400 bg-slate-50 rounded-xl px-4 py-3 mb-4">
        还没有协作者。下面添加一个，把账号密码发给对方即可。
      </div>
      <div v-else class="space-y-2 mb-4">
        <div v-for="t in teachers" :key="t.id" class="flex flex-wrap items-center gap-2 border border-slate-100 rounded-xl px-3 py-2">
          <div class="flex-1 min-w-32">
            <div class="text-sm font-medium text-slate-800">{{ t.displayName }}</div>
            <div class="text-xs text-slate-400">{{ t.username }}</div>
          </div>
          <button @click="toggleRole(t)"
                  class="text-xs px-2 py-1 rounded-lg"
                  :class="t.role === 'editor' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'">
            {{ t.role === 'editor' ? '可编辑' : '只读' }}
          </button>
          <button @click="resetPassword(t)" class="text-xs px-2 py-1 rounded-lg bg-slate-100 text-slate-600">改密码</button>
          <button @click="remove(t)" class="text-xs px-2 py-1 rounded-lg bg-slate-100 text-slate-400 hover:text-red-500">删除</button>
        </div>
      </div>

      <div class="grid sm:grid-cols-2 gap-2">
        <input v-model="form.username" placeholder="登录账号（字母数字，3-20 位）" class="border rounded-lg px-3 py-2 text-sm" />
        <input v-model="form.password" type="password" placeholder="初始密码（至少 6 位）" class="border rounded-lg px-3 py-2 text-sm" />
        <input v-model="form.displayName" placeholder="显示名（如：李老师）" class="border rounded-lg px-3 py-2 text-sm" />
        <select v-model="form.role" class="border rounded-lg px-3 py-2 text-sm">
          <option value="editor">可编辑（副班/搭档）</option>
          <option value="viewer">只读（科任老师）</option>
        </select>
      </div>
      <button @click="create" :disabled="busy"
              class="mt-3 px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
        {{ busy ? '添加中…' : '添加协作者' }}
      </button>
    </div>

    <div class="bg-white rounded-2xl p-5 shadow-sm">
      <h2 class="font-bold mb-2">怎么用</h2>
      <ol class="text-sm text-slate-500 space-y-1 list-decimal list-inside">
        <li>在这里添加一个账号，把「登录地址 + 账号 + 密码」发给对方老师</li>
        <li>对方用浏览器打开地址，点右上角 🔑，选「账号登录」输入即可</li>
        <li>只读账号能看所有数据、导出报告，但加分/编辑会被拒绝并提示</li>
      </ol>
    </div>
  </div>
</template>
