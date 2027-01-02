import assert from 'node:assert/strict'

export const report = (text: string) => process.stdout.write(`${text}\n`)

export const until = async (what: string, isDone: () => Promise<boolean>) => {
  const deadline = Date.now() + 45_000
  while (!await isDone()) {
    assert(Date.now() < deadline, `Gave up waiting until ${what}`)
    await Bun.sleep(100)
  }
}
