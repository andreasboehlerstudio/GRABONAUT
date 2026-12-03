import { describe, expect, it } from "vitest";
import { handoff } from "./importServices";

const urls = ["https://files.example/1", "https://files.example/2"];
const key = "sample-key-do-not-forward";
const bytes = [100, 101, 102];

function bridge() {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  async function invoke<T>(cmd: string, args: Record<string, unknown>) {
    calls.push({ cmd, args });
    return ["https://cdn.example/output"] as T;
  }
  return { calls, invoke };
}

describe("external handoff", () => {
  it("makes no request without consent, with missing keys or for an incompatible payload", async () => {
    const { invoke, calls } = bridge();
    await expect(handoff(invoke, "jd", false, "", { urls })).rejects.toThrow();
    await expect(handoff(invoke, "premiumize", false, key, { filename: "a.dlc", bytes })).rejects.toThrow();
    await expect(handoff(invoke, "alldebrid", true, " ", { urls: [urls[0]] })).rejects.toThrow();
    await expect(handoff(invoke, "realdebrid", true, key, { filename: "a.dlc", bytes })).rejects.toThrow();
    await expect(handoff(invoke, "jd", true, key, { filename: "a.ccf", bytes })).rejects.toThrow();
    await expect(handoff(invoke, "jd", true, key, { urls: [urls[0], "magnet:?xt=abc"] })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
  it("keeps tokens and file names away from local JDownloader", async () => {
    const { invoke, calls } = bridge();
    await handoff(invoke, "jd", true, key, { urls });
    await handoff(invoke, "jd", true, key, { filename: "A.DLC", bytes });
    expect(calls).toEqual([
      { cmd: "send_links_to_jdownloader", args: { urls } },
      { cmd: "send_to_jdownloader", args: { bytes } },
    ]);
  });
  it("sends only the chosen link to the selected provider", async () => {
    for (const provider of ["realdebrid", "alldebrid", "premiumize"] as const) {
      const { invoke, calls } = bridge();
      const output = await handoff(invoke, provider, true, " " + key + " ", { urls: [urls[1]] });
      expect(output).toEqual(["https://cdn.example/output"]);
      expect(calls).toEqual([{ cmd: "resolve_hoster", args: { provider, token: key, url: urls[1] } }]);
    }
  });
  it("returns container URLs without automatically sending them elsewhere", async () => {
    const { invoke, calls } = bridge();
    const filename = "archive.rsdf";
    expect(await handoff(invoke, "premiumize", true, key, { filename, bytes })).toEqual(["https://cdn.example/output"]);
    expect(calls).toEqual([{ cmd: "open_premiumize_container", args: { token: key, filename, bytes } }]);
  });
  it("preserves actionable errors and suppresses accidental key echoes", async () => {
    const reject = async () => { throw new Error("JDownloader is offline"); };
    await expect(handoff(reject, "jd", true, "", { urls })).rejects.toThrow("JDownloader is offline");
    const echo = async () => { throw new Error("Invalid key " + key); };
    await expect(handoff(echo, "realdebrid", true, key, { urls: [urls[0]] })).rejects.toThrow("The provider rejected the request.");
  });
});
