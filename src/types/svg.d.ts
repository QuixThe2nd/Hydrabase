/** Only with `{ type: 'text' }`. Any other import would give a path. */
declare module '*.svg' {
  const text: string
  export default text
}
