import { useLayoutEffect } from 'react'

import { usePage } from '../page'

/** The CSS of a component. In a web page it reaches only the dashboard, and needs no permission for inline styles. */
export const Styles = ({ css }: { css: string }) => {
  const addStyles = usePage()?.addStyles
  useLayoutEffect(() => addStyles?.(css), [addStyles, css])
  return addStyles ? null : <style>{css}</style>
}
