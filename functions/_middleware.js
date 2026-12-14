// Send www.brainstonetech.com to the apex domain (one canonical host). GET/HEAD only, so a
// stray form POST is never turned into a GET. Every other host (apex, *.pages.dev previews) passes through.
export async function onRequest(context) {
  const url = new URL(context.request.url);
  const method = context.request.method;
  if (url.hostname === "www.brainstonetech.com" && (method === "GET" || method === "HEAD")) {
    url.hostname = "brainstonetech.com";
    url.protocol = "https:";
    return Response.redirect(url.toString(), 301);
  }
  // Retired URLs: answer 404 here so a stale Cloudflare edge copy of the old file is never served.
  if (RETIRED.has(url.pathname.toLowerCase())) {
    const notFound = await context.env.ASSETS.fetch(new URL("/404", url.origin));
    return new Response(notFound.body, {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return context.next();
}

const RETIRED = new Set(["/ai-desk", "/ai-desk/", "/ai-desk.html", "/dec1-unhide.md"]);
