import { createRoot } from 'react-dom/client'
import App from './App'
import { applyThemeMode, getThemeMode } from './lib/theme'
import { installFlexGapPolyfill } from './lib/flex-gap'
import './styles/index.css'

// Ensure CSS variables and color-scheme match theme-init.js before first React paint.
applyThemeMode(getThemeMode())
// Chrome 84 parses flex `gap` but lays out with 0 spacing; activate margin-based fallback only if native flex gap fails.
installFlexGapPolyfill()

const rootEl = document.getElementById('root')
if (rootEl) {
  createRoot(rootEl).render(<App />)
}
