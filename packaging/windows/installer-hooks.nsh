; GRABONAUT NSIS installer hooks (included by Tauri's NSIS template).
; Registers the browser native messaging host and the magnet: link handler for the
; current user, and removes them again on uninstall.

; The browser keeps the native messaging host running while the extension is connected, which
; locks grabonaut-native-host.exe. Stop it before files are replaced or removed; the extension
; reconnects on its own afterwards. Copies moved aside by an earlier update (see below) go too.
!macro GRABONAUT_STOP_HOST
  DetailPrint "Stopping the browser helper..."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM grabonaut-native-host.exe'
  Sleep 300
  Delete "$INSTDIR\grabonaut-native-host.old*.exe"
!macroend

; The extension starts the host again with its next message, often before the installer gets
; to the file, and writing it then fails ("Error opening file for writing"). Windows lets a
; running program be renamed, so a host that is still there is moved aside and the new one is
; written under its name. The moved copy is deleted by the next update or uninstall.
!macro GRABONAUT_FREE_HOST_FILE
  ClearErrors
  Delete "$INSTDIR\grabonaut-native-host.exe"
  ${If} ${Errors}
    StrCpy $R9 0
    ${Do}
      IntOp $R9 $R9 + 1
    ${LoopWhile} ${FileExists} "$INSTDIR\grabonaut-native-host.old$R9.exe"
    DetailPrint "The browser helper is in use; moving it aside."
    Rename "$INSTDIR\grabonaut-native-host.exe" "$INSTDIR\grabonaut-native-host.old$R9.exe"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro GRABONAUT_STOP_HOST
  !insertmacro GRABONAUT_FREE_HOST_FILE
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Registering browser integration..."
  nsExec::ExecToLog '"$INSTDIR\grabonaut-native-host.exe" register'
  ; Offer GRABONAUT as a handler without replacing the user's magnet application.
  ; Windows offers only registered applications in "Select an app to open this 'magnet' link"
  ; and in Default apps, once another program has claimed magnet links (#197): GRABONAUT's own
  ; ProgID, its capabilities, and its entry in RegisteredApplications.
  WriteRegStr HKCU "Software\Classes\GRABONAUT.Magnet" "" "Magnet link"
  WriteRegStr HKCU "Software\Classes\GRABONAUT.Magnet" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\GRABONAUT.Magnet\DefaultIcon" "" "$INSTDIR\grabonaut.exe,0"
  WriteRegStr HKCU "Software\Classes\GRABONAUT.Magnet\shell\open\command" "" '"$INSTDIR\grabonaut.exe" "%1"'
  WriteRegStr HKCU "Software\GRABONAUT\Capabilities" "ApplicationName" "GRABONAUT"
  WriteRegStr HKCU "Software\GRABONAUT\Capabilities" "ApplicationDescription" "Download manager for files, videos and torrents"
  WriteRegStr HKCU "Software\GRABONAUT\Capabilities" "ApplicationIcon" "$INSTDIR\grabonaut.exe,0"
  WriteRegStr HKCU "Software\GRABONAUT\Capabilities\URLAssociations" "magnet" "GRABONAUT.Magnet"
  WriteRegStr HKCU "Software\RegisteredApplications" "GRABONAUT" "Software\GRABONAUT\Capabilities"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Removing browser integration..."
  nsExec::ExecToLog '"$INSTDIR\grabonaut-native-host.exe" unregister'
  !insertmacro GRABONAUT_STOP_HOST
  ; GRABONAUT's registration as a magnet handler (#197), when it belongs to this installation.
  ReadRegStr $0 HKCU "Software\Classes\GRABONAUT.Magnet\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\grabonaut.exe" "%1"' 0 +4
    DeleteRegKey HKCU "Software\Classes\GRABONAUT.Magnet"
    DeleteRegKey HKCU "Software\GRABONAUT\Capabilities"
    DeleteRegValue HKCU "Software\RegisteredApplications" "GRABONAUT"
!macroend
