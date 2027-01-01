// Limit simultaneous media projections and recovery decoders, including their temporary buffers.
const READ_CONCURRENCY = 3

/** Independent files can finish out of order. Tab order and the first reported failure follow the input. */
export async function readStartupItems<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += READ_CONCURRENCY) {
    const batch = await Promise.allSettled(items.slice(i, i + READ_CONCURRENCY).map(read))
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason
      results.push(result.value)
    }
  }
  return results
}
