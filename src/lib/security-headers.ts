/**
 * Browser security headers for every response the server renders. Static files get the same
 * basics from public/_headers, because Cloudflare serves them without running the worker.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // TanStack Start writes its hydration data into inline scripts. Third-party scripts stay blocked.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // The build inlines the smallest font subsets into the CSS as data: URLs.
  "font-src 'self' data:",
  "connect-src 'self'",
  // canvas-confetti draws the fireworks in a worker created from a blob URL.
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const COMMON = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
} as const;

export function withSecurityHeaders(response: Response, request: Request): Response {
  // Upgrades (dev server websockets) must pass through untouched.
  if (response.status === 101 || (response as { webSocket?: unknown }).webSocket) return response;
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(COMMON)) {
    if (!secured.headers.has(name)) secured.headers.set(name, value);
  }
  if (new URL(request.url).protocol === "https:") {
    secured.headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  return secured;
}
