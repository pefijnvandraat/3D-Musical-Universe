import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { initApp } from './app/controller'
import { registerBuiltInInstruments } from './instruments'
import './index.css'

registerBuiltInInstruments()
initApp()

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
