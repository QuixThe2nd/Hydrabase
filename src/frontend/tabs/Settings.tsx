import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import type { RuntimeConfigPatch, RuntimeConfigSnapshot, RuntimeConfigUpdate } from '../../types/hydrabase'

import { BORD, MUTED, TEXT } from '../theme'
import { getConfigurableEnvVarsFromConfig } from '../utils'
import { type SettingsDraft, toDraft, toPatch } from './settingsFields'
import { SettingsForm } from './SettingsForm'

interface SettingsTabProps {
  config: null | RuntimeConfigSnapshot
  error: null | string
  isLoading: boolean
  isRestarting: boolean
  onPurgePeerCache: () => Promise<void>
  onRefresh: () => Promise<void>
  onRestart: () => void
  onSave: (update: RuntimeConfigUpdate) => Promise<void>
}

const normalizePatch = (patch: RuntimeConfigPatch): string => JSON.stringify(patch)
const isEmptyPatch = (patch: RuntimeConfigPatch): boolean => normalizePatch(patch) === '{}'

// eslint-disable-next-line max-lines-per-function
export const SettingsTab = ({ config, error, isLoading, isRestarting, onPurgePeerCache, onRefresh, onRestart, onSave }: SettingsTabProps) => {
  const [draft, setDraft] = useState<null | SettingsDraft>(null)
  const [purgeError, setPurgeError] = useState<null | string>(null)
  const [purgeSuccess, setPurgeSuccess] = useState<null | string>(null)
  const [purgingPeerCache, setPurgingPeerCache] = useState(false)
  const [saveError, setSaveError] = useState<null | string>(null)
  const [saving, setSaving] = useState(false)
  const envLockedPathSet = useMemo(() => new Set(config?.envLockedPaths ?? []), [config?.envLockedPaths])
  const configurableEnvVars = useMemo(() => {
    if (config?.configurableEnvVars && config.configurableEnvVars.length > 0) return config.configurableEnvVars
    if (!config) return []

    return getConfigurableEnvVarsFromConfig(config.desired)
  }, [config])

  const isEnvLocked = useCallback((path: string): boolean => envLockedPathSet.has(path), [envLockedPathSet])

  useEffect(() => {
    if (!config) return
    setDraft(toDraft(config.desired))
    setSaveError(null)
  }, [config])

  const patch = useMemo(() => {
    if (!config || !draft) return null
    return toPatch(toDraft(config.desired), draft, isEnvLocked)
  }, [config, draft, isEnvLocked])

  const dirty = useMemo(() => {
    if (!patch) return false
    return normalizePatch(patch) !== '{}'
  }, [patch])

  const handleSave = async () => {
    if (!draft) return
    if (!config) return
    const parsed: RuntimeConfigPatch = toPatch(toDraft(config.desired), draft, isEnvLocked)
    if (isEmptyPatch(parsed)) return
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({ config: parsed })
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  const handlePurgePeerCache = async () => {
    setPurgeError(null)
    setPurgeSuccess(null)
    setPurgingPeerCache(true)
    try {
      await onPurgePeerCache()
      setPurgeSuccess('Peer cache purged')
    } catch (err) {
      setPurgeError(err instanceof Error ? err.message : 'Failed to purge peer cache')
    } finally {
      setPurgingPeerCache(false)
    }
  }

  return <section style={{ maxWidth: 820 }}>
    <h2 style={{ marginBottom: 8, marginTop: 0 }}>Settings</h2>
    <p style={{ color: MUTED, fontSize: 12, marginBottom: 18, marginTop: 0 }}>
      Fields configured via environment variables are locked and cannot be edited in the UI.
    </p>

    <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, marginBottom: 16, padding: 16 }}>
      {draft && <SettingsForm draft={draft} isEnvLocked={isEnvLocked} setDraft={setDraft} />}

      <div style={{ alignItems: 'center', display: 'flex', gap: 10, marginTop: 14 }}>
        <button disabled={!dirty || isLoading || saving} onClick={handleSave} style={{ background: (!dirty || isLoading || saving) ? 'rgba(88,166,255,.15)' : '#58a6ff', border: 'none', borderRadius: 7, color: '#071224', cursor: (!dirty || isLoading || saving) ? 'default' : 'pointer', fontFamily: 'inherit', fontWeight: 700, padding: '8px 14px' }}>
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button disabled={isLoading || saving} onClick={onRefresh} style={{ background: 'transparent', border: `1px solid ${BORD}`, borderRadius: 7, color: TEXT, cursor: isLoading || saving ? 'default' : 'pointer', fontFamily: 'inherit', padding: '8px 14px' }}>
          Refresh
        </button>
        <button disabled={isLoading || saving || purgingPeerCache} onClick={handlePurgePeerCache} style={{ background: 'rgba(255, 180, 80, .12)', border: '1px solid rgba(255, 180, 80, .35)', borderRadius: 7, color: '#ffb450', cursor: isLoading || saving || purgingPeerCache ? 'default' : 'pointer', fontFamily: 'inherit', padding: '8px 14px' }} title='Clear cached peer hostnames and authenticated peer records'>
          {purgingPeerCache ? 'Purging Peer Cache...' : 'Purge Peer Cache'}
        </button>
        <button disabled={isRestarting} onClick={onRestart} style={{ alignItems: 'center', background: 'rgba(255,74,94,.08)', border: '1px solid rgba(255,74,94,.2)', borderRadius: 7, color: '#ff4a5e', cursor: isRestarting ? 'default' : 'pointer', display: 'flex', fontFamily: 'inherit', gap: 6, marginLeft: 'auto', opacity: isRestarting ? 0.8 : 1, padding: '8px 12px' }} title='Restart the Hydrabase backend process'>
          <RefreshCw size={13} style={{ animation: isRestarting ? 'spin 1s linear infinite' : undefined }} />
          {isRestarting ? 'Restarting...' : 'Restart Node'}
        </button>
      </div>
      {purgeSuccess && <div style={{ color: '#7ee787', marginTop: 10 }}>{purgeSuccess}</div>}
      {purgeError && <div style={{ color: '#ff7b72', marginTop: 10 }}>{purgeError}</div>}
      {saveError && <div style={{ color: '#ff7b72', marginTop: 10 }}>{saveError}</div>}
      {error && <div style={{ color: '#ff7b72', marginTop: 10 }}>{error}</div>}
      {isLoading && <div style={{ color: MUTED, marginTop: 10 }}>Loading settings...</div>}
    </div>

    {config && <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 16 }}>
      <h3 style={{ marginBottom: 8, marginTop: 0 }}>Apply Mode</h3>
      <div style={{ color: MUTED, display: 'grid', fontSize: 12, gap: 6 }}>
        <div>ENV-locked paths: {config.envLockedPaths.length > 0 ? config.envLockedPaths.join(', ') : 'None'}</div>
        <div>Live update paths: {config.liveUpdatePaths.join(', ')}</div>
        <div>Pending restart paths: {config.pendingRestartPaths.length > 0 ? config.pendingRestartPaths.join(', ') : 'None'}</div>
      </div>

      <h3 style={{ marginBottom: 8, marginTop: 14 }}>Configurable ENV Vars</h3>
      <div style={{ border: `1px solid ${BORD}`, borderRadius: 8, display: 'grid', fontSize: 12, gap: 6, maxHeight: 220, overflowY: 'auto', padding: 10 }}>
        {configurableEnvVars.map(({ aliases, env, path }) => <div key={env} style={{ color: MUTED, display: 'grid', gap: 2 }}>
          <div style={{ color: TEXT, fontWeight: 600 }}>{env}</div>
          <div>Path: {path}</div>
          {aliases.length > 0 && <div>Aliases: {aliases.join(', ')}</div>}
        </div>)}
      </div>
    </div>}
  </section>
}
