const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The account lock must already be held before waiting for a bridge slot.
// Bound the complete flush + durable commit + acknowledgement, not just fetch().
export function departures(limit = 4) {
  const queue = []
  let running = 0
  return {
    // A new socket can finish authentication before the previous close event
    // reaches the worker. This wait never takes ownership of a live session.
    reconnectWindow: () => wait(300),
    async scheduleDeparture(flush) {
      if (running < limit) running++
      else await new Promise((resolve) => queue.push(resolve))
      try {
        return await flush()
      } finally {
        if (queue.length) queue.shift()()
        else running--
      }
    },
    async departureRead(readFrozen, waitForLeave = false) {
      // ServerLeave may temporarily own the player object between native
      // logout and removal of the grant. Only re-query the identical
      // session + fence. Never retry a write, ack or validation conflict.
      // An empty world can enter idle ticks before the last group of
      // disconnects is processed. Local departures only poll receipts.
      for (const delay of waitForLeave ? [80, 240, 600, 1000, 1600, 2000] : [80, 240, 600]) {
        try {
          const result = await readFrozen()
          if (!waitForLeave || result?.waiting !== true) return result
        } catch (error) {
          if (error.status !== 409) throw error
        }
        await wait(delay)
      }
      return readFrozen()
    },
  }
}
