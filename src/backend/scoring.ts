import { Parser } from 'expr-eval'

import type { Config, PluginAccuracy } from '../types/hydrabase'

export const DEFAULT_FORMULAS: Config['formulas'] = {
  finalConfidence: 'avg(x, y, z)',
  pluginConfidence: 'x / (x + y)',
}

/** How much of a plugin's ID for a result counts for its soul ID. Peers only recognise each other's results if they agree on it. */
export const DEFAULT_SOUL_ID_CUTOFF = 32

export const avg = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0) / numbers.length

/** How far a peer is right on average, over the plugins that this node can check it with. Without any, it is not trusted. */
export const scorePlugins = (formula: string, accuracies: PluginAccuracy[], installedPlugins: Set<string>): number => {
  // Peers choose the plugin IDs of their answers, so these must never be the keys of an object
  const matches = new Map<string, Omit<PluginAccuracy, 'plugin_id'>>()
  for (const { match, mismatch, plugin_id } of accuracies) {
    if (!installedPlugins.has(plugin_id)) continue
    const entry = matches.get(plugin_id) ?? { match: 0, mismatch: 0 }
    matches.set(plugin_id, { match: entry.match + match, mismatch: entry.mismatch + mismatch })
  }
  const scores = [...matches.values()].map(({ match, mismatch }) => Parser.evaluate(formula, { x: match, y: mismatch }))
  return scores.length > 0 ? avg(scores) : 0
}
