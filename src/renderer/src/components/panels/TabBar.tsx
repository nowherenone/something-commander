import React from 'react'
import styles from '../../styles/tabs.module.css'

export interface TabInfo {
  id: string
  label: string
}

interface TabBarProps {
  tabs: TabInfo[]
  activeTabId: string
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onNewTab: () => void
}

export function TabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab
}: TabBarProps): React.JSX.Element {
  return (
    <div className={styles.tabBar}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          className={`${styles.tab} ${tab.id === activeTabId ? styles.tabActive : ''}`}
          onClick={() => onSelectTab(tab.id)}
          onMouseDown={(e) => {
            // Middle click to close
            if (e.button === 1) {
              e.preventDefault()
              if (tabs.length > 1) onCloseTab(tab.id)
            }
          }}
        >
          <span className={styles.tabName}>{tab.label}</span>
          {tabs.length > 1 && (
            <span
              className={styles.tabClose}
              role="button"
              aria-label={`Close tab ${tab.label}`}
              onClick={(e) => {
                e.stopPropagation()
                onCloseTab(tab.id)
              }}
            >
              <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
                <path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </span>
          )}
        </button>
      ))}
      <button className={styles.tabNew} onClick={onNewTab} title="New tab (Ctrl+T)" aria-label="New tab">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}
