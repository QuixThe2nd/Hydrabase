import z from 'zod'

/** What a peer says about itself apart from its hostname. WebRTC logins sign the values in this order, so it cannot change. */
export const profileFields = {
  address: z.string().regex(/^0x/iu, { message: 'Address must start with 0x' }).transform(val => val as `0x${string}`),
  bio: z.string().max(140, { message: 'Bio must be 140 characters or less' }).optional(),
  plugins: z.array(z.string().min(1).max(64)).max(64).default([]),
  userAgent: z.string(),
  username: z.string().regex(/^[a-zA-Z0-9]{3,20}$/u, { message: 'Username must be 3-20 alphanumeric characters, no spaces' }),
}
