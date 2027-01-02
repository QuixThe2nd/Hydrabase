import type { HydrabaseSource } from './source'

import { Dashboard } from './Dashboard'
import { openHost } from './host'
import { logLine, startView, UPDATE_MS, updateView } from './view'

export type { HydrabaseSource }

export interface HydrabaseUI {
  /** Removes everything that the UI has added. The Hydrabase object stays connected. */
  readonly close: () => void
  /** Adds a short line to the activity feed, as text. */
  readonly log: (text: string) => void
  /** Shows another Hydrabase object from now on. The open screen and the activity feed stay. */
  readonly show: (db: HydrabaseSource) => void
}

/** Opens the dashboard of Hydrabase for what `createHydrabase` returned. It fills `element`, which needs a height, next to what is already in there. */
export const openHydrabaseUI = (element: Element, db: HydrabaseSource): HydrabaseUI => {
  // First, so that nothing has been added if this fails
  let view = startView(db.status())
  let source = db
  let isClosed = false
  const host = openHost(element)
  const draw = () => host.render(<Dashboard {...view} addStyles={host.addStyles} db={source} />)
  const timer = setInterval(() => {
    view = updateView(view, source.status())
    draw()
  }, UPDATE_MS)
  draw()

  return {
    close: () => {
      if (isClosed) return
      isClosed = true
      clearInterval(timer)
      host.close()
    },
    log: text => {
      if (isClosed) return
      view = logLine(view, String(text))
      draw()
    },
    show: next => {
      if (isClosed || next === source) return
      view = startView(next.status(), view.log)
      source = next
      draw()
    },
  }
}
