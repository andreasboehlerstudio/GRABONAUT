import { providerEligible } from "./importRoutes";

export const labels = { realdebrid: "Real-Debrid", alldebrid: "AllDebrid", premiumize: "Premiumize", jd: "JDownloader 2" };
export type Provider = keyof typeof labels;
type Payload = { urls: string[] } | { filename: string; bytes: number[] };
type Invoke = <T>(cmd: string, args: Record<string, unknown>) => Promise<T>;

// A single, explicit handoff boundary. JDownloader only needs the payload on
// loopback. A provider key must never reach the JD command, a URL or a toast.
export async function handoff(
  invoke: Invoke, provider: Provider, confirmed: boolean, key: string, payload: Payload,
): Promise<string[]> {
  if (!confirmed) throw new Error("Please confirm the handoff.");
  const token = key.trim();
  const jd = provider === "jd";
  if (!jd && !token) throw new Error("An API key is required.");
  try {
    if ("bytes" in payload) {
      const { bytes, filename } = payload;
      if (jd && /\.dlc$/i.test(filename)) {
        await invoke<void>("send_to_jdownloader", { bytes });
        return [];
      }
      if (provider !== "premiumize" || !/\.(dlc|ccf|rsdf)$/i.test(filename)) throw new Error("Unsupported container.");
      return await invoke<string[]>("open_premiumize_container", { token, bytes, filename });
    }
    const { urls } = payload;
    if (!urls.length || !urls.every(providerEligible)) throw new Error("Unsupported link.");
    if (jd) {
      await invoke<void>("send_links_to_jdownloader", { urls });
      return [];
    }
    if (urls.length !== 1) throw new Error("One link per request required.");
    return await invoke<string[]>("resolve_hoster", { provider, token, url: urls[0] });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (token && message.includes(token)) throw new Error("The provider rejected the request.");
    throw e;
  }
}
