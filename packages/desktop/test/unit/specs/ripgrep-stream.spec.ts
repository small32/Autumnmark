import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'
import { registerRipgrepHandlers } from 'main_renderer/ipc/ripgrep'

const { handle, on, spawn } = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn(), spawn: vi.fn() }))
vi.mock('child_process', () => ({ spawn }))
vi.mock('electron', () => ({ ipcMain: { handle, on } }))

beforeEach(() => {
  vi.clearAllMocks()
  registerRipgrepHandlers()
})

async function runSearch(mode: 'text' | 'files', output: string) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
  spawn.mockReturnValue(child)
  const sender = Object.assign(new EventEmitter(), { id: 1, send: vi.fn(), isDestroyed: () => false })
  const start = handle.mock.calls.find(([channel]) => channel === 'mt::rg::start')?.[1]
  start({ sender }, { searchId: mode, mode, pattern: 'match', directories: ['/project'], options: {} })

  const bytes = Buffer.from(output)
  const split = bytes.indexOf(Buffer.from('前')) + 1
  const ended = once(child.stdout, 'end')
  child.stdout.write(bytes.subarray(0, split))
  child.stdout.end(bytes.subarray(split))
  await ended
  child.emit('close', 0)

  return sender.send.mock.calls.filter(([channel]) => channel === 'mt::rg::match').map(([, message]) => message.payload)
}

it('decodes split UTF-8 search snippets before calculating their match range', async() => {
  const filePath = '/project/notes.md'
  const prefix = '前🙂 '
  const match = 'match'
  const start = Buffer.byteLength(prefix)
  const records = [
    { type: 'begin', data: { path: { text: filePath } } },
    { type: 'match', data: {
      lines: { text: prefix + match + '\n' },
      line_number: 1,
      submatches: [{ start, end: start + match.length, match: { text: match } }]
    } },
    { type: 'end', data: { path: { text: filePath } } }
  ]
  const results = await runSearch('text', records.map(record => JSON.stringify(record) + '\n').join(''))

  expect(results).toMatchObject([{
    filePath,
    matches: [{ lineText: prefix + match, range: [[0, prefix.length], [0, prefix.length + match.length]] }]
  }])
})

it('keeps a UTF-8 filename intact when its output arrives across chunks', async() => {
  const pathname = '/project/前🙂.md'
  expect(await runSearch('files', pathname + '\0')).toEqual([pathname])
  expect(spawn.mock.calls[0][1]).toContain('--null')
})

it('keeps a newline in a filename distinct from the next path', async() => {
  const paths = ['/project/前🙂\nnotes.md', '/project/next.md']
  expect(await runSearch('files', paths.join('\0') + '\0')).toEqual(paths)
})

it('keeps searches with the same ID independent in different windows', () => {
  const firstChild = Object.assign(new EventEmitter(), { kill: vi.fn() })
  const secondChild = Object.assign(new EventEmitter(), { kill: vi.fn() })
  spawn.mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild)
  const first = Object.assign(new EventEmitter(), { id: 1, send: vi.fn(), isDestroyed: () => false })
  const second = Object.assign(new EventEmitter(), { id: 2, send: vi.fn(), isDestroyed: () => false })
  const start = handle.mock.calls.find(([channel]) => channel === 'mt::rg::start')?.[1]
  const cancel = on.mock.calls.find(([channel]) => channel === 'mt::rg::cancel')?.[1]
  const request = { searchId: 'shared-id', mode: 'files', pattern: '', directories: ['/project'], options: {} }

  start({ sender: first }, request)
  start({ sender: second }, request)
  try {
    cancel({ sender: first }, request.searchId)
    expect(firstChild.kill).toHaveBeenCalledOnce()
    expect(secondChild.kill).not.toHaveBeenCalled()
    expect(first.send).toHaveBeenCalledWith('mt::rg::cancelled', { searchId: request.searchId })

    firstChild.emit('close', 0)
    cancel({ sender: second }, request.searchId)
    expect(secondChild.kill).toHaveBeenCalledOnce()
    expect(second.send).toHaveBeenCalledWith('mt::rg::cancelled', { searchId: request.searchId })
  } finally {
    firstChild.emit('close', 0)
    secondChild.emit('close', 0)
  }
})
