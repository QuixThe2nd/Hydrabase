// @ts-expect-error: This is supported by bun
import VERSION from '../../VERSION' with { type: 'text' }
/** Defaults to React's production build under `bun start` or NODE_ENV=production. */
export const buildWebUI = async (production = process.env['HYDRABASE_SUPERVISED'] === 'true' || process.env['NODE_ENV'] === 'production'): Promise<void> => {
  const result = await Bun.build({
    conditions: ['browser', 'module', 'import'],
    define: {
      __CDN_URL__: 'https://cdn.jsdelivr.net/npm/@iplookup/country/',
      'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
      VERSION: JSON.stringify(VERSION)
    },
    entrypoints: ['./src/frontend/main.tsx'],
    // Has to match NODE_ENV: React's production build does not have the function development JSX calls.
    jsx: { development: !production },
    outdir: './dist',
    target: 'browser',
  })

  if (!result.success) throw new Error('[WEBUI] Build failed')
}

export const serveStaticFile = (pathname: string): Response | undefined => {
  const isAssetRequest = pathname.includes('.')
  const isAppRoute = pathname === '/'
    || pathname === '/dht'
    || pathname === '/messages'
    || pathname === '/overview'
    || pathname === '/peers'
    || pathname === '/search'
    || pathname === '/votes'

  if (pathname === '/') return new Response(Bun.file('./src/frontend/index.html'))
  if (pathname === '/src/main.tsx') return new Response(Bun.file('./dist/main.js'))
  if (pathname === '/logo-white.svg') return new Response(Bun.file('./public/logo-white.svg'))
  if (pathname === '/tmdb-logo.svg') return new Response(Bun.file('./public/tmdb-logo.svg'))
  if (pathname === '/favicon.ico') return new Response(Bun.file('./public/favicon.ico'))
  // Support SPA deep-link refreshes for frontend routes.
  if (isAppRoute || (!isAssetRequest && pathname !== '/auth')) return new Response(Bun.file('./src/frontend/index.html'))
  return undefined
}
