import { describe, expect, it, vi } from "vitest";
import { videoSources } from "./videoSources";
import type { VideoProbe } from "./api";

const stream = { url: "https://video.example/playlist.m3u8", kind: "hls" };
const page = { id: "v", pageUrl: "https://media.example/watch/1673441", streams: [] };
const bridge = () => ({
  scanPageMedia: vi.fn(async () => [stream]),
  probeVideo: vi.fn(async (): Promise<VideoProbe> => { throw new Error("Unavailable"); }),
});

describe("video source selection", () => {
  it("uses public HTML media from watch pages without downloading tools", async () => {
    const api = bridge();
    const state = vi.fn();
    expect(await videoSources(page, api, state)).toEqual({ streams: [stream], probe: null });
    expect(api.probeVideo).not.toHaveBeenCalled();
    expect(state.mock.calls).toEqual([[true], [false]]);
  });
  it("keeps a supported quality picker on video sites", async () => {
    const api = bridge();
    const probe = { kind: "video", choices: [{ id: "1080p" }] } as VideoProbe;
    api.probeVideo.mockResolvedValue(probe);
    expect((await videoSources({ ...page, pageUrl: "https://youtu.be/example" }, api, vi.fn())).probe).toBe(probe);
    expect(api.scanPageMedia).not.toHaveBeenCalled();
  });
  it("tries static media once after an unsupported page", async () => {
    const api = bridge();
    expect((await videoSources({ ...page, pageUrl: "https://media.example/video" }, api, vi.fn())).streams).toEqual([stream]);
    expect(api.scanPageMedia).toHaveBeenCalledTimes(1);
    api.scanPageMedia.mockResolvedValue([]);
    await expect(videoSources(page, api, vi.fn())).rejects.toThrow("Unavailable");
    expect(api.scanPageMedia).toHaveBeenCalledTimes(2);
  });
  it("keeps existing browser choices without making a second page request", async () => {
    const api = bridge();
    expect((await videoSources({ ...page, streams: [stream] }, api, vi.fn())).streams).toEqual([stream]);
    expect(api.scanPageMedia).not.toHaveBeenCalled();
  });
});
