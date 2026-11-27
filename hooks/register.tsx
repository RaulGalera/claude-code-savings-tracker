import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Summary, Totals } from '../types'

// Compara lo que pagas por la suscripción con lo que te costaría tu uso real
// de Claude Code a precios de API, leyendo los transcripts de ~/.claude/projects.

const PANE = 'ahorro-suscripcion'
const DEFAULT_PRICE = 20 // USD/mes (Pro); cámbialo con /ahorro precio <n>
const PLANS: { key: string; label: string; price: number }[] = [
  { key: 'pro', label: 'Pro 20 $', price: 20 },
  { key: 'max5', label: 'Max 5x 100 $', price: 100 },
  { key: 'max20', label: 'Max 20x 200 $', price: 200 },
]
const CHUNK = 2 * 1024 * 1024
const RESCAN_MS = 60_000
const STORE_FILES = 'files-2' // cambia si cambia FileState

const EMPTY: Summary = { days: {}, models: {}, projects: {}, files: 0, isScanning: false, scannedAt: 0 }
const summary = atom({ plugin: 'ahorro-suscripcion', key: 'summary' } as const, EMPTY, {
  shape: 'summary-2',
})
const price = atom({ plugin: 'ahorro-suscripcion', key: 'price' } as const, DEFAULT_PRICE)

// ---------- precios (USD por millón de tokens) ----------

type Rates = { input: number; output: number; cacheRead: number }

function ratesFor(model: string): Rates | null {
  const m = model.toLowerCase()
  if (m.includes('fable-5-2') || m.includes('mythos-5-2')) return { input: 8, output: 40, cacheRead: 0.2 }
  if (m.includes('fable') || m.includes('mythos')) return { input: 10, output: 50, cacheRead: 1 }
  if (m.includes('opus-5-5')) return { input: 4, output: 20, cacheRead: 0.2 }
  if (m.includes('opus')) return { input: 5, output: 25, cacheRead: 0.5 }
  if (m.includes('sonnet-5-5')) return { input: 2, output: 10, cacheRead: 0.1 }
  if (m.includes('sonnet-5')) return { input: 2, output: 10, cacheRead: 0.2 }
  if (m.includes('sonnet')) return { input: 3, output: 15, cacheRead: 0.3 }
  if (m.includes('haiku-5-5')) return { input: 0.1, output: 0.5, cacheRead: 0.01 }
  if (m.includes('haiku')) return { input: 1, output: 5, cacheRead: 0.1 }
  return null
}

type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  speed?: string
}

function costOf(model: string, u: Usage): number {
  const r = ratesFor(model)
  if (!r) return 0
  const w5 = u.cache_creation?.ephemeral_5m_input_tokens
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens
  const writes =
    w5 !== undefined || w1h !== undefined
      ? (w5 ?? 0) * r.input * 1.25 + (w1h ?? 0) * r.input * 2
      : (u.cache_creation_input_tokens ?? 0) * r.input * 1.25
  const usd =
    ((u.input_tokens ?? 0) * r.input +
      (u.output_tokens ?? 0) * r.output +
      (u.cache_read_input_tokens ?? 0) * r.cacheRead +
      writes) /
    1_000_000
  return u.speed === 'fast' ? usd * 2 : usd
}

// ---------- lectura incremental de transcripts ----------

type FileState = { mtime: number; offset: number; project: string; days: Totals; models: Totals; lastIds: string[] }

function utf8Length(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

function addLine(line: string, st: FileState, seen: Set<string>) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return
  let entry: any
  try {
    entry = JSON.parse(line)
  } catch {
    return
  }
  const msg = entry?.message
  if (!msg?.usage || typeof msg.model !== 'string' || msg.model.startsWith('<')) return
  const id: string = msg.id ?? entry.uuid
  if (id) {
    if (seen.has(id)) return
    seen.add(id)
    st.lastIds.push(id)
    if (st.lastIds.length > 50) st.lastIds.shift()
  }
  const cost = costOf(msg.model, msg.usage)
  if (cost <= 0) return
  const day = typeof entry.timestamp === 'string' ? entry.timestamp.slice(0, 10) : 'desconocido'
  st.days[day] = (st.days[day] ?? 0) + cost
  st.models[msg.model] = (st.models[msg.model] ?? 0) + cost
}

async function scanFile($: any, path: string, size: number, prev: FileState | undefined, mtime: number, project: string) {
  const st: FileState =
    prev && prev.offset <= size
      ? { mtime, offset: prev.offset, project, days: { ...prev.days }, models: { ...prev.models }, lastIds: [...prev.lastIds] }
      : { mtime, offset: 0, project, days: {}, models: {}, lastIds: [] }
  const seen = new Set(st.lastIds)
  while (st.offset < size) {
    let length = Math.min(CHUNK, size - st.offset)
    let text: string = await $.fs.read(path, { offset: st.offset, length })
    let cut = text.lastIndexOf('\n')
    if (cut < 0 && st.offset + length < size) {
      length = Math.min(4 * 1024 * 1024, size - st.offset)
      text = await $.fs.read(path, { offset: st.offset, length })
      cut = text.lastIndexOf('\n')
      if (cut < 0) {
        st.offset += length // línea enorme sin uso: se salta
        continue
      }
    }
    if (cut < 0) break // última línea aún incompleta
    const body = text.slice(0, cut + 1)
    for (const line of body.split('\n')) if (line) addLine(line, st, seen)
    st.offset += utf8Length(body)
  }
  return st
}

type Found = { path: string; size: number; mtime: number; project: string }

async function walk($: any, dir: string, project: string, out: Found[]) {
  let entries: any[] = []
  try {
    entries = await $.fs.list(dir)
  } catch {
    return
  }
  for (const e of entries) {
    const p = `${dir}/${e.name}`
    if (e.kind === 'dir') await walk($, p, project || e.name, out)
    else if (e.kind === 'file' && e.name.endsWith('.jsonl')) out.push({ path: p, size: e.size, mtime: e.mtimeMs, project })
  }
}

async function projectsDir($: any): Promise<string> {
  const configDir = await $.env.get('CLAUDE_CONFIG_DIR')
  if (configDir) return `${configDir.replace(/\\/g, '/')}/projects`
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  return `${home.replace(/\\/g, '/')}/.claude/projects`
}

// ---------- formato ----------

const usd = (n: number) => `${n < 0 ? '-' : ''}${Math.abs(n).toFixed(2).replace('.', ',')} $`
const times = (n: number) => `${n.toFixed(1).replace('.', ',')}×`
const pct = (n: number) => `${Math.round(n * 100)} %`
const bar = (v: number, max: number, width = 18) => '█'.repeat(Math.max(v > 0 ? 1 : 0, Math.round((v / (max || 1)) * width)))
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const monthLabel = (k: string) => `${MONTHS[Number(k.slice(5, 7)) - 1] ?? k} ${k.slice(0, 4)}`

function modelLabel(id: string): string {
  const m = id.match(/claude-([a-z]+)-(\d+)(?:-(\d+))?/)
  if (!m || !m[1]) return id
  const name = m[1].charAt(0).toUpperCase() + m[1].slice(1)
  return m[3] && m[3].length <= 2 ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`
}

function projectLabel(dir: string): string {
  if (/-scratch-/.test(dir)) return 'Sesiones de Cowork / scratch'
  const parts = dir.replace(/^[A-Za-z]--Users-[^-]+-/, '').replace(/^Desktop-/, '')
  return parts.replace(/-/g, ' ') || dir
}

function top(t: Totals, n: number): [string, number][] {
  return Object.entries(t)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
}

type View = {
  fee: number
  months: [string, number][]
  total: number
  paid: number
  cur: string
  curCost: number
  projected: number
  today: number
  week: number
  firstDay: string
}

function viewOf(s: Summary, fee: number): View {
  const byMonth: Totals = {}
  for (const [d, v] of Object.entries(s.days))
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) byMonth[d.slice(0, 7)] = (byMonth[d.slice(0, 7)] ?? 0) + v
  const months = Object.entries(byMonth).sort((a, b) => a[0].localeCompare(b[0]))
  const total = months.reduce((n, [, v]) => n + v, 0)
  const now = new Date()
  const todayKey = now.toISOString().slice(0, 10)
  const cur = todayKey.slice(0, 7)
  const curCost = byMonth[cur] ?? 0
  const dayOfMonth = now.getUTCDate()
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
  let week = 0
  for (let i = 0; i < 7; i++) week += s.days[new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10)] ?? 0
  const firstDay = Object.keys(s.days).filter(d => /^\d{4}/.test(d)).sort()[0] ?? ''
  return {
    fee,
    months,
    total,
    paid: fee * months.length,
    cur,
    curCost,
    projected: (curCost / dayOfMonth) * daysInMonth,
    today: s.days[todayKey] ?? 0,
    week,
    firstDay,
  }
}

function verdict(apiCost: number, paid: number): string {
  const diff = paid - apiCost
  return diff >= 0
    ? `sin la suscripción te habrías ahorrado ${usd(diff)}`
    : `la suscripción te ahorra ${usd(-diff)} (${times(apiCost / Math.max(paid, 0.01))} lo que pagas)`
}

// ---------- escaneo ----------

let running: Promise<void> | null = null
let lastScan = 0

async function refresh($: any) {
  if (running) return running
  running = (async () => {
    await update($, summary, s => ({ ...s, isScanning: true }))
    try {
      const files: Found[] = []
      await walk($, await projectsDir($), '', files)
      const cache = ((await $.store.get(STORE_FILES)) ?? {}) as Record<string, FileState>
      const next: Record<string, FileState> = {}
      for (const f of files) {
        const prev = cache[f.path]
        if (prev && prev.mtime === f.mtime) {
          next[f.path] = prev
          continue
        }
        try {
          next[f.path] = await scanFile($, f.path, f.size, prev, f.mtime, f.project)
        } catch {
          if (prev) next[f.path] = prev
        }
      }
      // los transcripts que Claude Code borra se conservan en el histórico
      for (const [p, st] of Object.entries(cache)) if (!next[p]) next[p] = st
      await $.store.set(STORE_FILES, next)
      await $.store.delete('files') // formato de la versión 0.1

      const days: Totals = {}
      const models: Totals = {}
      const projects: Totals = {}
      for (const st of Object.values(next)) {
        let fileTotal = 0
        for (const [k, v] of Object.entries(st.days)) {
          days[k] = (days[k] ?? 0) + v
          fileTotal += v
        }
        for (const [k, v] of Object.entries(st.models)) models[k] = (models[k] ?? 0) + v
        const p = projectLabel(st.project)
        projects[p] = (projects[p] ?? 0) + fileTotal
      }
      const scannedAt = Date.now()
      const s: Summary = { days, models, projects, files: files.length, isScanning: false, scannedAt }
      await update($, summary, () => s)
      await showStatus($, s)
    } catch (err) {
      await update($, summary, s => ({ ...s, isScanning: false, error: String(err) }))
    } finally {
      lastScan = Date.now()
      running = null
    }
  })()
  return running
}

async function showStatus($: any, s: Summary) {
  const v = viewOf(s, await read($, price))
  $.ui.status(`💸 ${MONTHS[Number(v.cur.slice(5, 7)) - 1]}: API ${usd(v.curCost)} · ${times(v.curCost / v.fee)} tu cuota`)
}

async function setPrice($: any, value: number) {
  await $.store.set('price', value)
  await update($, price, () => value)
  await showStatus($, await read($, summary))
}

// ---------- hooks ----------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const saved = await $.store.get('price')
    if (typeof saved === 'number') await update($, price, () => saved)
    await $.command.register({
      name: 'ahorro',
      description: 'Cuánto te ahorrarías sin la suscripción · /ahorro precio 100 · /ahorro pro|max5|max20',
    })
    void refresh($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (Date.now() - lastScan > RESCAN_MS) void refresh($)
    return next(e)
  })

  on('command.run', { command: 'ahorro' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const plan = PLANS.find(p => p.key === arg)
    const m = arg.match(/^(?:precio|price)\s+([\d.,]+)/)
    if (plan || m) {
      const value = plan ? plan.price : Number((m?.[1] ?? '').replace(',', '.'))
      if (!(value > 0)) return { text: 'Precio no válido. Ejemplo: /ahorro precio 100' }
      await setPrice($, value)
      return { text: `Cuota mensual fijada en ${usd(value)}.` }
    }

    await refresh($)
    await $.ui.open({ id: PANE, title: 'Ahorro sin suscripción' })
    const s = await read($, summary)
    const v = viewOf(s, await read($, price))
    return {
      text: [
        `Cuota ${usd(v.fee)}/mes · ${s.files} transcripts`,
        `Este mes: API ${usd(v.curCost)} (previsión ${usd(v.projected)}) → ${verdict(v.curCost, v.fee)}`,
        ...v.months.map(([k, c]) => `  ${monthLabel(k)}: API ${usd(c)}`),
        `Total: pagado ${usd(v.paid)} vs API ${usd(v.total)} → ${verdict(v.total, v.paid)}`,
      ].join('\n'),
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = await read($, summary)
    const v = viewOf(s, await read($, price))
    const maxMonth = Math.max(v.fee, ...v.months.map(([, c]) => c))
    const saves = v.total > v.paid
    const modelTotal = Object.values(s.models).reduce((a, b) => a + b, 0) || 1

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text size="heading" bold>
            {MONTHS[Number(v.cur.slice(5, 7)) - 1]}: tu uso vale {usd(v.curCost)} en API
          </Text>
          <Text color={v.curCost > v.fee ? 'green' : 'red'}>
            {verdict(v.curCost, v.fee)}
          </Text>
          <Text dimColor>
            Hoy {usd(v.today)} · últimos 7 días {usd(v.week)} · previsión a fin de mes {usd(v.projected)} (
            {times(v.projected / v.fee)} la cuota)
          </Text>
        </Box>

        <Box flexDirection="column">
          <Text bold>Por mes</Text>
          {v.months.length === 0 && <Text dimColor>{s.isScanning ? 'Leyendo transcripts…' : 'Sin datos de uso.'}</Text>}
          {v.months.map(([k, c]) => (
            <Text mono>
              {monthLabel(k).padEnd(9)} <Text color={c > v.fee ? 'green' : 'red'}>{bar(c, maxMonth).padEnd(18)}</Text>{' '}
              {usd(c).padStart(9)}
            </Text>
          ))}
          <Text mono dimColor>
            {'cuota'.padEnd(9)} {bar(v.fee, maxMonth).padEnd(18)} {usd(v.fee).padStart(9)}
          </Text>
        </Box>

        <Box flexDirection="column">
          <Text bold>
            Total desde {v.firstDay || '—'}: pagado {usd(v.paid)} · API {usd(v.total)}
          </Text>
          <Text bold color={saves ? 'green' : 'red'}>
            {verdict(v.total, v.paid)}
          </Text>
        </Box>

        <Box flexDirection="column">
          <Text bold>Por modelo</Text>
          {top(s.models, 5).map(([k, c]) => (
            <Text mono>
              {modelLabel(k).padEnd(12)} {usd(c).padStart(9)} <Text dimColor>{pct(c / modelTotal)}</Text>
            </Text>
          ))}
        </Box>

        <Box flexDirection="column">
          <Text bold>Proyectos que más gastan</Text>
          {top(s.projects, 5).map(([k, c]) => (
            <Text>
              {usd(c).padStart(9)} <Text dimColor>{k}</Text>
            </Text>
          ))}
        </Box>

        <Box flexDirection="column">
          <Text dimColor>Tu plan:</Text>
          <Box flexDirection="row" gap={1}>
            {PLANS.map(p => (
              <Button
                key={p.key}
                label={p.label}
                variant={p.price === v.fee ? 'primary' : 'secondary'}
                onPress={() => setPrice($, p.price)}
              />
            ))}
            <Button key="refresh" label={s.isScanning ? 'Calculando…' : 'Actualizar'} dimColor onPress={() => refresh($)} />
          </Box>
        </Box>

        <Text dimColor>
          Estimación a precios públicos de la API, solo Claude Code (no claude.ai). El primer mes cuenta como mes completo.
          {' '}Otra cuota: /ahorro precio N
        </Text>
        {s.error && <Text color="red">{s.error}</Text>}
      </Box>
    )
  })
}
