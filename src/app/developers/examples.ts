/** Code examples for /developers (identical in PL/EN). */
export const CURL = `curl https://saldo.example.com/api/v1/twin \\
  -H "Authorization: Bearer saldo_live_<prefix>_<secret>"`;

export const JS = `const response = await fetch("https://saldo.example.com/api/v1/documents?limit=50", {
  headers: { Authorization: \`Bearer \${process.env.SALDO_API_KEY}\` },
});
const { documents, nextCursor } = await response.json();`;

export const PYTHON = `import os, requests

r = requests.get(
    "https://saldo.example.com/api/v1/reports/summary",
    headers={"Authorization": f"Bearer {os.environ['SALDO_API_KEY']}"},
    timeout=30,
)
print(r.json()["report"])`;

export const WEBHOOK_VERIFY = `// Verify saldo-signature: t=<unix>,v1=<hex HMAC-SHA256 of "\${t}.\${body}">
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(secret, header, body) {
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=")));
  const expected = createHmac("sha256", secret)
    .update(\`\${parts.t}.\${body}\`).digest("hex");
  return timingSafeEqual(Buffer.from(parts.v1, "hex"), Buffer.from(expected, "hex"));
}`;

