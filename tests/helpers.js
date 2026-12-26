import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** Waits until fn() is truthy and returns its value. */
export async function until(fn, ms = 3000, what = fn.toString()) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/** A folder that disappears after the test. */
export function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dahye-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
