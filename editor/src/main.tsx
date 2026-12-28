/**
 * File Description: Browser entry for Aideos Studio: mounts the app.
 * Inputs and outputs: DOM root element -> mounted React application tree.
 * Used by: editor/index.html (browser application entry point).
 */

import { createRoot } from 'react-dom/client'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <App />
)

// SCRATCH BREAK (037-10 proof, never merge): an error the journey must catch through page.errors.
setTimeout(() => console.error("Html5Audio simultaneously mount (scratch break)"), 1500);
