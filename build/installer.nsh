; Only NSIS installation writes this marker after extracting the app.
; The unpacked directory and a ZIP made from it don't contain this file.
!macro customInstall
  Push $0
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\nexuus-updater-target" w
  IfErrors +3
  FileWrite $0 "nexuus-nsis-v1"
  FileClose $0
  Pop $0
!macroend
