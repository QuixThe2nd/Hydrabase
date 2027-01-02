import type { Page } from '../../frontend/page'

import hydrabaseLogo from '../../../public/logo-white.svg' with { type: 'text' }
import tmdbLogo from '../../../public/tmdb-logo.svg' with { type: 'text' }

/** Both files consist of one path. */
const getPath = (svg: string) => / d="(?<path>[^"]+)"/u.exec(svg)?.groups?.['path']
const HYDRABASE = getPath(hydrabaseLogo)
const TMDB = getPath(tmdbLogo)

const describe = (alt?: string) => alt ? { 'aria-label': alt, role: 'img' } : { 'aria-hidden': true }

/** Drawn instead of loaded, because a strict website allows no pictures but its own, not even from `data:`. */
export const LOGOS: Page['images'] = {
  'logo-white': ({ alt, style }) => <svg {...describe(alt)} style={style} viewBox="0 0 400 400">
    <path d={HYDRABASE} fill="#fff" fillRule="evenodd" />
  </svg>,
  'tmdb-logo': ({ alt, style }) => <svg {...describe(alt)} style={style} viewBox="0 0 273.42 35.52">
    <linearGradient gradientUnits="userSpaceOnUse" id="tmdb-gradient" x2="273.42" y1="17.76" y2="17.76">
      <stop offset="0" stopColor="#90cea1" />
      <stop offset="0.56" stopColor="#3cbec9" />
      <stop offset="1" stopColor="#00b3e5" />
    </linearGradient>
    <path d={TMDB} fill="url(#tmdb-gradient)" />
  </svg>,
}
