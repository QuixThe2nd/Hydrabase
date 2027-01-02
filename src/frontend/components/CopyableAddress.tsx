import { useEffect, useState } from 'react'

import { useClickable } from '../hooks/useClickable'
import { ACCENT, MUTED } from '../theme'

const style = { color: ACCENT, fontFamily: 'monospace', fontSize: 12, overflowWrap: 'break-word', wordBreak: 'break-all' } as const

const CopyButton = ({ address }: { address: `0x${string}` }) => {
  const [copied, setCopied] = useState(false)
  // The address can be selected by hand if the browser refuses.
  const clickable = useClickable(() => { navigator.clipboard.writeText(address).then(() => setCopied(true), () => undefined) })

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1_500)
    return () => clearTimeout(timer)
  }, [copied])

  return <div {...clickable} style={{ ...style, cursor: 'pointer' }} title="Click to copy">
    {address}
    <span style={{ color: MUTED, fontSize: 10, marginLeft: 8 }}>{copied ? '✓ copied' : '⎘'}</span>
  </div>
}

/** Browsers have no clipboard for pages that were loaded over plain HTTP. */
export const CopyableAddress = ({ address }: { address: `0x${string}` }) => 'clipboard' in navigator
  ? <CopyButton address={address} />
  : <div style={style}>{address}</div>
