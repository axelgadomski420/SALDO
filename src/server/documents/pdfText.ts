/**
 * Local PDF text-layer extraction via unpdf (MIT, zero native
 * dependencies, serverless build of Mozilla PDF.js). The document never
 * leaves the server for this step. Scans without a text layer return an
 * empty/short string and fall through to OCR.
 */

const PDF_TEXT_TIMEOUT_MS = 20_000;

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const work = (async () => {
    // PDF.js takes ownership of the buffer; hand it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Przekroczono czas odczytu warstwy tekstowej PDF.")),
      PDF_TEXT_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
