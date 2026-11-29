; Vixi AI installer hooks (tauri.conf.json bundle.windows.nsis.installerHooks). Tauri's installer.nsi inserts each macro;
; PREINSTALL and PREUNINSTALL run before its CheckIfAppIsRunning, PREUNINSTALL before any file is removed.

; End the app and everything started from the install folder (the node's bundled Python and its AppContainer children).
; Tauri's own check can only ask the window to close and then fails with "Insufficient permissions to close Vixi AI";
; a silent /S uninstall then removed nothing.
!macro VIXI_STOP_APP
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${MAINBINARYNAME}.exe"`
  Pop $0
  ${If} "$INSTDIR" != ""
    ; Never this installer/uninstaller itself (PowerShell's parent): a newer installer's "Uninstall before installing" runs
    ; the old uninstall.exe in place (_?=$INSTDIR), and stopping it aborted the upgrade with "unable to uninstall".
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$me = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $$PID)).ParentProcessId; Get-CimInstance Win32_Process | Where-Object { $$_.ProcessId -ne $$me -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith('$INSTDIR\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
  ${EndIf}
  Sleep 500
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro VIXI_STOP_APP
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro VIXI_STOP_APP
  ; Run in place ($EXEDIR is the install folder) by a newer installer's "Uninstall before installing" (the default for a
  ; manual upgrade): the app is reinstalled right after, so the pairing stays unless the person asked to delete the app
  ; data. A normal uninstall runs from a temporary copy of uninstall.exe.
  StrCpy $2 1
  ${If} $EXEDIR == $INSTDIR
  ${AndIf} $DeleteAppDataCheckboxState <> 1
    StrCpy $2 0
  ${EndIf}
  ${If} $UpdateMode <> 1
  ${AndIf} $2 = 1
    ; The node home (%APPDATA%\Vixi\node) is not under the bundle id, so Tauri never deletes it, and nothing told the
    ; account: any later install reconnected this computer to the old account. Sign it out first (best effort; offline,
    ; the tokens are still deleted and the device disappears from Devices on its own).
    ReadEnvStr $1 APPDATA
    ${If} ${FileExists} "$INSTDIR\node\python.exe"
    ${AndIf} "$1" != ""
      nsExec::Exec `"$INSTDIR\node\python.exe" -I -m hermes_node --home "$1\Vixi\node" logout`
      Pop $0
      ${If} $DeleteAppDataCheckboxState = 1
        ; The node's AppContainer profile (tools/appcontainer.py profile_name), while its Python is still here.
        nsExec::Exec `"$INSTDIR\node\python.exe" -I -c "from hermes_node.tools import appcontainer as a; a.api().DeleteAppContainerProfile(a.profile_name(r'$1\Vixi\node'))"`
        Pop $0
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; "Delete the application data": also the node's folders, which are not under the bundle id Tauri removes.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ReadEnvStr $1 APPDATA
    ${If} "$1" != ""
      RMDir /r "$1\Vixi"
    ${EndIf}
    ReadEnvStr $1 LOCALAPPDATA
    ${If} "$1" != ""
      RMDir /r "$1\Vixi"
    ${EndIf}
  ${EndIf}
!macroend
