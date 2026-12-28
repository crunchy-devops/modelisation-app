import crypto from 'crypto';
import QRCode from 'qrcode';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  // 20 bytes = 160-bit RFC 6238 secret (32 Base32 characters)
  return encodeBase32(crypto.randomBytes(20));
}

export function formatBase32ForDisplay(secret: string): string {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  return clean.replace(/(.{4})(?=.)/g, '$1 ');
}

export function buildOtpAuthUri(params: {
  issuer: string;
  accountName: string;
  secret: string;
}): string {
  const issuer = params.issuer.trim();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(params.accountName.trim())}`;
  const query = new URLSearchParams({
    secret: params.secret.replace(/\s+/g, '').toUpperCase(),
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

export async function generateQrCodeDataUrl(otpAuthUri: string): Promise<string> {
  return QRCode.toDataURL(otpAuthUri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 220,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

function generateHotpForStep(secretKey: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', secretKey).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
}

export function generateCurrentTotp(secret: string, nowMs = Date.now()): string {
  const key = decodeBase32(secret);
  const step = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  return generateHotpForStep(key, step);
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code with ±1 window (30s skew tolerance)
 * and enforces strict replay protection via lastAcceptedStep.
 */
export function verifyTotpCode(
  secret: string,
  rawCode: string,
  lastAcceptedStep = 0,
  window = 1,
  nowMs = Date.now()
): { valid: boolean; step?: number; replayed?: boolean } {
  const cleanCode = rawCode.replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return { valid: false };
  }

  const key = decodeBase32(secret);
  if (key.length < 10) {
    return { valid: false };
  }

  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  const providedBuf = Buffer.from(cleanCode, 'utf8');

  for (let delta = -window; delta <= window; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = generateHotpForStep(key, candidateStep);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      if (candidateStep <= lastAcceptedStep) {
        return { valid: false, replayed: true };
      }
      return { valid: true, step: candidateStep };
    }
  }

  return { valid: false };
}

function deriveEncryptionKey(masterKey: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`modelisation-app:totp-aes-256-gcm:v1:${masterKey}`)
    .digest();
}

export function encryptTotpSecret(secret: string, masterKey: string): string {
  const key = deriveEncryptionKey(masterKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptTotpSecret(payload: string, masterKey: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Format de secret 2FA chiffré invalide.');
  }
  const [, ivB64, tagB64, encB64] = parts;
  const key = deriveEncryptionKey(masterKey);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function generateRecoveryCodes(count = 6): string[] {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let partA = '';
    let partB = '';
    for (let j = 0; j < 4; j++) {
      partA += alphabet[crypto.randomInt(0, alphabet.length)];
      partB += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    codes.push(`${partA}-${partB}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function generateInviteCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const groups: string[] = [];
  for (let g = 0; g < 3; g++) {
    let group = '';
    for (let i = 0; i < 4; i++) {
      group += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    groups.push(group);
  }
  return groups.join('-');
}
