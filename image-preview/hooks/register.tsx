import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Preview } from '../types'

const previews = atom({ plugin: 'image-preview', key: 'previews' } as const, [])
const dir = atom({ plugin: 'image-preview', key: 'dir' } as const, null)
const isHidden = atom({ plugin: 'image-preview', key: 'isHidden' } as const, false)

const MAX_COLUMNS = 40
const MAX_ROWS = 12
const THUMB_PX = 640
let serial = 0
const IMAGE_PATH = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i

// The engine puts `[Image #N]` in the draft for each pasted image.
export const imageIds = (text: string) => [...text.matchAll(/\[Image #(\d+)\]/g)].map(m => Number(m[1]))

// Terminal cells are about twice as tall as wide; fit the picture's shape inside the box.
export const cellsFor = (width: number, height: number) => {
  const aspect = width / height
  let rows = MAX_ROWS
  let columns = Math.round(rows * 2 * aspect)
  if (columns > MAX_COLUMNS) {
    columns = MAX_COLUMNS
    rows = Math.max(1, Math.round(columns / (2 * aspect)))
  }

  return { columns: Math.max(1, columns), rows }
}

export const sizeFrom = (sipsOut: string) => {
  const width = Number(/pixelWidth: (\d+)/.exec(sipsOut)?.[1])
  const height = Number(/pixelHeight: (\d+)/.exec(sipsOut)?.[1])

  return width > 0 && height > 0 ? { width, height } : null
}

const workDir = async ($: EngineInterface) => {
  const known = await read($, dir)
  if (known !== null) {
    return known
  }
  const { exitCode, stdout } = await $.process.run(['mktemp', '-d', '-t', 'claude-image-preview'], { timeoutMs: 3000 })
  if (exitCode !== 0) {
    return null
  }
  const made = stdout.trim()
  await update($, dir, () => made)

  return made
}

// macOS: write the clipboard's picture to a file; fails when the clipboard holds none.
const saveClipboard = async ($: EngineInterface, out: string) => {
  const { exitCode } = await $.process.run(
    [
      'osascript',
      '-e', 'set d to (the clipboard as «class PNGf»)',
      '-e', `set h to open for access (POSIX file "${out}") with write permission`,
      '-e', 'set eof h to 0',
      '-e', 'write d to h',
      '-e', 'close access h',
    ],
    { timeoutMs: 5000 },
  )

  return exitCode === 0
}

// A small PNG the terminal reads itself, from the clipboard or a dropped file.
const capture = async ($: EngineInterface, id: number, droppedPath: string | null): Promise<Preview | null> => {
  try {
    const base = await workDir($)
    if (base === null) {
      return null
    }
    serial += 1
    const stamp = `${serial}-${Math.random().toString(36).slice(2, 8)}`
    const source = droppedPath ?? `${base}/clip-${id}-${stamp}.png`
    if (droppedPath === null && !(await saveClipboard($, source))) {
      return null
    }
    const path = `${base}/preview-${id}-${stamp}.png`
    const thumb = await $.process.run(['sips', '-s', 'format', 'png', '-Z', String(THUMB_PX), source, '--out', path], { timeoutMs: 10000 })
    if (thumb.exitCode !== 0) {
      return null
    }
    const info = await $.process.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', path], { timeoutMs: 5000 })
    const size = sizeFrom(info.stdout)

    return size === null ? null : { id, path, ...size }
  } catch {
    return null
  }
}

export const register: Register = on => {
  // A dropped file arrives as its path before the engine turns it into `[Image #N]`.
  let dropped: string | null = null
  let capturing = new Set<number>()

  on('prompt.edit', async ($, e, next) => {
    const pasted = e.inputText.trim().replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ')
    if (pasted.startsWith('/') && IMAGE_PATH.test(pasted)) {
      dropped = pasted
    }

    return next(e)
  })

  on('prompt.change', async ($, e, next) => {
    const result = await next(e)
    const ids = imageIds(e.text)
    const shown = await read($, previews)
    const kept = shown.filter(p => ids.includes(p.id))
    if (kept.length !== shown.length) {
      await update($, previews, () => kept)
    }

    // Only a fresh paste reads the clipboard; a recalled draft's images are long gone from it.
    const isFresh = e.origin.kind !== 'history' && e.origin.kind !== 'undo' && e.origin.kind !== 'plugin'
    const fresh = ids.filter(id => !kept.some(p => p.id === id) && !capturing.has(id))
    if (isFresh) {
      for (const id of fresh) {
        capturing.add(id)
        const from = dropped
        dropped = null
        const preview = await capture($, id, from)
        capturing.delete(id)
        if (preview !== null) {
          await update($, previews, list => [...list.filter(p => p.id !== id), preview].sort((a, b) => a.id - b.id))
          await update($, isHidden, () => false)
        }
      }
    }

    return result
  })

  on('prompt.submit', async ($, e, next) => {
    await update($, previews, () => [])
    dropped = null
    capturing = new Set()

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, previews)
    if (e.props.hasSurvey || list.length === 0 || (await read($, isHidden))) {
      return next(e)
    }

    const { Box, Button, Image, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          {list.map(p => {
            const { columns, rows } = cellsFor(p.width, p.height)

            return (
              <Box key={`image-${p.id}`} flexDirection="column">
                {Image === undefined ? null : (
                  <Image source={{ file: p.path, format: 'png' }} columns={columns} rows={rows} alt={`[Image #${p.id}] ${p.width}×${p.height}`} />
                )}
                <Text dimColor>[Image #{p.id}]</Text>
              </Box>
            )
          })}
        </Box>
        <Button key="hide" label="Hide previews" onPress={() => update($, isHidden, () => true)} />
      </Box>
    )
  })
}
