# GRABONAUT 1.3.1 für Windows x64

Am 3. Dezember 2026 wurden 377 automatisierte Tests für dieses Update erfolgreich ausgeführt. Davon entfallen 137 auf die React-App, 75 auf die Erweiterung, 26 auf die Tauri-Anwendung und 139 auf den Kern mit Integrationstests.

- **Linksammler** · Die Tests decken Deduplizierung, Teilübernahme, Paketnamen, Speichergrenzen, anmeldebezogene Ausschlüsse sowie Ein- und Ausschalten ab. Der Browsertest nutzte Beispieldaten. Die echte Windows-Zwischenablage wurde nicht ausgelesen.
- **Video** · Ein Test mit einer generischen Watch-Adresse prüft die Weiterleitung zum Videodialog. In den Tests lieferte die statische HTML-Auswertung unter anderem HLS-Quellen. Die angefragte externe Beispielseite war über HTTPS nicht erreichbar. Es wurde kein Live-Download von dieser Seite bestätigt.
- **DLC** · Lokale Prüfungen mit selbst erstellten verschlüsselten Testdateien, vorhandenem Inhaltsschlüssel, falschem Schlüssel und lesbarem XML. Die Vorschau und die getrennten Freigaben für externe Dienste wurden im Testbrowser bestätigt. Es gab dabei keine externen Anfragen. Für normale verschlüsselte DLC-Dateien ohne Inhaltsschlüssel gibt es keine allgemeine Offline-Entschlüsselung.
- **Pakete** · Der Release-Build enthält die geprüften Frontend-Dateien. Alle 42 Dateien der entpackten portablen Ausgabe stimmten mit der Paketvorlage überein. Der unsignierte Windows-Installer wurde erstellt und nicht ausgeführt.

## Frühere Prüfungen für 1.3.0

Prüfstand vom 3. Dezember 2026. Die Pakete sind lokale, unsignierte Builds. Der Quellcode basiert auf Prism 1.3.0, Revision `6426801`.

## Automatisierte Prüfungen

| Bereich | Bestanden |
| --- | ---: |
| Download-Engine, BitTorrent, Video und zugehörige Integrationstests | 259 |
| Kern, Datenbank, Warteschlangen und Integrationstests des Kerns | 134 |
| Tauri-App einschließlich Hoster und lokaler JDownloader-Übergabe | 23 |
| Browser-Helfer und Relay | 41 |
| React-App, Import und Weiterleitung | 127 |
| Browser-Erweiterung | 75 |
| **Gesamt** | **659** |

Mehrfach ausgeführte Tests werden nur einmal gezählt. 14 zusätzliche Fälle blieben ausgelassen. Sie betreffen zehn Live-Videotests, drei externe Werkzeugquellen und ein optionales HEIC-Beispiel.

## Paket und Oberfläche

- Den Release-Build auf die Einbettung der aktuellen JavaScript- und CSS-Dateien geprüft.
- Die portable ZIP entpackt und alle 42 Dateien mit dem ursprünglichen Paket byteweise verglichen.
- Die entpackte App im Hintergrund mit einem isolierten Testprofil gestartet und erneut geöffnet. Datenbank, lokaler Kommunikationskanal und Versionsausgabe des Browser-Helfers geprüft. Beim Start wurden weder Browser-Manifeste noch Video-Hilfsprogramme im Testprofil angelegt.
- Das NSIS-Setup gebaut und seine Dateiliste einschließlich beider Erweiterungen, Helfer und Lizenzdateien geprüft. Installation und Deinstallation auf einem frischen Windows-System stehen aus.
- Deutsche Oberfläche mit Beispieldaten und leerer Bibliothek geprüft, einschließlich 1.400 × 860 und 760 × 480 Pixeln. Die Vorschau zeigt simulierte Geschwindigkeiten. Eine gemischte Liste mit fünf Einträgen ergab vier verschiedene Ziele.

## Grenzen der Prüfung

Die AllDebrid-Demo lieferte einen Direktlink. Die Tests für die lokale JDownloader-Übergabe liefen gegen einen lokalen Testserver. Für Real-Debrid und Premiumize wurden keine privaten Konten genutzt. Ein echter verschlüsselter DLC-Container, Live-Downloads von YouTube und externen Streams sowie ein öffentlicher Torrent-Schwarm wurden nicht durchgehend getestet. Der Testbericht gibt keine Zusage für einzelne Anbieter oder geschützte Medien.
