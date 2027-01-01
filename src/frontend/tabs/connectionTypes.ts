import type { ConnectionType } from '../../types/hydrabase'

import { ACCENT, GREEN, ORANGE, PURPLE } from '../theme'

export const transports = {
  CLIENT: { color: ACCENT, label: 'Client', legend: 'Client (ws://)', pie: '#79c0ff', prefix: 'ws://' },
  RTC: { color: ORANGE, label: 'RTC', legend: 'RTC', pie: ORANGE, prefix: 'rtc://' },
  SERVER: { color: GREEN, label: 'Server', legend: 'Server (wsc://)', pie: '#3fb950', prefix: 'wsc://' },
  UTP: { color: PURPLE, label: 'UTP', legend: 'UTP', pie: '#a371f7', prefix: 'utp://' },
} satisfies Record<ConnectionType, { color: string; label: string; legend: string; pie: string; prefix: string }>

export const transportOrder: ConnectionType[] = ['CLIENT', 'SERVER', 'UTP', 'RTC']
