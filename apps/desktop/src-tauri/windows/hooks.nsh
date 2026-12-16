; "Open with Arbor" in the File Explorer menu of folders and of a folder's background.
; SHCTX is the per-user or per-machine hive, following the install mode.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Arbor" "" "Open with Arbor"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Arbor" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Arbor\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Arbor" "" "Open with Arbor"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Arbor" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Arbor\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%V"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Arbor"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Arbor"
!macroend
