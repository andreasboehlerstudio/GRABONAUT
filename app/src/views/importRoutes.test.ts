import { describe, expect, it } from "vitest";
import { parseLinks } from "../containers";
import { importPlan, linkKind, providerEligible } from "./importRoutes";

const magnet = "magnet:?xt=urn:btih:" + "a".repeat(40);
const file = "https://cdn.example/A.zip?sig=x%2Fy#key";
const stream = "https://stream.example/clip.M3U8?auth=1234";
const video = "https://m.youtube.com/watch?v=demo";
const torrent = "https://mirror.example/linux.TORRENT?download=1";
const ftp = "ftps://archive.example/export.bin";

describe("mixed import routing", () => {
  it("only groups direct downloads, preserving all original URLs", () => {
    const input = parseLinks([file, stream, magnet, video, torrent, ftp, file].join("\n"));
    expect(importPlan(input, "links")).toEqual([
      { kind: "video", urls: [stream] },
      { kind: "torrent", urls: [magnet] },
      { kind: "video", urls: [video] },
      { kind: "torrent", urls: [torrent] },
      { kind: "file", urls: [file, ftp] },
    ]);
  });
  it("recognizes stream manifests, short links and embedded players by domain", () => {
    for (const url of ["https://youtu.be/a", "https://www.youtube-nocookie.com/embed/x", "https://vimeo.com/1", "https://a.test/file.mpd#section"]) {
      expect(linkKind(url, "container")).toBe("video");
    }
    for (const url of ["https://notyoutube.com/v", "https://youtu.be.invalid/v", "https://files.test/a?q=film.m3u8", "https://files.test/a?f=other.torrent"]) {
      expect(linkKind(url, "links")).toBe("file");
    }
  });
  it("uses explicit video mode for other sites, preserving torrent and FTP routing", () => {
    expect(linkKind("https://unknown.test/player/123", "video")).toBe("video");
    expect(linkKind(torrent, "video")).toBe("torrent");
    expect(linkKind(magnet, "video")).toBe("torrent");
    expect(linkKind(ftp, "video")).toBe("file");
  });
  it("opens watch pages as videos and never confuses file paths or redirect queries", () => {
    for (const url of ["https://stream.example/watch/1673441", "https://films.test/watch/A-12_3/?lang=de#play"]) {
      expect(importPlan([url], "links")).toEqual([{ kind: "video", urls: [url] }]);
      expect(linkKind(url, "container")).toBe("video");
    }
    for (const url of ["https://cdn.test/watch/film.zip", "https://cdn.test/a?redirect=/watch/123", "ftp://test/watch/123"]) {
      expect(linkKind(url, "links")).toBe("file");
    }
  });
  it("keeps magnets, FTP and torrent sources out of hoster submissions", () => {
    expect([magnet, file, ftp, torrent].filter(providerEligible)).toEqual([file]);
  });
});
