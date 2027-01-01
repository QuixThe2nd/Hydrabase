const cleanups: (() => unknown)[] = []
export const atEnd = (cleanup: () => unknown) => { cleanups.push(cleanup) }
export const cleanUp = async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() }
