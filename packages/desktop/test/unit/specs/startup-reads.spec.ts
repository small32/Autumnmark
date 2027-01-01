import { expect, it, vi } from 'vitest'
import { readStartupItems } from '../../../src/main/applicationState/startupReads'

it('overlaps at most three independent reads without changing tab order', async() => {
  const pending: Array<() => void> = []
  const reads = readStartupItems([1, 2, 3, 4, 5], id => new Promise<number>(resolve => {
    pending.push(() => resolve(id))
  }))
  expect(pending).toHaveLength(3)
  for (const finish of pending.splice(0).reverse()) finish()
  await vi.waitFor(() => expect(pending).toHaveLength(2))
  for (const finish of pending.reverse()) finish()
  expect(await reads).toEqual([1, 2, 3, 4, 5])
})

it('waits for staged reads before propagating the earliest error in file order', async() => {
  const started: number[] = []
  const reads = readStartupItems([1, 2, 3, 4], async id => {
    started.push(id)
    if (id === 1) await Promise.resolve()
    throw new Error('failed ' + id)
  })
  await expect(reads).rejects.toThrow('failed 1')
  expect(started).toEqual([1, 2, 3])
})
