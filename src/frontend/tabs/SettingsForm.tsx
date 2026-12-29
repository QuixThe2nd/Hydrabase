import type { Dispatch, ReactNode, SetStateAction } from 'react'

import { BORD, MUTED, TEXT } from '../theme'
import { SETTINGS_SECTIONS, type SettingsDraft, type SettingsField } from './settingsFields'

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

const Field = ({ draft, field, isEnvLocked, setDraft }: SettingsFormProps & { field: SettingsField }) => {
  const disabled = field.autoManaged || isEnvLocked(field.setting.path)
  const caption = <span style={{ color: MUTED, fontSize: 12 }}>{field.label}</span>
  const edit = (write: (prev: SettingsDraft) => SettingsDraft) => setDraft(prev => prev && write(prev))

  if (field.kind === 'checkbox') return <label style={{ alignItems: 'center', display: 'flex', gap: 8, marginTop: 22 }}>
    <input checked={Boolean(field.setting.read(draft))} disabled={disabled} onChange={({ target }) => edit(prev => field.setting.write(prev, target.checked))} type='checkbox' />
    {caption}
  </label>

  const shared = { disabled, style: { ...textInputStyle, opacity: disabled ? 0.7 : 1 }, value: field.setting.read(draft) ?? '' }

  return <label style={{ display: 'grid', gap: 6 }}>
    {caption}
    {field.kind === 'select'
      ? <select {...shared} onChange={({ target }) => edit(prev => field.setting.write(prev, target.value as typeof field.options[number]))}>
        {field.options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
      : <input {...shared} onChange={({ target }) => edit(prev => field.kind === 'number' ? field.setting.write(prev, Number(target.value)) : field.setting.write(prev, target.value))} type={field.kind} />}
  </label>
}

const Section = ({ children, title }: { children: ReactNode; title: string }) => <div style={{ border: `1px solid ${BORD}`, borderRadius: 10, padding: 12 }}>
  <h3 style={{ marginBottom: 10, marginTop: 0 }}>{title}</h3>
  <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>{children}</div>
</div>

export const SettingsForm = (props: SettingsFormProps) => <div style={{ display: 'grid', gap: 16 }}>
  {SETTINGS_SECTIONS.map(([title, fields]) => <Section key={title} title={title}>
    {fields.map(field => <Field {...props} field={field} key={field.setting.path} />)}
  </Section>)}
</div>
