import { expect, it } from 'bun:test'

import type { MetadataPlugin } from '../types/hydrabase-schemas'

import { movie, show } from '../backend/testing/films'
import { checkPlugin } from './plugins'

const check = (plugin: MetadataPlugin) => {
  const warnings: string[] = []
  return { plugin: checkPlugin(plugin, message => warnings.push(message)), warnings }
}

it('calls the plugin of a website as its own object, and adds no method that it lacks', async () => {
  class Films implements MetadataPlugin {
    readonly id = 'films'
    private readonly found = [movie('1')]
    searchMovies() { return Promise.resolve(this.found) }
  }
  const { plugin, warnings } = check(new Films())
  expect([plugin.id, await plugin.searchMovies?.('query')]).toEqual(['films', [movie('1')]])
  expect([plugin.searchShows, plugin.searchTracks, warnings]).toEqual([undefined, undefined, []])
})

it('drops the rows that other pages would refuse, and says why', async () => {
  const unusable = [null, 'text', { id: 1 }, { ...movie('2'), popularity: 'high' }]
  const { plugin, warnings } = check({ id: 'films', searchMovies: () => Promise.resolve([...unusable, { ...movie('1'), extra: () => undefined }] as never), searchShows: () => Promise.resolve([show('3')]) })
  expect(await plugin.searchMovies?.('query')).toEqual([movie('1')])
  expect(warnings).toEqual([expect.stringMatching(/^Plugin films: searchMovies\(\) returned 4 unusable results\. The first one: .+/u)])
  expect(await plugin.searchShows?.('query')).toEqual([show('3')])
  expect(warnings).toHaveLength(1)
})

it('finds nothing when a plugin fails in any way, and says why', async () => {
  const { plugin, warnings } = check({
    id: 'films',
    searchAlbums: () => Promise.reject(new Error('No network')),
    searchArtists: () => { throw new Error('Broken') },
    searchMovies: () => Promise.resolve({ results: [] } as never),
    searchShows: () => undefined as never,
    // eslint-disable-next-line prefer-promise-reject-errors -- Websites do this
    searchTracks: () => Promise.reject('Just text'),
  })
  expect([await plugin.searchAlbums?.(''), await plugin.searchArtists?.(''), await plugin.searchMovies?.(''), await plugin.searchShows?.(''), await plugin.searchTracks?.('')]).toEqual([[], [], [], [], []])
  expect(warnings).toEqual([
    'Plugin films: searchAlbums() failed: No network',
    'Plugin films: searchArtists() failed: Broken',
    'Plugin films: searchMovies() failed: It returned no array',
    'Plugin films: searchShows() failed: It returned no array',
    'Plugin films: searchTracks() failed: Just text',
  ])
})
