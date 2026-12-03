import { BrandTile } from "../../components/LogoMark";
import { getLanguage } from "../../lib/i18n";
import { versionNewer } from "../../lib/version";
import { useApp } from "../../lib/store";

export function bringsNews(seen: string): boolean {
  return versionNewer("1.3.0", seen);
}

export function WhatsNewSheet() {
  const de = getLanguage() === "de";
  const version = useApp(s => s.version);
  return <div className="whatsnew">
    <header className="whatsnew__head"><BrandTile size={54}/><h2>GRABONAUT {version}</h2></header>
    <img alt="" src="/orbit.svg" style={{width:"100%", borderRadius:12}}/>
    <h3>{de ? "Links sammeln und prüfen" : "Collect and review links"}</h3>
    <p>{de ? "Ziehe Links, JDownloader-Listen oder Magnet-Dateien ins Fenster. Im Linkimport wählst du die gewünschten Einträge aus." : "Drop links, JDownloader lists or magnet files into the window and choose the entries to import."}</p>
    <h3>DLC &amp; Multihoster</h3>
    <p>{de ? "Übergib DLC-Dateien an JDownloader oder öffne sie über Premiumize. Für Hoster-Links kannst du auch Real-Debrid und AllDebrid auswählen." : "Send DLC files to JDownloader or open them via Premiumize. Hoster links also work with Real-Debrid and AllDebrid."}</p>
    <h3>Video &amp; Sitegrabber</h3>
    <p>{de ? "Wähle Qualität und Ausgabeformat für Videos oder durchsuche eine Seite nach Medien, Dokumenten und Streams." : "Choose a video quality and format or scan a page for media, documents and streams."}</p>
  </div>;
}
