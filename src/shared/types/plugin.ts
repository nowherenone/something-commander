import type { Entry } from './entry'
import type { OperationRequest, OperationResult, PluginOperation } from './operations'

export interface PluginManifest {
  /** Unique plugin ID, e.g. "local-filesystem" */
  id: string
  /** Human-readable name for UI display */
  displayName: string
  /** Version string */
  version: string
  /** Icon key for the plugin itself */
  iconHint: string
  /** URI schemes this plugin handles, e.g. ["file"] or ["ftp", "sftp"] */
  schemes: string[]
  /**
   * Set by a plugin whose `delete` honours `onlyIfEmpty` (never removes a
   * container that still holds entries). For plugins that do not declare it,
   * PluginManager checks emptiness itself before forwarding such a delete.
   * Built-in plugins all honour it.
   */
  supportsDeleteOnlyIfEmpty?: boolean
}

/** Context handed to `enumerateFiles` (all fields optional — older plugins ignore it). */
export interface EnumerateOptions {
  /** What the enumerated list will be used for. A `move` deletes its sources. */
  operation?: 'copy' | 'move'
  /** Plugin that owns the destination directory. */
  destinationPluginId?: string
}

export interface EnumeratedItem {
  sourcePath: string
  destPath: string
  size: number
  isDirectory: boolean
  relativePath: string
  /**
   * The item is a symbolic link that must be handled as ONE item (not
   * followed): emitted for directory / dangling links when enumerating for a
   * move, so the link's target is never emptied.
   */
  isSymlink?: boolean
}

export interface ColumnDefinition {
  /** Key into Entry.meta to read the value */
  key: string
  /** Column header label */
  label: string
  /** Default width in pixels */
  width: number
  /** Whether this column is sortable */
  sortable?: boolean
}

export interface ReadDirectoryResult {
  /** The entries in this container */
  entries: Entry[]
  /** Display string for the address bar */
  location: string
  /** Parent container ID for ".." navigation, or null at root */
  parentId: string | null
  /** Plugin-provided columns beyond the defaults (name, size, date) */
  extraColumns?: ColumnDefinition[]
}

/**
 * Every data source plugin implements this interface.
 * Plugins run in the main process only.
 */
export interface BrowsePlugin {
  readonly manifest: PluginManifest

  /** Initialize the plugin. Called once at load time. */
  initialize(): Promise<boolean>

  /** Clean up. Called on app shutdown or plugin unload. */
  dispose(): Promise<void>

  /**
   * Read contents of a container.
   * @param locationId - null means "give me the root/default view"
   */
  readDirectory(locationId: string | null): Promise<ReadDirectoryResult>

  /** Resolve a user-typed address bar string into a locationId. Returns null if invalid. */
  resolveLocation(input: string): Promise<string | null>

  /** Which operations does this plugin support? */
  getSupportedOperations(): PluginOperation[]

  /** Execute a file operation. */
  executeOperation(op: OperationRequest): Promise<OperationResult>

  /** Enumerate all files recursively under given entries for progress tracking. */
  enumerateFiles?(entryIds: string[], destDir: string, options?: EnumerateOptions): Promise<EnumeratedItem[]>

  /**
   * Optional: would writing `destFileName` into `destLocationId` (on this same
   * plugin) land on `sourceEntryId` itself — e.g. through a symlinked parent
   * or a case-insensitive volume? Used to refuse self-copies before any byte
   * is touched.
   */
  isSameFile?(sourceEntryId: string, destLocationId: string, destFileName: string): Promise<boolean>

  /** Create a readable stream for a file entry. Used for cross-plugin copy. */
  createReadStream?(entryId: string): Promise<NodeJS.ReadableStream | null>

  /** Write a file from a readable stream. Returns bytes written. */
  writeFromStream?(destLocationId: string, fileName: string, stream: NodeJS.ReadableStream): Promise<{ success: boolean; bytesWritten: number; error?: string }>

  /** Read a block of bytes from a file at a given offset. Universal random-access primitive. */
  readAt?(entryId: string, offset: number, length: number): Promise<Buffer>

  /** Get the size in bytes of a file entry. */
  getSize?(entryId: string): Promise<number>

  /** Optional: watch a location for changes. */
  watch?(locationId: string, onChange: () => void): { dispose(): void }

  /** Optional plugin level stat/exists for overwrite and preflight. */
  /** `fileId`: stable identity of the underlying file/dir (two ids with the same fileId are one object). */
  statEntry?(entryId: string): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean; fileId?: string } | null>
  exists?(entryId: string): Promise<boolean>

  /** Optional: report disk space for a location (used for drive bars and status). Return null if unknown. */
  getDiskSpace?(locationId: string): Promise<{ free: number; total: number } | null>
}
