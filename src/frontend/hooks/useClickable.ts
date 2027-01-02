import type { KeyboardEvent } from 'react'

import { usePage } from '../page'

/** Props for an element that is no button but reacts to clicks. In a web page the keyboard can reach and press it too. */
export const useClickable = (onClick: () => void) => usePage()
  ? {
    onClick,
    onKeyDown: (event: KeyboardEvent) => {
      // Buttons inside of the element handle their own keys
      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      onClick()
    },
    tabIndex: 0,
  }
  : { onClick }
