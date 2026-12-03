import { describe, expect, it } from "vitest";
import { mediaRoute, streamLabel } from "./grabberMedia";

describe("Site Grabber media routing", () => {
  it("distinguishes playlists, video files and web pages without interpreting query values", () => {
    expect(mediaRoute("https://cdn.example.org/live.M3U8?token=abc")).toBe("hls");
    expect(mediaRoute("https://cdn.example.org/video.mpd#part")).toBe("dash");
    expect(mediaRoute("https://cdn.example.org/clip.webm?source=file.mpd")).toBe("file");
    expect(mediaRoute("https://www.youtube.com/watch?v=a&from=file.mp4")).toBe("page");
    expect(mediaRoute("https://example.org/watch?url=x.m3u8")).toBe("page");
    expect(mediaRoute("https://example.org/watch/mp4")).toBe("page");
    expect(mediaRoute("file:///movie.mp4")).toBeNull();
    expect(mediaRoute("not a URL")).toBeNull();
  });

  it("labels extensionless manifests by media type", () => {
    expect(streamLabel({ fileName: "file", mime: "application/dash+xml; charset=UTF-8" })).toBe("DASH");
    expect(streamLabel({ fileName: "file", mime: "application/vnd.apple.mpegURL" })).toBe("HLS");
    expect(streamLabel({ fileName: "x.M3U8" })).toBe("HLS");
    expect(streamLabel({ fileName: "x.mp4", mime: "video/mp4" })).toBeNull();
  });
});
