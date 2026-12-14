import { connect } from "node:net";
import {
  avUploadDecision,
  parseClamAvResponse,
  type AvPolicy,
} from "@/domain/runtime-guards";

/**
 * SEC-06: antivirus scanning of uploads via ClamAV (clamd INSTREAM
 * over TCP). Configuration: CLAMAV_HOST + CLAMAV_PORT (default 3310)
 * or AV_SCANNER_URL (http endpoint accepting POST bytes, returning
 * clamd-style text). Without a configured scanner the status is
 * honestly `not_configured` — never "clean" — and the operator policy
 * AV_UNSCANNED_POLICY decides: `block` (default) rejects the upload,
 * `accept_flagged` stores it flagged `accepted_unscanned`.
 */

export interface AvScanResult {
  readonly status: "not_configured" | "clean" | "infected" | "error";
  readonly engine: string | null;
  readonly detail: string | null;
}

export function avScannerConfigured(): boolean {
  return Boolean(
    process.env.CLAMAV_HOST?.trim() || process.env.AV_SCANNER_URL?.trim(),
  );
}

export function avUnscannedPolicy(): AvPolicy {
  return process.env.AV_UNSCANNED_POLICY === "accept_flagged"
    ? "accept_flagged"
    : "block";
}

function scanViaClamd(
  host: string,
  port: number,
  bytes: Uint8Array,
): Promise<AvScanResult> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    let buffer = "";
    const finish = (result: AvScanResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(30_000, () =>
      finish({ status: "error", engine: "clamav", detail: "timeout" }),
    );
    socket.on("error", (error) =>
      finish({ status: "error", engine: "clamav", detail: error.message }),
    );
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      const chunkSize = Buffer.alloc(4);
      chunkSize.writeUInt32BE(bytes.length, 0);
      socket.write(chunkSize);
      socket.write(bytes);
      socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
    });
    socket.on("data", (data) => {
      buffer += data.toString("utf8");
      if (buffer.includes("\n") || buffer.includes(": OK") || buffer.includes("FOUND")) {
        const parsed = parseClamAvResponse(buffer.replace(/\0/g, ""));
        finish({ status: parsed.status, engine: "clamav", detail: parsed.detail });
      }
    });
    socket.on("end", () => {
      const parsed = parseClamAvResponse(buffer.replace(/\0/g, ""));
      finish({ status: parsed.status, engine: "clamav", detail: parsed.detail });
    });
  });
}

async function scanViaHttp(url: string, bytes: Uint8Array): Promise<AvScanResult> {
  try {
    const response = await fetch(url, {
      method: "POST",
      body: Buffer.from(bytes),
      headers: { "content-type": "application/octet-stream" },
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    const parsed = parseClamAvResponse(text);
    return { status: parsed.status, engine: "av-rest", detail: parsed.detail };
  } catch (error) {
    return {
      status: "error",
      engine: "av-rest",
      detail: error instanceof Error ? error.message : "scan failed",
    };
  }
}

export async function scanBytes(bytes: Uint8Array): Promise<AvScanResult> {
  const url = process.env.AV_SCANNER_URL?.trim();
  if (url) return scanViaHttp(url, bytes);
  const host = process.env.CLAMAV_HOST?.trim();
  if (host) {
    const port = Number(process.env.CLAMAV_PORT ?? "3310") || 3310;
    return scanViaClamd(host, port, bytes);
  }
  return { status: "not_configured", engine: null, detail: null };
}

export { avUploadDecision };
