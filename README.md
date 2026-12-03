# GRABONAUT

Ein Downloadmanager für Dateien, Video, Audio, Torrents und Linkcontainer. GRABONAUT ist ein eigenständiger Fork von [Prism Download Manager](https://github.com/FortoGraphy/prism-download-manager) mit eigener App-ID, eigenem Datenverzeichnis, eigener Browser-Erweiterung und einer neuen Oberfläche in Signalorange.

![GRABONAUT mit Beispieldaten, dunkles Design](docs/grabonaut/dashboard.png)

*Die Vorschau zeigt simulierte Aufträge. Beim ersten Start ist die Bibliothek leer.*

## Start unter Windows x64

- **Setup** installiert GRABONAUT im Benutzerkonto, registriert den Browser-Helfer und bietet die App für Magnet-Links an. Eine Browser-Erweiterung musst du selbst laden.
- **Portable** entpackst du vollständig in einen beschreibbaren Ordner. Starte dort `grabonaut.exe`. Behalte `portable.txt`, `grabonaut-native-host.exe` und den Ordner `extension`. Die App speichert Einstellungen und Verlauf unter `data`. Fertige Downloads liegen im gewählten Zielverzeichnis.
- Die Windows-App benötigt die Microsoft Edge WebView2 Runtime. Die lokalen Testpakete haben keine Codesignatur. Die App aktualisiert sich nicht über die Veröffentlichungen von Prism.

## Der erste Download

Wähle **Neuer Download** oder drücke **Strg+N**. Füge einen oder mehrere Links ein, ziehe eine Datei ins Hauptfenster oder nutze eine der fünf Kacheln. Prüfe die Auswahl vor der Übergabe. Doppelte identische Links werden zusammengefasst.

| Bereich | Was du damit machen kannst |
| --- | --- |
| Direktlinks | HTTP(S) und FTP, parallele Verbindungen, Warteschlangen, Geschwindigkeitslimit, Zeitplanung und Fortsetzen bei geeigneten Servern. |
| Linkimport | Textlisten, URL-Dateien, JSON, JDownloader-Listen, `.crawljob`, `.jdlist`, `jd://`, `jdlist://` und JDownloader-2-Archive wie `downloadList…zip`, `linkcollector…zip` oder `.backup`. Der Import sucht lesbare Links und übernimmt keine Konten oder Passwörter. |
| Video & Audio | YouTube und weitere von yt-dlp unterstützte Seiten, Videoqualität und Audioausgabe sowie zugängliche HLS- und DASH-Streams. Bei Bedarf lädt die App externe Programme wie yt-dlp, FFmpeg und Deno. |
| BitTorrent | Magnet-Links, Textdateien mit der Endung `.magnet`, lokale `.torrent`-Dateien und Torrent-URLs. Einzelne Dateien lassen sich vor dem Start auswählen. BitTorrent verbindet dich mit anderen Teilnehmern und kann dabei Daten hochladen. |
| Hoster | One-Click-Hoster über Real-Debrid, AllDebrid oder Premiumize mit eigenem Zugang und je nach unterstütztem Anbieter. Alternativ lässt sich die Auswahl an JDownloader 2 übergeben. |
| Sitegrabber | Seiten nach Dateien, verlinkten Medien und Playlists durchsuchen, Ergebnisse filtern und ausgewählte Inhalte laden. Für eine einzelne Videoseite nutze die Medienansicht. Für dynamisch geladene Inhalte steht die Browser-Erweiterung zur Verfügung. |

## Verschlüsselte Container

Wähle **Linkimport** und öffne eine DLC-Datei. Entscheide vor der Übergabe, wohin die Datei gehen soll.

1. **JDownloader 2** muss lokal mit Click’n’Load auf Port 9666 laufen. Die DLC-Datei geht nach Bestätigung an den lokalen Linksammler. Die enthaltenen Links bleiben dort. Maximal 8 MiB.
2. **Premiumize** erhält nach Bestätigung die vollständige Datei. Mit gültigem Zugang können die zurückgegebenen Links in GRABONAUT geprüft werden. Auch CCF und RSDF werden über diesen Weg verarbeitet. Maximal 4 MiB.

Eine eigene Offline-Entschlüsselung ist nicht enthalten. Bei normalen JDownloader-Archiven können nur unverschlüsselte Links übernommen werden. Ein Backup stellt keine früheren Downloadstände wieder her.

## Browser und Datenschutz

Die Browser-Erweiterung liegt im Paket unter `extension`. Öffne **Einstellungen → Browser-Integration**. Bei der portablen Ausgabe wählst du zuerst **Reparieren**, um den lokalen Helfer zu registrieren. Es kann nur eine GRABONAUT-Kopie pro Windows-Konto als Browser-Helfer dienen.

- **Chromium, Chrome, Edge, Brave und Vivaldi** laden den Ordner `extension/chromium` über die Erweiterungsverwaltung im Entwicklermodus.
- **Firefox** lädt `extension/firefox/manifest.json` als temporäres Add-on über `about:debugging#/runtime/this-firefox`. Das ist nach einem Neustart erneut nötig.
- Die Erweiterung benötigt Zugriff auf Webseiten und Downloads und kann für angemeldete Downloads Sitzungsdaten an die lokale App übergeben. Nutze sie nur in den dafür vorgesehenen Browserprofilen.
- Die Zwischenablageüberwachung, der Windows-Autostart und das automatische Vorladen von Videowerkzeugen sind anfangs ausgeschaltet. Anbieter-Schlüssel werden für die aktuelle Übergabe verwendet und nicht in den App-Einstellungen gespeichert. Aufgelöste Download-URLs können persönliche Zugangsparameter enthalten. Behandle Verlauf, Exporte und Protokolle vertraulich.

Nutze Quellen nur mit den erforderlichen Rechten und beachte die Bedingungen der jeweiligen Dienste. GRABONAUT entfernt keinen DRM-Schutz. Verfügbarkeit, Kontingente und unterstützte Formate hängen von der Quelle und dem jeweiligen Dienst ab.

## Projekt und Lizenz

[Build-Anleitung](BUILD.md) · [MIT-Lizenz](LICENSE) · [Abhängigkeiten](THIRD_PARTY.md) · [Lizenztexte für Windows](THIRD-PARTY-NOTICES.txt)

Grundlage ist [Prism 1.3.0, Commit 6426801](https://github.com/FortoGraphy/prism-download-manager/commit/6426801a6443f551a3205d39083526adc1b516d3) von Jan Sechovec und den Prism-Mitwirkenden. Der MIT-Hinweis bleibt erhalten. Die einzelnen Abhängigkeiten und externen Dienste haben eigene Bedingungen. GRABONAUT ist ein unabhängiges Projekt und keine offizielle Ausgabe von Prism, JDownloader oder einem der aufgeführten Anbieter.

Die internen Rust-Paketnamen `prism-*` ermöglichen den Abgleich mit dem Ursprung. Die Verzeichnisse `site`, `marketing`, ältere Handbücher und Screenshots dokumentieren den ursprünglichen Stand von Prism. Sie gehören nicht zum App-Paket. Die ursprünglichen Veröffentlichungs-, Website- und Sponsoring-Konfigurationen sind deaktiviert.
