'use strict';

/**
 * First lines of every PowerShell script of the app that compiles code with Add-Type. The compiler behind it writes through
 * the Windows code page and fails in a temp folder with any other letter, such as that of a user with a Cyrillic name.
 */
const USABLE_TEMP_PS = `$ansi = [System.Text.Encoding]::Default
$temp = [System.IO.Path]::GetTempPath()
if ($ansi.GetString($ansi.GetBytes($temp)) -cne $temp) { $env:TEMP = $env:TMP = [Environment]::GetFolderPath('CommonApplicationData') }`;

module.exports = { USABLE_TEMP_PS };
