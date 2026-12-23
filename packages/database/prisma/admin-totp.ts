/**
 * Set up (or reset, after a lost phone) the authenticator for an ADMIN account.
 *
 *   ADMIN_EMAIL=admin@weyro.in CONFIRM_ADMIN_TOTP=yes npm run db:admin-totp -w @weyro/database
 *
 * Prints the setup key and an otpauth:// link for the operator to add to the admin's authenticator
 * (turn the link into a QR with any QR tool, e.g. `qrencode -t ANSIUTF8 '<link>'`). The API never
 * hands the key out at login: a password alone must not be enough to enrol an authenticator.
 * The admin's first accepted code completes the setup. Running it again replaces the key and signs
 * the admin out everywhere (the lost phone included).
 */
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 20 random bytes as base32 (what authenticator apps expect). Same format as the API's totp.ts. */
export function newTotpSecret(bytes: Buffer = crypto.randomBytes(20)): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

async function main() {
  if (process.env.CONFIRM_ADMIN_TOTP !== 'yes') {
    throw new Error('Refusing to run: set CONFIRM_ADMIN_TOTP=yes to confirm.');
  }
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!email) throw new Error('ADMIN_EMAIL is required.');

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
    if (!user || user.role !== 'ADMIN') throw new Error(`${email} is not an ADMIN account.`);
    const secret = newTotpSecret();
    // A credential change ends the account's sessions (lifecycle #3): the lost phone's logins are
    // revoked here, and its live admin tokens stop at once because the API re-checks totpEnabledAt.
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { totpSecret: secret, totpEnabledAt: null, totpLastStep: null, tokensValidAfter: new Date() },
      }),
      prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
      prisma.pushToken.deleteMany({ where: { userId: user.id } }),
    ]);
    const label = encodeURIComponent(`Weyro Admin:${email}`);
    console.log(`✔ New authenticator key for ${email} (any older one stops working):`);
    console.log(`  Key:  ${secret.replace(/(.{4})/g, '$1 ').trim()}`);
    console.log(`  Link: otpauth://totp/${label}?secret=${secret}&issuer=Weyro%20Admin&algorithm=SHA1&digits=6&period=30`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`✖ ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}
