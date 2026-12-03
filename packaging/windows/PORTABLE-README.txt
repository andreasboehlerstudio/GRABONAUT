GRABONAUT für Windows · Portable Version

Entpacke das gesamte Archiv und starte grabonaut.exe. Die WebView2-Runtime
von Microsoft muss installiert sein. Die Dateien portable.txt und
grabonaut-native-host.exe müssen neben der App bleiben. Einstellungen,
Verlauf und Hilfsprogramme liegen im Unterordner data. Fertige Downloads
liegen im eingestellten Download-Ordner.

Der Linksammler sitzt neben „Neuer Download“. Schalte dort die Überwachung
ein und kopiere anschließend einen Link pro Zeile. Wähle die gesammelten
Links aus und übernimm sie als Paket. Beim Beenden wird die Sammlung geleert.

Die Browser-Anbindung ist optional. Öffne in GRABONAUT die Einstellungen
und wähle unter Browser-Integration „Reparieren“. Damit registrierst du
den Helfer für dein Windows-Konto. Lade dann die Erweiterung aus dem
Unterordner extension. Wiederhole beide Schritte nach einem Umzug.
Nur eine GRABONAUT-Kopie pro Benutzer kann die Erweiterung bedienen.
Um die Registrierung dieser portablen Kopie zu entfernen, beende die App
und führe vor dem Löschen im entpackten Ordner „.\grabonaut-native-host.exe unregister“ aus.

GRABONAUT – Browser-Erweiterung

Starte GRABONAUT und öffne in den Einstellungen die Browser-Integration.
Verwende die mitgelieferte Erweiterung. Aktuell gibt es keine Store-Version.

Chrome, Edge, Brave, Vivaldi und Chromium
1. Öffne die Erweiterungsverwaltung, etwa chrome://extensions oder edge://extensions.
2. Aktiviere den Entwicklermodus und wähle „Entpackte Erweiterung laden“.
3. Wähle den Ordner chromium mit der Datei manifest.json.

Firefox und Zen
1. Öffne about:debugging#/runtime/this-firefox.
2. Wähle „Temporäres Add-on laden“ und öffne firefox/manifest.json.
3. Dieser Schritt ist nach jedem Neustart von Firefox erneut nötig.

Die Erweiterung benötigt Zugriff auf Downloads und Webseiten, um Medien und
Links zu erkennen. Für angemeldete Downloads kann sie Cookies an die lokale
App übergeben. Installiere sie nur in Browserprofilen, in denen du das möchtest.
