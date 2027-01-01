# "claude --cloud" only creates sessions from an interactive terminal. This opens a minimized window
# for it and copies what the window shows to a file: claude cannot redirect its output in that mode.
# The job comes in a JSON file, which avoids quoting problems:
#   { "command": [...], "args": [...], "cwd": "...", "out": "...", "stop": "...", "timeout": ms }
# The first line of "out" is "running" or "done"; the rest is the window text.
param([Parameter(Mandatory)][string]$Job, [switch]$Inner)
$ErrorActionPreference = 'Stop'

if (-not $Inner) {
    Start-Process powershell.exe -WindowStyle Minimized -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Job `"$Job`" -Inner"
    exit 0
}

$j = Get-Content -Raw -Encoding UTF8 -LiteralPath $Job | ConvertFrom-Json

function Get-ScreenText {
    $ui = $Host.UI.RawUI
    $bottom = [Math]::Max($ui.CursorPosition.Y, $ui.WindowPosition.Y + $ui.WindowSize.Height - 1)
    $bottom = [Math]::Min($bottom, $ui.BufferSize.Height - 1)
    $area = New-Object System.Management.Automation.Host.Rectangle 0, 0, ($ui.BufferSize.Width - 1), $bottom
    $cells = $ui.GetBufferContents($area)
    $text = New-Object System.Text.StringBuilder
    for ($y = 0; $y -lt $cells.GetLength(0); $y++) {
        $row = -join $(for ($x = 0; $x -lt $cells.GetLength(1); $x++) { $cells[$y, $x].Character })
        # A row filled to the last column goes on in the next one.
        if ($row.EndsWith(' ')) { [void]$text.AppendLine($row.TrimEnd()) } else { [void]$text.Append($row) }
    }
    $text.ToString().TrimEnd()
}

function Save-Screen([string]$state, [string]$text) {
    for ($i = 0; $i -lt 20; $i++) {
        try {
            [IO.File]::WriteAllText("$($j.out).tmp", "$state`n$text")
            Move-Item -LiteralPath "$($j.out).tmp" -Destination $j.out -Force
            return
        } catch { Start-Sleep -Milliseconds 50 }
    }
}

# Quotes one argument the way Windows programs split their command line.
function ConvertTo-Argument([string]$value) {
    '"' + (($value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

$child = $null
$screen = ''
try {
    # A wide buffer keeps the session link on one line.
    try { $Host.UI.RawUI.BufferSize = New-Object System.Management.Automation.Host.Size 250, 3000 } catch {}
    Set-Location -LiteralPath $j.cwd
    $program = (Get-Command $j.command[0] -CommandType Application | Select-Object -First 1).Source
    $rest = @($j.command | Select-Object -Skip 1) + @($j.args)
    $line = ($rest | ForEach-Object { ConvertTo-Argument $_ }) -join ' '
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $j.cwd
    if ($program -match '\.(cmd|bat)$') {
        $start.FileName = $env:ComSpec
        $start.Arguments = "/d /s /c `"`"$program`" $line`""
    } else {
        $start.FileName = $program
        $start.Arguments = $line
    }
    # Nothing is redirected, so claude gets this window as its terminal.
    $child = [System.Diagnostics.Process]::Start($start)
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    # The screen is copied while claude runs: it may stay open asking a question.
    while (-not $child.WaitForExit(300)) {
        $screen = Get-ScreenText
        Save-Screen 'running' $screen
        if ((Test-Path -LiteralPath $j.stop) -or $clock.ElapsedMilliseconds -ge $j.timeout) { break }
    }
    $screen = Get-ScreenText
} catch {
    $screen = "$screen`n$($_.Exception.Message)"
} finally {
    # Only the process started here, with its children.
    if ($child -and -not $child.HasExited) {
        $ErrorActionPreference = 'Continue'
        taskkill.exe /T /F /PID $child.Id 2>&1 | Out-Null
        [void]$child.WaitForExit(5000)
    }
    Save-Screen 'done' $screen
}
