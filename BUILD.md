# GRABONAUT selbst bauen

Die Windows-Ausgabe verwendet Tauri 2, React, TypeScript und Rust. Du brauchst Git, eine aktuelle stabile Rust-MSVC-Toolchain für x64, Visual Studio Build Tools mit C++ und Windows SDK, Node.js 24, npm und die Microsoft Edge WebView2 Runtime. Führe die Befehle im Repository-Stamm aus.

## Windows x64

```powershell
npm ci --prefix app
npm ci --prefix extension
npm run build --prefix extension
npm run tauri:build --prefix app -- --bundles nsis --ci --no-sign
```

Das letzte Skript baut zuerst den lokalen Browser-Helfer, dann das Frontend und die native Anwendung. Der Installer liegt normalerweise unter `target/release/bundle/nsis`. Ein abweichendes `CARGO_TARGET_DIR` verschiebt den Ausgabeordner. Tauri benötigt beim ersten Lauf Internetzugang für die Build-Werkzeuge. Für eine signierte Veröffentlichung sind eine eigene Signaturkonfiguration und ein Build ohne `--no-sign` erforderlich.

Für das portable ZIP nach dem Release-Build unter Windows genügt folgender Befehl.

```powershell
.\scripts\make-portable.ps1
```

Das ZIP liegt unter `packaging/out`. Die zugehörige `portable.txt` schaltet den Datenpfad um.

## Windows-Pakete mit GitHub Actions

Unter **Actions → Windows packages (unsigned) → Run workflow** kannst du Setup und Portable aus dem gewählten Branch bauen. Der Workflow stellt beide Pakete und SHA-256-Prüfsummen sieben Tage lang als Build-Artefakt bereit. Er erstellt keine GitHub-Release und signiert keine Dateien.

## Entwicklung und Tests

```powershell
npm run dev --prefix app
```

Die Vite-Vorschau nutzt simulierte Daten. Mit `?lang=de&theme=dark` prüfst du die deutsche Oberfläche, mit `?lang=de&empty=1` den leeren Zustand. Die native Anwendung startest du nach dem Bau der Erweiterung in einem eigenen Lauf mit `npm run tauri:dev --prefix app`.

```powershell
npm run build --prefix app
npm test --prefix app
npm run typecheck --prefix extension
npm test --prefix extension
node scripts/build-sidecar.mjs --debug
cargo test --workspace --locked
```

Einzelne Integrationstests greifen auf öffentliche Medienquellen oder externe Tools zu. Die Testmodule und ihre Voraussetzungen stehen in den jeweiligen Crates. Die Provider-Tests verwenden Testantworten. Für echte Hoster-Aufträge sind eigene Konten erforderlich.

## Lizenzinventar

Nach Änderungen an den Abhängigkeiten beide npm-Verzeichnisse installieren und die Rust-Abhängigkeiten für Windows laden. Dann die Lizenzdateien neu erzeugen und die Änderungen prüfen.

```powershell
cargo fetch --locked --target x86_64-pc-windows-msvc
node scripts/third-party.mjs
node scripts/third-party.mjs --windows-notices THIRD-PARTY-NOTICES.txt
```

Die Konfiguration für weitere Betriebssysteme ist im Fork enthalten. Die lokalen Release-Pakete wurden für Windows x64 gebaut. Prüfe andere Plattformen vor dem Verteilen separat.
