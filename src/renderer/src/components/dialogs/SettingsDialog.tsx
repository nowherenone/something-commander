import React, { useEffect, useState } from 'react'
import {
  useSettingsStore,
  COLOR_OVERRIDE_META,
  FONT_SIZE_RANGE,
  ROW_HEIGHT_RANGE,
  clampSetting,
  type ColorOverrideKey,
  type ThemeName
} from '../../stores/settings-store'
import { KeybindingsEditor } from './KeybindingsEditor'
import { Modal } from '../primitives/Modal'
import { showToast } from '../layout/Toast'
import { usePanelStore } from '../../stores/panel-store'
import { rendererPlatform } from '../../commands/cmdline-commands'
import { runUpdateCheck } from '../../utils/update-notifications'
import { resolveCssVarColor } from '../../utils/resolve-color'
import styles from '../../styles/dialogs.module.css'

interface SettingsDialogProps {
  onClose: () => void
}

/** Leaner surface: essentials only (store keys for removed UI remain for compat). */
const TABS = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'behavior', label: 'Behavior' },
  { id: 'keyboard', label: 'Keyboard' }
] as const

type TabId = (typeof TABS)[number]['id']

/** Effective color currently applied to the document for the given variable. */
function currentColor(key: ColorOverrideKey): string {
  return resolveCssVarColor(key)
}

interface NumberSettingProps {
  label: string
  value: number
  range: { min: number; max: number }
  onCommit: (value: number) => void
}

/**
 * A numeric setting edited as a local draft: nothing is applied while typing
 * (so "16" never passes through a 1px list), and the value is clamped to its
 * range when committed on Enter or blur. An empty or non-numeric draft is
 * discarded; Esc restores the stored value.
 */
export function NumberSetting({ label, value, range, onCommit }: NumberSettingProps): React.JSX.Element {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])

  const commit = (): void => {
    const text = draft.trim()
    const parsed = text === '' ? Number.NaN : Number(text)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const next = clampSetting(parsed, range, value)
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <div className={styles.settingsRow}>
      <span className={styles.settingsLabel}>
        {label}{' '}
        <span className={styles.settingsHint}>
          ({range.min}–{range.max})
        </span>
      </span>
      <input
        type="number"
        className={styles.settingsInput}
        aria-label={label}
        value={draft}
        min={range.min}
        max={range.max}
        step={1}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            commit()
          } else if (e.key === 'Escape' && draft !== String(value)) {
            // First Esc abandons the edit; the dialog stays open.
            e.preventDefault()
            e.stopPropagation()
            setDraft(String(value))
          }
        }}
      />
    </div>
  )
}

export function SettingsDialog({ onClose }: SettingsDialogProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<TabId>('general')
  const settings = useSettingsStore()
  const update = useSettingsStore((s) => s.updateSettings)
  const resetSettings = useSettingsStore((s) => s.resetSettings)
  const [confirmingReset, setConfirmingReset] = useState(false)

  /** Reset is destructive (theme, fonts, colors…): it asks first, in place. */
  const doReset = (): void => {
    resetSettings()
    setConfirmingReset(false)
    // Hidden-file visibility is part of what was reset: re-list the panels.
    void usePanelStore.getState().refreshAllPanels()
    showToast('Settings reset to defaults', { variant: 'info', duration: 3000 })
  }
  const setColorOverride = useSettingsStore((s) => s.setColorOverride)
  const resetColorOverrides = useSettingsStore((s) => s.resetColorOverrides)

  return (
    <Modal
      id="settings"
      onClose={onClose}
      title="Settings"
      wide
      footer={
        confirmingReset ? (
          <>
            <span className={styles.settingsHint} role="alert" style={{ marginRight: 'auto' }}>
              Reset all settings to their defaults? Shortcuts and bookmarks are kept.
            </span>
            <button
              className={`${styles.btn} ${styles.btnSecondary}`}
              autoFocus
              onClick={() => setConfirmingReset(false)}
            >
              Cancel
            </button>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              data-testid="settings-reset-confirm"
              onClick={doReset}
            >
              Reset
            </button>
          </>
        ) : (
          <>
            <button
              className={`${styles.btn} ${styles.btnSecondary}`}
              onClick={() => setConfirmingReset(true)}
            >
              Reset Defaults…
            </button>
            <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={onClose}>
              Done
            </button>
          </>
        )
      }
    >
      {/* Never taller than the dialog body, so small windows get one scrollbar. */}
      <div className={styles.settingsLayout} style={{ minHeight: 'min(380px, calc(85vh - 170px))' }}>
        <div className={styles.settingsSidebar}>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={`${styles.settingsTab} ${activeTab === tab.id ? styles.settingsTabActive : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className={styles.settingsContent}>
          {activeTab === 'general' && (
            <>
              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Theme</div>
                <div className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>Color theme</span>
                  <select
                    className={styles.settingsSelect}
                    value={settings.theme}
                    onChange={(e) => update({ theme: e.target.value as ThemeName })}
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                    <option value="monokai">Monokai</option>
                    <option value="classic">Classic (Norton)</option>
                  </select>
                </div>
              </div>

              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Files</div>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.showHiddenFiles}
                    onChange={(e) => {
                      update({ showHiddenFiles: e.target.checked })
                      usePanelStore.getState().refreshAllPanels()
                    }}
                  />
                  <span className={styles.settingsLabel}>Show hidden files</span>
                </label>
                <div className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>Size format in dialogs</span>
                  <select
                    className={styles.settingsSelect}
                    value={settings.sizeFormat}
                    onChange={(e) => update({ sizeFormat: e.target.value as 'full' | 'short' })}
                  >
                    <option value="full">Full (1,234,567)</option>
                    <option value="short">Short (1 MB)</option>
                  </select>
                </div>
                <div className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>Date format</span>
                  <select
                    className={styles.settingsSelect}
                    value={settings.dateFormat}
                    onChange={(e) => update({ dateFormat: e.target.value })}
                  >
                    <option value="yyyy-MM-dd HH:mm">2024-03-15 14:30</option>
                    <option value="dd.MM.yyyy HH:mm">15.03.2024 14:30</option>
                    <option value="MM/dd/yyyy hh:mm a">03/15/2024 02:30 PM</option>
                    <option value="dd MMM yyyy HH:mm">15 Mar 2024 14:30</option>
                  </select>
                </div>
              </div>

              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Chrome</div>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.bottomBar === 'fnkeys'}
                    onChange={(e) => update({ bottomBar: e.target.checked ? 'fnkeys' : 'none' })}
                  />
                  <span className={styles.settingsLabel}>Show function key bar</span>
                </label>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.showCommandLine}
                    onChange={(e) => {
                      const box = e.currentTarget
                      update({ showCommandLine: e.target.checked })
                      // The command line grabs focus when it mounts; while this
                      // dialog is open that would send typing (and Enter!) to a
                      // shell prompt hidden behind it. Take focus straight back.
                      const refocus = (): void => {
                        if (box.isConnected && document.activeElement !== box) box.focus()
                      }
                      requestAnimationFrame(() => {
                        refocus()
                        requestAnimationFrame(refocus)
                      })
                    }}
                  />
                  <span className={styles.settingsLabel}>Show command line</span>
                </label>
              </div>
            </>
          )}

          {activeTab === 'appearance' && (
            <>
              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>List typography</div>
                <NumberSetting
                  label="Font size"
                  value={settings.fontSize}
                  range={FONT_SIZE_RANGE}
                  onCommit={(fontSize) => update({ fontSize })}
                />
                <NumberSetting
                  label="Row height"
                  value={settings.rowHeight}
                  range={ROW_HEIGHT_RANGE}
                  onCommit={(rowHeight) => update({ rowHeight })}
                />
                <div className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>List font</span>
                  <select
                    className={`${styles.settingsSelect} ${styles.inputWide}`}
                    value={settings.fontFamily}
                    onChange={(e) => update({ fontFamily: e.target.value })}
                  >
                    <option value="'SF Mono', 'Cascadia Code', 'Menlo', 'Consolas', 'Fira Code', ui-monospace, monospace">
                      Mono (default)
                    </option>
                    <option value="'Cascadia Code', 'Consolas', monospace">Cascadia Code</option>
                    <option value="'JetBrains Mono', monospace">JetBrains Mono</option>
                    <option value="-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif">
                      System UI
                    </option>
                  </select>
                </div>
              </div>

              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Color overrides</div>
                <p className={styles.settingsHint}>
                  Optional. Layers on the active theme; clear a swatch to restore the theme default.
                </p>
                {COLOR_OVERRIDE_META.map(({ key, label }) => {
                  const override = settings.colorOverrides[key]
                  const displayColor = override ?? currentColor(key)
                  return (
                    <div key={key} className={styles.settingsRow}>
                      <span className={styles.settingsLabel}>{label}</span>
                      <div className={styles.colorPickerRow}>
                        <input
                          type="color"
                          className={styles.colorSwatch}
                          aria-label={label}
                          value={displayColor}
                          onChange={(e) => setColorOverride(key, e.target.value)}
                        />
                        <span
                          className={`${styles.colorHex}${override ? ` ${styles.colorHexActive}` : ''}`}
                        >
                          {displayColor}
                        </span>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSecondary} ${styles.btnCompact}`}
                          disabled={!override}
                          onClick={() => setColorOverride(key, null)}
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  )
                })}
                <div className={styles.settingsActions}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnSecondary}`}
                    onClick={resetColorOverrides}
                    disabled={Object.keys(settings.colorOverrides).length === 0}
                  >
                    Reset colors
                  </button>
                </div>
              </div>
            </>
          )}

          {activeTab === 'behavior' && (
            <>
              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Confirmations</div>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.confirmDelete}
                    onChange={(e) => update({ confirmDelete: e.target.checked })}
                  />
                  <span className={styles.settingsLabel}>Confirm before delete</span>
                </label>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.confirmOverwrite}
                    onChange={(e) => update({ confirmOverwrite: e.target.checked })}
                  />
                  <span className={styles.settingsLabel}>Confirm before overwrite</span>
                </label>
              </div>

              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Command line</div>
                <label className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>Run commands in</span>
                  <select
                    className={styles.settingsSelect}
                    value={settings.commandTarget}
                    onChange={(e) => update({ commandTarget: e.target.value as 'terminal' | 'pane' })}
                  >
                    <option value="terminal">Terminal window</option>
                    <option value="pane">Output pane</option>
                  </select>
                </label>
                {settings.commandTarget === 'terminal' && rendererPlatform() !== 'win32' && (
                  <label className={styles.settingsRow}>
                    <span className={styles.settingsLabel}>Terminal</span>
                    <input
                      className={`${styles.settingsInput} ${styles.inputWide}`}
                      value={settings.terminal}
                      spellCheck={false}
                      placeholder="Auto"
                      onChange={(e) => update({ terminal: e.target.value })}
                    />
                  </label>
                )}
                <div className={styles.settingsRow}>
                  <span className={styles.settingsLabel}>Shell</span>
                  <input
                    className={`${styles.settingsInput} ${styles.inputWide}`}
                    value={settings.shell}
                    spellCheck={false}
                    placeholder="Auto"
                    onChange={(e) => update({ shell: e.target.value })}
                  />
                </div>
                <p className={styles.settingsHint}>
                  Leave blank for the default: your $SHELL on macOS/Linux (with the login-shell PATH on
                  macOS), pwsh or Windows PowerShell on Windows. Set a path (e.g. /bin/zsh, cmd.exe) to
                  override.
                </p>
              </div>

              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupTitle}>Updates</div>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.autoCheckForUpdates}
                    onChange={(e) => update({ autoCheckForUpdates: e.target.checked })}
                  />
                  <span className={styles.settingsLabel}>Check for updates on startup</span>
                </label>
                <label className={styles.settingsCheckbox}>
                  <input
                    type="checkbox"
                    checked={settings.autoDownloadUpdates}
                    onChange={(e) => update({ autoDownloadUpdates: e.target.checked })}
                  />
                  <span className={styles.settingsLabel}>
                    Pre-download in background (install via the Update badge next to the version)
                  </span>
                </label>
                <p className={styles.settingsHint}>
                  When an update is available, a badge appears beside the version in the menu bar.
                  Click it to install and restart — no toast spam.
                </p>
                <div className={styles.settingsActions} style={{ justifyContent: 'flex-start' }}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={async () => {
                      const api = (window as any).api
                      if (!api?.update?.checkForUpdates) {
                        showToast('Update system not available', { variant: 'warning' })
                        return
                      }
                      try {
                        await runUpdateCheck({
                          announceCurrent: true,
                          autoDownload: settings.autoDownloadUpdates
                        })
                      } catch {
                        showToast('Failed to check for updates', {
                          duration: 8000,
                          variant: 'error'
                        })
                      }
                    }}
                  >
                    Check now
                  </button>
                </div>
              </div>
            </>
          )}

          {activeTab === 'keyboard' && <KeybindingsEditor />}
        </div>
      </div>
    </Modal>
  )
}
