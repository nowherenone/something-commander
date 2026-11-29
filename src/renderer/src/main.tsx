import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ViewerPage } from './pages/ViewerPage'
import { EditorPage } from './pages/EditorPage'
import { TestHarness } from './pages/TestHarness'
import { installDragGuards } from './utils/drag-guards'
import { installAutoRefresh } from './services/auto-refresh'
import { installEntrySavedRefresh } from './services/entry-saved-refresh'
import './styles/global.css'

installDragGuards()

// Live folder watching belongs to the main window only: the viewer / editor
// windows have no panels, and the browser-only test harness has no IPC.
const hash = window.location.hash
const isSecondaryPage = ['#/viewer', '#/editor', '#/test-harness'].some((h) => hash.startsWith(h))
if (!isSecondaryPage && typeof window.api !== 'undefined') {
  installAutoRefresh()
  installEntrySavedRefresh()
}

function Router(): React.JSX.Element {
  const hash = window.location.hash

  if (hash.startsWith('#/viewer')) {
    const params = new URLSearchParams(hash.split('?')[1] || '')
    const filePath = params.get('file') || ''
    const fileName = params.get('name') || 'Unknown'
    return <ViewerPage filePath={filePath} fileName={fileName} />
  }

  if (hash.startsWith('#/test-harness')) {
    return <TestHarness />
  }

  if (hash.startsWith('#/editor')) {
    const params = new URLSearchParams(hash.split('?')[1] || '')
    const filePath = params.get('file') || ''
    const fileName = params.get('name') || 'Unknown'
    return <EditorPage filePath={filePath} fileName={fileName} />
  }

  return <App />
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Router />
  </React.StrictMode>
)
