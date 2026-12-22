/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { localServiceProblem } from './src/audio/live/services.ts'

const backendTarget = process.env.MU3D_BACKEND_URL ?? 'http://127.0.0.1:8000'
if (localServiceProblem(new URL(backendTarget).hostname)) throw new Error('MU3D_BACKEND_URL must point to a local service.')

// Same policy as the backend (backend/main.py): only this page may use an audio input.
const securityHeaders = { 'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), display-capture=()' }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    headers: securityHeaders,
    proxy: { '/api': { target: backendTarget, changeOrigin: true, ws: true } },
  },
  preview: {
    port: 4173,
    headers: securityHeaders,
    proxy: { '/api': { target: backendTarget, changeOrigin: true, ws: true } },
  },
  worker: { format: 'es' },
  build: {
    chunkSizeWarningLimit: 1800,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/tests/setup.ts'],
    restoreMocks: true,
  },
})
