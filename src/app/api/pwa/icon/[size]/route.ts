import { ICON_SIZES, renderIconPng } from "@/server/pwa/icon";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Generated PWA icons (PNG, no binary assets in the repository).
 * Sizes are an allow-list; ?maskable=1 renders the full-bleed
 * safe-zone variant. Icons carry no user data and are cacheable.
 */
export const GET = withApiErrors(async function GET(
  request: Request,
  { params }: { params: Promise<{ size: string }> },
) {
  const { size: raw } = await params;
  const size = Number(raw);
  if (!ICON_SIZES.includes(size as (typeof ICON_SIZES)[number])) {
    return new Response("Unknown icon size", { status: 404 });
  }
  const maskable =
    new URL(request.url).searchParams.get("maskable") === "1";
  const png = renderIconPng(size, { maskable });
  return new Response(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
});
