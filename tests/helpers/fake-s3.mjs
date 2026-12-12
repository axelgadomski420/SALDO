/**
 * Fake S3 protocol server for tests — NOT a product mock. It implements
 * the wire protocol SALDO speaks (path-style and virtual-hosted
 * addressing, Put/Get/Head/Delete/ListObjectsV2, presigned GET) and
 * independently re-computes the SigV4 signature of every request,
 * rejecting bad signatures with 403 like real S3. It lets the test
 * suite and the e2e scenario exercise the real client code without an
 * AWS/MinIO account; production still needs a real bucket.
 */
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) =>
  createHmac("sha256", key).update(data, "utf8").digest();

function uriEncode(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function canonicalUri(pathname) {
  return pathname
    .split("/")
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        /* keep raw */
      }
      return uriEncode(decoded);
    })
    .join("/");
}

function canonicalQuery(url, excludeSignature) {
  const pairs = [];
  url.searchParams.forEach((value, name) => {
    if (excludeSignature && name === "X-Amz-Signature") return;
    pairs.push([uriEncode(name), uriEncode(value)]);
  });
  return pairs
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([n, v]) => `${n}=${v}`)
    .join("&");
}

function signingKey(secret, dateStamp, region) {
  return hmac(
    hmac(hmac(hmac(`AWS4${secret}`, dateStamp), region), "s3"),
    "aws4_request",
  );
}

function xmlEscape(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function createFakeS3({ accessKeyId, secretAccessKey, region = "eu-central-1" }) {
  const objects = new Map(); // `${bucket}/${key}` -> {bytes, meta, contentType}

  function verifyHeaderAuth(req, url, body) {
    const auth = req.headers.authorization ?? "";
    const match =
      /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
        auth,
      );
    if (!match) return "Missing or malformed Authorization header";
    const [, keyId, dateStamp, authRegion, signedHeaders, signature] = match;
    if (keyId !== accessKeyId) return "Unknown access key";
    const headerNames = signedHeaders.split(";");
    const canonicalHeaders = headerNames
      .map((name) => `${name}:${(req.headers[name] ?? "").trim()}\n`)
      .join("");
    const payloadHash =
      req.headers["x-amz-content-sha256"] ?? sha256Hex(body);
    if (payloadHash !== sha256Hex(body)) return "Payload hash mismatch";
    const canonicalRequest = [
      req.method,
      canonicalUri(url.pathname),
      canonicalQuery(url, false),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      req.headers["x-amz-date"],
      `${dateStamp}/${authRegion}/s3/aws4_request`,
      sha256Hex(canonicalRequest),
    ].join("\n");
    const expected = createHmac(
      "sha256",
      signingKey(secretAccessKey, dateStamp, authRegion),
    )
      .update(stringToSign, "utf8")
      .digest("hex");
    return expected === signature ? null : "SignatureDoesNotMatch";
  }

  function verifyPresign(req, url) {
    const credential = url.searchParams.get("X-Amz-Credential") ?? "";
    const [keyId, dateStamp, authRegion] = credential.split("/");
    if (keyId !== accessKeyId) return "Unknown access key";
    const canonicalRequest = [
      req.method,
      canonicalUri(url.pathname),
      canonicalQuery(url, true),
      `host:${req.headers.host}\n`,
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      url.searchParams.get("X-Amz-Date"),
      `${dateStamp}/${authRegion}/s3/aws4_request`,
      sha256Hex(canonicalRequest),
    ].join("\n");
    const expected = createHmac(
      "sha256",
      signingKey(secretAccessKey, dateStamp, authRegion),
    )
      .update(stringToSign, "utf8")
      .digest("hex");
    return expected === url.searchParams.get("X-Amz-Signature")
      ? null
      : "SignatureDoesNotMatch";
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, `http://${req.headers.host}`);
    const presigned = url.searchParams.has("X-Amz-Signature");
    const authError = presigned
      ? verifyPresign(req, url)
      : verifyHeaderAuth(req, url, body);
    if (authError) {
      res.writeHead(403, { "content-type": "application/xml" });
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code><Message>${authError}</Message></Error>`,
      );
      return;
    }
    // Path-style: /bucket/key…  Virtual-hosted: bucket.host/key…
    const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    let bucket;
    let key;
    const hostBucket = (req.headers.host ?? "").split(".")[0];
    if (segments.length > 0 && url.searchParams.get("list-type") === "2" && segments.length === 1) {
      bucket = segments[0];
      key = "";
    } else if (hostBucket && hostBucket !== "127" && hostBucket !== "localhost" && segments.length > 0 && !objects.has(`${segments[0]}/${segments.slice(1).join("/")}`) && req.headers.host.includes(".")) {
      // Heuristic only used when a test drives virtual-hosted style with
      // a bucket subdomain; path-style remains the tested default.
      bucket = hostBucket;
      key = segments.join("/");
    } else {
      bucket = segments[0] ?? "";
      key = segments.slice(1).join("/");
    }
    const storeKey = `${bucket}/${key}`;

    if (req.method === "PUT") {
      const checksum = req.headers["x-amz-checksum-sha256"];
      if (
        checksum &&
        checksum !== createHash("sha256").update(body).digest("base64")
      ) {
        res.writeHead(400, { "content-type": "application/xml" });
        res.end(
          `<?xml version="1.0"?><Error><Code>BadDigest</Code><Message>Checksum mismatch</Message></Error>`,
        );
        return;
      }
      objects.set(storeKey, {
        bytes: body,
        metaSha256: req.headers["x-amz-meta-sha256"] ?? null,
        contentType: req.headers["content-type"] ?? "application/octet-stream",
        lastModified: new Date(),
      });
      res.writeHead(200, { etag: `"${sha256Hex(body).slice(0, 32)}"` });
      res.end();
      return;
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const contents = [...objects.entries()]
        .filter(([k]) => k.startsWith(`${bucket}/${prefix}`))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, value]) => {
          const objectKey = k.slice(bucket.length + 1);
          return `<Contents><Key>${xmlEscape(objectKey)}</Key><Size>${value.bytes.length}</Size><LastModified>${value.lastModified.toISOString()}</LastModified></Contents>`;
        })
        .join("");
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`,
      );
      return;
    }
    const object = objects.get(storeKey);
    if (req.method === "HEAD" || req.method === "GET") {
      if (!object) {
        res.writeHead(404, { "content-type": "application/xml" });
        res.end(
          req.method === "HEAD"
            ? undefined
            : `<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>Not found</Message></Error>`,
        );
        return;
      }
      res.writeHead(200, {
        "content-length": String(object.bytes.length),
        "content-type": object.contentType,
        etag: `"${sha256Hex(object.bytes).slice(0, 32)}"`,
        "last-modified": object.lastModified.toUTCString(),
        ...(object.metaSha256
          ? { "x-amz-meta-sha256": object.metaSha256 }
          : {}),
      });
      res.end(req.method === "HEAD" ? undefined : object.bytes);
      return;
    }
    if (req.method === "DELETE") {
      objects.delete(storeKey);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });

  return {
    objects,
    listen() {
      return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address();
          resolve(`http://127.0.0.1:${port}`);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
    /** Test-only tampering: corrupt stored bytes, keep metadata. */
    corrupt(bucket, key) {
      const object = objects.get(`${bucket}/${key}`);
      if (object) object.bytes = Buffer.from("tampered-bytes");
    },
  };
}
