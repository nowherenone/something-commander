/**
 * Shared scaffolding for cross-plugin tests: a real PluginManager with the
 * real local-filesystem and archive plugins (plus any MemoryPlugin "network
 * drives"), and `window.api` bound to that manager so the real renderer
 * `executeOperation` drives real plugin I/O.
 */
import { vi } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs/promises'
import { PluginManager } from '../../main/plugins/plugin-manager'
import { LocalFilesystemPlugin } from '../../main/plugins/local-filesystem'
import { ArchivePlugin } from '../../main/plugins/archive'
import { useOperationsStore, type FileOperation } from '../../renderer/src/stores/operations-store'
import { useSettingsStore } from '../../renderer/src/stores/settings-store'
import { executeOperation } from '../../renderer/src/services/file-operation-service'
import type { BrowsePlugin, Entry } from '../../shared/types'

export interface Harness {
  manager: PluginManager
  local: LocalFilesystemPlugin
  archive: ArchivePlugin
  /** Fresh temp directory, removed by dispose(). */
  tmpDir: string
  dispose(): Promise<void>
}

export async function createHarness(extraPlugins: BrowsePlugin[] = []): Promise<Harness> {
  const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sc-xplugin-')))
  const manager = new PluginManager()
  const local = new LocalFilesystemPlugin()
  // The manager is the archive plugin's host, exactly as in src/main/index.ts.
  const archive = new ArchivePlugin(manager)
  manager.register(local)
  manager.register(archive)
  for (const p of extraPlugins) manager.register(p)
  await manager.initializeAll()
  return {
    manager,
    local,
    archive,
    tmpDir,
    async dispose(): Promise<void> {
      await manager.disposeAll()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }
}

/** Route the renderer's `window.api` calls used by file operations to `manager`. */
export function bindWindowApi(manager: PluginManager): void {
  const { plugins, util } = window.api
  vi.mocked(plugins.executeOperation).mockImplementation((pluginId, op) =>
    manager.executeOperation(pluginId, op)
  )
  vi.mocked(plugins.exists).mockImplementation((pluginId, entryId) =>
    manager.exists(pluginId, entryId)
  )
  vi.mocked(plugins.statEntry).mockImplementation((pluginId, entryId) =>
    manager.statEntry(pluginId, entryId)
  )
  vi.mocked(plugins.getSize).mockImplementation((pluginId, entryId) =>
    manager.getSize(pluginId, entryId).catch(() => 0)
  )
  vi.mocked(util.enumerateFiles).mockImplementation((pluginId, entryIds, destDir, options) =>
    manager.enumerateFiles(pluginId, entryIds, destDir, options)
  )
  vi.mocked(util.streamCopyFile).mockImplementation(
    (srcPlugin, srcId, destPlugin, destLocationId, destFileName, transferId) =>
      manager.streamCopyFile(
        srcPlugin,
        srcId,
        destPlugin,
        destLocationId,
        destFileName,
        undefined,
        transferId
      )
  )
  vi.mocked(util.cancelStreamCopy).mockImplementation(async (transferId: string) => {
    manager.cancelStreamCopy(transferId)
  })
  vi.mocked(util.getStreamCopyProgress).mockImplementation(async (transferId: string) =>
    manager.getStreamCopyProgress(transferId)
  )
  vi.mocked(util.onCopyFileProgress).mockReturnValue(() => {})
}

export function resetOperationState(): void {
  useOperationsStore.setState({ operations: [], showDialog: false })
  // No interactive overwrite prompt in tests: overwrite without asking.
  useSettingsStore.setState({ confirmOverwrite: false })
}

export function makeEntry(id: string, name: string, isContainer = false, size = 0): Entry {
  return {
    id,
    name,
    isContainer,
    size: isContainer ? -1 : size,
    modifiedAt: 0,
    mimeType: isContainer ? 'inode/directory' : '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

export interface RunRequest {
  type: 'copy' | 'move' | 'delete'
  sourcePluginId: string
  sourceEntries: Entry[]
  destinationPluginId: string
  destinationLocationId: string
  destinationFileName?: string
}

/**
 * Enqueue + run one operation through the real renderer service.
 * Returns the operation if it is still in the store afterwards (failed,
 * partially failed or cancelled) or `undefined` when it completed cleanly —
 * the service removes successful operations.
 */
export async function runOperation(req: RunRequest): Promise<FileOperation | undefined> {
  const opId = useOperationsStore.getState().enqueue({
    type: req.type,
    sourceEntries: req.sourceEntries,
    sourcePluginId: req.sourcePluginId,
    destinationDisplay: req.destinationLocationId,
    destinationLocationId: req.destinationLocationId,
    destinationPluginId: req.destinationPluginId,
    destinationFileName: req.destinationFileName
  })
  await executeOperation(opId)
  return useOperationsStore.getState().operations.find((o) => o.id === opId)
}

/** Human-readable reason an operation did not complete cleanly (for assertion messages). */
export function describeFailure(op: FileOperation | undefined): string {
  if (!op) return ''
  return [op.status, op.error, ...op.failures.map((f) => `${f.name}: ${f.message}`)]
    .filter(Boolean)
    .join(' | ')
}

/** Build a zip in memory. Keys ending in `/` become explicit directory entries. */
export async function zipBuffer(entries: Record<string, Buffer | string>): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const yazl = require('yazl') as typeof import('yazl')
  const zip = new yazl.ZipFile()
  for (const [name, content] of Object.entries(entries)) {
    if (name.endsWith('/')) zip.addEmptyDirectory(name.replace(/\/$/, ''))
    else zip.addBuffer(Buffer.isBuffer(content) ? content : Buffer.from(content), name)
  }
  zip.end()
  const chunks: Buffer[] = []
  for await (const chunk of zip.outputStream as AsyncIterable<Buffer>) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** Read a whole plugin read stream into a buffer. */
export async function readAll(stream: NodeJS.ReadableStream | null): Promise<Buffer> {
  if (!stream) throw new Error('no stream')
  const chunks: Buffer[] = []
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

/** Deterministic pseudo-random bytes (incompressible enough to exercise streaming). */
export function patternBytes(size: number, seed = 1): Buffer {
  const buf = Buffer.alloc(size)
  let x = seed >>> 0 || 1
  for (let i = 0; i < size; i++) {
    x = (x * 1664525 + 1013904223) >>> 0
    buf[i] = x >>> 24
  }
  return buf
}
