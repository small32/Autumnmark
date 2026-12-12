// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  CloseCoordinator,
  WindowCloseCanceled,
  type ClosePorts
} from '../../../src/main/applicationState/closeCoordinator'
import { closeSessionWindow, finishSession } from '../../../src/shared/applicationState/session'
import { createDefaultLayout } from '../../../src/shared/applicationState/defaults'
import type { SessionState, WindowSnapshot } from '../../../src/shared/types/applicationState'

const snapshot = (id: string, dirty = true): WindowSnapshot => ({
  id,
  updatedAtMs: 1,
  lastActivatedAtMs: 1,
  workspace: null,
  geometry: {
    normalBounds: { x: 0, y: 0, width: 1200, height: 800 },
    maximized: false,
    displayId: null
  },
  layout: createDefaultLayout(),
  projectView: { roots: [] },
  activeDocumentId: id,
  documents: [
    {
      id,
      title: id,
      readOnly: false,
      resource: { kind: 'untitled' },
      content: dirty ? { kind: 'recovery', contentRevision: 1 } : { kind: 'empty' },
      view: null,
      saveFormat: {
        encoding: { encoding: 'utf8', isBom: false },
        lineEnding: 'lf',
        adjustLineEndingOnSave: false,
        trimTrailingNewline: 2
      }
    }
  ]
})

const setup = (snapshots = [snapshot('a'), snapshot('b')]) => {
  let session: SessionState = {
    id: 'session',
    lifecycle: 'running',
    windows: snapshots,
    activeWindowId: snapshots.at(-1)?.id ?? null,
    lastWindow: null
  }
  const events: string[] = []
  const ports: ClosePorts = {
    getSession: () => session,
    checkpoint: vi.fn<ClosePorts['checkpoint']>(async(id) => {
      events.push(`checkpoint:${id}`)
      const window = session.windows.find((entry) => entry.id === id)
      if (!window) throw new Error('Window no longer exists')
      return structuredClone(window)
    }),
    commit: vi.fn<ClosePorts['commit']>(async(prepared, windowId) => {
      const current = windowId
        ? session.windows.filter((window) => window.id === windowId)
        : session.windows
      if (
        current.length !== prepared.length ||
        current.some(
          (window) =>
            JSON.stringify(window.documents) !==
            JSON.stringify(prepared.find((entry) => entry.id === window.id)?.documents)
        )
      )
        return false
      events.push('commit')
      session = windowId ? closeSessionWindow(session, windowId) : finishSession(session)
      return true
    }),
    destroy: vi.fn(async(id) => {
      events.push(`destroy:${id}`)
    })
  }
  return { ports, events, coordinator: new CloseCoordinator(ports), session: () => session }
}

describe('close preparation and commit ordering', () => {
  it('does not interpret a missing window identity as an application quit', async() => {
    const { ports, coordinator } = setup()
    await expect(coordinator.closeWindow('')).rejects.toThrow(/identity/i)
    expect(ports.checkpoint).not.toHaveBeenCalled()
    expect(ports.commit).not.toHaveBeenCalled()
  })

  it('commits the drafts for all windows before destroying any window', async() => {
    const { coordinator, session, events } = setup()
    await coordinator.quit()
    expect(session().lifecycle).toBe('closed')
    expect(session().windows.map(window => window.id)).toEqual(['a', 'b'])
    for (const window of session().windows) {
      expect(window.documents).toMatchObject([{ content: { kind: 'recovery' } }])
    }
    expect(events).toEqual([
      'checkpoint:a', 'checkpoint:b', 'checkpoint:a', 'checkpoint:b', 'commit', 'destroy:a', 'destroy:b'
    ])
  })

  it('closes only the requested window', async() => {
    const { coordinator, session, events } = setup()
    await coordinator.closeWindow('a')
    expect(session().windows.map(window => window.id)).toEqual(['b'])
    expect(events).toEqual(['checkpoint:a', 'commit', 'destroy:a'])
  })

  it('keeps windows open when the recovery commit fails', async() => {
    const { ports, coordinator } = setup()
    vi.mocked(ports.commit).mockRejectedValue(new Error('disk full'))
    await expect(coordinator.quit()).rejects.toThrow('disk full')
    expect(ports.destroy).not.toHaveBeenCalled()
  })

  it('retries after a renderer cannot finish a checkpoint', async() => {
    const { ports, coordinator } = setup([snapshot('a', false)])
    vi.mocked(ports.checkpoint).mockRejectedValueOnce(new WindowCloseCanceled())
    await coordinator.quit()
    expect(ports.commit).not.toHaveBeenCalled()
    expect(ports.destroy).not.toHaveBeenCalled()
    await coordinator.quit()
    expect(ports.destroy).toHaveBeenCalledWith('a')
  })

  it('keeps windows open if membership changes during preparation', async() => {
    const { coordinator, ports, session } = setup([snapshot('a')])
    const capture = vi.mocked(ports.checkpoint).getMockImplementation()
    if (!capture) throw new Error('Missing checkpoint fixture')
    vi.mocked(ports.checkpoint).mockImplementation(async(id, transactionId) => {
      const result = await capture(id, transactionId)
      session().windows.push(snapshot('new', false))
      return result
    })
    await coordinator.quit()
    expect(session().lifecycle).toBe('running')
    expect(ports.destroy).not.toHaveBeenCalled()
  })

  it('keeps windows open if another window changes after its checkpoint', async() => {
    const { coordinator, ports, session } = setup()
    const capture = vi.mocked(ports.checkpoint).getMockImplementation()
    if (!capture) throw new Error('Missing checkpoint fixture')
    let capturesForB = 0
    vi.mocked(ports.checkpoint).mockImplementation(async(id, transactionId) => {
      if (id === 'b' && ++capturesForB === 2)
        session().windows[0].documents[0].content = { kind: 'recovery', contentRevision: 2 }
      return capture(id, transactionId)
    })
    await coordinator.quit()
    expect(session().lifecycle).toBe('running')
    expect(ports.destroy).not.toHaveBeenCalled()
  })

  it('rejects a checkpoint from the wrong window before committing', async() => {
    const { ports, coordinator } = setup()
    vi.mocked(ports.checkpoint).mockResolvedValue(snapshot('b'))
    await expect(coordinator.closeWindow('a')).rejects.toThrow(/another window/i)
    expect(ports.commit).not.toHaveBeenCalled()
  })
})
