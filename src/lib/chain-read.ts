/** A node behind the one that answered before: "block out of range", "header not found", or viem's
 * BlockNotFoundError when it returns no block at all (seen from forno on reads of the latest block). */
export function isBlockLag(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'BlockNotFoundError' || /block (?:is )?out of range|header not found|unknown block/i.test(error.message)
}

/** A load-balanced RPC may route a pinned read to a node one block behind.
 * Retry the identical read; never fall back to an older block or replay writes. */
export async function retryBlockRead<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await read() }
    catch (error) {
      if (attempt >= 4 || !isBlockLag(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
    }
  }
}
