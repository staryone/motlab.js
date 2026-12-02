// Runs test/browser in a headless Chromium browser (Chrome or Edge) and prints what it reports: npm run test:browser
// Set BROWSER to a browser's path to choose one. The browser is driven over the DevTools protocol with Node's own
// WebSocket, so the check needs no package of its own.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, delimiter, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const MARK = 'MOTLAB-BROWSER-TEST '
const TIMEOUT = 300_000

/** Where Chrome and Edge usually live, in the order they are tried. */
function candidates() {
  const env = process.env
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
    return roots.flatMap(r => [join(r, 'Google/Chrome/Application/chrome.exe'), join(r, 'Microsoft/Edge/Application/msedge.exe')])
  }
  if (process.platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].map(name => `/Applications/${name}.app/Contents/MacOS/${name}`)
  }
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']
  return (env.PATH ?? '').split(delimiter).flatMap(dir => names.map(name => join(dir, name)))
}

/** @param {number} ms */
const pause = ms => new Promise(done => setTimeout(done, ms))

const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
})

/**
 * Serves the project folder on a free port, for the page and the source it imports.
 * @returns {Promise<{ port: number, close: () => void }>}
 */
function serve() {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    const file = resolve(root, '.' + path)
    if (!file.startsWith(root)) return res.writeHead(403).end()
    const body = await readFile(file).catch(() => null)
    if (!body) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body)
  })
  return new Promise(done => server.listen(0, '127.0.0.1', () => {
    const address = /** @type {import('node:net').AddressInfo} */ (server.address())
    done({ port: address.port, close: () => server.close() })
  }))
}

async function main() {
  const browser = process.env.BROWSER ?? candidates().find(existsSync)
  if (!browser) throw new Error('browser-test: no Chrome or Edge found; set BROWSER to a Chromium browser\'s path')
  const server = await serve()
  const page = `http://127.0.0.1:${server.port}/test/browser/index.html`
  const profile = await mkdtemp(join(tmpdir(), 'motlab-browser-test-'))
  /** @type {import('node:child_process').ChildProcess | null} */
  let chrome = null
  try {
    const ciFlags = process.env.CI
      ? ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      : []
    chrome = spawn(browser, ['--headless=new', '--no-first-run', '--no-default-browser-check', ...ciFlags, `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' })
    // The browser writes the port it chose, and the path to talk to it, into the profile.
    let active = ''
    for (let i = 0; i < 200 && !active; i++) {
      active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
      if (!active) await pause(100)
    }
    if (!active) throw new Error('browser-test: the browser did not open its DevTools port')
    const [debugPort, debugPath] = active.trim().split(/\r?\n/)
    const report = await run(`ws://127.0.0.1:${debugPort}${debugPath}`, page)
    console.log(`Browser: ${report.browser}`)
    for (const [name, row] of Object.entries(report.results)) {
      console.log(`  ${Object.values(row).every(v => v === 'ok') ? 'ok  ' : 'FAIL'} ${name}: ${Object.entries(row).map(([k, v]) => `${k} ${v}`).join(', ')}`)
    }
    if (report.error) console.log(report.error)
    process.exitCode = report.pass ? 0 : 1
  } finally {
    chrome?.kill()
    server.close()
    // The browser lets go of its profile a moment after it closes.
    for (let i = 0; i < 20; i++) {
      try {
        await rm(profile, { recursive: true, force: true })
        break
      } catch {
        await pause(250)
      }
    }
  }
}

/**
 * Opens the page in a new tab, waits for its report on the console, then closes the browser.
 * @param {string} endpoint @param {string} url
 * @returns {Promise<{ browser: string, results: Record<string, Record<string, string>>, pass: boolean, error?: string }>}
 */
function run(endpoint, url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint)
    let id = 0
    /** @type {Map<number, (result: any) => void>} */
    const waiting = new Map()
    /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
    const send = (method, params = {}, sessionId) => new Promise(done => {
      waiting.set(++id, done)
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
    const timer = setTimeout(() => finish(new Error(`browser-test: no report within ${TIMEOUT / 1000} s`)), TIMEOUT)
    /** @param {Error | null} error @param {any} [report] */
    const finish = (error, report) => {
      clearTimeout(timer)
      send('Browser.close').catch(() => {})
      setTimeout(() => socket.close(), 200)
      if (error) reject(error)
      else resolve(report)
    }
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data))
      if (message.id && waiting.has(message.id)) {
        waiting.get(message.id)?.(message.result)
        waiting.delete(message.id)
        return
      }
      if (message.method === 'Runtime.consoleAPICalled') {
        const first = message.params.args?.[0]?.value
        if (typeof first === 'string' && first.startsWith(MARK)) finish(null, JSON.parse(first.slice(MARK.length)))
      }
      if (message.method === 'Runtime.exceptionThrown') {
        finish(new Error(`browser-test: the page threw: ${message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text}`))
      }
    })
    socket.addEventListener('error', () => finish(new Error('browser-test: lost the DevTools connection')))
    socket.addEventListener('open', async () => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      await send('Runtime.enable', {}, sessionId)
      await send('Page.navigate', { url }, sessionId)
    })
  })
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
