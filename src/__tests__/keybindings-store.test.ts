import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useKeybindingsStore, DEFAULT_KEYBINDINGS } from '../renderer/src/stores/keybindings-store'

describe('keybindings-store', () => {
  beforeEach(() => {
    useKeybindingsStore.setState({ bindings: [...DEFAULT_KEYBINDINGS] })
  })

  it('has default bindings loaded', () => {
    expect(useKeybindingsStore.getState().bindings.length).toBeGreaterThan(10)
  })

  it('updateBinding replaces a binding at the given index', () => {
    useKeybindingsStore.getState().updateBinding(0, { key: 'X', action: 'test' })
    expect(useKeybindingsStore.getState().bindings[0]).toEqual({ key: 'X', action: 'test' })
  })

  it('resetBindings restores defaults', () => {
    useKeybindingsStore.getState().updateBinding(0, { key: 'X', action: 'test' })
    expect(useKeybindingsStore.getState().bindings[0].action).toBe('test')

    useKeybindingsStore.getState().resetBindings()
    expect(useKeybindingsStore.getState().bindings[0].action).toBe(DEFAULT_KEYBINDINGS[0].action)
  })

  it('matchAction resolves F5 to copy', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'F5' })
    )
    expect(action).toBe('copy')
  })

  it('matchAction resolves Ctrl+A to selectAll (lowercase fallback)', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })
    )
    expect(action).toBe('selectAll')
  })

  it('matchAction resolves Ctrl+Shift+D to deselectAll, not the Ctrl+D drive menu', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'D', ctrlKey: true, shiftKey: true })
    )
    expect(action).toBe('deselectAll')
  })

  it('matchAction returns null for unbound keys', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'z' })
    )
    expect(action).toBeNull()
  })

  it('matchAction resolves Ctrl+C to copyNames (F-04: no clipboard hijack)', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })
    )
    expect(action).toBe('copyNames')
  })

  it('matchAction resolves Ctrl+Shift+C to compare (relocated from Ctrl+C)', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'C', ctrlKey: true, shiftKey: true })
    )
    expect(action).toBe('compare')
  })

  it('matchAction resolves Ctrl+L to focusAddressBar (F-03)', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'l', ctrlKey: true })
    )
    expect(action).toBe('focusAddressBar')
  })
})

describe('Alt+Enter properties binding', () => {
  it('matchAction resolves Alt+Enter to properties', () => {
    const action = useKeybindingsStore.getState().matchAction(
      new KeyboardEvent('keydown', { key: 'Enter', altKey: true })
    )
    expect(action).toBe('properties')
  })

  it('does not steal plain Enter or Ctrl+Enter', () => {
    const s = useKeybindingsStore.getState()
    expect(s.matchAction(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe('activate')
    // Ctrl+Enter pastes the cursor name into the command line; rename is F2 only.
    expect(s.matchAction(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))).toBe('cmdlinePasteName')
    expect(s.matchAction(new KeyboardEvent('keydown', { key: 'F2' }))).toBe('rename')
  })

  it('Alt+Enter chord is not bound to anything else', () => {
    const chords = DEFAULT_KEYBINDINGS.filter((b) => b.key === 'Enter' && b.alt && !b.ctrl && !b.shift)
    expect(chords.map((b) => b.action)).toEqual(['properties'])
  })
})

describe('keybindings migration (saved blobs from before a rebind)', () => {
  beforeEach(() => {
    localStorage.removeItem('flemanager-keybindings')
  })

  it('migrates a saved pre-v2 blob that still binds Ctrl+C to compare', async () => {
    // Simulate a user whose stored bindings predate the Ctrl+C rebind.
    const saved = DEFAULT_KEYBINDINGS.filter((b) => !(b.key === 'l' && b.ctrl))
    localStorage.setItem('flemanager-keybindings', JSON.stringify(saved))
    // Reload the module so loadBindings() runs against the saved blob.
    vi.resetModules()
    const { useKeybindingsStore: fresh } = await import('../renderer/src/stores/keybindings-store')
    const bindings = fresh.getState().bindings
    const plainC = bindings.find((b) => b.key === 'c' && b.ctrl && !b.shift)
    const shiftC = bindings.find((b) => b.key === 'c' && b.ctrl && b.shift)
    expect(plainC?.action).toBe('copyNames')
    expect(shiftC?.action).toBe('compare')
  })

  it('keeps genuinely custom chords when migrating', async () => {
    const custom = [...DEFAULT_KEYBINDINGS, { key: 'g', ctrl: true, action: 'customThing' }]
    localStorage.setItem('flemanager-keybindings', JSON.stringify(custom))
    vi.resetModules()
    const { useKeybindingsStore: fresh } = await import('../renderer/src/stores/keybindings-store')
    const bindings = fresh.getState().bindings
    expect(bindings.some((b) => b.action === 'customThing')).toBe(true)
    // And the old hijack is gone even so.
    expect(bindings.find((b) => b.key === 'c' && b.ctrl && !b.shift)?.action).toBe('copyNames')
  })

  it('adds Alt+Enter → properties to a saved blob that predates it', async () => {
    const saved = DEFAULT_KEYBINDINGS.filter((b) => b.action !== 'properties')
    localStorage.setItem('flemanager-keybindings', JSON.stringify(saved))
    vi.resetModules()
    const { useKeybindingsStore: fresh } = await import('../renderer/src/stores/keybindings-store')
    const altEnter = fresh.getState().bindings.find((b) => b.key === 'Enter' && b.alt)
    expect(altEnter?.action).toBe('properties')
  })

  it('keeps a user-defined Alt+Enter chord instead of overriding it', async () => {
    const saved = [
      ...DEFAULT_KEYBINDINGS.filter((b) => b.action !== 'properties'),
      { key: 'Enter', alt: true, action: 'customThing' }
    ]
    localStorage.setItem('flemanager-keybindings', JSON.stringify(saved))
    vi.resetModules()
    const { useKeybindingsStore: fresh } = await import('../renderer/src/stores/keybindings-store')
    const altEnters = fresh.getState().bindings.filter((b) => b.key === 'Enter' && b.alt)
    expect(altEnters.map((b) => b.action)).toEqual(['customThing'])
  })

  it('composes the properties (v3) and command-line (v4) migrations for a v0.1.28 blob', async () => {
    // v0.1.28 defaults: Ctrl+Enter → rename, no Alt+Enter, no command-line chords.
    const cmdline = ['focusCommandLine', 'cmdlinePasteName', 'cmdlinePastePath', 'cmdlinePasteDir', 'cmdlineHistory']
    const saved = [
      ...DEFAULT_KEYBINDINGS.filter((b) => b.action !== 'properties' && !cmdline.includes(b.action)),
      { key: 'Enter', ctrl: true, action: 'rename' }
    ]
    localStorage.setItem('flemanager-keybindings', JSON.stringify(saved))
    vi.resetModules()
    const { useKeybindingsStore: fresh } = await import('../renderer/src/stores/keybindings-store')
    const s = fresh.getState()
    const actionsFor = (pred: (b: { key: string; ctrl?: boolean; alt?: boolean; shift?: boolean }) => boolean): string[] =>
      s.bindings.filter(pred).map((b) => b.action)
    expect(actionsFor((b) => b.key === 'Enter' && !!b.alt && !b.ctrl && !b.shift)).toEqual(['properties'])
    expect(actionsFor((b) => b.key === 'Enter' && !!b.ctrl && !b.alt && !b.shift)).toEqual(['cmdlinePasteName'])
    expect(s.bindings.filter((b) => b.action === 'rename' && !b.shift).map((b) => b.key)).toEqual(['F2'])
    expect(s.matchAction(new KeyboardEvent('keydown', { key: 'Enter', altKey: true }))).toBe('properties')
    expect(s.matchAction(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))).toBe('cmdlinePasteName')
    for (const a of cmdline) expect(s.bindings.some((b) => b.action === a)).toBe(true)
  })
})
