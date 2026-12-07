// 全局确认弹窗：替代 window.confirm（原生弹窗样式丑、不可定制、还会阻塞自动化）
// 用法：const ok = await confirm({ title, message, confirmText, danger })
import { ref } from 'vue'

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

const current = ref<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null)

export function confirm(options: ConfirmOptions | string): Promise<boolean> {
  const opts: ConfirmOptions = typeof options === 'string' ? { message: options } : options
  return new Promise((resolve) => {
    current.value = { ...opts, resolve }
  })
}

export function useConfirmState() {
  return {
    current,
    settle(value: boolean) {
      const c = current.value
      current.value = null
      if (c) c.resolve(value)
    }
  }
}
