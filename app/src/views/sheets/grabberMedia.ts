import type { FoundFile } from "../../lib/types";

export const videoExtensions = ["mp4", "mkv", "webm", "mov", "avi", "m4v", "ogv", "wmv", "flv", "3gp"];

/** Choose the engine by the URL's path, never an extension in the query string. */
export function mediaRoute(raw: string) {
  try {
    const text = raw.trim();
    if (!/^https?:\/\/\S+$/i.test(text)) return null;
    const url = new URL(text);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const ext = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase() ?? "";
    if (ext === "m3u8") return "hls";
    if (ext === "mpd") return "dash";
    if (videoExtensions.includes(ext)) return "file";
    return "page";
  } catch {
    return null;
  }
}

/** The playlist size has no bearing on the amount of data to download. */
export function streamLabel(file: Pick<FoundFile, "fileName" | "mime">) {
  const mime = file.mime?.split(";")[0].trim().toLowerCase();
  if (mime === "application/dash+xml") return "DASH";
  if (mime?.endsWith("mpegurl")) return "HLS";
  if (/\.mpd$/i.test(file.fileName)) return "DASH";
  if (/\.m3u8$/i.test(file.fileName)) return "HLS";
  return null;
}
