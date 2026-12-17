import '@testing-library/jest-dom/vitest'

// Mock window.api for renderer tests
const mockPluginsApi = {
  list: vi.fn().mockResolvedValue([]),
  readDirectory: vi.fn().mockResolvedValue({
    entries: [],
    location: '/test',
    parentId: null,
    extraColumns: []
  }),
  resolveLocation: vi.fn().mockResolvedValue(null),
  getSupportedOperations: vi.fn().mockResolvedValue([]),
  executeOperation: vi.fn().mockResolvedValue({ success: true }),
  exists: vi.fn().mockResolvedValue(false),
  statEntry: vi.fn().mockResolvedValue(null),
  getSize: vi.fn().mockResolvedValue(0)
}

const mockUtilApi = {
  calcFolderSize: vi.fn().mockResolvedValue(0),
  runDetached: vi.fn().mockResolvedValue({ success: true }),
  runInTerminal: vi.fn().mockResolvedValue({ success: true }),
  readFileContent: vi.fn().mockResolvedValue({
    content: '',
    isBinary: false,
    totalSize: 0,
    truncated: false
  }),
  searchFiles: vi.fn().mockResolvedValue([]),
  cancelSearch: vi.fn().mockResolvedValue(true),
  notifyEntrySaved: vi.fn(),
  onEntrySaved: vi.fn().mockReturnValue(() => {}),
  copySingleFile: vi.fn().mockResolvedValue({ success: true }),
  moveSingleFile: vi.fn().mockResolvedValue({ success: true }),
  deleteSingle: vi.fn().mockResolvedValue({ success: true }),
  checkExists: vi.fn().mockResolvedValue(false),
  getFileInfo: vi.fn().mockResolvedValue({ size: 100, modifiedAt: 1000, isDirectory: false }),
  onCopyFileProgress: vi.fn().mockReturnValue(() => {}),
  onExtractProgress: vi.fn().mockReturnValue(() => {}),
  enumerateFiles: vi.fn().mockImplementation((_pluginId: string, _entryIds: string[], _destDir: string) => Promise.resolve([])),
  isArchive: vi.fn().mockResolvedValue(false),
  openFile: vi.fn().mockResolvedValue(''),
  openViewerWindow: vi.fn().mockResolvedValue(undefined),
  openEditorWindow: vi.fn().mockResolvedValue(undefined),
  readEntryContent: vi.fn().mockResolvedValue({ data: '', totalSize: 0, isBinary: false }),
  readFileChunk: vi.fn().mockResolvedValue({ data: '', bytesRead: 0 }),
  getFileSize: vi.fn().mockResolvedValue(0),
  saveFile: vi.fn().mockResolvedValue({ success: true, bytesWritten: 0 }),
  saveEntryContent: vi.fn().mockResolvedValue({ success: true, bytesWritten: 0 }),
  showContextMenu: vi.fn().mockResolvedValue(null),
  showFileProperties: vi.fn().mockResolvedValue({ success: true }),
  getDiskSpace: vi.fn().mockResolvedValue({ free: 100000000, total: 500000000 }),
  getHomeDir: vi.fn().mockResolvedValue('/home/test'),
  getPathForFile: vi.fn((f: { name?: string }) => `/mock/${f?.name || 'file'}`),
  encryptString: vi.fn().mockImplementation((s: string) => Promise.resolve(s)),
  decryptString: vi.fn().mockImplementation((s: string) => Promise.resolve(s)),
  sftpConnect: vi.fn().mockResolvedValue('user@host:22'),
  sftpDisconnect: vi.fn().mockResolvedValue(undefined),
  sftpListConnections: vi.fn().mockResolvedValue([]),
  pluginScan: vi.fn().mockResolvedValue([]),
  pluginLoad: vi.fn().mockResolvedValue({ success: true }),
  pluginUnload: vi.fn().mockResolvedValue({ success: true }),
  pluginGetDir: vi.fn().mockResolvedValue('/mock/plugins'),
  s3Connect: vi.fn().mockResolvedValue('s3-my-bucket'),
  s3Disconnect: vi.fn().mockResolvedValue(undefined),
  streamCopyFile: vi.fn().mockResolvedValue({ success: true, bytesWritten: 1000 }),
  cancelStreamCopy: vi.fn().mockResolvedValue(undefined),
  getStreamCopyProgress: vi.fn().mockResolvedValue(0),
  extractFromArchive: vi.fn().mockResolvedValue({ success: true, extractedCount: 1 })
}

const mockStoreApi = {
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue(undefined)
}

const mockCmdApi = {
  start: vi.fn().mockResolvedValue({ shell: '/bin/sh' }),
  stop: vi.fn().mockResolvedValue(true),
  onEvent: vi.fn().mockReturnValue(() => {}),
  completePath: vi.fn().mockResolvedValue([]),
  listCommands: vi.fn().mockResolvedValue([]),
  shellInfo: vi.fn().mockResolvedValue({ shell: '/bin/sh', kind: 'posix' })
}

Object.defineProperty(window, 'api', {
  value: {
    cmd: mockCmdApi,
    plugins: mockPluginsApi,
    util: mockUtilApi,
    store: mockStoreApi
  },
  writable: true
})

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {}
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key]
    }),
    clear: vi.fn(() => {
      store = {}
    })
  }
})()

Object.defineProperty(window, 'localStorage', { value: localStorageMock })
