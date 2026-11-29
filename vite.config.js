import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import {
  REALTIME_KLINE_URL,
  REALTIME_QUOTE_URL,
  REALTIME_TENCENT_URL,
} from './src/analysis/realtimeQuote.js'

const execFileAsync = promisify(execFile)
const marketHeaders = {
  accept: 'application/json,*/*',
  'user-agent': 'Mozilla/5.0',
}

function writeJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function fetchWithCurl(url, signal) {
  const { stdout } = await execFileAsync(
    'curl',
    ['--http1.1', '-fsS', '--max-time', '4', '-A', marketHeaders['user-agent'], url],
    { signal, maxBuffer: 1024 * 1024 },
  )
  return stdout
}

async function fetchMarketText(url, signal) {
  try {
    const response = await fetch(url, {
      headers: marketHeaders,
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Upstream market request failed ${response.status}`)
    }
    return await response.text()
  } catch {
    signal.throwIfAborted()
    return fetchWithCurl(url, signal)
  }
}

async function proxyMarketJson(res, url) {
  const controller = new AbortController()
  const abortOnDisconnect = () => controller.abort()
  res.once('close', abortOnDisconnect)
  try {
    const text = await fetchMarketText(url, controller.signal)
    if (controller.signal.aborted) return

    res.statusCode = 200
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(text)
  } catch (error) {
    if (controller.signal.aborted) return
    console.error(`[etf-realtime-proxy] upstream request failed: ${url}`, error.message)
    writeJson(res, 502, {
      rc: 502,
      error: '行情代理请求失败',
    })
  } finally {
    res.off('close', abortOnDisconnect)
  }
}

function realtimeProxyPlugin() {
  return {
    name: 'etf-realtime-proxy',
    configureServer(server) {
      server.middlewares.use('/api/realtime/quote', (_req, res) =>
        proxyMarketJson(res, REALTIME_QUOTE_URL),
      )
      server.middlewares.use('/api/realtime/kline', (_req, res) =>
        proxyMarketJson(res, REALTIME_KLINE_URL),
      )
      server.middlewares.use('/api/realtime/tencent', (_req, res) =>
        proxyMarketJson(res, REALTIME_TENCENT_URL),
      )
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), realtimeProxyPlugin()],
})
