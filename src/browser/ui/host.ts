import { createRoot } from 'react-dom/client'

/** `!important` in here wins against every style of the website. Some values are inherited on purpose, so that it can hide the UI together with its element. */
const HOST_STYLES = `
  :host {
    all: initial !important;
    direction: ltr !important;
    display: block !important;
    height: 100% !important;
    min-width: 0 !important;
    pointer-events: inherit !important;
    unicode-bidi: isolate !important;
    visibility: inherit !important;
  }
`

/** The website cannot see that somebody is typing in here, and would take the keys for its own shortcuts. */
const keepKey = (event: KeyboardEvent) => {
  const isForWebsite = event.key === 'Escape' || event.key === 'Tab' || event.altKey || event.ctrlKey || event.metaKey
  if (!isForWebsite) event.stopPropagation()
}

/** React listens to `selectionchange` on the document of each root and never stops. Only `onSelect` needs that, which nothing here uses. */
const createQuietRoot = (shadow: ShadowRoot) => {
  Object.defineProperty(shadow, 'ownerDocument', { configurable: true, value: null })
  try {
    return createRoot(shadow)
  } finally {
    Reflect.deleteProperty(shadow, 'ownerDocument')
  }
}

/** Adds a place for React to `element` that shares no styles with the website. */
export const openHost = (element: Element) => {
  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'open' })
  /** Returns what removes them again. Unlike a style element, this needs no permission from a strict website. */
  const addStyles = (css: string) => {
    const sheet = new CSSStyleSheet()
    // The width of the window says nothing about that of the element
    sheet.replaceSync(css.replaceAll('@media (max-width', '@container hydrabase (max-width'))
    shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet]
    return () => { shadow.adoptedStyleSheets = shadow.adoptedStyleSheets.filter(other => other !== sheet) }
  }
  addStyles(HOST_STYLES)
  const root = createQuietRoot(shadow)
  for (const type of ['keydown', 'keypress', 'keyup'] as const) host.addEventListener(type, keepKey)
  element.appendChild(host)
  return {
    addStyles,
    close: () => {
      root.unmount()
      host.remove()
    },
    render: root.render.bind(root),
  }
}
