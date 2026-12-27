!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
!endif

!if "${APP_ID}" == "com.codeqomposer.app"
  ; PRODUCT_FILENAME still names both executables. The uninstaller uses APP_FILENAME for app data.
  !define /redef PRODUCT_NAME "${SHORTCUT_NAME}"
  ; Uninstalling the app this one replaced deletes $SMPROGRAMS\codeQomposer.lnk whatever it opens,
  ; so this app's Start menu shortcut has its own folder.
  !define /ifndef MENU_FILENAME "${SHORTCUT_NAME}"
  !define CQ_PREVIOUS_LINK_NAME "${SHORTCUT_NAME} (previous version)"
  !ifndef BUILD_UNINSTALLER
    !define /redef APP_FILENAME "${SHORTCUT_NAME}"
    !macro customHeader
      Caption "${PRODUCT_NAME} Setup"
      BrandingText "${PRODUCT_NAME}"
    !macroend
  !endif
!endif

!macro customAppRunningMessages
  !if "${APP_ID}" == "com.codeqomposer.app"
    ; Builder can emit the localized strings before including this file.
    ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_FILENAME}" "${PRODUCT_NAME}"
    ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_FILENAME}" "${PRODUCT_NAME}"
    ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_FILENAME}" "${PRODUCT_NAME}"
  !endif
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "T3 Code (Alpha)"
      ${OrIf} $1 == "T3 Code (Beta)"
      ${OrIf} $1 == "T3 Code (Nightly)"
        ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!ifndef BUILD_UNINSTALLER
  !if "${APP_ID}" == "com.codeqomposer.app"
    Var /GLOBAL cqFirstLightUsed
    Var /GLOBAL cqWantStartMenu
    Var /GLOBAL cqWantDesktop
    Var /GLOBAL cqRestartAfterInstall
    Var /GLOBAL cqForeignStartBackup
    Var /GLOBAL cqOldInstallDir
    Var /GLOBAL cqShortcutStatus

    ; Checks whether an existing shortcut resolves to expectedExe or oldExe ("ours"), to the app this
    ; one replaced ("previous", or "stale" once that app is gone) or to anything else ("foreign").
    ; Pop order: oldExe, expectedExe, shortcutPath. Result in $cqShortcutStatus.
    Function cqCheckShortcutIsOurs
      Exch $R0
      Exch
      Exch $R1
      Exch 2
      Exch $R2
      Push $0
      Push $1
      Push $2

      StrCpy $cqShortcutStatus "unknown"
      IfFileExists "$R0\*.*" cqCheckShortcut_foreign
      StrCpy $2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
      ${IfNot} ${FileExists} "$2"
        Goto cqCheckShortcut_done
      ${EndIf}

      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SHORTCUT_PATH", t r10)'
      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_EXPECTED_EXE", t r11)'
      ${If} $R2 != ""
        System::Call 'kernel32::SetEnvironmentVariable(t "CQ_OLD_EXE", t r12)'
      ${Else}
        System::Call 'kernel32::SetEnvironmentVariable(t "CQ_OLD_EXE", p 0)'
      ${EndIf}
      nsExec::ExecToStack /TIMEOUT=30000 `"$2" -NoProfile -NonInteractive -C "$$ErrorActionPreference='Stop';try{$$t=(New-Object -ComObject WScript.Shell).CreateShortcut($$env:CQ_SHORTCUT_PATH).TargetPath;if(-not $$t){[Console]::Write('foreign')}else{$$n=[IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($$t)).TrimEnd('\');$$e=if($$env:CQ_EXPECTED_EXE){[IO.Path]::GetFullPath($$env:CQ_EXPECTED_EXE).TrimEnd('\')}else{''};$$o=if($$env:CQ_OLD_EXE){[IO.Path]::GetFullPath($$env:CQ_OLD_EXE).TrimEnd('\')}else{''};if(($$e -and $$n -ieq $$e) -or ($$o -and $$n -ieq $$o)){[Console]::Write('ours')}elseif([IO.Path]::GetFileName($$n) -ieq 'myHarness Preview.exe'){if([IO.File]::Exists($$n) -or -not [IO.Directory]::Exists([IO.Path]::GetPathRoot($$n))){[Console]::Write('previous')}else{[Console]::Write('stale')}}else{[Console]::Write('foreign')}}}catch{[Console]::Write('foreign')}"`
      Pop $0
      Pop $1
      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SHORTCUT_PATH", p 0)'
      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_EXPECTED_EXE", p 0)'
      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_OLD_EXE", p 0)'

      ${If} $0 == 0
        ${If} $1 == "ours"
        ${OrIf} $1 == "previous"
        ${OrIf} $1 == "stale"
        ${OrIf} $1 == "foreign"
          StrCpy $cqShortcutStatus $1
        ${EndIf}
      ${EndIf}
      Goto cqCheckShortcut_done

      cqCheckShortcut_foreign:
        StrCpy $cqShortcutStatus "foreign"

      cqCheckShortcut_done:
        Pop $2
        Pop $1
        Pop $0
        Pop $R2
        Pop $R0
        Pop $R1
    FunctionEnd

    ; The app this one replaced can stay installed, and its shortcut has the same name. Keeps that
    ; shortcut working under a name that tells the two apart. Pops the folder to look in.
    Function cqSeparatePreviousLink
      Exch $R0
      Push $R1
      StrCpy $R1 "$R0\${CQ_PREVIOUS_LINK_NAME}.lnk"
      ${If} ${FileExists} "$R1"
        Push ""
        Push ""
        Push "$R1"
        Call cqCheckShortcutIsOurs
        ${If} $cqShortcutStatus == "stale"
          Delete "$R1"
        ${EndIf}
      ${EndIf}
      ${If} ${FileExists} "$R0\${SHORTCUT_NAME}.lnk"
        Push ""
        Push ""
        Push "$R0\${SHORTCUT_NAME}.lnk"
        Call cqCheckShortcutIsOurs
        ${If} $cqShortcutStatus == "previous"
          ${IfNot} ${FileExists} "$R1"
            Rename "$R0\${SHORTCUT_NAME}.lnk" "$R1"
          ${EndIf}
        ${ElseIf} $cqShortcutStatus == "stale"
          Delete "$R0\${SHORTCUT_NAME}.lnk"
        ${EndIf}
      ${EndIf}
      ClearErrors
      Pop $R1
      Pop $R0
    FunctionEnd

    ; Pops a folder and pushes "1" if it holds files but not this app, so another product owns it.
    Function cqIsFolderTaken
      Exch $R0
      Push $0
      Push $1
      StrCpy $1 ""
      ${If} ${FileExists} "$R0\*.*"
        ${IfNot} ${FileExists} "$R0\${PRODUCT_FILENAME}.exe"
          FindFirst $0 $1 "$R0\*.*"
          ${Do}
            ${If} $1 != "."
            ${AndIf} $1 != ".."
              ${Break}
            ${EndIf}
            FindNext $0 $1
          ${Loop}
          FindClose $0
        ${EndIf}
      ${ElseIf} ${FileExists} "$R0"
        StrCpy $1 "file"
      ${EndIf}
      ClearErrors
      ${If} $1 == ""
        StrCpy $R0 "0"
      ${Else}
        StrCpy $R0 "1"
      ${EndIf}
      Pop $1
      Pop $0
      Exch $R0
    FunctionEnd

    !ifdef APP_64
      !ifdef ONE_CLICK
        !ifndef INSTALL_MODE_PER_ALL_USERS
          !ifndef APP_PACKAGE_URL
            !ifndef APP_BUILD_DIR
              Var /GLOBAL cqChosenDir

              !macro _cqRejectExactPath CANDIDATE FORBIDDEN FAIL_LABEL
                ${If} "${CANDIDATE}" == "${FORBIDDEN}"
                  Goto ${FAIL_LABEL}
                ${EndIf}
              !macroend

              !macro _cqRejectPathTree CANDIDATE ROOT FAIL_LABEL
                StrLen $3 "${ROOT}"
                StrCpy $4 "${CANDIDATE}" $3
                ${If} $4 == "${ROOT}"
                  StrCpy $5 "${CANDIDATE}" 1 $3
                  ${If} $5 == ""
                  ${OrIf} $5 == "\"
                    Goto ${FAIL_LABEL}
                  ${EndIf}
                ${EndIf}
              !macroend

              Function cqValidateInstallDir
                Exch $R0
                Push $0
                Push $1
                Push $2
                Push $3
                Push $4
                Push $5
                Push $6

                StrLen $0 $R0
                ${If} $0 < 4
                ${OrIf} $0 > 247
                  Goto cqValidateDir_invalid
                ${EndIf}

                StrCpy $1 $R0 1 0
                StrCpy $2 0
                StrCpy $3 "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                ${Do}
                  StrCpy $4 $3 1 $2
                  ${If} $4 == ""
                    Goto cqValidateDir_invalid
                  ${EndIf}
                  ${If} $1 == $4
                    ${Break}
                  ${EndIf}
                  IntOp $2 $2 + 1
                ${Loop}

                StrCpy $1 $R0 1 1
                ${If} $1 != ":"
                  Goto cqValidateDir_invalid
                ${EndIf}
                StrCpy $1 $R0 1 2
                ${If} $1 != "\"
                  Goto cqValidateDir_invalid
                ${EndIf}

                StrCpy $1 $R0 1 -1
                ${If} $1 == "\"
                  StrCpy $R0 $R0 -1
                ${EndIf}
                StrLen $0 $R0
                ${If} $0 < 4
                  Goto cqValidateDir_invalid
                ${EndIf}

                StrCpy $1 3
                StrCpy $2 3
                StrCpy $3 0
                StrCpy $4 ""
                ${Do}
                  StrCpy $5 $R0 1 $1
                  ${If} $5 == "\"
                    ${If} $3 == 0
                    ${OrIf} $4 == " "
                    ${OrIf} $4 == "."
                      Goto cqValidateDir_invalid
                    ${EndIf}
                    StrCpy $6 $R0 $3 $2
                    ${If} $6 == "."
                    ${OrIf} $6 == ".."
                      Goto cqValidateDir_invalid
                    ${EndIf}
                    IntOp $2 $1 + 1
                    StrCpy $3 0
                    StrCpy $4 ""
                  ${Else}
                    StrCmp $5 '"' cqValidateDir_invalid
                    ${If} $5 == "<"
                    ${OrIf} $5 == ">"
                    ${OrIf} $5 == "|"
                    ${OrIf} $5 == "*"
                    ${OrIf} $5 == "?"
                    ${OrIf} $5 == "/"
                    ${OrIf} $5 == ":"
                    ${OrIf} $5 == "$\r"
                    ${OrIf} $5 == "$\n"
                    ${OrIf} $5 == "$\t"
                      Goto cqValidateDir_invalid
                    ${EndIf}
                    IntOp $3 $3 + 1
                    StrCpy $4 $5
                  ${EndIf}
                  IntOp $1 $1 + 1
                ${LoopUntil} $1 >= $0

                ${If} $3 == 0
                ${OrIf} $4 == " "
                ${OrIf} $4 == "."
                  Goto cqValidateDir_invalid
                ${EndIf}
                StrCpy $6 $R0 $3 $2
                ${If} $6 == "."
                ${OrIf} $6 == ".."
                  Goto cqValidateDir_invalid
                ${EndIf}

                StrCpy $1 $R0 3
                System::Call 'kernel32::GetDriveTypeW(w r1) i.r2'
                ${If} $2 == 0
                ${OrIf} $2 == 1
                ${OrIf} $2 == 4
                ${OrIf} $2 == 5
                  Goto cqValidateDir_invalid
                ${EndIf}

                !insertmacro _cqRejectExactPath "$R0" "$PROFILE" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$LOCALAPPDATA" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$LOCALAPPDATA\Programs" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$APPDATA" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$DESKTOP" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$DOCUMENTS" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$SYSDIR" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$TEMP" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$PROGRAMFILES" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$PROGRAMFILES64" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$PROGRAMFILES32" cqValidateDir_invalid
                !insertmacro _cqRejectExactPath "$R0" "$SMPROGRAMS" cqValidateDir_invalid
                !insertmacro _cqRejectPathTree "$R0" "$WINDIR" cqValidateDir_invalid
                !insertmacro _cqRejectPathTree "$R0" "$PLUGINSDIR" cqValidateDir_invalid

                System::Call 'kernel32::GetFileAttributesW(w r10) i.r2'
                ${If} $2 != -1
                  IntOp $3 $2 & 0x10
                  ${If} $3 == 0
                    Goto cqValidateDir_invalid
                  ${EndIf}
                ${EndIf}

                StrCpy $cqChosenDir $R0
                StrCpy $R0 "1"
                Goto cqValidateDir_done

                cqValidateDir_invalid:
                  StrCpy $R0 "0"

                cqValidateDir_done:
                  Pop $6
                  Pop $5
                  Pop $4
                  Pop $3
                  Pop $2
                  Pop $1
                  Pop $0
                  Exch $R0
              FunctionEnd

              Function cqParseChoiceIni
                Exch $R0
                Push $0
                Push $1
                Push $2
                Push $3
                Push $4
                Push $5
                Push $6

                StrCpy $cqChosenDir ""
                StrCpy $cqWantStartMenu ""
                StrCpy $cqWantDesktop ""

                ${IfNot} ${FileExists} "$R0"
                  Goto cqParseChoiceIni_fail
                ${EndIf}
                IfFileExists "$R0\*.*" cqParseChoiceIni_fail

                ClearErrors
                FileOpen $0 "$R0" r
                IfErrors cqParseChoiceIni_fail

                ClearErrors
                FileSeek $0 0 END $1
                IfErrors cqParseChoiceIni_closeFail
                ${If} $1 < 4
                ${OrIf} $1 > 16384
                  Goto cqParseChoiceIni_closeFail
                ${EndIf}
                IntOp $2 $1 & 1
                ${If} $2 != 0
                  Goto cqParseChoiceIni_closeFail
                ${EndIf}

                ClearErrors
                FileSeek $0 0 SET
                IfErrors cqParseChoiceIni_closeFail
                ClearErrors
                FileReadByte $0 $1
                IfErrors cqParseChoiceIni_closeFail
                FileReadByte $0 $2
                IfErrors cqParseChoiceIni_closeFail
                ${If} $1 != 255
                ${OrIf} $2 != 254
                  Goto cqParseChoiceIni_closeFail
                ${EndIf}

                ClearErrors
                FileSeek $0 2 SET
                IfErrors cqParseChoiceIni_closeFail

                StrCpy $3 "0"
                StrCpy $4 "0"
                StrCpy $5 "0"
                StrCpy $6 "0"

                cqParseChoiceIni_loop:
                  StrCpy $1 ""
                  ClearErrors
                  FileReadUTF16LE $0 $1
                  ${If} ${Errors}
                  ${AndIf} $1 == ""
                    Goto cqParseChoiceIni_eof
                  ${EndIf}

                  ${Do}
                    StrCpy $2 $1 1 -1
                    ${If} $2 == "$\n"
                    ${OrIf} $2 == "$\r"
                      StrCpy $1 $1 -1
                    ${Else}
                      ${Break}
                    ${EndIf}
                  ${Loop}

                  StrCmp $1 "" cqParseChoiceIni_loop

                  StrCmpS $1 "[install]" 0 cqParseChoiceIni_notSection
                    ${If} $3 == "1"
                      Goto cqParseChoiceIni_closeFail
                    ${EndIf}
                    StrCpy $3 "1"
                    Goto cqParseChoiceIni_loop

                  cqParseChoiceIni_notSection:
                  ${If} $3 != "1"
                    Goto cqParseChoiceIni_closeFail
                  ${EndIf}

                  StrCpy $2 $1 10
                  StrCmpS $2 "directory=" 0 cqParseChoiceIni_notDir
                    ${If} $4 == "1"
                      Goto cqParseChoiceIni_closeFail
                    ${EndIf}
                    StrCpy $4 "1"
                    StrCpy $cqChosenDir $1 "" 10
                    Goto cqParseChoiceIni_loop

                  cqParseChoiceIni_notDir:
                  StrCmpS $2 "startMenu=" 0 cqParseChoiceIni_notStart
                    ${If} $5 == "1"
                      Goto cqParseChoiceIni_closeFail
                    ${EndIf}
                    StrCpy $5 "1"
                    StrCpy $2 $1 "" 10
                    StrCmpS $2 "1" cqParseChoiceIni_startOk
                    StrCmpS $2 "0" cqParseChoiceIni_startOk
                    Goto cqParseChoiceIni_closeFail
                  cqParseChoiceIni_startOk:
                    StrCpy $cqWantStartMenu $2
                    Goto cqParseChoiceIni_loop

                  cqParseChoiceIni_notStart:
                  StrCpy $2 $1 8
                  StrCmpS $2 "desktop=" 0 cqParseChoiceIni_closeFail
                    ${If} $6 == "1"
                      Goto cqParseChoiceIni_closeFail
                    ${EndIf}
                    StrCpy $6 "1"
                    StrCpy $2 $1 "" 8
                    StrCmpS $2 "1" cqParseChoiceIni_desktopOk
                    StrCmpS $2 "0" cqParseChoiceIni_desktopOk
                    Goto cqParseChoiceIni_closeFail
                  cqParseChoiceIni_desktopOk:
                    StrCpy $cqWantDesktop $2
                    Goto cqParseChoiceIni_loop

                cqParseChoiceIni_eof:
                  FileClose $0
                  ${If} $3 != "1"
                  ${OrIf} $4 != "1"
                  ${OrIf} $5 != "1"
                  ${OrIf} $6 != "1"
                    Goto cqParseChoiceIni_fail
                  ${EndIf}
                  Push $cqChosenDir
                  Call cqValidateInstallDir
                  Pop $2
                  ${If} $2 != "1"
                    Goto cqParseChoiceIni_fail
                  ${EndIf}
                  StrCpy $R0 "1"
                  Goto cqParseChoiceIni_done

                cqParseChoiceIni_closeFail:
                  FileClose $0

                cqParseChoiceIni_fail:
                  StrCpy $cqChosenDir ""
                  StrCpy $cqWantStartMenu ""
                  StrCpy $cqWantDesktop ""
                  StrCpy $R0 "0"

                cqParseChoiceIni_done:
                  Pop $6
                  Pop $5
                  Pop $4
                  Pop $3
                  Pop $2
                  Pop $1
                  Pop $0
                  Exch $R0
              FunctionEnd
            !endif
          !endif
        !endif
      !endif
    !endif

    !macro customInit
      StrCpy $cqFirstLightUsed "0"
      StrCpy $cqWantStartMenu ""
      StrCpy $cqWantDesktop ""
      StrCpy $cqRestartAfterInstall "0"
      StrCpy $cqForeignStartBackup "0"
      ReadRegStr $cqOldInstallDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ClearErrors

      ${If} ${Silent}
        !insertmacro TestCommandLineParameter $0 "cq-restart"
        ${If} $0 == "true"
          StrCpy $cqRestartAfterInstall "1"
        ${EndIf}
      ${Else}
        !ifdef APP_64
          !ifdef ONE_CLICK
            !ifndef INSTALL_MODE_PER_ALL_USERS
              !ifndef APP_PACKAGE_URL
                !ifndef APP_BUILD_DIR
                  ${If} ${RunningX64}
                  ${OrIf} ${IsNativeARM64}
                    InitPluginsDir
                    StrCpy $0 "$PLUGINSDIR\firstLight"
                    ClearErrors
                    CreateDirectory "$0"
                    IfErrors cqFirstLight_extractFailed

                    ClearErrors
                    !ifdef COMPRESS
                      SetCompress off
                    !endif
                    File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
                    !ifdef COMPRESS
                      SetCompress "${COMPRESS}"
                    !endif
                    IfErrors cqFirstLight_extractFailed

                    ClearErrors
                    !ifdef ZIP_COMPRESSION
                      nsisunz::Unzip "$PLUGINSDIR\app-64.zip" "$0"
                      Pop $1
                      ${If} $1 != "success"
                        Goto cqFirstLight_extractFailed
                      ${EndIf}
                    !else
                      SetOutPath "$0"
                      Nsis7z::Extract "$PLUGINSDIR\app-64.7z"
                      IfErrors cqFirstLight_extractFailed
                    !endif

                    ${IfNot} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
                      Goto cqFirstLight_extractFailed
                    ${EndIf}

                    Delete "$0\choice.ini"
                    StrCpy $2 "$EXEPATH"
                    StrCpy $3 "$INSTDIR"
                    System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_EXE", t r2) i.r4'
                    ${If} $4 == 0
                      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_EXE", p 0)'
                      Goto cqFirstLight_abort
                    ${EndIf}
                    System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_DESTINATION", t r3) i.r4'
                    ${If} $4 == 0
                      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_EXE", p 0)'
                      System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_DESTINATION", p 0)'
                      Goto cqFirstLight_abort
                    ${EndIf}

                    SetOutPath "$0"
                    ClearErrors
                    System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", p 0)'
                    ExecWait '"$PLUGINSDIR\firstLight\${APP_EXECUTABLE_FILENAME}" --first-light-setup' $1
                    ${If} ${Errors}
                      StrCpy $1 2
                    ${EndIf}

                    System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_EXE", p 0)'
                    System::Call 'kernel32::SetEnvironmentVariable(t "CQ_SETUP_DESTINATION", p 0)'
                    ; Move cwd out of $PLUGINSDIR\firstLight before deleting it or aborting.
                    SetOutPath "$TEMP"

                    ${If} $1 != 0
                      RMDir /r "$PLUGINSDIR\firstLight"
                      SetErrorLevel 1
                      Quit
                    ${EndIf}

                    Push "$PLUGINSDIR\firstLight\choice.ini"
                    Call cqParseChoiceIni
                    Pop $1
                    RMDir /r "$PLUGINSDIR\firstLight"
                    ${If} $1 != "1"
                      SetErrorLevel 2
                      Quit
                    ${EndIf}

                    StrCpy $INSTDIR $cqChosenDir
                    StrCpy $cqFirstLightUsed "1"
                    Goto cqFirstLight_afterUi

                    cqFirstLight_extractFailed:
                      SetOutPath "$TEMP"
                      RMDir /r "$PLUGINSDIR\firstLight"
                      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
                      SetErrorLevel 2
                      Quit

                    cqFirstLight_abort:
                      SetOutPath "$TEMP"
                      RMDir /r "$PLUGINSDIR\firstLight"
                      SetErrorLevel 2
                      Quit

                    cqFirstLight_afterUi:
                  ${EndIf}
                !endif
              !endif
            !endif
          !endif
        !endif
      ${EndIf}

      ; Installing over another product would close it, overwrite its files and delete them on
      ; uninstall. The app this one replaced can have the same default folder.
      Push "$INSTDIR"
      Call cqIsFolderTaken
      Pop $0
      ${If} $0 == "1"
        !insertmacro GetDParameter $1
        ${If} ${Silent}
        ${AndIf} $1 == ""
          StrCpy $1 2
          ${Do}
            Push "$INSTDIR $1"
            Call cqIsFolderTaken
            Pop $0
            ${If} $0 == "0"
              StrCpy $INSTDIR "$INSTDIR $1"
              ${Break}
            ${EndIf}
            IntOp $1 $1 + 1
          ${LoopUntil} $1 > 9
        ${EndIf}
        ${If} $0 == "1"
          MessageBox MB_OK|MB_ICONSTOP "$INSTDIR contains other files, so codeQomposer was not installed. Please choose another folder." /SD IDOK
          SetErrorLevel 2
          Quit
        ${EndIf}
      ${EndIf}

      ; Preserve a foreign Start menu shortcut before addStartMenuLink overwrites it.
      !ifdef MENU_FILENAME
        StrCpy $0 "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk"
      !else
        StrCpy $0 "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      !endif
      ${If} ${FileExists} "$0"
        ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" KeepShortcuts
        ClearErrors
        ${If} $1 != "true"
        ${OrIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          ${If} $cqOldInstallDir != ""
            StrCpy $2 "$cqOldInstallDir\${APP_EXECUTABLE_FILENAME}"
          ${Else}
            StrCpy $2 ""
          ${EndIf}
          Push $2
          Push "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          Push $0
          Call cqCheckShortcutIsOurs
          ${If} $cqShortcutStatus != "ours"
            InitPluginsDir
            ClearErrors
            CopyFiles /SILENT "$0" "$PLUGINSDIR\foreign-start.lnk"
            ${IfNot} ${Errors}
              StrCpy $cqForeignStartBackup "1"
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    !macroend
  !endif
!endif

!macro customInstall
  !if "${APP_ID}" == "com.codeqomposer.app"
    ; Register on install as well as launch. A moved portable build may have been the last program to
    ; claim sign-in callbacks and thread links, and links should open before the first launch.
    WriteRegStr HKCU "Software\Classes\codeqomposer" "" "URL:codeQomposer"
    WriteRegStr HKCU "Software\Classes\codeqomposer" "URL Protocol" ""
    WriteRegStr HKCU "Software\Classes\codeqomposer\shell\open\command" "" '"$appExe" "%1"'

    !ifndef BUILD_UNINSTALLER
      Push "$SMPROGRAMS"
      Call cqSeparatePreviousLink
      Push "$DESKTOP"
      Call cqSeparatePreviousLink

      ${If} $cqOldInstallDir != ""
        StrCpy $2 "$cqOldInstallDir\${APP_EXECUTABLE_FILENAME}"
      ${Else}
        StrCpy $2 ""
      ${EndIf}

      ${If} $cqForeignStartBackup == "1"
        !ifdef MENU_FILENAME
          !insertmacro createMenuDirectory
        !endif
        ClearErrors
        CopyFiles /SILENT "$PLUGINSDIR\foreign-start.lnk" "$newStartMenuLink"
        ClearErrors
      ${ElseIf} $cqFirstLightUsed == "1"
        ${If} $cqWantStartMenu == "0"
          ${If} ${FileExists} "$newStartMenuLink"
            Push $2
            Push "$appExe"
            Push "$newStartMenuLink"
            Call cqCheckShortcutIsOurs
            ${If} $cqShortcutStatus == "ours"
              ClearErrors
              WinShell::UninstShortcut "$newStartMenuLink"
              Delete "$newStartMenuLink"
              !ifdef MENU_FILENAME
                RMDir "$SMPROGRAMS\${MENU_FILENAME}"
              !endif
              ClearErrors
            ${EndIf}
          ${EndIf}
        ${Else}
          !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
            ${IfNot} ${FileExists} "$newStartMenuLink"
              !insertmacro createMenuDirectory
              CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
              ClearErrors
              WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
            ${EndIf}
          !endif
        ${EndIf}
      ${Else}
        ; Silent upgrades preserve existing Start menu shortcut choices.
        !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
          ${If} $keepShortcuts == "false"
            ${IfNot} ${FileExists} "$newStartMenuLink"
              !insertmacro createMenuDirectory
              CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
              ClearErrors
              WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
            ${EndIf}
          ${EndIf}
        !endif
      ${EndIf}

      ; Honor desktop choice independently even when a foreign Start menu shortcut was preserved.
      ${If} $cqFirstLightUsed == "1"
        ${If} $cqWantDesktop == "1"
          ${If} ${FileExists} "$newDesktopLink"
            Push $2
            Push "$appExe"
            Push "$newDesktopLink"
            Call cqCheckShortcutIsOurs
            ${If} $cqShortcutStatus == "ours"
              CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
              ClearErrors
              WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
              System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
            ${EndIf}
          ${Else}
            CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
            ClearErrors
            WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
            System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
          ${EndIf}
        ${Else}
          ${If} ${FileExists} "$newDesktopLink"
            Push $2
            Push "$appExe"
            Push "$newDesktopLink"
            Call cqCheckShortcutIsOurs
            ${If} $cqShortcutStatus == "ours"
              ClearErrors
              WinShell::UninstShortcut "$newDesktopLink"
              Delete "$newDesktopLink"
              System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
              ClearErrors
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}

      ; Builder handles --force-run after this hook. Never launch through a shortcut.
      StrCpy $launchLink "$appExe"
      ${If} $cqFirstLightUsed == "1"
        ClearErrors
        CreateDirectory "$INSTDIR\.first-light-welcome"
        ${If} ${Errors}
        ${OrIfNot} ${FileExists} "$appExe"
          MessageBox MB_OK|MB_ICONSTOP "codeQomposer Setup could not finish in $INSTDIR. Please run Setup again." /SD IDOK
          SetErrorLevel 2
          Quit
        ${EndIf}
        StrCpy $cqRestartAfterInstall "1"
      ${EndIf}
      ; Relaunch only after files, registry, protocols and shortcuts are finalized.
      ${If} $cqRestartAfterInstall == "1"
      ${AndIfNot} ${isForceRun}
        HideWindow
        ${If} ${isUpdated}
          StrCpy $0 "--updated"
        ${Else}
          StrCpy $0 ""
        ${EndIf}
        ClearErrors
        ${StdUtils.ExecShellAsUser} $1 "$appExe" "open" "$0"
        ${If} $1 == "error"
        ${AndIfNot} ${Silent}
          MessageBox MB_OK|MB_ICONEXCLAMATION "codeQomposer was installed but could not start. Open it here:$\r$\n$appExe"
        ${EndIf}
      ${EndIf}
    !endif
  !else
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      ${IfNot} ${FileExists} "$newStartMenuLink"
        !insertmacro createMenuDirectory
        CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
      ${EndIf}
    !endif

    # The template relaunches after a silent install only with --force-run, which WinGet does not pass.
    ${If} ${Silent}
    ${AndIfNot} ${isForceRun}
    ${AndIf} $t3AppWasRunning == 1
      HideWindow
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    ${EndIf}
  !endif
!macroend

!macro customUnInstall
  !if "${APP_ID}" == "com.codeqomposer.app"
    Push $0
    ; An update or a rollback installs again at once; only a real uninstall gives up the protocol,
    ; and only while it still opens this installation.
    ${ifNot} ${isUpdated}
      ReadRegStr $0 HKCU "Software\Classes\codeqomposer\shell\open\command" ""
      ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
        DeleteRegValue HKCU "Software\Classes\codeqomposer\shell\open\command" ""
        DeleteRegKey /ifempty HKCU "Software\Classes\codeqomposer\shell\open\command"
        DeleteRegKey /ifempty HKCU "Software\Classes\codeqomposer\shell\open"
        DeleteRegKey /ifempty HKCU "Software\Classes\codeqomposer\shell"
        DeleteRegValue HKCU "Software\Classes\codeqomposer" "URL Protocol"
        DeleteRegValue HKCU "Software\Classes\codeqomposer" ""
        DeleteRegKey /ifempty HKCU "Software\Classes\codeqomposer"
      ${EndIf}
      ; Give the app this one replaced its shortcut names back. Rename never overwrites a file.
      Rename "$SMPROGRAMS\${CQ_PREVIOUS_LINK_NAME}.lnk" "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      Rename "$DESKTOP\${CQ_PREVIOUS_LINK_NAME}.lnk" "$DESKTOP\${SHORTCUT_NAME}.lnk"
      ClearErrors
    ${endIf}
    Pop $0
  !endif
!macroend
