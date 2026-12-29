import type { Config, RuntimeConfigPatch } from '../../types/hydrabase'

export interface SettingsDraft extends Omit<Config, 'apiKey'> {
  apiKey: string
}

export const toDraft = (source: Config): SettingsDraft => ({
  ...source,
  apiKey: source.apiKey ?? '',
})

export const toPatch = (current: SettingsDraft, draft: SettingsDraft, isEnvLocked: (path: string) => boolean): RuntimeConfigPatch => {
  const patch: RuntimeConfigPatch = {}

  if (!isEnvLocked('apiKey') && current.apiKey !== draft.apiKey) patch.apiKey = draft.apiKey
  if (!isEnvLocked('bootstrapPeers') && current.bootstrapPeers !== draft.bootstrapPeers) patch.bootstrapPeers = draft.bootstrapPeers
  if (!isEnvLocked('soulIdCutoff') && current.soulIdCutoff !== draft.soulIdCutoff) patch.soulIdCutoff = draft.soulIdCutoff
  if (!isEnvLocked('telemetry') && JSON.stringify(current.telemetry) !== JSON.stringify(draft.telemetry)) patch.telemetry = draft.telemetry

  const dht: Partial<Config['dht']> = {}
  if (!isEnvLocked('dht.bootstrapNodes') && current.dht.bootstrapNodes !== draft.dht.bootstrapNodes) dht.bootstrapNodes = draft.dht.bootstrapNodes
  if (!isEnvLocked('dht.reannounce') && current.dht.reannounce !== draft.dht.reannounce) dht.reannounce = draft.dht.reannounce
  if (!isEnvLocked('dht.requireReady') && current.dht.requireReady !== draft.dht.requireReady) dht.requireReady = draft.dht.requireReady
  if (!isEnvLocked('dht.roomSeed') && current.dht.roomSeed !== draft.dht.roomSeed) dht.roomSeed = draft.dht.roomSeed
  if (Object.keys(dht).length > 0) patch.dht = dht

  const formulas: Partial<Config['formulas']> = {}
  if (!isEnvLocked('formulas.finalConfidence') && current.formulas.finalConfidence !== draft.formulas.finalConfidence) formulas.finalConfidence = draft.formulas.finalConfidence
  if (!isEnvLocked('formulas.pluginConfidence') && current.formulas.pluginConfidence !== draft.formulas.pluginConfidence) formulas.pluginConfidence = draft.formulas.pluginConfidence
  if (Object.keys(formulas).length > 0) patch.formulas = formulas

  const node: Partial<Config['node']> = {}
  if (!isEnvLocked('node.bio') && current.node.bio !== draft.node.bio) node.bio = draft.node.bio ?? ''
  if (!isEnvLocked('node.connectMessage') && current.node.connectMessage !== draft.node.connectMessage) node.connectMessage = draft.node.connectMessage
  if (!isEnvLocked('node.hostname') && current.node.hostname !== draft.node.hostname) node.hostname = draft.node.hostname
  if (!isEnvLocked('node.listenAddress') && current.node.listenAddress !== draft.node.listenAddress) node.listenAddress = draft.node.listenAddress
  if (!isEnvLocked('node.port') && current.node.port !== draft.node.port) node.port = draft.node.port
  if (!isEnvLocked('node.preferTransport') && current.node.preferTransport !== draft.node.preferTransport) node.preferTransport = draft.node.preferTransport
  if (!isEnvLocked('node.username') && current.node.username !== draft.node.username) node.username = draft.node.username
  if (Object.keys(node).length > 0) patch.node = node

  const rpc: Partial<Config['rpc']> = {}
  if (!isEnvLocked('rpc.prefix') && current.rpc.prefix !== draft.rpc.prefix) rpc.prefix = draft.rpc.prefix
  if (Object.keys(rpc).length > 0) patch.rpc = rpc

  const upnp: Partial<Config['upnp']> = {}
  if (!isEnvLocked('upnp.reannounce') && current.upnp.reannounce !== draft.upnp.reannounce) upnp.reannounce = draft.upnp.reannounce
  if (!isEnvLocked('upnp.ttl') && current.upnp.ttl !== draft.upnp.ttl) upnp.ttl = draft.upnp.ttl
  if (Object.keys(upnp).length > 0) patch.upnp = upnp

  return patch
}
