/**
 * In-memory BrowsePlugin for tests — a stand-in "network drive".
 *
 * It speaks one of the real remote id grammars and is deliberately STRICT
 * about it, so a caller that builds a sloppy id fails the test the same way
 * it would misbehave against the real server:
 *
 *   sftp  `user@host:22::/abs/path`   relative paths are rejected; writing
 *                                     into a directory that was never created
 *                                     fails (no implicit mkdir)
 *   s3    `conn::pre/fix/key`         directories are prefixes ending in `/`;
 *                                     a write location that is neither the
 *                                     root nor `/`-terminated is rejected
 *   smb   `user@host/share/dir/file`  no implicit mkdir either
 *
 * Give it the plugin id of the real plugin it imitates (`pluginId: 'sftp'`)
 * and everything that keys on plugin id — the shared id codec, the archive
 * plugin's `sftp:` remote refs — treats it as that plugin.
 */
import { Readable } from 'stream'
import type {
  BrowsePlugin,
  Entry,
  OperationRequest,
  OperationResult,
  PluginManifest,
  PluginOperation,
  ReadDirectoryResult
} from '../../shared/types'
import { joinDestId } from '../../shared/location-id'

export type MemoryIdStyle = 'sftp' | 's3' | 'smb'

export interface MemoryPluginOptions {
  style: MemoryIdStyle
  /** Manifest id. Defaults to the style name, i.e. it impersonates that plugin. */
  pluginId?: string
  /** Connection part of every id. Defaults per style. */
  conn?: string
  /** Chunk size of read streams (small by default to exercise back-pressure). */
  chunkSize?: number
  /** Omit enumerateFiles so PluginManager's generic fallback is used. */
  withoutEnumerate?: boolean
}

interface MemFile {
  data: Buffer
  modifiedAt: number
}

type EnumItem = {
  sourcePath: string
  destPath: string
  size: number
  isDirectory: boolean
  relativePath: string
}

const DEFAULT_CONN: Record<MemoryIdStyle, string> = {
  sftp: 'user@host:22',
  s3: 's3-bucket',
  smb: 'user@host/share'
}

export class MemoryPlugin implements BrowsePlugin {
  readonly manifest: PluginManifest
  readonly style: MemoryIdStyle
  readonly conn: string
  private readonly chunkSize: number
  /** Normalized path (`a/b/c.txt`, no leading/trailing slash) → file. */
  private files = new Map<string, MemFile>()
  /** Normalized directory paths. '' (root) always exists. */
  private dirs = new Set<string>([''])
  private clock = 1_700_000_000_000
  /** Every id handed to a mutating call, for assertions. */
  readonly log: string[] = []

  enumerateFiles?: (entryIds: string[], destDir: string) => Promise<EnumItem[]>

  constructor(opts: MemoryPluginOptions) {
    this.style = opts.style
    this.conn = opts.conn ?? DEFAULT_CONN[opts.style]
    this.chunkSize = opts.chunkSize ?? 64 * 1024
    const id = opts.pluginId ?? opts.style
    this.manifest = {
      id,
      displayName: `Memory (${opts.style})`,
      version: '0.0.0',
      iconHint: 'network',
      schemes: [`mem-${id}`]
    }
    if (!opts.withoutEnumerate) {
      this.enumerateFiles = (entryIds, destDir) => this.enumerate(entryIds, destDir)
    }
  }

  // ── id grammar ────────────────────────────────────────────────────────────

  /** Root directory id. */
  get root(): string {
    return this.dirId('')
  }

  /** Id of the file at normalized path `p`. */
  fileId(p: string): string {
    const n = norm(p)
    if (this.style === 'sftp') return `${this.conn}::/${n}`
    if (this.style === 's3') return `${this.conn}::${n}`
    return `${this.conn}/${n}`
  }

  /** Id of the directory at normalized path `p` ('' = root). */
  dirId(p: string): string {
    const n = norm(p)
    if (this.style === 'sftp') return `${this.conn}::/${n}`
    if (this.style === 's3') return `${this.conn}::${n ? n + '/' : ''}`
    return n ? `${this.conn}/${n}` : this.conn
  }

  /** Strictly parse an id into a normalized path. */
  private parse(id: string): { path: string; dirHint: boolean } {
    if (this.style === 'smb') {
      if (id !== this.conn && !id.startsWith(this.conn + '/')) {
        throw new Error(`STATUS_BAD_NETWORK_NAME: ${id}`)
      }
      const rest = id.slice(this.conn.length)
      if (rest.includes('\\')) throw new Error(`Invalid SMB path (backslash): ${id}`)
      if (rest.includes('//')) throw new Error(`Invalid SMB path (empty segment): ${id}`)
      return { path: norm(rest), dirHint: false }
    }
    const head = this.conn + '::'
    if (!id.startsWith(head)) throw new Error(`Not connected: ${id}`)
    const rest = id.slice(head.length)
    if (rest.includes('\\')) throw new Error(`Invalid remote path (backslash): ${id}`)
    if (this.style === 'sftp') {
      // `conn::` alone is the root, like the real plugin; anything else must
      // be absolute — a relative path would resolve against the login dir.
      if (rest !== '' && !rest.startsWith('/')) {
        throw new Error(`Relative SFTP path "${rest}" (id: ${id})`)
      }
      if (rest.includes('//')) throw new Error(`Invalid SFTP path (empty segment): ${id}`)
      return { path: norm(rest), dirHint: false }
    }
    // s3
    if (rest.startsWith('/')) throw new Error(`S3 key must not start with "/": ${id}`)
    if (rest.includes('//')) throw new Error(`S3 key has an empty segment: ${id}`)
    return { path: norm(rest), dirHint: rest === '' || rest.endsWith('/') }
  }

  // ── direct seeding / inspection (not part of BrowsePlugin) ────────────────

  /** Create a file (and its parent directories) directly. */
  seed(p: string, data: Buffer | string): void {
    const n = norm(p)
    this.mkdirp(parentOf(n))
    this.files.set(n, { data: Buffer.isBuffer(data) ? data : Buffer.from(data), modifiedAt: this.tick() })
  }

  seedDir(p: string): void {
    this.mkdirp(norm(p))
  }

  read(p: string): Buffer | undefined {
    return this.files.get(norm(p))?.data
  }

  hasDir(p: string): boolean {
    return this.dirs.has(norm(p))
  }

  /** Sorted list of every file path. */
  filePaths(): string[] {
    return [...this.files.keys()].sort()
  }

  private tick(): number {
    this.clock += 1000
    return this.clock
  }

  private mkdirp(p: string): void {
    let cur = ''
    for (const seg of p.split('/').filter(Boolean)) {
      cur = cur ? `${cur}/${seg}` : seg
      if (this.files.has(cur)) throw new Error(`ENOTDIR: ${cur}`)
      this.dirs.add(cur)
    }
  }

  // ── BrowsePlugin ──────────────────────────────────────────────────────────

  async initialize(): Promise<boolean> {
    return true
  }

  async dispose(): Promise<void> {
    this.files.clear()
    this.dirs = new Set([''])
  }

  async readDirectory(locationId: string | null): Promise<ReadDirectoryResult> {
    const { path: p } = this.parse(locationId ?? this.root)
    if (!this.dirs.has(p)) throw new Error(`ENOENT: no such directory ${locationId}`)
    const prefix = p ? p + '/' : ''
    const entries: Entry[] = []
    for (const d of [...this.dirs].sort()) {
      if (d && parentOf(d) === p) entries.push(dirEntry(this.dirId(d), d.slice(prefix.length)))
    }
    for (const [f, file] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (parentOf(f) === p) {
        entries.push(fileEntry(this.fileId(f), f.slice(prefix.length), file.data.length, file.modifiedAt))
      }
    }
    return {
      entries,
      location: `mem://${this.conn}/${p}`,
      parentId: p === '' ? null : this.dirId(parentOf(p))
    }
  }

  async resolveLocation(input: string): Promise<string | null> {
    try {
      const { path: p } = this.parse(input)
      return this.dirs.has(p) ? this.dirId(p) : null
    } catch {
      return null
    }
  }

  getSupportedOperations(): PluginOperation[] {
    return ['delete', 'rename', 'createDirectory']
  }

  async executeOperation(op: OperationRequest): Promise<OperationResult> {
    try {
      switch (op.op) {
        case 'createDirectory': {
          this.log.push(`mkdir ${op.parentLocationId} + ${op.name}`)
          const { path: parent } = this.parse(op.parentLocationId)
          if (!op.name || /[/\\]/.test(op.name)) throw new Error(`Invalid directory name "${op.name}"`)
          if (this.style === 's3' && op.parentLocationId !== this.root && !op.parentLocationId.endsWith('/')) {
            throw new Error(`S3 parent prefix must end with "/": ${op.parentLocationId}`)
          }
          if (this.style !== 's3' && !this.dirs.has(parent)) {
            throw new Error(`ENOENT: parent directory missing: ${op.parentLocationId}`)
          }
          this.mkdirp(parent ? `${parent}/${op.name}` : op.name)
          return { success: true }
        }
        case 'delete': {
          for (const entry of op.entries) {
            this.log.push(`delete ${entry.id}`)
            const { path: p } = this.parse(entry.id)
            if (this.files.has(p)) {
              this.files.delete(p)
              continue
            }
            if (!this.dirs.has(p) || p === '') throw new Error(`ENOENT: ${entry.id}`)
            const under = (x: string): boolean => x.startsWith(p + '/')
            const hasChildren = [...this.files.keys()].some(under) || [...this.dirs].some(under)
            if (op.onlyIfEmpty && hasChildren) continue
            for (const f of [...this.files.keys()]) if (under(f)) this.files.delete(f)
            for (const d of [...this.dirs]) if (d === p || under(d)) this.dirs.delete(d)
          }
          return { success: true }
        }
        case 'rename': {
          this.log.push(`rename ${op.entry.id} → ${op.newName}`)
          const { path: p } = this.parse(op.entry.id)
          const parent = parentOf(p)
          const target = parent ? `${parent}/${op.newName}` : op.newName
          if (this.files.has(target) || this.dirs.has(target)) throw new Error(`EEXIST: ${target}`)
          const file = this.files.get(p)
          if (file) {
            this.files.delete(p)
            this.files.set(target, file)
            return { success: true }
          }
          if (!this.dirs.has(p)) throw new Error(`ENOENT: ${op.entry.id}`)
          const move = (x: string): string => target + x.slice(p.length)
          for (const [f, v] of [...this.files]) {
            if (f.startsWith(p + '/')) {
              this.files.delete(f)
              this.files.set(move(f), v)
            }
          }
          for (const d of [...this.dirs]) {
            if (d === p || d.startsWith(p + '/')) {
              this.dirs.delete(d)
              this.dirs.add(move(d))
            }
          }
          return { success: true }
        }
        default:
          return { success: false, errors: [{ entryId: '', message: `Unsupported operation: ${op.op}` }] }
      }
    } catch (err) {
      return { success: false, errors: [{ entryId: '', message: String(err) }] }
    }
  }

  private async enumerate(entryIds: string[], destDir: string): Promise<EnumItem[]> {
    const out: EnumItem[] = []
    const walk = (p: string, destBase: string, rel: string): void => {
      const prefix = p ? p + '/' : ''
      for (const d of [...this.dirs].sort()) {
        if (!d || parentOf(d) !== p) continue
        const name = d.slice(prefix.length)
        const childRel = rel ? `${rel}/${name}` : name
        const childDest = joinDestId(destBase, name)
        out.push({ sourcePath: this.dirId(d), destPath: childDest, size: 0, isDirectory: true, relativePath: childRel })
        walk(d, childDest, childRel)
      }
      for (const [f, file] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
        if (parentOf(f) !== p) continue
        const name = f.slice(prefix.length)
        out.push({
          sourcePath: this.fileId(f),
          destPath: joinDestId(destBase, name),
          size: file.data.length,
          isDirectory: false,
          relativePath: rel ? `${rel}/${name}` : name
        })
      }
    }
    for (const id of entryIds) {
      const { path: p } = this.parse(id)
      const name = p.split('/').pop() || ''
      const file = this.files.get(p)
      if (file) {
        out.push({ sourcePath: id, destPath: joinDestId(destDir, name), size: file.data.length, isDirectory: false, relativePath: name })
      } else if (this.dirs.has(p)) {
        const destBase = name ? joinDestId(destDir, name) : destDir
        if (name) out.push({ sourcePath: id, destPath: destBase, size: 0, isDirectory: true, relativePath: name })
        walk(p, destBase, name)
      } else {
        throw new Error(`ENOENT: ${id}`)
      }
    }
    return out
  }

  private requireFile(entryId: string): MemFile {
    const { path: p } = this.parse(entryId)
    const file = this.files.get(p)
    if (!file) throw new Error(`ENOENT: no such file ${entryId}`)
    return file
  }

  async readAt(entryId: string, offset: number, length: number): Promise<Buffer> {
    const { data } = this.requireFile(entryId)
    return Buffer.from(data.subarray(offset, offset + length))
  }

  async getSize(entryId: string): Promise<number> {
    return this.requireFile(entryId).data.length
  }

  async createReadStream(entryId: string): Promise<NodeJS.ReadableStream | null> {
    let file: MemFile
    try {
      file = this.requireFile(entryId)
    } catch {
      return null
    }
    const { data } = file
    const size = this.chunkSize
    let offset = 0
    return new Readable({
      highWaterMark: size,
      read(): void {
        if (offset >= data.length) {
          this.push(null)
          return
        }
        const end = Math.min(offset + size, data.length)
        this.push(Buffer.from(data.subarray(offset, end)))
        offset = end
      }
    })
  }

  async writeFromStream(
    destLocationId: string,
    fileName: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    this.log.push(`write ${destLocationId} + ${fileName}`)
    let target: string
    try {
      if (!fileName || /[/\\]/.test(fileName)) throw new Error(`Invalid file name "${fileName}"`)
      const { path: dir } = this.parse(destLocationId)
      if (this.style === 's3') {
        // The real key is `${prefix}${fileName}` — a prefix without its
        // trailing slash glues the folder and file names together.
        if (destLocationId !== this.root && !destLocationId.endsWith('/')) {
          throw new Error(`S3 prefix must end with "/": ${destLocationId}`)
        }
        this.mkdirp(dir)
      } else if (!this.dirs.has(dir)) {
        throw new Error(`ENOENT: no such directory ${destLocationId}`)
      }
      target = dir ? `${dir}/${fileName}` : fileName
      if (this.dirs.has(target)) throw new Error(`EISDIR: ${target}`)
    } catch (err) {
      ;(stream as Readable).resume?.()
      return { success: false, bytesWritten: 0, error: String(err) }
    }
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let bytes = 0
      stream.on('data', (c: Buffer) => {
        chunks.push(Buffer.from(c))
        bytes += c.length
      })
      stream.on('error', (err) => resolve({ success: false, bytesWritten: bytes, error: String(err) }))
      stream.on('end', () => {
        this.files.set(target, { data: Buffer.concat(chunks), modifiedAt: this.tick() })
        resolve({ success: true, bytesWritten: bytes })
      })
    })
  }

  async statEntry(
    entryId: string
  ): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean } | null> {
    try {
      const { path: p, dirHint } = this.parse(entryId)
      const file = this.files.get(p)
      if (file && !dirHint) return { size: file.data.length, modifiedAt: file.modifiedAt, isDirectory: false }
      if (this.dirs.has(p)) return { size: 0, modifiedAt: 0, isDirectory: true }
      return null
    } catch {
      return null
    }
  }

  async exists(entryId: string): Promise<boolean> {
    return (await this.statEntry(entryId)) !== null
  }
}

function norm(p: string): string {
  return p.split('/').filter(Boolean).join('/')
}

function parentOf(p: string): string {
  const slash = p.lastIndexOf('/')
  return slash < 0 ? '' : p.slice(0, slash)
}

function dirEntry(id: string, name: string): Entry {
  return {
    id,
    name,
    isContainer: true,
    size: -1,
    modifiedAt: 0,
    mimeType: 'inode/directory',
    iconHint: 'folder',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

function fileEntry(id: string, name: string, size: number, modifiedAt: number): Entry {
  return {
    id,
    name,
    isContainer: false,
    size,
    modifiedAt,
    mimeType: '',
    iconHint: 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}
