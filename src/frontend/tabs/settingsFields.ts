import type { Config, RuntimeConfigPatch } from '../../types/hydrabase'

export interface SettingsDraft extends Omit<Config, 'apiKey'> {
  apiKey: string
}

export type SettingsField =
  | FieldOf<'checkbox', boolean>
  | FieldOf<'number', number>
  | (FieldOf<'select', Transport> & { options: readonly Transport[] })
  | FieldOf<'text', string>

interface FieldOf<Kind extends string, V> {
  /** Set by the node itself: shown, but never editable or saved. */
  autoManaged?: true
  kind: Kind
  label: string
  setting: Setting<V>
}

type Group = 'dht' | 'formulas' | 'node' | 'rpc' | 'upnp'

/** Typed access to one config value. `path` is the name used for environment locks. */
interface Setting<V> {
  copyToPatch: (patch: RuntimeConfigPatch, draft: SettingsDraft) => RuntimeConfigPatch
  path: string
  read: (draft: SettingsDraft) => undefined | V
  write: (draft: SettingsDraft, value: V) => SettingsDraft
}

type Transport = Config['node']['preferTransport']

const topLevel = <K extends Exclude<keyof SettingsDraft, Group>>(key: K): Setting<SettingsDraft[K]> => ({
  copyToPatch: (patch, draft) => ({ ...patch, [key]: draft[key] }),
  path: key,
  read: draft => draft[key],
  write: (draft, value) => ({ ...draft, [key]: value }),
})

const grouped = <G extends Group, K extends keyof SettingsDraft[G] & string>(group: G, key: K): Setting<NonNullable<SettingsDraft[G][K]>> => ({
  // Only node.bio is optional; it is saved as an empty string when missing.
  copyToPatch: (patch, draft) => draft[group] ? { ...patch, [group]: { ...patch[group], [key]: draft[group][key] ?? '' } } : patch,
  path: `${group}.${key}`,
  read: draft => draft[group]?.[key] ?? undefined,
  write: (draft, value) => ({ ...draft, [group]: { ...draft[group], [key]: value } }),
})

export const SETTINGS_SECTIONS: readonly (readonly [title: string, fields: readonly SettingsField[]])[] = [
  ['General', [
    { kind: 'text', label: 'API Key', setting: topLevel('apiKey') },
    { kind: 'text', label: 'Bootstrap Peers', setting: topLevel('bootstrapPeers') },
    { kind: 'number', label: 'Soul ID Cutoff', setting: topLevel('soulIdCutoff') },
    { kind: 'checkbox', label: 'Enable Telemetry (Sentry)', setting: topLevel('telemetry') },
  ]],
  ['Node', [
    { kind: 'text', label: 'Username', setting: grouped('node', 'username') },
    { kind: 'text', label: 'Hostname', setting: grouped('node', 'hostname') },
    { kind: 'text', label: 'Connect Message', setting: grouped('node', 'connectMessage') },
    { kind: 'text', label: 'Bio', setting: grouped('node', 'bio') },
    { kind: 'text', label: 'Listen Address', setting: grouped('node', 'listenAddress') },
    { kind: 'number', label: 'Port', setting: grouped('node', 'port') },
    { kind: 'select', label: 'Preferred Transport', options: ['TCP', 'UTP'], setting: grouped('node', 'preferTransport') },
    { autoManaged: true, kind: 'text', label: 'Node IP (auto-managed)', setting: grouped('node', 'ip') },
  ]],
  ['RPC & DHT', [
    { kind: 'text', label: 'RPC Prefix', setting: grouped('rpc', 'prefix') },
    { kind: 'text', label: 'Bootstrap Nodes', setting: grouped('dht', 'bootstrapNodes') },
    { kind: 'number', label: 'Reannounce', setting: grouped('dht', 'reannounce') },
    { kind: 'text', label: 'Room Seed', setting: grouped('dht', 'roomSeed') },
    { kind: 'checkbox', label: 'Require Ready', setting: grouped('dht', 'requireReady') },
  ]],
  ['Formulas', [
    { kind: 'text', label: 'Plugin Confidence', setting: grouped('formulas', 'pluginConfidence') },
    { kind: 'text', label: 'Final Confidence', setting: grouped('formulas', 'finalConfidence') },
  ]],
  ['UPnP', [
    { kind: 'number', label: 'UPnP Reannounce', setting: grouped('upnp', 'reannounce') },
    { kind: 'number', label: 'UPnP TTL', setting: grouped('upnp', 'ttl') },
  ]],
]

// Saved patches list top-level settings first, then groups, each alphabetically, whatever the form order.
const savedSettings = SETTINGS_SECTIONS
  .flatMap(([, fields]) => fields.filter(({ autoManaged }) => !autoManaged).map(({ setting }) => setting))
  .sort((a, b) => Number(a.path.includes('.')) - Number(b.path.includes('.')) || a.path.localeCompare(b.path))

export const toDraft = (source: Config): SettingsDraft => ({
  ...source,
  apiKey: source.apiKey ?? '',
})

/** Values are compared as JSON because that is the form in which they are saved. */
export const toPatch = (current: SettingsDraft, draft: SettingsDraft, isEnvLocked: (path: string) => boolean): RuntimeConfigPatch => savedSettings
  .filter(({ path, read }) => !isEnvLocked(path) && JSON.stringify(read(current)) !== JSON.stringify(read(draft)))
  .reduce<RuntimeConfigPatch>((patch, { copyToPatch }) => copyToPatch(patch, draft), {})
