<script setup lang="ts">
// 全局确认弹窗宿主：挂在 App.vue 根部，任何地方 await confirm() 都会在这里弹出
import { useConfirmState } from '@/composables/useConfirm'

const { current, settle } = useConfirmState()
</script>

<template>
  <Transition name="modal">
    <div v-if="current" class="fixed inset-0 z-[300] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
         @click.self="settle(false)">
      <div class="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-6 animate-scale-in">
        <h3 class="text-lg font-bold text-slate-800 mb-2">{{ current.title || '确认操作' }}</h3>
        <p class="text-sm text-slate-600 whitespace-pre-line leading-relaxed">{{ current.message }}</p>
        <div class="flex gap-2 justify-end mt-6">
          <button @click="settle(false)"
                  class="px-4 py-2 rounded-xl text-sm bg-slate-100 text-slate-600 hover:bg-slate-200">
            {{ current.cancelText || '取消' }}
          </button>
          <button @click="settle(true)"
                  class="px-4 py-2 rounded-xl text-sm text-white"
                  :class="current.danger ? 'bg-red-500 hover:bg-red-600' : 'bg-indigo-500 hover:bg-indigo-600'">
            {{ current.confirmText || '确认' }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
