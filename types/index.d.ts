/** USD a precio de API por clave (día 'YYYY-MM-DD', modelo o proyecto). */
export type Totals = Record<string, number>

export type Summary = {
  days: Totals
  models: Totals
  projects: Totals
  files: number
  isScanning: boolean
  scannedAt: number
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'ahorro-suscripcion': { summary: Shaped<Summary>; price: number }
  }
}
