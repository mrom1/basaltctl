// Drives a running BasaltDeck over the Chrome DevTools Protocol, for end-to-end checks.
// Start the app with:  node_modules\electron\dist\electron.exe . --remote-debugging-port=9333
//
//   node tests/e2e/cdp.mjs eval "<js expression>"     evaluate in the app window (awaits promises), print JSON
//   node tests/e2e/cdp.mjs nav <Page>                  click a title-bar page button ("Server", "Energy", ...)
//   node tests/e2e/cdp.mjs shot <file.png> [target]    screenshot the app window, or the Basalt page view ("basalt")
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9333'
const [cmd, arg, extra] = process.argv.slice(2)

async function target(kind) {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const pages = list.filter((t) => t.type === 'page')
  const pick = kind === 'basalt' ? pages.find((t) => t.url.startsWith('http://127.0.0.1')) : pages.find((t) => !t.url.startsWith('http://127.0.0.1') && !t.url.startsWith('devtools'))
  if (!pick) throw new Error(`no ${kind ?? 'app'} target among: ${pages.map((p) => p.url).join(', ')}`)
  return pick.webSocketDebuggerUrl
}

async function session(url) {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let id = 0
  const waiting = new Map()
  const events = []
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg)
      waiting.delete(msg.id)
    } else if (msg.method) {
      events.push(msg)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id
      waiting.set(n, resolve)
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  return { send, events, close: () => ws.close() }
}

async function evaluate(s, expression) {
  const r = await s.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}

const s = await session(await target(cmd === 'shot' ? extra : undefined))
try {
  if (cmd === 'eval') {
    console.log(JSON.stringify(await evaluate(s, arg), null, 2))
  } else if (cmd === 'nav') {
    const ok = await evaluate(s, `(() => { const b = [...document.querySelectorAll('.nav button')].find((x) => x.textContent.trim() === ${JSON.stringify(arg)}); if (!b) return false; b.click(); return true })()`)
    if (!ok) throw new Error(`no page button "${arg}"`)
    await new Promise((r) => setTimeout(r, 600))
    console.log(`on ${arg}`)
  } else if (cmd === 'errors') {
    // Reload the window and report what goes wrong while it starts.
    await s.send('Runtime.enable')
    await s.send('Log.enable')
    await s.send('Page.reload', { ignoreCache: true })
    await new Promise((r) => setTimeout(r, 4000))
    for (const e of s.events) {
      if (e.method === 'Runtime.exceptionThrown') console.log('EXCEPTION', e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text)
      if (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type)) console.log(e.params.type.toUpperCase(), e.params.args.map((a) => a.value ?? a.description).join(' '))
      if (e.method === 'Log.entryAdded' && e.params.entry.level !== 'verbose') console.log('LOG', e.params.entry.level, e.params.entry.text)
    }
    console.log('root html length:', await evaluate(s, "document.getElementById('root').innerHTML.length"))
  } else if (cmd === 'shot') {
    const r = await s.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
    console.log(`saved ${arg}`)
  } else {
    throw new Error('usage: eval <js> | nav <Page> | shot <file> [basalt]')
  }
} finally {
  s.close()
}
