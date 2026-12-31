import { ChevronDown, ImageOff } from 'lucide-react'
import { useId, useState } from 'react'

import type { Movie, Show } from '../../types/hydrabase-schemas'

import { ACCENT, BG3, BORD, confColor, panel, TEXT } from '../theme'
import { fmtFound } from '../utils'

type Film = Movie | Show

const secondary = '#94a9bc'
const percent = (confidence: number) => `${(confidence * 100).toFixed(1)}%`
const technical = (film: Film) => [
  ['Popularity', film.popularity],
  ['Soul ID', film.soul_id],
  ['Confidence', percent(film.confidence)],
  ['Plugin ID', film.plugin_id],
  ['release_date' in film ? 'Movie ID' : 'Show ID', film.id],
] as const

const httpsAddress = (address?: string) => {
  if (!address || !/^https:\/\//iu.test(address)) return undefined
  try {
    return new URL(address).href
  } catch {
    return undefined
  }
}

const Poster = ({ src }: { src: string }) => {
  const [failed, setFailed] = useState(false)
  const url = httpsAddress(src)
  return <span className="film-poster">
    {url && !failed
      ? <img alt="" height={60} loading="lazy" onError={() => setFailed(true)} src={url} style={{ objectFit: 'cover' }} width={40} />
      : <ImageOff aria-label="No poster" role="img" size={17} />}
  </span>
}

const FilmDetails = ({ film }: { film: Film }) => {
  const url = httpsAddress(film.external_urls.tmdb)
  const fields = [...technical(film), ['Original language', film.original_language || 'Unknown'], ['Address', film.address]] as const
  return <div className="film-details">
    <div>
      <p style={{ marginBottom: 8, maxWidth: '72ch' }}>{film.overview.trim() || 'No overview available.'}</p>
      {url && <a aria-label={`View on TMDB: ${film.name} (opens in a new tab)`} href={url} rel="noopener noreferrer" style={{ color: ACCENT }} target="_blank">View on TMDB ↗</a>}
    </div>
    <dl>{fields.map(([label, value]) => <div key={label} style={{ display: 'flex', gap: 10 }}>
      <dt style={{ color: secondary, flexShrink: 0 }}>{label}</dt><dd>{value}</dd>
    </div>)}</dl>
  </div>
}

const FilmRow = ({ expanded, film, toggle }: { expanded: boolean; film: Film; toggle: () => void }) => {
  const id = useId()
  const date = 'release_date' in film ? film.release_date : film.first_air_date
  const { name, original_name, vote_average, vote_count } = film
  return <tbody>
    <tr className="film-row">
      <td><Poster key={film.image_url} src={film.image_url} /></td>
      <td>
        <button aria-controls={expanded ? id : undefined} aria-expanded={expanded} className="film-title" onClick={toggle} type="button">
          <bdi>{name}</bdi><ChevronDown aria-hidden size={14} />
        </button>
        {original_name && name !== original_name && <div lang={film.original_language || undefined} style={{ color: secondary }}><bdi>{original_name}</bdi></div>}
      </td>
      <td>{date || 'Date unknown'}</td>
      <td>{film.genres.join(', ') || 'No genres'}</td>
      <td>{vote_count > 0 ? <><strong>{vote_average.toFixed(1)}/10</strong> <span className="film-votes">{vote_count.toLocaleString()} {vote_count === 1 ? 'vote' : 'votes'}</span></> : 'Not rated'}</td>
      {technical(film).map(([label, value]) => <td className="film-tech" key={label}>{value}</td>)}
    </tr>
    {expanded && <tr id={id}><td colSpan={10}><FilmDetails film={film} /></td></tr>}
  </tbody>
}

export const FilmResults = ({ elapsed, films, type }: { elapsed: null | number; films: Film[]; type: 'movies' | 'shows' }) => {
  const [selected, setSelected] = useState<Film | null>(null)
  const [first] = films
  if (!first) return <div style={panel({ lineHeight: 1.6, padding: 14 })}>
    <strong>No {type} found.</strong>
    <p style={{ color: secondary }}>The node needs TMDB_API_KEY to search for movies and shows.</p>
  </div>
  const columns = ['Poster', 'Title', type === 'movies' ? 'Release date' : 'First aired', 'Genres', 'Rating', ...technical(first).map(([label]) => label)]
  const avg = films.reduce((sum, film) => sum + film.confidence, 0) / films.length
  return <>
    <div style={{ color: secondary, fontSize: 12 }}>
      {fmtFound(films.length, type)} · {elapsed?.toFixed(0)}ms · avg confidence <span style={{ color: confColor(avg) }}>{percent(avg)}</span>
    </div>
    <div style={panel({ containerType: 'inline-size' })}>
      <table aria-label={`${type} found`} className="film-table">
        <thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        {films.map(film => <FilmRow expanded={selected === film} film={film} key={film.soul_id} toggle={() => setSelected(selected === film ? null : film)} />)}
      </table>
    </div>
  </>
}

const filmStyles = `
  .film-search { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .film-search input { border-color: ${secondary} !important; }
  .film-search input::placeholder { color: ${secondary}; }
  .film-poster img { outline: 1px solid rgb(255 255 255 / 10%); outline-offset: -1px; }
  .film-search .fbtn { font-size: 12px; min-height: 28px; }
  .film-search .fbtn:not(.on) { color: ${TEXT}; }
  .film-search .fbtn.on { font-weight: 700; border-color: ${ACCENT}; }
  .film-search :is(button, input, a) { scroll-margin-block-end: 64px; }
  .film-search :focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
  .film-table { border-collapse: collapse; table-layout: fixed; width: 100%; font-size: 12px; line-height: 1.5; text-align: start; }
  .film-table th { text-align: start; color: ${secondary}; text-transform: uppercase; font-size: 10px; letter-spacing: .06em; padding: 8px; }
  .film-table th:first-child { width: 60px; }
  .film-table th:nth-child(2) { width: 20%; }
  .film-table th:nth-child(4) { width: 14%; }
  .film-table th:nth-child(7) { width: 12%; }
  .film-row { position: relative; border-top: 1px solid ${BORD}; }
  .film-row td { padding: 8px; }
  .film-title { display: flex; align-items: center; gap: 6px; color: ${TEXT}; background: none; border: none; font: inherit; font-weight: 700; text-align: start; cursor: pointer; }
  .film-title::after { content: ''; position: absolute; inset: 0; }
  .film-title svg { flex-shrink: 0; color: ${ACCENT}; }
  .film-title[aria-expanded=true] svg { transform: rotate(180deg); }
  .film-row:has([aria-expanded=true]), .film-details { background: ${BG3}; }
  .film-title[aria-expanded=true] { color: ${ACCENT}; }
  .film-poster { display: grid; place-items: center; width: 40px; height: 60px; background: ${BORD}; color: ${secondary}; border-radius: 4px; overflow: hidden; }
  .film-votes { display: block; color: ${secondary}; }
  .film-tech { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  .film-details { display: grid; grid-template-columns: 3fr 2fr; gap: 16px; padding: 8px 16px 16px; }
  .film-details a { display: inline-block; min-height: 24px; }
  @media (hover: hover) { .film-row:hover { background: ${BG3}; } }
  @container (max-width: 1080px) {
    .film-tech, .film-table th:nth-child(n+6) { display: none; }
    .film-table th:nth-child(2), .film-table th:nth-child(4) { width: 28%; }
  }
  @container (max-width: 650px) {
    .film-table, .film-table tbody, .film-table tr, .film-table td:not(.film-tech) { display: block; }
    .film-table thead { display: none; }
    .film-table .film-row { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 2px 12px; padding: 12px; }
    .film-row td { padding: 0; }
    .film-row td:first-child { grid-row: span 4; }
    .film-votes { display: inline; }
    .film-details { grid-template-columns: minmax(0, 1fr); padding: 12px; }
  }
  @media (max-width: 640px) {
    .film-search input { font-size: 16px !important; }
    .search-sidebar { width: 76px !important; overflow-y: auto; }
    .search-sidebar > :first-child { padding: 12px 0 !important; text-align: center; }
    .search-sidebar > :first-child span { display: inline-block; line-height: 1.1; width: 6ch; word-break: break-all; }
    .search-sidebar > :first-child img, .search-sidebar > :last-child, .search-sidebar nav + div { display: none !important; }
    .search-sidebar nav button { flex-direction: column; font-size: 11px !important; gap: 4px !important; padding: 8px 0 !important; }
    .search-sidebar nav span { margin-left: 0 !important; }
  }
  @media (prefers-reduced-motion: reduce) { .film-search * { animation: none !important; transition: none !important; } }
`

export const FilmNotice = ({ status }: { status: null | string }) => <>
  <style>{filmStyles}</style>
  <div role="status" style={{ clipPath: 'inset(50%)', height: 1, overflow: 'hidden', position: 'absolute', width: 1 }}>{status}</div>
  <div style={{ alignItems: 'center', display: 'flex', gap: 10 }}>
    <img alt="TMDB" src="/tmdb-logo.svg" style={{ flexShrink: 0, height: 8 }} />
    <p style={{ color: secondary, fontSize: 12, lineHeight: 1.5 }}>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
  </div>
</>
