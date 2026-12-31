/// <reference types="bun" />
import { describe, expect, it } from 'bun:test'
import { isValidElement, type ReactElement, type ReactNode, type SetStateAction } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { Config, RuntimeConfigPatch } from '../../types/hydrabase'

import { collectLeafPaths } from '../../types/configEnv'
import { type SettingsDraft, toDraft, toPatch } from './settingsFields'
import { SettingsForm } from './SettingsForm'

interface Edit {
  checked?: boolean
  label: string
  patch: RuntimeConfigPatch
  path: string
  value: string
}

interface HostProps {
  checked?: boolean
  children?: ReactNode
  disabled?: boolean
  onChange?: (event: { target: { checked: boolean; value: string } }) => void
}

const NODE_WITHOUT_BIO: Config['node'] = {
  connectMessage: 'Hello!',
  hostname: 'node.example',
  ip: '203.0.113.7',
  listenAddress: '127.0.0.1',
  port: 4100,
  preferTransport: 'UTP',
  username: 'old-name',
}

const CONFIG: Config = {
  apiKey: 'old-key',
  bootstrapPeers: 'peer.example:4000',
  dht: { bootstrapNodes: 'dht.example:6881', reannounce: 900, requireReady: false, roomSeed: 'old-room' },
  formulas: { finalConfidence: 'avg(x)', pluginConfidence: 'x / 2' },
  node: { ...NODE_WITHOUT_BIO, bio: 'old bio' },
  rpc: { prefix: 'old-prefix' },
  soulIdCutoff: 32,
  telemetry: true,
  upnp: { reannounce: 1800, ttl: 3600 },
}

const CONFIG_WITHOUT_OPTIONALS: Config = {
  ...CONFIG,
  apiKey: undefined,
  dht: { ...CONFIG.dht, requireReady: true },
  node: { ...NODE_WITHOUT_BIO, preferTransport: 'TCP' },
  telemetry: false,
}

// One edit per setting, in form order: what the user enters and the patch it must save.
const EDITS: Edit[] = [
  { label: 'API Key', patch: { apiKey: 'new-key' }, path: 'apiKey', value: 'new-key' },
  { label: 'Bootstrap Peers', patch: { bootstrapPeers: 'new.example:1' }, path: 'bootstrapPeers', value: 'new.example:1' },
  { label: 'Soul ID Cutoff', patch: { soulIdCutoff: 64 }, path: 'soulIdCutoff', value: '64' },
  { checked: false, label: 'Enable Telemetry (Sentry)', patch: { telemetry: false }, path: 'telemetry', value: 'on' },
  { label: 'Username', patch: { node: { username: 'new-name' } }, path: 'node.username', value: 'new-name' },
  { label: 'Hostname', patch: { node: { hostname: 'new.example' } }, path: 'node.hostname', value: 'new.example' },
  { label: 'Connect Message', patch: { node: { connectMessage: 'Hi' } }, path: 'node.connectMessage', value: 'Hi' },
  { label: 'Bio', patch: { node: { bio: 'new bio' } }, path: 'node.bio', value: 'new bio' },
  { label: 'Listen Address', patch: { node: { listenAddress: '::1' } }, path: 'node.listenAddress', value: '::1' },
  { label: 'Port', patch: { node: { port: 4200 } }, path: 'node.port', value: '4200' },
  { label: 'Preferred Transport', patch: { node: { preferTransport: 'TCP' } }, path: 'node.preferTransport', value: 'TCP' },
  { label: 'RPC Prefix', patch: { rpc: { prefix: 'new-prefix' } }, path: 'rpc.prefix', value: 'new-prefix' },
  { label: 'Bootstrap Nodes', patch: { dht: { bootstrapNodes: 'new.example:2' } }, path: 'dht.bootstrapNodes', value: 'new.example:2' },
  { label: 'Reannounce', patch: { dht: { reannounce: 0 } }, path: 'dht.reannounce', value: '' },
  { label: 'Room Seed', patch: { dht: { roomSeed: 'new-room' } }, path: 'dht.roomSeed', value: 'new-room' },
  { checked: true, label: 'Require Ready', patch: { dht: { requireReady: true } }, path: 'dht.requireReady', value: 'on' },
  { label: 'Plugin Confidence', patch: { formulas: { pluginConfidence: 'x' } }, path: 'formulas.pluginConfidence', value: 'x' },
  { label: 'Final Confidence', patch: { formulas: { finalConfidence: 'max(x)' } }, path: 'formulas.finalConfidence', value: 'max(x)' },
  { label: 'UPnP Reannounce', patch: { upnp: { reannounce: 60 } }, path: 'upnp.reannounce', value: '60' },
  { label: 'UPnP TTL', patch: { upnp: { ttl: 120 } }, path: 'upnp.ttl', value: '120' },
]

const withPatch = (draft: SettingsDraft, patch: RuntimeConfigPatch): SettingsDraft => ({
  ...draft,
  ...patch,
  dht: { ...draft.dht, ...patch.dht },
  formulas: { ...draft.formulas, ...patch.formulas },
  node: { ...draft.node, ...patch.node },
  rpc: { ...draft.rpc, ...patch.rpc },
  upnp: { ...draft.upnp, ...patch.upnp },
})

const lock = (...paths: string[]) => (path: string): boolean => paths.includes(path)
const allPaths = EDITS.map(({ path }) => path)
const current = toDraft(CONFIG)
const allEdited = EDITS.reduce((draft, { patch }) => withPatch(draft, patch), current)

describe('toPatch', () => {
  it('is empty when nothing changed', () => {
    expect(toPatch(current, toDraft(structuredClone(CONFIG)), lock())).toStrictEqual({})
  })

  it.each(EDITS)('sends only $path when it alone changed, and nothing when it is locked', ({ patch, path }) => {
    const draft = withPatch(current, patch)
    expect(toPatch(current, draft, lock())).toStrictEqual(patch)
    expect(toPatch(current, draft, lock(path))).toStrictEqual({})
  })

  it.each(EDITS)('leaves out $path when it is locked and every setting changed', ({ path }) => {
    const sent = collectLeafPaths(toPatch(current, allEdited, lock(path)))
    expect(sent.sort()).toEqual(allPaths.filter(other => other !== path).sort())
  })

  it('is empty when every setting changed but all are locked', () => {
    expect(toPatch(current, allEdited, lock(...allPaths))).toStrictEqual({})
  })

  it('combines several sections and omits untouched ones', () => {
    const patch: RuntimeConfigPatch = { apiKey: 'new-key', node: { port: 4200, username: 'new-name' }, upnp: { ttl: 120 } }
    expect(toPatch(current, withPatch(current, patch), lock())).toStrictEqual(patch)
  })

  it('serialises every setting except node.ip in a fixed order', () => {
    const draft = withPatch(allEdited, { node: { ip: '198.51.100.1' } })
    expect(JSON.stringify(toPatch(current, draft, lock()))).toBe(`{${[
      '"apiKey":"new-key","bootstrapPeers":"new.example:1","soulIdCutoff":64,"telemetry":false',
      '"dht":{"bootstrapNodes":"new.example:2","reannounce":0,"requireReady":true,"roomSeed":"new-room"}',
      '"formulas":{"finalConfidence":"max(x)","pluginConfidence":"x"}',
      '"node":{"bio":"new bio","connectMessage":"Hi","hostname":"new.example","listenAddress":"::1","port":4200,"preferTransport":"TCP","username":"new-name"}',
      '"rpc":{"prefix":"new-prefix"}',
      '"upnp":{"reannounce":60,"ttl":120}',
    ].join(',')}}`)
  })
})

describe('toPatch special cases', () => {
  it('never sends node.ip', () => {
    expect(toPatch(current, withPatch(current, { node: { ip: '198.51.100.1' } }), lock())).toStrictEqual({})
  })

  it('compares telemetry by JSON value', () => {
    const withTelemetry = (enabled: boolean): SettingsDraft => ({ ...current, telemetry: { enabled } as unknown as boolean })
    const changed = withTelemetry(false)
    expect(toPatch(withTelemetry(true), withTelemetry(true), lock())).toStrictEqual({})
    expect(toPatch(withTelemetry(true), changed, lock())).toStrictEqual({ telemetry: changed.telemetry })
  })

  it('treats a missing bio and an empty bio as different, and sends both as an empty string', () => {
    const withoutBio = toDraft(CONFIG_WITHOUT_OPTIONALS)
    expect(toPatch(withoutBio, withoutBio, lock())).toStrictEqual({})
    expect(toPatch(withoutBio, withPatch(withoutBio, { node: { bio: '' } }), lock())).toStrictEqual({ node: { bio: '' } })
    expect(toPatch(current, { ...current, node: NODE_WITHOUT_BIO }, lock())).toStrictEqual({ node: { bio: '' } })
  })
})

const renderForm = (config: Config, isEnvLocked: (path: string) => boolean): string =>
  renderToStaticMarkup(<SettingsForm draft={toDraft(config)} isEnvLocked={isEnvLocked} setDraft={() => undefined} />).replaceAll('><', '>\n<')

/** Expands hook-free components to the host elements they render, so handlers can be called without a DOM. */
const hostElements = (node: ReactNode): ReactElement<HostProps, string>[] => {
  if (Array.isArray(node)) return node.flatMap(hostElements)
  if (!isValidElement<HostProps>(node)) return []
  if (typeof node.type === 'function') return hostElements((node.type as (props: HostProps) => ReactNode)(node.props))
  return [node as ReactElement<HostProps, string>, ...hostElements(node.props.children)]
}

const controlFor = (label: string, setDraft: (action: SetStateAction<null | SettingsDraft>) => void): HostProps => {
  const form = hostElements(<SettingsForm draft={current} isEnvLocked={lock()} setDraft={setDraft} />)
  const field = form.filter(({ type }) => type === 'label').map(hostElements).find(elements => elements.some(({ props }) => props.children === label))
  const control = field?.find(({ type }) => type === 'input' || type === 'select')
  if (!control) throw new Error(`No control labelled ${label}`)
  return control.props
}

describe('SettingsForm', () => {
  it('matches the recorded markup when nothing is locked', () => {
    expect(renderForm(CONFIG_WITHOUT_OPTIONALS, lock())).toMatchSnapshot()
  })

  it('matches the recorded markup when every setting is locked', () => {
    expect(renderForm(CONFIG, lock(...allPaths))).toMatchSnapshot()
  })

  it.each(EDITS)('locking $path disables only the $label field', ({ label, path }) => {
    const unlockedFields = renderForm(CONFIG, lock()).split('<label')
    const changedFields = renderForm(CONFIG, lock(path)).split('<label').filter((field, index) => field !== unlockedFields[index])
    expect(changedFields).toHaveLength(1)
    expect(changedFields[0]).toContain(`>${label}<`)
    expect(changedFields[0]).toContain('disabled=""')
  })

  it.each(EDITS)('editing $label saves only $path', ({ checked = false, label, patch, value }) => {
    const edits: SetStateAction<null | SettingsDraft>[] = []
    controlFor(label, edit => edits.push(edit)).onChange?.({ target: { checked, value } })

    expect(edits).toHaveLength(1)
    const [edit] = edits
    if (typeof edit !== 'function') throw new Error('Expected an updater, so that quick successive edits are not lost')
    const next = edit(current)
    expect(next).toStrictEqual(withPatch(current, patch))
    expect(next && toPatch(current, next, lock())).toStrictEqual(patch)
    expect(edit(null)).toBeNull()
  })

  it('always disables the auto-managed node IP', () => {
    expect(controlFor('Node IP (auto-managed)', () => undefined).disabled).toBe(true)
  })
})

// The dashboard can be connected to a node of another version, which may not know every group.
describe.each(['dht', 'formulas', 'node', 'rpc', 'upnp'] as const)('settings from a node that sends no %s group', group => {
  const config: Config = { ...CONFIG }
  Reflect.deleteProperty(config, group)
  const incomplete = toDraft(config)

  it('are all shown', () => {
    const markup = renderForm(config, lock())
    for (const { label } of EDITS) expect(markup).toContain(`>${label}<`)
  })

  it('are saved only where they changed', () => {
    expect(toPatch(incomplete, incomplete, lock())).toStrictEqual({})
    for (const { patch } of EDITS) expect(toPatch(incomplete, withPatch(incomplete, patch), lock())).toStrictEqual(patch)
  })

  // The form compares new settings with the old draft once before it replaces the draft.
  it('do not empty a group that the node sends later', () => {
    expect(toPatch(current, incomplete, lock())).toStrictEqual({})
  })
})
