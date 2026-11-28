/** UX walkthrough regressions, search (main side): cancellable, never rejects. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as os from 'os'
import * as fs from 'fs'
import * as path from 'path'
import { searchFiles, runSearch, cancelSearch } from '../main/ipc/file-search'

let root: string
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-arc-search-'))
  fs.mkdirSync(path.join(root, 'alpha', 'beta'), { recursive: true })
  fs.mkdirSync(path.join(root, 'alpha', 'target.d'))
  fs.writeFileSync(path.join(root, 'alpha', 'beta', 'target.txt'), 'find the needle here')
  fs.writeFileSync(path.join(root, 'top.txt'), 'NEEDLE top')
  fs.writeFileSync(path.join(root, 'other.log'), 'nothing')
  for (let d = 0; d < 30; d++) {
    const dir = path.join(root, 'many', `d${d}`)
    fs.mkdirSync(dir, { recursive: true })
    for (let f = 0; f < 40; f++) fs.writeFileSync(path.join(dir, `f${f}.dat`), `data ${d} ${f}`)
  }
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const rel = (r: Array<{ path: string }>): string[] => r.map((x) => path.relative(root, x.path)).sort()

describe('searchFiles', () => {
  it('finds files and folders by name, files by content', async () => {
    expect(rel(await searchFiles(root, 'target*', '', 500))).toEqual(
      [path.join('alpha', 'beta', 'target.txt'), path.join('alpha', 'target.d')].sort()
    )
    expect(rel(await searchFiles(root, '*', 'needle', 500))).toEqual(
      [path.join('alpha', 'beta', 'target.txt'), 'top.txt'].sort()
    )
  })

  it('stops at maxResults — asking for one more than shown reveals "there is more"', async () => {
    expect(await searchFiles(root, '*.dat', '', 51)).toHaveLength(51)
  })

  it('a cancelled token stops the walk and keeps what was found', async () => {
    const token = { cancelled: false }
    const pending = searchFiles(root, '*.dat', 'zzz-not-there', 5000, token)
    token.cancelled = true
    expect(await pending).toEqual([])
    const pre = { cancelled: true }
    expect(await searchFiles(root, '*', '', 5000, pre)).toEqual([])
  })

  it('cancelSearch(id) reaches a running search and is a no-op afterwards', async () => {
    const pending = runSearch('s1', root, '*.dat', 'zzz-not-there', 5000)
    expect(cancelSearch('s1')).toBe(true)
    await pending
    expect(cancelSearch('s1')).toBe(false)
    expect(cancelSearch('never-started')).toBe(false)
  })

  it('an unreadable root yields no results instead of throwing', async () => {
    expect(await searchFiles(path.join(root, 'nope'), '*', '', 10)).toEqual([])
  })
})
