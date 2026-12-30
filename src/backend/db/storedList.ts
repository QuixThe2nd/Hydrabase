/** Precedes a list stored as JSON. Names from old versions never start with this control character, so their '[unknown]' stays a name. */
const JSON_MARK = '\u001E'
/** Commas would split a name, control characters could imitate the mark, and SQLite replaces unpaired surrogates. */
const NEEDS_JSON = /[,\p{Cc}\p{Cs}]/u

const isNameList = (value: unknown): value is string[] => Array.isArray(value) && value.every(name => typeof name === 'string')

/** Stores names as comma-separated text, which old versions can read too, or as marked JSON if that text would not give the same list back. */
export const serializeList = (names: string[]): string => {
  const text = names.join(',')
  const isReversible = text === '' ? names.length === 0 : !names.some(name => NEEDS_JSON.test(name))
  return isReversible ? text : JSON_MARK + JSON.stringify(names)
}

/** Old versions stored every list as comma-separated text. Those rows still give the pieces of a name with commas until the item is saved again. */
export const parseList = (stored: null | string): string[] => {
  if (!stored) return []
  if (stored.startsWith(JSON_MARK)) {
    try {
      const names: unknown = JSON.parse(stored.slice(JSON_MARK.length))
      if (isNameList(names)) return names
    } catch { /* Not written by serializeList */ }
  }
  return stored.split(',')
}

/** Whether two stored lists hold the same names, also when an old version split the names of one at their commas. */
export const isSameList = (a: null | string, b: null | string): boolean => a === b || parseList(a).join(',') === parseList(b).join(',')

const hasName = (names: string[], name: string): boolean => names.includes(name)
  || (name.includes(',') && !names.some(other => other.includes(',')) && `,${names.join(',')},`.includes(`,${name},`))

/** Whether two lists have a name in common, also when an old version stored one of them and its names with commas are in pieces. */
export const shareName = (a: string[], b: string[]): boolean => a.some(name => name !== '' && hasName(b, name)) || b.some(name => name !== '' && hasName(a, name))
