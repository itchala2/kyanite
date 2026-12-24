; What Kyanite's installer does beyond what Tauri's own does: it brings the part that turns
; speech into text, with a box to leave its model out, and Microsoft's files the engine needs.
; `scripts/parts.mjs` fills the `parts` folder this takes them from.

!include nsDialogs.nsh
!include LogicLib.nsh

!define PARTS "${TAURIDIR}\installer\parts"
; Where the choice is remembered, so an update does not bring back what was left out.
!define KYANITE_KEY "Software\Kyanite\Installer"

Var Speech
Var SpeechBox

; The box is on the first page. These two are used by it, as it is the first page there is.
!define MUI_WELCOMEPAGE_TEXT "Kyanite lets you chat with AI models that run on your own PC.$\r$\n$\r$\nThe first time you open it, it gets the engine that fits your graphics card.$\r$\n$\r$\nClick Next to continue."
!define MUI_PAGE_CUSTOMFUNCTION_SHOW KyaniteWelcomeShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE KyaniteWelcomeLeave

!define KYANITE_ONLY_UPDATES "This file is only for updating a Kyanite that is already here, which Kyanite does by itself.$\r$\n$\r$\nTo install Kyanite, get the other file, the one that ends in setup.exe."

Function KyaniteWelcomeShow
!ifdef KYANITE_UPDATE
  MessageBox MB_ICONINFORMATION "${KYANITE_ONLY_UPDATES}"
  Quit
!endif
  Call KyaniteRemembered
  ; The words of the page take all of it, so they make room. They are the last of its plain
  ; texts. (MUI's own name for them is not known yet this early in the script.)
  FindWindow $5 "#32770" "" $HWNDPARENT
  StrCpy $6 0
  ${Do}
    FindWindow $7 "Static" "" $5 $6
    ${If} $7 = 0
      ${Break}
    ${EndIf}
    StrCpy $6 $7
  ${Loop}
  System::Call '*(i, i, i, i) p .r0'
  System::Call 'user32::GetWindowRect(p r6, p r0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Free $0
  IntOp $3 $3 - $1
  IntOp $4 $4 - $2
  IntOp $4 $4 / 2
  System::Call 'user32::SetWindowPos(p r6, p 0, i 0, i 0, i r3, i r4, i 0x16)'
  ${NSD_CreateCheckbox} 120u 130u 195u 12u "Speech-to-text: lets you talk as well as type (660 MB)"
  Pop $SpeechBox
  SetCtlColors $SpeechBox 000000 FFFFFF
  ${If} $Speech = 1
    ${NSD_Check} $SpeechBox
  ${EndIf}
FunctionEnd

Function KyaniteWelcomeLeave
  ${NSD_GetState} $SpeechBox $Speech
FunctionEnd

; Ticked, unless it was left out the last time.
Function KyaniteRemembered
  ${If} $Speech == ""
    ClearErrors
    ReadRegDWORD $Speech HKCU "${KYANITE_KEY}" "Speech"
    ${If} ${Errors}
      StrCpy $Speech 1
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro KyaniteNoModel
  Delete "$INSTDIR\speech\model\encoder.int8.onnx"
  Delete "$INSTDIR\speech\model\decoder.int8.onnx"
  Delete "$INSTDIR\speech\model\joiner.int8.onnx"
  Delete "$INSTDIR\speech\model\tokens.txt"
  Delete "$INSTDIR\speech\model\README.md"
  RMDir "$INSTDIR\speech\model"
!macroend

; Removes one of Kyanite's data folders, unless it leads somewhere else: what is there is not ours to delete.
!macro KyaniteForget name
  System::Call 'kernel32::GetFileAttributes(t "$0\${name}") i .r1'
  IntOp $2 $1 & 0x400
  ${If} $1 <> -1
  ${AndIf} $2 = 0
    RMDir /r "$0\${name}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
!ifdef KYANITE_UPDATE
  ${If} $UpdateMode <> 1
    MessageBox MB_ICONINFORMATION "${KYANITE_ONLY_UPDATES}" /SD IDOK
    Abort
  ${EndIf}
!endif
  ; Both when the pages were not shown (/S, /P) and for the size Windows is told.
  Call KyaniteRemembered
  WriteRegDWORD HKCU "${KYANITE_KEY}" "Speech" $Speech
!macroend

!macro NSIS_HOOK_POSTINSTALL
  SetOutPath "$INSTDIR\runtime"
  File "${PARTS}\runtime\*.dll"
  SetOutPath "$INSTDIR\licences"
  File "${PARTS}\licences\*.*"
!ifndef KYANITE_UPDATE
  SetOutPath "$INSTDIR\speech\runner"
  File "${PARTS}\speech\runner\*.dll"
  ${If} $Speech = 1
    DetailPrint "Adding speech-to-text. This is the largest part."
    SetOutPath "$INSTDIR\speech\model"
    File "${PARTS}\speech\model\*.*"
  ${Else}
    !insertmacro KyaniteNoModel
  ${EndIf}
!endif
  SetOutPath $INSTDIR
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; By name, and not whole folders: someone may have put things of their own there, or have
  ; made one of them lead to another drive.
  !insertmacro KyaniteNoModel
  Delete "$INSTDIR\speech\runner\onnxruntime.dll"
  Delete "$INSTDIR\speech\runner\onnxruntime_providers_shared.dll"
  Delete "$INSTDIR\speech\runner\sherpa-onnx-c-api.dll"
  RMDir "$INSTDIR\speech\runner"
  RMDir "$INSTDIR\speech"
  Delete "$INSTDIR\runtime\msvcp140.dll"
  Delete "$INSTDIR\runtime\vcruntime140.dll"
  Delete "$INSTDIR\runtime\vcruntime140_1.dll"
  RMDir "$INSTDIR\runtime"
  Delete "$INSTDIR\licences\kyanite.txt"
  Delete "$INSTDIR\licences\nemotron-speech.txt"
  Delete "$INSTDIR\licences\onnxruntime.txt"
  Delete "$INSTDIR\licences\sherpa-onnx.txt"
  Delete "$INSTDIR\licences\third-party.txt"
  RMDir "$INSTDIR\licences"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Only with "Delete the application data" ticked: the engine, the chats and the settings.
  ; Models and skills stay, as those are the person's own files.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ReadEnvStr $0 "KYANITE_CORE_HOME"
    ${If} $0 == ""
      StrCpy $0 "$PROFILE\.kyanite-core"
    ${EndIf}
    StrCpy $3 $0 13 -13
    ; A folder by another name, without settings in it, was never Kyanite's.
    ${If} $3 == ".kyanite-core"
    ${OrIf} ${FileExists} "$0\settings.json"
      !insertmacro KyaniteForget engine
      !insertmacro KyaniteForget engine-new
      !insertmacro KyaniteForget chats
      !insertmacro KyaniteForget files
      !insertmacro KyaniteForget undo
      !insertmacro KyaniteForget logs
    ${EndIf}
    Delete "$0\settings.json"
    Delete "$0\settings.json.broken"
    RMDir "$0\models"
    RMDir "$0\skills"
    RMDir "$0"
    DeleteRegKey HKCU "${KYANITE_KEY}"
  ${EndIf}
!macroend
