export type ImportMode = "links" | "video" | "hoster" | "torrent" | "container";
export type LinkKind = "file" | "torrent" | "video";
export type Route = { kind: LinkKind; urls: string[] };

// Resolve by hostname and pathname, never by substrings in a query or fragment.
// Explicit Video accepts any HTTP(S) page supported by yt-dlp.
const mediaHost = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|twitch\.tv|tiktok\.com|dailymotion\.com|dai\.ly|soundcloud\.com|mixcloud\.com|bilibili\.com|arte\.tv|ardmediathek\.de|zdf\.de)$/i;

export function watchPage(url: URL): boolean {
  return /^https?:$/.test(url.protocol) && /^\/watch\/[a-z0-9_-]+\/?$/i.test(url.pathname);
}

export function linkKind(raw: string, mode: ImportMode): LinkKind {
  const url = new URL(raw);
  if (url.protocol === "magnet:") return "torrent";
  if (!/^https?:$/.test(url.protocol)) return "file";
  if (/\.torrent\/?$/i.test(url.pathname)) return "torrent";
  if (mode === "video" || watchPage(url) || mediaHost.test(url.hostname.replace(/\.$/, "")) || /\.(?:m3u8|mpd|ism\/manifest)\/?$/i.test(url.pathname)) return "video";
  return "file";
}

export function importPlan(links: string[], mode: ImportMode): Route[] {
  const routes: Route[] = [];
  const files: Route = { kind: "file", urls: [] };
  for (const raw of new Set(links)) {
    const kind = linkKind(raw, mode);
    if (kind === "file") files.urls.push(raw);
    else routes.push({ kind, urls: [raw] });
  }
  if (files.urls.length) routes.push(files);
  return routes;
}

export function providerEligible(raw: string): boolean {
  return /^https?:\/\//i.test(raw) && linkKind(raw, "links") !== "torrent";
}
