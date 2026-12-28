import { defineConfig, type Connect } from 'vite'
import react from '@vitejs/plugin-react'

const backend = `http://127.0.0.1:${Number(process.env.BACKEND_PORT ?? 8000)}`
const local = {
  host: '127.0.0.1',
  strictPort: true,
  allowedHosts: ['127.0.0.1'],
  cors: false,
  headers: { 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "frame-ancestors 'none'" },
}

// Vite 默认允许所有 IP 及 *.localhost。只转发开发站点自身的 Host 和 Origin。
function guard({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use((req, res, next) => {
    if (
      req.socket.remoteAddress === '127.0.0.1' &&
      req.headers.host === `127.0.0.1:${req.socket.localPort}`
    ) {
      return next()
    }
    res.writeHead(403, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ detail: '只允许本机访问' }))
  })
}

export default defineConfig({
  appType: 'mpa',
  plugins: [react(), { name: 'local-only', configureServer: guard, configurePreviewServer: guard }],
  server: {
    ...local,
    port: Number(process.env.XINGYA_VITE_PORT ?? 5173),
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,sqlite3,sqlite3-*}', '**/.git/**', '**/.vision-private/**'] },
    proxy: {
      '^/multi/(?:query|image|identify|confirm|visibility)(?:[?]|$)': { target: backend, changeOrigin: false },
      '^/notebook/(?:overview|list|review|delete|stem|record|animation)(?:[?]|$)': { target: backend, changeOrigin: false },
      '^/question/(?:query|save|regenerate)(?:[?]|$)': { target: backend, changeOrigin: false },
      '^/upload(?:/(?:query|identify|delete))?(?:[?]|$)': { target: backend, changeOrigin: false },
    },
  },
  preview: local,
})
