import type { Dispatch, SetStateAction } from 'react'

import type { Config } from '../../types/hydrabase'
import type { SettingsDraft } from './settingsFields'

import { BORD, MUTED, TEXT } from '../theme'

interface SettingsFormProps {
  draft: SettingsDraft
  isEnvLocked: (path: string) => boolean
  setDraft: Dispatch<SetStateAction<null | SettingsDraft>>
}

const textInputStyle = {
  background: 'rgba(255,255,255,.03)',
  border: `1px solid ${BORD}`,
  borderRadius: 8,
  color: TEXT,
  fontFamily: 'inherit',
  fontSize: 13,
  padding: '9px 10px',
} as const

// eslint-disable-next-line max-lines-per-function
export const SettingsForm = ({ draft, isEnvLocked, setDraft }: SettingsFormProps) => {
  const fieldStyle = (path: string) => ({
    ...textInputStyle,
    opacity: isEnvLocked(path) ? 0.7 : 1,
  })

  return <div style={{ display: 'grid', gap: 16 }}>
    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
      <h3 style={{ marginBottom: 10, marginTop: 0 }}>General</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>API Key</span>
          <input disabled={isEnvLocked('apiKey')} onChange={(event) => setDraft((prev) => prev ? { ...prev, apiKey: event.target.value } : prev)} style={fieldStyle('apiKey')} type='text' value={draft.apiKey} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Bootstrap Peers</span>
          <input disabled={isEnvLocked('bootstrapPeers')} onChange={(event) => setDraft((prev) => prev ? { ...prev, bootstrapPeers: event.target.value } : prev)} style={fieldStyle('bootstrapPeers')} type='text' value={draft.bootstrapPeers} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Soul ID Cutoff</span>
          <input disabled={isEnvLocked('soulIdCutoff')} onChange={(event) => setDraft((prev) => prev ? { ...prev, soulIdCutoff: Number(event.target.value) } : prev)} style={fieldStyle('soulIdCutoff')} type='number' value={draft.soulIdCutoff} />
        </label>
        <label style={{ alignItems: 'center', display: 'flex', gap: 8, marginTop: 22 }}>
          <input checked={Boolean(draft.telemetry)} disabled={isEnvLocked('telemetry')} onChange={(event) => setDraft((prev) => prev ? { ...prev, telemetry: event.target.checked } : prev)} type='checkbox' />
          <span style={{ color: MUTED, fontSize: 12 }}>Enable Telemetry (Sentry)</span>
        </label>
      </div>
    </div>

    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
      <h3 style={{ marginBottom: 10, marginTop: 0 }}>Node</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Username</span>
          <input disabled={isEnvLocked('node.username')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, username: event.target.value } } : prev)} style={fieldStyle('node.username')} type='text' value={draft.node.username} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Hostname</span>
          <input disabled={isEnvLocked('node.hostname')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, hostname: event.target.value } } : prev)} style={fieldStyle('node.hostname')} type='text' value={draft.node.hostname} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Connect Message</span>
          <input disabled={isEnvLocked('node.connectMessage')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, connectMessage: event.target.value } } : prev)} style={fieldStyle('node.connectMessage')} type='text' value={draft.node.connectMessage} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Bio</span>
          <input disabled={isEnvLocked('node.bio')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, bio: event.target.value } } : prev)} style={fieldStyle('node.bio')} type='text' value={draft.node.bio ?? ''} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Listen Address</span>
          <input disabled={isEnvLocked('node.listenAddress')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, listenAddress: event.target.value } } : prev)} style={fieldStyle('node.listenAddress')} type='text' value={draft.node.listenAddress} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Port</span>
          <input disabled={isEnvLocked('node.port')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, port: Number(event.target.value) } } : prev)} style={fieldStyle('node.port')} type='number' value={draft.node.port} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Preferred Transport</span>
          <select disabled={isEnvLocked('node.preferTransport')} onChange={(event) => setDraft((prev) => prev ? { ...prev, node: { ...prev.node, preferTransport: event.target.value as Config['node']['preferTransport'] } } : prev)} style={fieldStyle('node.preferTransport')} value={draft.node.preferTransport}>
            <option value='TCP'>TCP</option>
            <option value='UTP'>UTP</option>
          </select>
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Node IP (auto-managed)</span>
          <input disabled style={{ ...textInputStyle, opacity: 0.7 }} type='text' value={draft.node.ip} />
        </label>
      </div>
    </div>

    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
      <h3 style={{ marginBottom: 10, marginTop: 0 }}>RPC & DHT</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>RPC Prefix</span>
          <input disabled={isEnvLocked('rpc.prefix')} onChange={(event) => setDraft((prev) => prev ? { ...prev, rpc: { ...prev.rpc, prefix: event.target.value } } : prev)} style={fieldStyle('rpc.prefix')} type='text' value={draft.rpc.prefix} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Bootstrap Nodes</span>
          <input disabled={isEnvLocked('dht.bootstrapNodes')} onChange={(event) => setDraft((prev) => prev ? { ...prev, dht: { ...prev.dht, bootstrapNodes: event.target.value } } : prev)} style={fieldStyle('dht.bootstrapNodes')} type='text' value={draft.dht.bootstrapNodes} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Reannounce</span>
          <input disabled={isEnvLocked('dht.reannounce')} onChange={(event) => setDraft((prev) => prev ? { ...prev, dht: { ...prev.dht, reannounce: Number(event.target.value) } } : prev)} style={fieldStyle('dht.reannounce')} type='number' value={draft.dht.reannounce} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Room Seed</span>
          <input disabled={isEnvLocked('dht.roomSeed')} onChange={(event) => setDraft((prev) => prev ? { ...prev, dht: { ...prev.dht, roomSeed: event.target.value } } : prev)} style={fieldStyle('dht.roomSeed')} type='text' value={draft.dht.roomSeed} />
        </label>
        <label style={{ alignItems: 'center', display: 'flex', gap: 8, marginTop: 22 }}>
          <input checked={draft.dht.requireReady} disabled={isEnvLocked('dht.requireReady')} onChange={(event) => setDraft((prev) => prev ? { ...prev, dht: { ...prev.dht, requireReady: event.target.checked } } : prev)} type='checkbox' />
          <span style={{ color: MUTED, fontSize: 12 }}>Require Ready</span>
        </label>
      </div>
    </div>

    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
      <h3 style={{ marginBottom: 10, marginTop: 0 }}>Formulas</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Plugin Confidence</span>
          <input disabled={isEnvLocked('formulas.pluginConfidence')} onChange={(event) => setDraft((prev) => prev ? { ...prev, formulas: { ...prev.formulas, pluginConfidence: event.target.value } } : prev)} style={fieldStyle('formulas.pluginConfidence')} type='text' value={draft.formulas.pluginConfidence} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>Final Confidence</span>
          <input disabled={isEnvLocked('formulas.finalConfidence')} onChange={(event) => setDraft((prev) => prev ? { ...prev, formulas: { ...prev.formulas, finalConfidence: event.target.value } } : prev)} style={fieldStyle('formulas.finalConfidence')} type='text' value={draft.formulas.finalConfidence} />
        </label>
      </div>
    </div>

    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
      <h3 style={{ marginBottom: 10, marginTop: 0 }}>UPnP</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>UPnP Reannounce</span>
          <input disabled={isEnvLocked('upnp.reannounce')} onChange={(event) => setDraft((prev) => prev ? { ...prev, upnp: { ...prev.upnp, reannounce: Number(event.target.value) } } : prev)} style={fieldStyle('upnp.reannounce')} type='number' value={draft.upnp.reannounce} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ color: MUTED, fontSize: 12 }}>UPnP TTL</span>
          <input disabled={isEnvLocked('upnp.ttl')} onChange={(event) => setDraft((prev) => prev ? { ...prev, upnp: { ...prev.upnp, ttl: Number(event.target.value) } } : prev)} style={fieldStyle('upnp.ttl')} type='number' value={draft.upnp.ttl} />
        </label>
      </div>
    </div>
  </div>
}
