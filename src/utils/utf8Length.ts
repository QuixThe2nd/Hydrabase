/** How many bytes a text takes in UTF-8, without encoding it where the runtime can count them. */
export const utf8Length = (text: string): number => typeof Bun === 'undefined' ? new TextEncoder().encode(text).length : Buffer.byteLength(text)
