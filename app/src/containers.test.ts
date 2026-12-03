import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseContainer, parseLinks } from "./containers";

const a = "https://example.org/a,b.zip?k=hash%2Fsig&n=2";
const b = "https://example.org/video.m3u8";
const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Image";
const file = (name: string, text: string) => new File([text], name);
function archive(name: string, items: Record<string, unknown>) {
  const bytes = zipSync(Object.fromEntries(Object.entries(items).map(([key, data]) => [key, strToU8(JSON.stringify(data))])));
  return new File([new Uint8Array(bytes)], name);
}

describe("Fluxdeck link import", () => {
  it("keeps query strings, order, FTP and valid magnets, rejects junk and duplicate links", () => {
    expect(parseLinks(['# https://ignored.example/', a, b, a, "ftp://host.test/f", "magnet:?xt=bad", magnet, "javascript:alert()", "file:///local", "http://", "https://user:pass@example.org/"].join("\r\n")))
      .toEqual([a, b, "ftp://host.test/f", magnet]);
  });
  it("accepts legacy Click'n'Load links and lists, ignoring broken base64", () => {
    expect(parseLinks("jd://example.org/a jdlist://!!! jdlist://" + btoa(a + "," + b))).toEqual(["http://example.org/a", a, b]);
  });
  it("reads plain UTF-8 files, .magnet files and Base64 lists", async () => {
    expect(await parseContainer(file("file.txt", "\ufeff" + a + "\r\n" + b))).toEqual([a, b]);
    expect(await parseContainer(file("file.MAGNET", magnet))).toEqual([magnet]);
    expect(await parseContainer(file("file.jdlist", btoa(a + "," + b)))).toEqual([a, b]);
  });
  it("reads only text from Folder Watch properties, even when other fields contain URLs", async () => {
    const job = ["autoStart=TRUE", "text=" + a + " " + b, "comment=https://example.org/ignore", "downloadPassword=https://example.org/private"];
    expect(await parseContainer(file("test.crawljob", job.join("\r\n")))).toEqual([a, b]);
  });
  it("reads JSON Folder Watch jobs with multiple text values", async () => {
    const jobs = [{ text: a + "\n" + b, downloadFolder: "C:\\Downloads", comment: "https://ignore.example/" }, { text: magnet, autoConfirm: "TRUE" }];
    expect(await parseContainer(file("test.crawljob", JSON.stringify(jobs)))).toEqual([a, b, magnet]);
  });
  it("reads DownloadLink and CrawledLink records, without importing unrelated entries", async () => {
    const zip = archive("linkcollector17.zip.backup", {
      "00": { name: "Package" },
      "00_00": { downloadLink: { url: "directhttp://" + a, properties: { url: b } }, sourceUrls: [b] },
      "00_01": { downloadLink: { URL: "CRYPTED:ignored" } },
      "01_00": { downloadLink: { URL: magnet } },
      extraInfo: { url: b }, "../02_00": { url: b }, "random.json": { url: b },
    });
    expect(await parseContainer(zip)).toEqual([a, magnet]);
    expect(await parseContainer(archive("downloadList12.zip", { "00_00": { url: b } }))).toEqual([b]);
    expect(await parseContainer(archive("downloadList3.zip", { "00": { links: [{ URL: a }] } }))).toEqual([a]);
  });
  it("reports invalid, encrypted and unsupported containers", async () => {
    await expect(parseContainer(file("bad.crawljob", '[{"text":"https://example.org"'))).rejects.toThrow(/JSON/);
    await expect(parseContainer(file("bad.zip", "not zip"))).rejects.toThrow();
    await expect(parseContainer(archive("list.zip", { "00_00": { url: "CRYPTED:xxx" } }))).rejects.toThrow(/JDownloader/);
    await expect(parseContainer(file("x.dlc", a))).rejects.toThrow(/JDownloader/);
    await expect(parseContainer({ size: 33 * 1024 ** 2 } as File)).rejects.toThrow(/32 MiB/);
  });
});
