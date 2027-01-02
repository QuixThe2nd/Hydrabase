import { type ComponentType, createContext, type CSSProperties, use } from 'react'

import type { HydrabaseStatus } from '../browser/status'
import type { Tab } from './components/Sidebar'

/** The files in `public` that the dashboard shows. */
export type ImageName = 'logo-white' | 'tmdb-logo'

export interface ImageProps {
  alt?: string
  style: CSSProperties
}

/** The web page that shows the dashboard, for the Hydrabase object that runs in it. */
export interface Page {
  /** Applies CSS to the dashboard and nothing else. Returns what removes it again. */
  addStyles: (css: string) => () => void
  /** Drawn by the dashboard itself, because the website does not serve these files. */
  images: Record<ImageName, ComponentType<ImageProps>>
  status: HydrabaseStatus
}

export const PageContext = createContext<Page | undefined>(undefined)

/** Undefined on a node. A page measures and can do less, so whatever only a node has must be left out if this is set. */
export const usePage = (): Page | undefined => use(PageContext)

/** The screens that a page can fill. */
export const getPageTabs = ({ address, isClosed, searchTypes }: HydrabaseStatus): Tab[] => [
  'overview',
  ...searchTypes.length > 0 && !isClosed ? ['search' as const] : [],
  ...address && !isClosed ? ['peers' as const] : [],
]

/** Returns whether the dashboard has this screen. A node has all of them. */
export const useHasTab = (): (tab: Tab) => boolean => {
  const page = usePage()
  const tabs = page && getPageTabs(page.status)
  return tab => tabs?.includes(tab) ?? true
}
