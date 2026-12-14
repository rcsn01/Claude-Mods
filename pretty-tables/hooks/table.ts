// Pure parsing and layout for markdown tables: no `$`, so tests call it directly.

export type Align = 'left' | 'right' | 'center'

export type Style = {
  bold?: boolean
  italic?: boolean
  strike?: boolean
  code?: boolean
  link?: boolean
  dim?: boolean
}

/** A run of text drawn in one style. `\n` alone is a hard line break. */
export type Span = Style & { text: string }

export type Cell = Span[]

export type Table = { header: Cell[]; aligns: Align[]; rows: Cell[][] }

export type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'table'; table: Table }

/** One drawn line: the spans of one `Text` row. */
export type Line = Span[]

// ---------------------------------------------------------------------------
// Splitting a reply into markdown and tables

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const DELIMITER_CELL = /^:?-+:?$/

/** The cells of a table row, GFM style: `\|` is a literal pipe. */
export function splitRow(line: string): string[] | null {
  let s = line.trim()
  if (!s.includes('|')) return null
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)

  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\' && s[i + 1] === '|') {
      cur += '\\|'
      i++
    } else if (c === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += c
    }
  }
  cells.push(cur.trim())

  return cells
}

function alignOf(cell: string): Align {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  return 'left'
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

/**
 * Cuts markdown into runs of plain markdown and the top-level tables in it.
 * Tables inside fenced code, quotes or indented (list) blocks stay markdown.
 */
export function segment(text: string): Segment[] {
  const lines = text.split('\n')
  const out: Segment[] = []
  let buf: string[] = []
  let fence: string | null = null

  const flush = () => {
    const md = buf.join('\n').replace(/^\n+|\n+$/g, '')
    if (md.trim() !== '') out.push({ kind: 'markdown', text: md })
    buf = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const open = FENCE.exec(line)
    const mark = open?.[1] ?? ''

    if (fence !== null) {
      buf.push(line)
      const rest = line.trim()
      if (
        open !== null &&
        mark.charAt(0) === fence.charAt(0) &&
        mark.length >= fence.length &&
        rest === mark
      ) {
        fence = null
      }
      continue
    }

    if (open !== null) {
      fence = mark
      buf.push(line)
      continue
    }

    const header = indentOf(line) < 2 ? splitRow(line) : null
    const below = lines[i + 1]
    const delimiter =
      header !== null && below !== undefined && indentOf(below) < 2 ? splitRow(below) : null

    if (
      header !== null &&
      delimiter !== null &&
      delimiter.length === header.length &&
      delimiter.every(cell => DELIMITER_CELL.test(cell))
    ) {
      flush()
      const width = header.length
      const rows: Cell[][] = []
      let j = i + 2
      for (; j < lines.length; j++) {
        const row = lines[j] ?? ''
        if (row.trim() === '') break
        const cells = splitRow(row)
        if (cells === null) break
        const fitted = cells.slice(0, width)
        while (fitted.length < width) fitted.push('')
        rows.push(fitted.map(inline))
      }
      out.push({
        kind: 'table',
        table: {
          header: header.map(inline),
          aligns: delimiter.map(alignOf),
          rows,
        },
      })
      i = j - 1
      continue
    }

    buf.push(line)
  }

  flush()

  return out
}

// ---------------------------------------------------------------------------
// Inline markdown inside a cell

const PUNCT = /[!-/:-@[-`{-~]/
const WORD = /[\p{L}\p{N}]/u
const LINK = /^\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/
const BREAK = /^<br\s*\/?>/i

/** A cell's inline markdown as styled spans: bold, italic, strike, code, links, `<br>`. */
export function inline(src: string): Cell {
  const spans: Span[] = []
  let bold = false
  let italic = false
  let strike = false
  let cur = ''

  const push = () => {
    if (cur === '') return
    spans.push(styled(cur, { bold, italic, strike }))
    cur = ''
  }

  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const rest = src.slice(i)

    if (c === '\\' && i + 1 < src.length && PUNCT.test(src.charAt(i + 1))) {
      cur += src[i + 1]
      i++
      continue
    }

    if (c === '`') {
      let run = 1
      while (src[i + run] === '`') run++
      const ticks = '`'.repeat(run)
      const close = src.indexOf(ticks, i + run)
      if (close >= 0) {
        push()
        let code = src.slice(i + run, close)
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1)
        }
        spans.push(styled(code.replace(/\\\|/g, '|'), { bold, italic, strike, code: true }))
        i = close + run - 1
      } else {
        cur += ticks
        i += run - 1
      }
      continue
    }

    const link = LINK.exec(rest)
    if (link !== null) {
      push()
      spans.push(styled(link[1] || link[2] || '', { bold, italic, strike, link: true }))
      i += link[0].length - 1
      continue
    }

    const br = BREAK.exec(rest)
    if (br !== null) {
      push()
      spans.push({ text: '\n' })
      i += br[0].length - 1
      continue
    }

    if (rest.startsWith('**') || rest.startsWith('__')) {
      const mark = rest.slice(0, 2)
      if (bold || src.indexOf(mark, i + 2) > i + 2) {
        push()
        bold = !bold
        i++
        continue
      }
    }

    if (rest.startsWith('~~')) {
      if (strike || src.indexOf('~~', i + 2) > i + 2) {
        push()
        strike = !strike
        i++
        continue
      }
    }

    if (c === '*' || c === '_') {
      const before = src[i - 1] ?? ' '
      const after = src[i + 1] ?? ' '
      const inWord = c === '_' && WORD.test(before) && WORD.test(after)
      const opens = !italic && after !== ' ' && src.indexOf(c, i + 1) > i + 1
      const closes = italic && before !== ' '
      if (!inWord && (opens || closes)) {
        push()
        italic = !italic
        continue
      }
    }

    cur += c
  }

  push()

  return spans
}

function styled(text: string, style: Style): Span {
  const span: Span = { text }
  for (const [k, v] of Object.entries(style) as [keyof Style, boolean | undefined][]) {
    if (v) span[k] = true
  }
  return span
}

// ---------------------------------------------------------------------------
// Terminal cell widths

function charWidth(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x231a || cp === 0x231b ||
    (cp >= 0x23e9 && cp <= 0x23ec) ||
    cp === 0x23f0 || cp === 0x23f3 ||
    (cp >= 0x25fd && cp <= 0x25fe) ||
    (cp >= 0x2614 && cp <= 0x2615) ||
    (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f || cp === 0x2693 || cp === 0x26a1 ||
    (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x26bd && cp <= 0x26be) ||
    (cp >= 0x26c4 && cp <= 0x26c5) ||
    cp === 0x26ce || cp === 0x26d4 || cp === 0x26ea ||
    (cp >= 0x26f2 && cp <= 0x26f3) ||
    cp === 0x26f5 || cp === 0x26fa || cp === 0x26fd ||
    cp === 0x2705 ||
    (cp >= 0x270a && cp <= 0x270b) ||
    cp === 0x2728 || cp === 0x274c || cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) ||
    cp === 0x2757 ||
    (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 || cp === 0x27bf ||
    (cp >= 0x2b1b && cp <= 0x2b1c) ||
    cp === 0x2b50 || cp === 0x2b55 ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

/** Cells a string takes in a terminal. */
export function width(s: string): number {
  let w = 0
  for (const ch of s) w += charWidth(ch.codePointAt(0) ?? 0)
  return w
}

// ---------------------------------------------------------------------------
// Wrapping a cell to a width

/** A cell's spans laid into lines no wider than `max`, words kept whole where they fit. */
export function wrap(cell: Cell, max: number): Line[] {
  const lines: Line[] = [[]]
  let used = 0
  let pendingSpace: Span | null = null

  const add = (span: Span) => {
    lines[lines.length - 1]?.push(span)
    used += width(span.text)
  }
  const newline = () => {
    lines.push([])
    used = 0
    pendingSpace = null
  }

  for (const span of cell) {
    if (span.text === '\n') {
      newline()
      continue
    }
    for (const tok of span.text.match(/\s+|\S+/g) ?? []) {
      if (/^\s/.test(tok)) {
        if (used > 0) pendingSpace = { ...span, text: ' ' }
        continue
      }
      const space: number = pendingSpace !== null ? 1 : 0
      const w = width(tok)
      if (used + space + w <= max) {
        if (pendingSpace !== null) add(pendingSpace)
        pendingSpace = null
        add({ ...span, text: tok })
        continue
      }
      if (w <= max) {
        newline()
        add({ ...span, text: tok })
        continue
      }
      // A word longer than the column: break it across lines.
      if (pendingSpace !== null && used + 1 < max) add(pendingSpace)
      pendingSpace = null
      let chunk = ''
      for (const ch of tok) {
        const cw = width(ch)
        if (used + width(chunk) + cw > max) {
          if (chunk !== '') add({ ...span, text: chunk })
          chunk = ''
          newline()
        }
        chunk += ch
      }
      if (chunk !== '') add({ ...span, text: chunk })
    }
  }

  return lines
}

function cellText(cell: Cell): string {
  return cell.map(s => s.text).join('')
}

function naturalWidth(cell: Cell): number {
  return Math.max(0, ...cellText(cell).split('\n').map(width))
}

function longestWord(cell: Cell): number {
  return Math.max(0, ...(cellText(cell).match(/\S+/g) ?? []).map(width))
}

// ---------------------------------------------------------------------------
// Layout

const MIN_COLUMN = 4
const SOFT_MIN_COLUMN = 10

/**
 * The column widths of a grid that fits `room` cells, or null when even
 * narrow columns would not fit and the table should be drawn as cards.
 */
export function fitColumns(table: Table, room: number): number[] | null {
  const n = table.header.length
  const all = [table.header, ...table.rows]
  const natural = Array.from({ length: n }, (_, c) =>
    Math.max(1, ...all.map(row => naturalWidth(row[c] ?? []))),
  )
  const budget = room - (3 * n + 1)
  const total = natural.reduce((a, b) => a + b, 0)
  if (total <= budget) return natural

  // A column may shrink to its longest word, capped so one long word does not
  // pin it wide, and never below a few cells.
  const floor = natural.map((w, c) =>
    Math.min(w, Math.max(MIN_COLUMN, Math.min(SOFT_MIN_COLUMN, ...all.map(row => longestWord(row[c] ?? []))))),
  )
  if (floor.reduce((a, b) => a + b, 0) > budget) return null

  // Shave the widest column, one cell at a time, until the grid fits.
  const widths = [...natural]
  let excess = total - budget
  while (excess > 0) {
    let pick = -1
    for (let c = 0; c < n; c++) {
      const w = widths[c] ?? 0
      if (w > (floor[c] ?? 0) && (pick < 0 || w > (widths[pick] ?? 0))) pick = c
    }
    if (pick < 0) return null
    widths[pick] = (widths[pick] ?? 1) - 1
    excess--
  }
  return widths
}

const BORDER: Style = { dim: true }

function pad(line: Line, w: number, align: Align, extra: Style): Line {
  const used = line.reduce((a, s) => a + width(s.text), 0)
  const gap = Math.max(0, w - used)
  const left = align === 'right' ? gap : align === 'center' ? Math.floor(gap / 2) : 0
  const right = gap - left
  const out: Line = []
  if (left > 0) out.push({ text: ' '.repeat(left) })
  for (const s of line) out.push({ ...s, ...extra })
  if (right > 0) out.push({ text: ' '.repeat(right) })
  return out
}

function rule(widths: number[], l: string, m: string, r: string): Line {
  return [{ ...BORDER, text: l + widths.map(w => '─'.repeat(w + 2)).join(m) + r }]
}

function gridRow(cells: Cell[], widths: number[], aligns: Align[], extra: Style): Line[] {
  const wrapped = cells.map((cell, c) => wrap(cell, widths[c] ?? 1))
  const height = Math.max(1, ...wrapped.map(w => w.length))
  const out: Line[] = []
  for (let r = 0; r < height; r++) {
    const line: Line = [{ ...BORDER, text: '│ ' }]
    wrapped.forEach((cellLines, c) => {
      if (c > 0) line.push({ ...BORDER, text: ' │ ' })
      line.push(...pad(cellLines[r] ?? [], widths[c] ?? 1, aligns[c] ?? 'left', extra))
    })
    line.push({ ...BORDER, text: ' │' })
    out.push(line)
  }
  return out
}

/** A table as box-drawn grid lines, or as one card per row when the room is too narrow. */
export function layout(table: Table, room: number): Line[] {
  const widths = fitColumns(table, room)
  if (widths === null) return cards(table, room)

  const header = gridRow(table.header, widths, table.aligns, { bold: true })
  const body = table.rows.map(row => gridRow(row, widths, table.aligns, {}))
  const isTall = body.some(lines => lines.length > 1)

  const out: Line[] = [rule(widths, '┌', '┬', '┐'), ...header, rule(widths, '├', '┼', '┤')]
  body.forEach((lines, i) => {
    if (i > 0 && isTall) out.push(rule(widths, '├', '┼', '┤'))
    out.push(...lines)
  })
  out.push(rule(widths, '└', '┴', '┘'))
  return out
}

/** Each row as `label  value` lines under a thin rule: for tables too wide to grid. */
export function cards(table: Table, room: number): Line[] {
  const labels = table.header.map(cell => cellText(cell).replace(/\n/g, ' '))
  const labelWidth = Math.min(Math.max(0, ...labels.map(width)), Math.max(6, Math.floor(room / 3)))
  const valueWidth = Math.max(8, room - labelWidth - 2)
  const out: Line[] = []

  table.rows.forEach(row => {
    out.push([{ ...BORDER, text: '─'.repeat(Math.max(4, Math.min(room, labelWidth + 2 + valueWidth))) }])
    row.forEach((cell, c) => {
      const label = wrap([{ text: labels[c] ?? '' }], labelWidth)
      const value = wrap(cell, valueWidth)
      const height = Math.max(label.length, value.length)
      for (let r = 0; r < height; r++) {
        out.push([
          ...pad(label[r] ?? [], labelWidth, 'left', { bold: true }),
          { text: '  ' },
          ...(value[r] ?? []),
        ])
      }
    })
  })
  out.push([{ ...BORDER, text: '─'.repeat(Math.max(4, Math.min(room, labelWidth + 2 + valueWidth))) }])
  return out
}
