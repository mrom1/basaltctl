// Drives a running basaltctl over the Chrome DevTools Protocol, for end-to-end checks.
// Start the app with:  node_modules\electron\dist\electron.exe . --remote-debugging-port=9333
//
//   node tests/e2e/cdp.mjs eval "<js expression>"     evaluate in the app window (awaits promises), print JSON
//   node tests/e2e/cdp.mjs nav <Page>                  click a title-bar page button ("Server", "Energy", ...)
//   node tests/e2e/cdp.mjs click <text>                click the first visible button or label starting with text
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
  // A hidden window paints no new frames, so a call that waits for one would hang: every call times out.
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => {
        waiting.delete(n)
        reject(new Error(`${method} did not answer within 15 s`))
      }, 15_000)
      waiting.set(n, (msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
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
  } else if (cmd === 'click') {
    // The first visible button or label whose text starts with arg (labels: radio choices).
    const res = await evaluate(s, `(() => {
      const want = ${JSON.stringify(arg)}
      // While the setup or the tour is open, only what they show counts; the page behind is covered.
      const scope = document.querySelector('.tour, .setup') ?? document
      const el = [...scope.querySelectorAll('button, label')].find((x) => x.offsetParent !== null && x.textContent.trim().startsWith(want))
      if (!el) return null
      el.click()
      return el.textContent.trim().slice(0, 60)
    })()`)
    if (res === null) throw new Error(`nothing to click starting with "${arg}"`)
    await new Promise((r) => setTimeout(r, 500))
    console.log(`clicked ${res}`)
  } else if (cmd === 'mouse') {
    // A real mouse click (press and release at the element's centre), with the browser's own hit testing,
    // unlike .click(): an element covered by another one does not get it. arg is a CSS selector, extra an
    // optional text the element must start with.
    const box = await evaluate(s, `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(arg)})].find((x) => x.offsetParent !== null && x.textContent.trim().startsWith(${JSON.stringify(extra ?? '')}))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.outerHTML.slice(0, 120) }
    })()`)
    if (!box) throw new Error(`no visible element ${arg} "${extra ?? ''}"`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await s.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    }
    await new Promise((r) => setTimeout(r, 500))
    console.log(`mouse at ${Math.round(box.x)},${Math.round(box.y)}; topmost there: ${box.hit}`)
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
    // No transitions: a capture mid-animation waits for frames a hidden window never paints.
    await s.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    const r = await s.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
    console.log(`saved ${arg}`)
  } else {
    throw new Error('usage: eval <js> | nav <Page> | shot <file> [basalt]')
  }
} finally {
  s.close()
}
