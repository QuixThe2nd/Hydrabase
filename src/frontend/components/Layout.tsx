import type { CSSProperties, ReactNode } from 'react'

import { usePage } from '../page'
import { ACCENT, BG, FONT_STYLES, GLOBAL_STYLES, NARROW_SIDEBAR_STYLES, TEXT } from '../theme'
import { Styles } from './Styles'

interface Props {
  children: ReactNode
  footer: ReactNode
  sidebar: ReactNode
}

const colors: CSSProperties = { background: BG, color: TEXT }
const font: CSSProperties = { fontFamily: "'JetBrains Mono','Courier New',monospace", fontSize: 13 }

/** In a web page, the dashboard fills the element that the website gives it, and its parts scroll on their own. */
const pageStyles = `
  .dashboard { --status-wrap: 0px; container: hydrabase / inline-size; display: grid; grid-template: minmax(0, 1fr) auto / auto minmax(0, 1fr); height: 100%; isolation: isolate; overflow: hidden; }
  .dashboard-content { animation: fadein .3s ease; overflow-y: auto; padding: 14px 16px; position: relative; }
  .dashboard-footer { grid-column: 1 / -1; min-width: 0; }
  :focus-visible { outline: 2px solid ${ACCENT}; outline-offset: -2px; }
  @media (max-width: 640px) { ${NARROW_SIDEBAR_STYLES} }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`

/** What every screen of the dashboard has around it. */
export const Layout = ({ children, footer, sidebar }: Props) => usePage()
  ? <div className="dashboard" style={{ ...colors, ...font }}>
    <Styles css={GLOBAL_STYLES + pageStyles} />
    {sidebar}
    <div className="dashboard-content">{children}</div>
    <div className="dashboard-footer">{footer}</div>
  </div>
  : <div style={{ ...colors, display: 'flex', ...font, minHeight: '100vh' }}>
    <Styles css={FONT_STYLES + GLOBAL_STYLES} />
    {sidebar}
    <div style={{ animation: 'fadein .3s ease', flex: 1, minWidth: 0, padding: '14px 16px calc(70px + var(--status-wrap))' }}>{children}</div>
    <div style={{ bottom: 0, left: 0, position: 'fixed', right: 0, zIndex: 47 }}>{footer}</div>
  </div>
