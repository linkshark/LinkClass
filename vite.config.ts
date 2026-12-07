import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineConfig({
  plugins: [vue()],
  base: '/pet-garden/',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  },
  server: {
    port: 3001,
    host: true,
    // 忽略队友工作目录的文件变更，避免 dev 页面误触发整页 reload
    watch: {
      ignored: ['**/deploy/**', '**/docs/**', '**/assets/**', '**/scripts/**', '**/server/pet-garden.db*']
    },
    proxy: {
      // WebSocket 实时同步：dev 下透传 Upgrade 头（服务端 path 本身含 /pet-garden 前缀，不 rewrite）
      '/pet-garden/socket.io': {
        target: 'http://localhost:3002',
        ws: true,
        changeOrigin: true
      },
      '/pet-garden/api': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/pet-garden/, '')
      }
    }
    // 注意：dev 下不要给模块响应加 Cache-Control immutable，否则源码改动浏览器 1 年内不更新
    // 生产构建产物由 Express/nginx 托管，哈希文件名天然可长缓存
  },
  // 构建配置 - 静态资源添加 hash
  build: {
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          const info = assetInfo.name.split('.')
          const ext = info[info.length - 1]
          if (/\.(png|jpe?g|gif|svg|webp|ico)$/i.test(assetInfo.name)) {
            return `assets/images/[name]-[hash][extname]`
          }
          return `assets/[name]-[hash][extname]`
        }
      }
    }
  }
})