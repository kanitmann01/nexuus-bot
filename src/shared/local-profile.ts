import { z } from 'zod'

export const MAX_DESK_NAME = 48

/** A desk label in the current user's app data, not an account or credential. */
export const localProfileSchema = z.strictObject({
  name: z
    .string()
    .max(2 * MAX_DESK_NAME)
    .refine((value) => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value))
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().max(MAX_DESK_NAME)),
  backgroundAi: z.boolean(),
})
export type LocalProfile = z.infer<typeof localProfileSchema>
