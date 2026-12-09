<script setup lang="ts">
// 全局外壳：确认弹窗 + 登录态提示（登录过期等）
import { watch, onBeforeUnmount } from 'vue'
import ConfirmHost from '@/components/ConfirmHost.vue'
import { RouterView } from 'vue-router'
import { useAuth } from '@/composables/useAuth'

const { authNotice, clearAuthNotice } = useAuth()
let noticeTimer: number | undefined

// 登录过期等提示：显示 4 秒后自动消失，也可手动关闭
watch(authNotice, (v) => {
  if (noticeTimer) { window.clearTimeout(noticeTimer); noticeTimer = undefined }
  if (v) noticeTimer = window.setTimeout(() => { clearAuthNotice() }, 4000)
})

onBeforeUnmount(() => {
  if (noticeTimer) window.clearTimeout(noticeTimer)
})
</script>

<template>
  <ConfirmHost />
  <RouterView />

  <!-- 登录态提示（如登录已过期） -->
  <Transition name="fade">
    <div
      v-if="authNotice"
      class="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-md w-[92vw] px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm shadow-lg flex items-start gap-2"
    >
      <span class="flex-1">{{ authNotice }}</span>
      <button class="text-amber-500 hover:text-amber-700 shrink-0" @click="clearAuthNotice">✕</button>
    </div>
  </Transition>
</template>