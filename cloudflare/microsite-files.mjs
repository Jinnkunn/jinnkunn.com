// Use only the asset or CDN address in the release manifest. Keep the
// player's links same-origin (including <a download> and chapter #t links).
// Forward range and validator headers, never the visitor's cookies.
export async function micrositeFileResponse(request, env, file) {
  const headers = new Headers();
  for (const name of ["range", "if-range", "if-none-match", "if-modified-since"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init = { method: request.method, headers, redirect: "manual" };
  const response = file.kind === "media"
    ? await fetch(file.url, init)
    : await env.ASSETS.fetch(new Request(new URL(`/__static${file.route}`, request.url), init));
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    return new Response(null, { status: 502 });
  }
  const result = new Response(response.body, response);
  if (file.kind === "asset") {
    // Some asset hosts treat caption files as application/octet-stream.
    if (file.route.endsWith(".vtt")) result.headers.set("content-type", "text/vtt; charset=utf-8");
    if (file.route.endsWith(".srt")) result.headers.set("content-type", "application/x-subrip");
    result.headers.set("cache-control", "public, max-age=0, must-revalidate");
  }
  return result;
}
