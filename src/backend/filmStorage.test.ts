import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it, jest, setSystemTime } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Movie, Show } from '../types/hydrabase-schemas'

import { startFilmExpiry } from './filmExpiry'
import { captureLogs, closeTestNodes, createTestNode } from './testing/peerManager'

const DRIZZLE_DIR = path.join(import.meta.dir, '../../drizzle')
const MAX_AGE_MS = 180 * 86_400_000
const HOUR_MS = 3_600_000
const START = Date.parse('2026-01-01T00:00:00Z')

const film = {
  address: '0x0' as const,
  confidence: 1,
  external_urls: { tmdb: 'https://www.themoviedb.org/movie/550' },
  genres: ['Drama', 'War, Politics'],
  id: '550',
  image_url: '',
  name: 'Fight Club',
  original_language: 'en',
  original_name: 'Kampfklub',
  overview: '',
  plugin_id: 'TMDB',
  popularity: 73.433,
  soul_id: 'soul_1',
  vote_average: 8.433,
  vote_count: 26_279,
}
const MOVIE: Movie = { ...film, release_date: '1999-10-15' }
const SHOW: Show = { ...film, first_air_date: '' }

const tempDirs: string[] = []

afterEach(async () => {
  jest.useRealTimers()
  setSystemTime()
  await closeTestNodes()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true })
})

/** The repositories of a node, and how many films and TV shows its database holds, also the ones that are too old to return. */
const createStorage = () => {
  const { repos, sqlite } = createTestNode()
  const count = () => ['movies', 'shows'].map(table => sqlite.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n)
  return { count, repos, sqlite }
}

describe('saved films and TV shows', () => {
  it('are found by either name, exactly as they were saved', () => {
    const { repos } = createStorage()
    repos.movie.upsertAllFromPlugin([MOVIE])
    repos.show.upsertAllFromPlugin([SHOW])

    for (const query of ['fight', 'KAMPF']) {
      expect(repos.movie.searchByName(query)).toEqual([MOVIE])
      expect(repos.show.searchByName(query)).toEqual([SHOW])
    }
    expect(repos.movie.searchByName('other')).toEqual([])
  })

  it('are returned until they are 180 days old, and not after that', () => {
    const { repos } = createStorage()
    setSystemTime(START)
    repos.movie.upsertAllFromPlugin([MOVIE])
    repos.show.upsertAllFromPlugin([SHOW])

    setSystemTime(START + MAX_AGE_MS)
    expect([repos.movie.searchByName('fight'), repos.show.searchByName('fight')]).toEqual([[MOVIE], [SHOW]])
    setSystemTime(START + MAX_AGE_MS + 1)
    expect([repos.movie.searchByName('fight'), repos.show.searchByName('fight')]).toEqual([[], []])
  })

  it('last another 180 days once they are fetched again', () => {
    const { count, repos } = createStorage()
    setSystemTime(START)
    repos.movie.upsertAllFromPlugin([MOVIE, { ...MOVIE, id: '551' }])
    setSystemTime(START + MAX_AGE_MS)
    repos.movie.upsertAllFromPlugin([{ ...MOVIE, vote_count: 1 }])

    setSystemTime(START + 2 * MAX_AGE_MS)
    repos.movie.deleteExpired()

    expect(repos.movie.searchByName('fight')).toEqual([{ ...MOVIE, vote_count: 1 }])
    expect(count()).toEqual([1, 0])
  })
})

describe('film expiry', () => {
  it('deletes what is too old at once and then every hour, and nothing else', () => {
    jest.useFakeTimers()
    const { count, repos } = createStorage()
    jest.setSystemTime(START)
    repos.movie.upsertAllFromPlugin([MOVIE])
    repos.show.upsertAllFromPlugin([SHOW])
    jest.setSystemTime(START + HOUR_MS)
    repos.movie.upsertAllFromPlugin([{ ...MOVIE, id: '551' }])

    jest.setSystemTime(START + MAX_AGE_MS)
    const timer = startFilmExpiry(repos)
    expect(count()).toEqual([2, 1])
    jest.advanceTimersByTime(HOUR_MS)
    expect(count()).toEqual([1, 0])
    jest.advanceTimersByTime(HOUR_MS)
    expect(count()).toEqual([0, 0])
    clearInterval(timer)
  })

  it('reports a database that cannot delete, and still handles the other table', () => {
    const { count, repos, sqlite } = createStorage()
    setSystemTime(START)
    repos.movie.upsertAllFromPlugin([MOVIE])
    repos.show.upsertAllFromPlugin([SHOW])
    sqlite.run("CREATE TRIGGER keep_movies BEFORE DELETE ON movies BEGIN SELECT RAISE(ABORT, 'disk is full'); END")
    setSystemTime(START + MAX_AGE_MS + 1)
    const logs = captureLogs()

    clearInterval(startFilmExpiry(repos))

    expect(count()).toEqual([1, 0])
    expect(logs.find(({ sink, text }) => sink === 'console' && text.includes('disk is full'))).toBeDefined()
  })
})

describe('migration 0015', () => {
  /** Migrates a database as the version would whose latest migration is number `last`. */
  const migrateTo = (db: ReturnType<typeof drizzle>, last: number) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrabase-test-'))
    tempDirs.push(dir)
    fs.cpSync(DRIZZLE_DIR, dir, { recursive: true })
    const journalPath = path.join(dir, 'meta/_journal.json')
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] }
    fs.writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter(({ idx }) => idx <= last) }))
    migrate(db, { migrationsFolder: dir })
  }

  it('adds the tables for films and TV shows, and leaves every other table and row as it was', () => {
    const sqlite = new Database(':memory:')
    const db = drizzle(sqlite)
    migrateTo(db, 14)
    sqlite.run(`INSERT INTO tracks (address, album, artist_id, artists, confidence, duration_ms, external_urls, id, image_url, name, plugin_id, popularity, preview_url, soul_id)
      VALUES ('0x0', 'Album', '7', 'Artist', 1, 1000, '{}', '1', 'https://image.test/1', 'Track', 'iTunes', 5, '', 'soul_1'), ('0xabc', 'Album', NULL, 'Artist', 0.5, 1000, '{}', '1', 'https://image.test/1', 'Track', 'iTunes', 5, '', 'soul_1')`)
    sqlite.run("INSERT INTO artists (address, confidence, external_urls, followers, genres, id, image_url, name, plugin_id, popularity, soul_id) VALUES ('0x0', 1, '{}', 3, 'Pop', '7', '', 'Artist', 'iTunes', 5, 'soul_7')")
    sqlite.run("INSERT INTO albums (address, confidence, id, plugin_id, soul_id, name) VALUES ('0xabc', 0.5, '9', 'Spotify', 'soul_9', NULL)")
    sqlite.run("INSERT INTO settings (key, updated_at, updated_by, value) VALUES ('theme', 1, 'test', 'dark')")
    const readTables = () => {
      const tables = sqlite.query<{ name: string; sql: string }, []>("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND tbl_name NOT IN ('movies', 'shows') ORDER BY name").all()
      const names = sqlite.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('movies', 'shows', '__drizzle_migrations', 'sqlite_sequence')").all()
      return { rows: names.map(({ name }) => [name, sqlite.query(`SELECT * FROM ${name}`).all()]), tables }
    }
    const before = readTables()

    migrateTo(db, 15)

    expect(readTables()).toEqual(before)
    expect(before.rows.filter(([, rows]) => rows?.length)).toHaveLength(4)
    expect(sqlite.query('SELECT * FROM movies UNION ALL SELECT * FROM shows').all()).toEqual([])
    sqlite.close()
  })
})
