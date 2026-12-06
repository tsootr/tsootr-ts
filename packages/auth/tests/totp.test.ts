import { describe, expect, test } from 'bun:test'
import { base32Decode, base32Encode, hotp, otpauthUri, totpCode, totpSecret, verifyTotp } from '../src'

// RFC 4226 appendix D and RFC 6238 appendix B (SHA-1): the secret is the ASCII "12345678901234567890"
const RFC_SECRET = base32Encode(new TextEncoder().encode('12345678901234567890'))

describe('TOTP (RFC 6238)', () => {
  test('HOTP test vectors (RFC 4226)', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
    expect(Array.from({ length: 10 }, (_, i) => hotp(RFC_SECRET, i))).toEqual([
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ])
  })

  test('TOTP test vectors (RFC 6238, 8 digits)', () => {
    const at = (seconds: number) => new Date(seconds * 1000)
    expect(
      [59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map((s) =>
        totpCode(RFC_SECRET, at(s), { digits: 8 }),
      ),
    ).toEqual(['94287082', '07081804', '14050471', '89005924', '69279037', '65353130'])
  })

  test('verify: ±1 step by default, spaces ignored, wrong length or code is null; Base32 round-trips', () => {
    const secret = totpSecret()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(base32Encode(base32Decode(secret))).toBe(secret)
    const now = new Date('2026-11-27T10:00:15Z')
    const step = Math.floor(now.getTime() / 30000)
    const code = (s: number) => hotp(secret, s)
    expect(verifyTotp(secret, code(step), now)).toBe(step)
    expect(verifyTotp(secret, `${code(step).slice(0, 3)} ${code(step).slice(3)}`, now)).toBe(step)
    expect(verifyTotp(secret, code(step - 1), now)).toBe(step - 1)
    expect(verifyTotp(secret, code(step + 1), now)).toBe(step + 1)
    expect(verifyTotp(secret, code(step - 2), now)).toBeNull()
    expect(verifyTotp(secret, code(step - 2), now, { window: 2 })).toBe(step - 2)
    expect(verifyTotp(secret, '12345', now)).toBeNull()
    expect(() => base32Decode('not base32!')).toThrow('Not a Base32 secret')
  })

  test('otpauth URI for authenticator apps', () => {
    expect(otpauthUri('JBSWY3DPEHPK3PXP', 'ada@example.test', 'Demo')).toBe(
      'otpauth://totp/Demo:ada%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Demo&algorithm=SHA1&digits=6&period=30',
    )
  })
})
