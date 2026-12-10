import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  b64uDecode,
  canonicalBytes,
  parseReleaseStatement,
  type RootMetadata,
  releasePinPayload,
  TrustError,
  TrustStore,
  unavailableTrust,
  verifyEnvelope,
  verifyPublisherCert,
  verifyRelease,
  verifyReleasePin,
  verifyRevocations,
  verifyRoot,
} from './trust'

const NOW = '2026-11-15T12:00:00+00:00'
const NOW_MS = Date.parse(NOW)
const FUTURE = new Date(NOW_MS + 365 * 86_400_000).toISOString()
const PAST = new Date(NOW_MS - 86_400_000).toISOString()
const NOT_BEFORE = '2026-01-01T00:00:00+00:00'
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex')

interface Key {
  readonly keyId: string
  readonly seed: Buffer
  readonly publicKey: Buffer
}

const makeKey = (keyId: string): Key => {
  const seed = createHash('sha256').update(`nexuus-test-key:${keyId}`).digest()
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return { keyId, seed, publicKey: Buffer.from(publicKey.subarray(-32)) }
}

const signPayload = (key: Key, payload: unknown): string => {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, key.seed]),
    format: 'der',
    type: 'pkcs8',
  })
  return cryptoSign(null, canonicalBytes(payload), privateKey).toString('base64url')
}

const signatures = (payload: unknown, signers: readonly Key[]) =>
  signers.map((key) => ({ keyId: key.keyId, signature: signPayload(key, payload) }))

const rootPayload = (keys: readonly Key[], threshold = 2, epoch = 1, expiresAt = FUTURE) => ({
  threshold,
  keys: keys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey.toString('base64url') })),
  epoch,
  expiresAt,
})

const rootDocument = (
  keys: readonly Key[],
  { threshold = 2, epoch = 1, expiresAt = FUTURE, signers = keys.slice(0, threshold) } = {},
) => {
  const payload = rootPayload(keys, threshold, epoch, expiresAt)
  return { payload, signatures: signatures(payload, signers) }
}

const anchorFor = (document: unknown, epoch = 1) => ({
  sha256: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
  epoch,
})

const publisherPayload = (
  publisherId: string,
  key: Key,
  { notBefore = NOT_BEFORE, expiresAt = FUTURE } = {},
) => ({
  publisherId,
  keyId: key.keyId,
  publicKey: key.publicKey.toString('base64url'),
  provenance: { kind: 'manual', value: 'test' },
  notBefore,
  expiresAt,
})

const publisherDocument = (publisherId: string, key: Key, rootKeys: readonly Key[]) => {
  const payload = publisherPayload(publisherId, key)
  return { payload, signatures: signatures(payload, rootKeys.slice(0, 2)) }
}

const releasePayload = (pluginId: string, version: string, digest: string, expiresAt = FUTURE) => ({
  pluginId,
  version,
  digest,
  category: 'demo',
  changelog: 'test release',
  minHost: '0.1.0',
  releasedAt: NOW,
  expiresAt,
})

const releaseDocument = (pluginId: string, version: string, digest: string, key: Key) => {
  const payload = releasePayload(pluginId, version, digest)
  const envelopePayload = {
    keyId: key.keyId,
    algorithm: 'ed25519',
    signature: signPayload(key, payload),
    digest: createHash('sha256').update(canonicalBytes(payload)).digest('hex'),
    signedAt: NOW,
  }
  return { payload, signature: envelopePayload }
}

const revocationPayload = ({
  epoch = 1,
  issuedAt = NOW,
  expiresAt = FUTURE,
  revoked = {},
}: {
  epoch?: number
  issuedAt?: string
  expiresAt?: string
  revoked?: Record<string, unknown>
} = {}) => ({
  epoch,
  issuedAt,
  expiresAt,
  revoked: {
    publishers: [],
    keys: [],
    releases: [],
    ...revoked,
  },
})

const revocationDocument = (rootKeys: readonly Key[], payload = revocationPayload()) => ({
  payload,
  signatures: signatures(payload, rootKeys.slice(0, 2)),
})

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex')

const roots = [makeKey('root-1'), makeKey('root-2'), makeKey('root-3')] as const
const publisher = makeKey('publisher-1')
const otherPublisher = makeKey('publisher-2')

const trustFile = (document: unknown): Buffer => Buffer.from(JSON.stringify(document), 'utf8')

const writeJson = (path: string, document: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(document, null, 2))
}

const tempDirs: string[] = []
const makeTrustDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-trust-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const expectCode = (run: () => unknown, code: string): void => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(TrustError)
    expect((error as TrustError).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

const goodRoot = (): RootMetadata => {
  const document = rootDocument([...roots])
  return verifyRoot(
    trustFile(document),
    {
      sha256: createHash('sha256').update(trustFile(document)).digest('hex'),
      epoch: 1,
    },
    NOW,
  )
}

describe('unavailableTrust', () => {
  it('refuses every call with the typed reason of the store that failed to load', () => {
    const verifier = unavailableTrust(new TrustError('trust:no-anchor', 'missing anchor'))
    expectCode(() => verifier.check(), 'trust:no-anchor')
    expectCode(() => verifier.certFor('acme'), 'trust:no-anchor')
    expectCode(() => verifier.verifyRelease('demo', '1.0.0'), 'trust:no-anchor')
    expectCode(() => verifier.verifyPin('demo', '1.0.0', 'd', 's', {} as never), 'trust:no-anchor')
  })

  it('wraps a cause that is not already a TrustError', () => {
    expectCode(() => unavailableTrust(new Error('boom')).check(), 'trust:store-unavailable')
    expectCode(() => unavailableTrust('weird').check(), 'trust:store-unavailable')
  })
})

describe('canonicalBytes', () => {
  it('sorts keys, uses compact separators and keeps unicode readable', () => {
    expect(canonicalBytes({ b: 1, a: 'é' }).toString('utf8')).toBe('{"a":"é","b":1}')
    expect(canonicalBytes([1, 'x', true, null]).toString('utf8')).toBe('[1,"x",true,null]')
  })

  it('rejects floats and non-JSON values', () => {
    expect(() => canonicalBytes({ value: 1.5 })).toThrow(TrustError)
    expect(() => canonicalBytes({ value: Number.NaN })).toThrow(TrustError)
    expect(() => canonicalBytes(undefined)).toThrow(TrustError)
  })
})

describe('base64url', () => {
  it('round-trips without padding and refuses foreign characters', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252])
    expect(bytes.toString('base64url')).not.toContain('=')
    expect(b64uDecode(bytes.toString('base64url'))).toEqual(bytes)
    expect(() => b64uDecode('not base64!')).toThrow()
  })
})

describe('verifyEnvelope', () => {
  const payload = { pluginId: 'demo', version: '1.0.0' }
  const envelope = (key: Key) => ({
    keyId: key.keyId,
    algorithm: 'ed25519',
    signature: signPayload(key, payload),
    digest: createHash('sha256').update(canonicalBytes(payload)).digest('hex'),
    signedAt: NOW,
  })

  it('accepts a matching digest and signature', () => {
    expect(() => verifyEnvelope(payload, envelope(publisher), publisher.publicKey)).not.toThrow()
  })

  it('rejects a changed payload', () => {
    expectCode(
      () =>
        verifyEnvelope({ ...payload, version: '2.0.0' }, envelope(publisher), publisher.publicKey),
      'trust:bad-signature',
    )
  })

  it('rejects the wrong key', () => {
    expectCode(
      () => verifyEnvelope(payload, envelope(publisher), otherPublisher.publicKey),
      'trust:bad-signature',
    )
  })
})

describe('verifyRoot', () => {
  it('accepts a threshold-signed root pinned by the anchor', () => {
    const document = rootDocument([...roots])
    const root = verifyRoot(trustFile(document), anchorFor(document, 1), NOW)
    expect(root.epoch).toBe(1)
    expect(root.keys).toHaveLength(3)
  })

  it('rejects root bytes that do not match the anchor', () => {
    const document = rootDocument([...roots])
    expectCode(
      () => verifyRoot(trustFile(document), { sha256: digestOf('other'), epoch: 1 }, NOW),
      'trust:bad-signature',
    )
  })

  it('rejects a replayed root whose epoch differs from the anchor', () => {
    const document = rootDocument([...roots], { epoch: 2 })
    expectCode(
      () => verifyRoot(trustFile(document), anchorFor(document, 1), NOW),
      'trust:stale-epoch',
    )
  })

  it('rejects an expired root', () => {
    const document = rootDocument([...roots], { expiresAt: PAST })
    expectCode(() => verifyRoot(trustFile(document), anchorFor(document), NOW), 'trust:expired')
  })

  it('rejects too few valid signatures', () => {
    const document = rootDocument([...roots], { signers: [roots[0]] })
    expectCode(
      () => verifyRoot(trustFile(document), anchorFor(document), NOW),
      'trust:bad-signature',
    )
  })

  it('rejects duplicate key ids and a threshold above the key count', () => {
    const duplicate = {
      payload: {
        ...rootPayload([...roots]),
        keys: [
          { keyId: 'same', publicKey: roots[0].publicKey.toString('base64url') },
          { keyId: 'same', publicKey: roots[1].publicKey.toString('base64url') },
        ],
      },
      signatures: [],
    }
    expectCode(
      () => verifyRoot(trustFile(duplicate), anchorFor(duplicate), NOW),
      'trust:bad-signature',
    )
    const impossible = {
      payload: rootPayload([...roots], 4),
      signatures: signatures(rootPayload([...roots], 4), [...roots]),
    }
    expectCode(
      () => verifyRoot(trustFile(impossible), anchorFor(impossible), NOW),
      'trust:bad-signature',
    )
  })

  it('reports a missing anchor as trust:no-anchor', () => {
    expectCode(
      () => verifyRoot(trustFile(rootDocument([...roots])), undefined, NOW),
      'trust:no-anchor',
    )
  })
})

describe('publisher, release and revocation verification', () => {
  it('verifies a publisher certificate against the root threshold', () => {
    const cert = verifyPublisherCert(publisherDocument('acme', publisher, roots), goodRoot(), NOW)
    expect(cert.publisherId).toBe('acme')
    expect(cert.keyId).toBe(publisher.keyId)
  })

  it('rejects an expired or not-yet-valid certificate', () => {
    const expired = publisherPayload('acme', publisher, { expiresAt: PAST })
    const expiredDoc = {
      payload: expired,
      signatures: signatures(expired, roots.slice(0, 2)),
    }
    expectCode(() => verifyPublisherCert(expiredDoc, goodRoot(), NOW), 'trust:expired')
    const early = publisherPayload('acme', publisher, { notBefore: FUTURE })
    const earlyDoc = { payload: early, signatures: signatures(early, roots.slice(0, 2)) }
    expectCode(() => verifyPublisherCert(earlyDoc, goodRoot(), NOW), 'trust:expired')
  })

  it('verifies a release statement and rejects an unsigned or mis-signed one', () => {
    const cert = verifyPublisherCert(publisherDocument('acme', publisher, roots), goodRoot(), NOW)
    const digest = digestOf('tree')
    const statement = parseReleaseStatement(releaseDocument('demo', '1.0.0', digest, publisher))
    expect(verifyRelease(statement, cert, NOW).digest).toBe(digest)

    const unsigned = { payload: releasePayload('demo', '1.0.0', digest) }
    expectCode(() => verifyRelease(unsigned, cert, NOW), 'trust:unsigned')
    const wrongKey = releaseDocument('demo', '1.0.0', digest, otherPublisher)
    expectCode(() => verifyRelease(wrongKey, cert, NOW), 'trust:unknown-publisher')
    const tampered = releaseDocument('demo', '1.0.0', digest, publisher)
    tampered.payload.version = '2.0.0'
    expectCode(() => verifyRelease(tampered, cert, NOW), 'trust:bad-signature')
  })

  it('verifies a detached pin over {pluginId, version, digest}', () => {
    const cert = verifyPublisherCert(publisherDocument('acme', publisher, roots), goodRoot(), NOW)
    const digest = digestOf('tree')
    const signature = signPayload(publisher, releasePinPayload('demo', '1.0.0', digest))
    expect(() => verifyReleasePin('demo', '1.0.0', digest, signature, cert, NOW)).not.toThrow()
    expectCode(
      () => verifyReleasePin('demo', '1.0.0', digest, undefined, cert, NOW),
      'trust:unsigned',
    )
    expectCode(
      () => verifyReleasePin('demo', '1.0.0', digestOf('other'), signature, cert, NOW),
      'trust:bad-signature',
    )
  })

  it('verifies revocations and rejects a stale epoch', () => {
    const root = goodRoot()
    const document = revocationDocument([...roots])
    expect(verifyRevocations(document, root, NOW).epoch).toBe(1)
    const stale = revocationDocument([...roots], revocationPayload({ epoch: 2 }))
    expectCode(() => verifyRevocations(stale, root, NOW), 'trust:stale-epoch')
    const expired = revocationDocument([...roots], revocationPayload({ expiresAt: PAST }))
    expectCode(() => verifyRevocations(expired, root, NOW), 'trust:expired')
  })

  it('refuses a malformed document with a TrustError, never a raw TypeError', () => {
    const root = goodRoot()
    const cert = verifyPublisherCert(publisherDocument('acme', publisher, roots), root, NOW)
    const expectTrustError = (run: () => unknown): void => {
      try {
        run()
      } catch (error) {
        expect(error).toBeInstanceOf(TrustError)
        return
      }
      throw new Error('expected a TrustError')
    }
    const garbage: unknown[] = [
      null,
      42,
      'x',
      [],
      { payload: 1 },
      { pluginId: 'demo' },
      { digest: 1 },
      // Crafted enough to pass a shallow duck-type check, but not a real document.
      { epoch: 0, signatures: [null], payload: {} },
      { pluginId: 'demo', version: '1.0.0', digest: 'x', payload: {}, envelope: {} },
      {
        publisherId: 'acme',
        keyId: 'k',
        publicKey: Buffer.alloc(32),
        signatures: [null],
        payload: {},
      },
    ]
    for (const value of garbage) {
      expectTrustError(() => verifyRelease(value, cert, NOW))
      expectTrustError(() => verifyPublisherCert(value, root, NOW))
      expectTrustError(() => verifyRevocations(value, root, NOW))
      expectTrustError(() => verifyReleasePin('demo', '1.0.0', 'd', 's', value as never, NOW))
    }
  })
})

describe('TrustStore', () => {
  const build = (): { dir: string; store: TrustStore; digest: string } => {
    const dir = makeTrustDir()
    const rootDoc = rootDocument([...roots])
    writeJson(join(dir, 'root.json'), rootDoc)
    writeJson(join(dir, 'anchor.json'), {
      sha256: createHash('sha256')
        .update(JSON.stringify(rootDoc, null, 2))
        .digest('hex'),
      epoch: 1,
    })
    writeJson(join(dir, 'publishers', 'acme.json'), publisherDocument('acme', publisher, roots))
    writeJson(join(dir, 'revocations.json'), revocationDocument([...roots]))
    const digest = digestOf('installed tree')
    writeJson(
      join(dir, 'releases', 'demo', '1.0.0.json'),
      releaseDocument('demo', '1.0.0', digest, publisher),
    )
    return { dir, store: TrustStore.fromDirectory(dir, { now: NOW }), digest }
  }

  it('refuses a release revoked after the store was loaded', () => {
    const { dir, store, digest } = build()
    store.check(NOW)
    const cert = store.certFor('acme', undefined, NOW)
    expect(store.verifyRelease('demo', '1.0.0', cert, NOW).digest).toBe(digest)
    writeJson(
      join(dir, 'revocations.json'),
      revocationDocument(
        [...roots],
        revocationPayload({ revoked: { releases: [{ id: 'demo', version: '1.0.0' }] } }),
      ),
    )
    store.check(NOW)
    expectCode(() => store.verifyRelease('demo', '1.0.0', cert, NOW), 'trust:revoked')
  })

  it('observes a revocation written after startup even when the file was absent at load', () => {
    const dir = makeTrustDir()
    const rootDoc = rootDocument([...roots])
    writeJson(join(dir, 'root.json'), rootDoc)
    writeJson(join(dir, 'anchor.json'), {
      sha256: createHash('sha256')
        .update(JSON.stringify(rootDoc, null, 2))
        .digest('hex'),
      epoch: 1,
    })
    writeJson(join(dir, 'publishers', 'acme.json'), publisherDocument('acme', publisher, roots))
    const store = TrustStore.fromDirectory(dir, { now: NOW })
    store.check(NOW)
    writeJson(
      join(dir, 'revocations.json'),
      revocationDocument([...roots], revocationPayload({ revoked: { publishers: ['acme'] } })),
    )
    expectCode(() => store.check(NOW), 'trust:revoked')
  })

  it('refuses an older revocation list replayed over a newer one', () => {
    const { dir, store } = build()
    store.check(NOW)
    const later = new Date(NOW_MS + 3_600_000).toISOString()
    writeJson(
      join(dir, 'revocations.json'),
      revocationDocument(
        [...roots],
        revocationPayload({
          issuedAt: later,
          expiresAt: FUTURE,
          revoked: { releases: [{ id: 'demo', version: '1.0.0' }] },
        }),
      ),
    )
    store.check(NOW)
    const cert = store.certFor('acme', undefined, NOW)
    expectCode(() => store.verifyRelease('demo', '1.0.0', cert, NOW), 'trust:revoked')

    // The old, still validly signed list must not un-revoke the release.
    writeJson(join(dir, 'revocations.json'), revocationDocument([...roots]))
    expectCode(() => store.check(NOW), 'trust:stale-epoch')
    expectCode(() => store.verifyRelease('demo', '1.0.0', cert, NOW), 'trust:revoked')
  })

  it('loads a trust directory and verifies a release end to end', () => {
    const { store, digest } = build()
    store.check(NOW)
    const cert = store.certFor('acme', publisher.keyId, NOW)
    expect(store.verifyRelease('demo', '1.0.0', cert, NOW).digest).toBe(digest)
    const pin = signPayload(publisher, releasePinPayload('demo', '1.0.0', digest))
    expect(() => store.verifyPin('demo', '1.0.0', digest, pin, cert, NOW)).not.toThrow()
  })

  it('refuses a release with no signed statement', () => {
    const { store } = build()
    const cert = store.certFor('acme', undefined, NOW)
    expectCode(() => store.verifyRelease('demo', '9.9.9', cert, NOW), 'trust:unsigned')
  })

  it('refuses a revoked publisher', () => {
    const dir = makeTrustDir()
    const rootDoc = rootDocument([...roots])
    writeJson(join(dir, 'root.json'), rootDoc)
    writeJson(join(dir, 'anchor.json'), {
      sha256: createHash('sha256')
        .update(JSON.stringify(rootDoc, null, 2))
        .digest('hex'),
      epoch: 1,
    })
    writeJson(join(dir, 'publishers', 'acme.json'), publisherDocument('acme', publisher, roots))
    writeJson(
      join(dir, 'revocations.json'),
      revocationDocument([...roots], revocationPayload({ revoked: { publishers: ['acme'] } })),
    )
    const store = TrustStore.fromDirectory(dir, { now: NOW })
    expectCode(() => store.certFor('acme', undefined, NOW), 'trust:revoked')
  })

  it('reports a missing anchor and a duplicate publisher', () => {
    const dir = makeTrustDir()
    writeJson(join(dir, 'root.json'), rootDocument([...roots]))
    expectCode(() => TrustStore.fromDirectory(dir, { now: NOW }), 'trust:no-anchor')

    const duplicateDir = makeTrustDir()
    const rootDoc = rootDocument([...roots])
    writeJson(join(duplicateDir, 'root.json'), rootDoc)
    writeJson(join(duplicateDir, 'anchor.json'), {
      sha256: createHash('sha256')
        .update(JSON.stringify(rootDoc, null, 2))
        .digest('hex'),
      epoch: 1,
    })
    writeJson(
      join(duplicateDir, 'publishers', 'a.json'),
      publisherDocument('acme', publisher, roots),
    )
    writeJson(
      join(duplicateDir, 'publishers', 'b.json'),
      publisherDocument('acme', otherPublisher, roots),
    )
    expectCode(() => TrustStore.fromDirectory(duplicateDir, { now: NOW }), 'trust:bad-signature')
  })
})
