/** Which pasted or dropped files can go to a coding agent as part of the message itself instead of by path. No node imports: the interface uses it too. */

/** Image types the models accept inline. */
export const INLINE_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** The API refuses images over 5 MB once base64-encoded (a third larger), so anything above this goes by path only. */
export const MAX_INLINE_IMAGE_BYTES = 3.5 * 1024 * 1024

/** The media type to send a file inline as, or undefined when it should only be given to the agent by path. */
export function inlineImageType(name: string, size: number): string | undefined {
  if (size > MAX_INLINE_IMAGE_BYTES) return undefined
  return INLINE_IMAGE_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()]
}
