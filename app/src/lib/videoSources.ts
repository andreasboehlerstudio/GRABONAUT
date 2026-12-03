import type { VideoProbe } from "./api";
import type { SniffedStream, VideoCapture } from "./types";
import { watchPage } from "../views/importRoutes";

type VideoBridge = {
  scanPageMedia(url: string): Promise<SniffedStream[]>;
  probeVideo(url: string): Promise<VideoProbe>;
};

export async function videoSources(capture: VideoCapture, api: VideoBridge, scanning: (active: boolean) => void) {
  const url = new URL(capture.pageUrl);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("Invalid video URL");
  let scanned = false;
  async function scan() {
    if (scanned || capture.streams.length) return [];
    scanned = true;
    scanning(true);
    try { return await api.scanPageMedia(capture.pageUrl); }
    catch { return []; }
    finally { scanning(false); }
  }
  // A generic /watch/<id> player can expose its media directly in HTML.
  if (watchPage(url)) {
    const streams = await scan();
    if (streams.length) return { streams, probe: null };
  }
  let cause: unknown;
  try {
    const p = await api.probeVideo(capture.pageUrl);
    if (p.kind === "video" ? p.choices.length : p.entries.length) return { streams: capture.streams, probe: p };
  } catch (e) { cause = e; }
  const streams = capture.streams.length ? capture.streams : await scan();
  if (streams.length) return { streams, probe: null };
  throw cause ?? new Error("No supported video formats");
}
