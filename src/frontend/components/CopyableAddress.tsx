import { useState } from 'react'

import { useClickable } from '../hooks/useClickable'
import { ACCENT, MUTED } from '../theme'

export const CopyableAddress = ({ address }: { address: `0x${string}` }) => {
  const [copied, setCopied] = useState(false)
  const clickable = useClickable(() => {
    navigator.clipboard.writeText(address).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  })

  return <div {...clickable} style={{ color: ACCENT, cursor: 'pointer', fontFamily: 'monospace', fontSize: 12, overflowWrap: 'break-word', wordBreak: 'break-all' }} title="Click to copy">
    {address}
    <span style={{ color: MUTED, fontSize: 10, marginLeft: 8 }}>{copied ? '✓ copied' : '⎘'}</span>
  </div>
}
