#!/usr/bin/env node
/**
 * Generates a VAPID key pair for Web Push (RFC 8292), no dependencies.
 *
 * Usage:
 *   node scripts/generate-vapid.mjs [contact-email-or-https-url]
 *
 * Prints env lines to stdout. Put them in the server environment only —
 * VAPID_PRIVATE_KEY is a secret and must never reach the browser or git.
 * Rotating the keys invalidates every existing push subscription, so
 * generate once per environment and keep them stable.
 */
import { generateKeyPairSync } from "node:crypto";

const subjectArg = process.argv[2]?.trim();
const subject = !subjectArg
  ? "mailto:kontakt@example.com"
  : subjectArg.startsWith("mailto:") || subjectArg.startsWith("https://")
    ? subjectArg
    : `mailto:${subjectArg}`;

const { publicKey, privateKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});
const publicJwk = publicKey.export({ format: "jwk" });
const privateJwk = privateKey.export({ format: "jwk" });

const pad = (buffer, length) =>
  buffer.length === length
    ? buffer
    : Buffer.concat([Buffer.alloc(length - buffer.length), buffer]);

const point = Buffer.concat([
  Buffer.from([0x04]),
  pad(Buffer.from(publicJwk.x, "base64url"), 32),
  pad(Buffer.from(publicJwk.y, "base64url"), 32),
]);
const scalar = pad(Buffer.from(privateJwk.d, "base64url"), 32);

console.log(`VAPID_PUBLIC_KEY=${point.toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${scalar.toString("base64url")}`);
console.log(`VAPID_SUBJECT=${subject}`);

if (!subjectArg) {
  console.error(
    "Uwaga: zastąp VAPID_SUBJECT prawdziwym adresem kontaktowym (mailto:...) albo URL https://.",
  );
}
console.error(
  "VAPID_PRIVATE_KEY to sekret — trzymaj wyłącznie w środowisku serwera, nie commituj.",
);
