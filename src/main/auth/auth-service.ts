import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { AuthState } from '../../shared/ipc-contract'
import type { DatabaseHandle } from '../database/database'
import { type LocalProfileRow, localProfile } from '../database/schema'

export type AuthErrorCode = 'AUTH_FAILED' | 'PROFILE_EXISTS'

const MESSAGES: Record<AuthErrorCode, string> = {
  AUTH_FAILED: 'That passphrase is not correct.',
  PROFILE_EXISTS: 'A local profile already exists on this machine.',
}

export class AuthError extends Error {
  readonly code: AuthErrorCode
  constructor(code: AuthErrorCode) {
    super(MESSAGES[code])
    this.code = code
  }
}

interface ScryptParams {
  readonly cost: number
  readonly blockSize: number
  readonly parallelization: number
  readonly keyLength: number
}

const DEFAULT_PARAMS: ScryptParams = {
  cost: 65536,
  blockSize: 8,
  parallelization: 1,
  keyLength: 64,
}

const isPowerOfTwo = (value: number): boolean => value > 0 && (value & (value - 1)) === 0

const validParams = (params: ScryptParams): boolean =>
  Number.isSafeInteger(params.cost) &&
  isPowerOfTwo(params.cost) &&
  params.cost >= 1024 &&
  params.cost <= 1 << 20 &&
  Number.isSafeInteger(params.blockSize) &&
  params.blockSize >= 1 &&
  params.blockSize <= 32 &&
  Number.isSafeInteger(params.parallelization) &&
  params.parallelization >= 1 &&
  params.parallelization <= 16 &&
  Number.isSafeInteger(params.keyLength) &&
  params.keyLength >= 16 &&
  params.keyLength <= 128

const derive = (passphrase: string, salt: Buffer, params: ScryptParams): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(
      passphrase,
      salt,
      params.keyLength,
      {
        N: params.cost,
        r: params.blockSize,
        p: params.parallelization,
        maxmem: 256 * params.cost * params.blockSize,
      },
      (error, key) => {
        if (error) reject(error)
        else resolve(key)
      },
    )
  })

export interface AuthService {
  getState(): AuthState
  setup(passphrase: string): Promise<AuthState>
  login(passphrase: string): Promise<AuthState>
  logout(): AuthState
  isUnlocked(): boolean
  unlockedSession(): symbol | null
}

const stateOf = (profile: LocalProfileRow | undefined, unlocked: boolean): AuthState => {
  if (!profile) return { state: 'setup-required' }
  return { state: unlocked ? 'unlocked' : 'locked' }
}

export const createAuthService = (options: {
  readonly database: Pick<DatabaseHandle, 'orm'>
  readonly now?: () => Date
  readonly params?: ScryptParams
}): AuthService => {
  const database = options.database
  const now = options.now ?? (() => new Date())
  const params = options.params ?? DEFAULT_PARAMS
  let session: symbol | null = null

  const readProfile = (): LocalProfileRow | undefined =>
    database.orm.select().from(localProfile).where(eq(localProfile.id, 1)).get()

  return {
    isUnlocked: () => session !== null,
    unlockedSession: () => session,
    getState: () => stateOf(readProfile(), session !== null),
    setup: async (passphrase) => {
      if (readProfile()) throw new AuthError('PROFILE_EXISTS')
      const salt = randomBytes(16)
      const verifier = await derive(passphrase, salt, params)
      // Re-read after the async derivation so a second setup cannot overwrite one.
      if (readProfile()) throw new AuthError('PROFILE_EXISTS')
      database.orm
        .insert(localProfile)
        .values({
          id: 1,
          salt: salt.toString('base64'),
          verifier: verifier.toString('base64'),
          cost: params.cost,
          blockSize: params.blockSize,
          parallelization: params.parallelization,
          keyLength: params.keyLength,
          createdAt: now(),
        })
        .run()
      session = Symbol('local-session')
      return { state: 'unlocked' }
    },
    login: async (passphrase) => {
      const profile = readProfile()
      if (!profile) throw new AuthError('AUTH_FAILED')
      const stored: ScryptParams = {
        cost: profile.cost,
        blockSize: profile.blockSize,
        parallelization: profile.parallelization,
        keyLength: profile.keyLength,
      }
      const salt = Buffer.from(profile.salt, 'base64')
      const expected = Buffer.from(profile.verifier, 'base64')
      if (!validParams(stored) || salt.length === 0 || expected.length !== stored.keyLength) {
        throw new AuthError('AUTH_FAILED')
      }
      let actual: Buffer
      try {
        actual = await derive(passphrase, salt, stored)
      } catch {
        throw new AuthError('AUTH_FAILED')
      }
      if (!timingSafeEqual(expected, actual)) throw new AuthError('AUTH_FAILED')
      session = Symbol('local-session')
      return { state: 'unlocked' }
    },
    logout: () => {
      session = null
      return stateOf(readProfile(), false)
    },
  }
}
