import { ArchiveRestore, ArrowDownToLine, ArrowUpRight, CloudDownload, Globe2, Magnet, TvMinimalPlay } from "lucide-react";
import { useEffect, useState } from "react";
import { Sparkline } from "../components/Visuals";
import { formatSpeed } from "../lib/format";
import { getLanguage, t } from "../lib/i18n";
import { Ring } from "../lib/ring";
import { useApp } from "../lib/store";
import { useUi } from "../lib/ui";
import { openImport } from "./Importer";

function Traffic() {
  const [samples, setSamples] = useState<number[]>([]);
  const [peak, setPeak] = useState(0);
  useEffect(() => {
    const ring = new Ring(60);
    function sample() {
      const sum = Object.values(useApp.getState().progress).reduce((total, p) => total + (p.speed || 0), 0);
      ring.push(sum);
      setSamples(ring.values());
      setPeak(v => Math.max(v, sum));
    }
    sample();
    const timer = window.setInterval(sample, 1000);
    return () => clearInterval(timer);
  }, []);
  const speed = samples.at(-1) ?? 0;
  const [number, unit] = speed ? formatSpeed(speed).split(" ") : ["0", "B/s"];
  const german = getLanguage() === "de";
  return (
    <section className="traffic" aria-label={t("Total speed")}>
      <div className="telemetry">
        <div className="rate-caption"><ArrowDownToLine size={15} strokeWidth={2.4}/>{german ? "Downloadrate" : "Download speed"}</div>
        <div className="rate tnum">{number}<small>{unit}</small></div>
        <div className="peak">{german ? "Spitze" : "Peak"}<strong>{peak ? formatSpeed(peak) : "0 B/s"}</strong></div>
      </div>
      <div className="history" aria-label={german ? "Letzte 60 Sekunden" : "Last 60 seconds"}>
        <Sparkline samples={[...Array(Math.max(0, 60 - samples.length)).fill(0), ...samples]} width={280} height={60} />
        <div><span>−60 s</span><span>{german ? "Jetzt" : "Now"}</span></div>
      </div>
    </section>
  );
}

export function FlightDeck() {
  const de = getLanguage() === "de";
  const shortcuts = [
    { icon: ArchiveRestore, name: de ? "Linkimport" : "Import", detail: "JDownloader · DLC", action: () => openImport("container"), tint: "orange" },
    { icon: TvMinimalPlay, name: de ? "Video & Audio" : "Video & audio", detail: "YouTube · HLS · DASH", action: () => openImport("video"), tint: "pink" },
    { icon: Magnet, name: "BitTorrent", detail: ".torrent · Magnet", action: () => openImport("torrent"), tint: "green" },
    { icon: CloudDownload, name: "Hoster", detail: "Multi · One-Click", action: () => openImport("hoster"), tint: "blue" },
    { icon: Globe2, name: "Sitegrabber", detail: de ? "Website durchsuchen" : "Scan a website", action: () => useUi.getState().openSheet({kind:"grabber", projectId: null}), tint: "purple" }
  ];
  return <div className="flight">
    <Traffic />
    <div className="sources">
      {shortcuts.map(({icon: Glyph, name, detail, action, tint}) =>
        <button className={"source tone-" + tint} key={name} type="button" onClick={action} data-tip={detail}>
          <span className="source-icon"><Glyph size={20} strokeWidth={1.8}/></span>
          <span className="source-text"><b>{name}</b><small>{detail}</small></span>
          <ArrowUpRight className="source-arrow" size={15} />
        </button>
      )}
    </div>
  </div>;
}
