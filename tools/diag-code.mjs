// Makes diagnostics codes for testers. Run with Node 23.6 or newer (it loads src/main/diag/code.ts directly).
//
//   node tools/diag-code.mjs keygen
//       Creates the signing key once: %APPDATA%\diag-signing\signing-key.json (keep a copy in a password
//       manager; never commit it). Prints the public key, which goes into src/main/diag/keys.ts.
//
//   node tools/diag-code.mjs make --name alex --dataset basaltctl-logs --token-env AXIOM_ALEX_TOKEN [--days 30 | --exp 2027-03-01]
//                                 [--apps basaltctl] [--url https://eu-central-1.aws.edge.axiom.co]
//       Prints a code. The token is read from an environment variable (also the Windows user variables),
//       so it never lands in the shell history. It must be an Axiom token that can only ingest into the dataset.
//
//   node tools/diag-code.mjs inspect <code>
//       Shows what a code contains (token shortened) and whether this key signed it.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DiagCodeError, generateSigningKey, keyId, makeCode, parseCode } from '../src/main/diag/code.ts'

const DEFAULT_URL = 'https://eu-central-1.aws.edge.axiom.co'
const keyPath = process.env['DIAG_SIGNING_KEY'] ?? join(process.env['APPDATA'] ?? join(homedir(), '.config'), 'diag-signing', 'signing-key.json')

function args(list) {
  const out = { _: [] }
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    if (a.startsWith('--')) out[a.slice(2)] = list[i + 1]?.startsWith('--') || list[i + 1] === undefined ? true : list[++i]
    else out._.push(a)
  }
  return out
}

function die(message) {
  console.error(message)
  process.exit(1)
}

function loadKey() {
  if (!existsSync(keyPath)) die(`No signing key at ${keyPath}. Create one with: node tools/diag-code.mjs keygen`)
  return JSON.parse(readFileSync(keyPath, 'utf8'))
}

/** An environment variable, also from the Windows user variables when this shell started before it was set. */
function envVar(name) {
  if (process.env[name]) return process.env[name]
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return out.match(/REG_(?:EXPAND_)?SZ\s+(\S+)/)?.[1] ?? null
  } catch {
    return null
  }
}

const day = (t) => new Date(t).toISOString().slice(0, 10)
const a = args(process.argv.slice(2))
const command = a._[0]

if (command === 'keygen') {
  if (existsSync(keyPath)) die(`A signing key already exists at ${keyPath}; not replacing it. Move it away first if you really want a new one.`)
  const { privateJwk, publicKey } = generateSigningKey()
  mkdirSync(dirname(keyPath), { recursive: true })
  writeFileSync(keyPath, `${JSON.stringify(privateJwk, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  console.log(`Signing key written to ${keyPath}`)
  console.log('Keep a copy in a password manager. Never commit it or put it into an app.')
  console.log(`\nPublic key (goes into the app's trusted keys):\n  ${publicKey}\nKey id: ${keyId(publicKey)}`)
} else if (command === 'make') {
  const key = loadKey()
  if (!a.name || a.name === true) die('--name <who> is required, e.g. --name alex')
  if (!a.dataset || a.dataset === true) die('--dataset <name> is required, e.g. --dataset basaltctl-logs')
  if (!a['token-env'] || a['token-env'] === true) die('--token-env <VARIABLE> is required: the environment variable holding the ingest token')
  const token = envVar(a['token-env'])
  if (!token) die(`The environment variable ${a['token-env']} is not set.`)
  const exp = typeof a.exp === 'string' ? a.exp : day(Date.now() + Number(a.days ?? 30) * 86400_000)
  try {
    const code = makeCode({
      url: typeof a.url === 'string' ? a.url : DEFAULT_URL, dataset: a.dataset, token, name: a.name,
      apps: typeof a.apps === 'string' ? a.apps.split(',').map((s) => s.trim()) : ['basaltctl'], exp, iat: day(Date.now())
    }, key)
    console.log(code)
    console.error(`\nFor ${a.name}, dataset ${a.dataset}, valid through ${exp}. Send it privately (e.g. a direct message).`)
  } catch (e) {
    die(e instanceof DiagCodeError ? `Cannot make the code: ${e.message}` : String(e))
  }
} else if (command === 'inspect') {
  const text = a._[1]
  if (!text) die('Usage: node tools/diag-code.mjs inspect <code>')
  const payload = JSON.parse(Buffer.from(text.replace(/\s+/g, '').split('.')[1] ?? '', 'base64url').toString('utf8'))
  console.log(JSON.stringify({ ...payload, token: `${String(payload.token).slice(0, 9)}…` }, null, 2))
  if (existsSync(keyPath)) {
    const key = loadKey()
    try {
      parseCode(text, { trustedKeys: [key.x], app: payload.apps?.[0] ?? '', now: Date.now() })
      console.log('Signed by this key, valid.')
    } catch (e) {
      console.log(`Not accepted: ${e.message}`)
    }
  }
} else {
  die('Usage: node tools/diag-code.mjs keygen | make --name <who> --dataset <name> --token-env <VAR> [--days N | --exp YYYY-MM-DD] | inspect <code>')
}
