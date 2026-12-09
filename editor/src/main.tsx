/**
 * File Description: Browser entry for Aideos Studio: mounts the app.
 * Inputs and outputs: DOM root element -> mounted React application tree.
 * Used by: editor/index.html (browser application entry point).
 */

import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <App />
)
