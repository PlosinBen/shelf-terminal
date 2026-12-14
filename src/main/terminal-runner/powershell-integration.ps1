if (!$env:TMUX -and $env:TERM -notmatch '^(tmux|screen)' -and (Test-Path Function:prompt)) {
    $script:__ShelfOriginalPrompt = (Get-Item Function:prompt).ScriptBlock
    $script:__ShelfTerminalHost = $env:SHELF_TERMINAL_HOST
    $script:__ShelfTerminalId = $env:SHELF_TERMINAL_ID
    $script:__ShelfPromptHistoryId = $null
    $script:__ShelfLastNativeStatus = Get-Variable LASTEXITCODE -Scope Global -ValueOnly -ErrorAction Ignore
    $script:__ShelfSeenPrompt = $false
    function global:prompt {
        $succeeded = $?
        $nativeVariable = Get-Variable LASTEXITCODE -Scope Global -ErrorAction Ignore
        $nativeStatus = if ($nativeVariable) { $nativeVariable.Value } else { $null }
        $esc = [char]27
        $bel = [char]7
        $history = Get-History -Count 1
        if ($script:__ShelfSeenPrompt -and $history -and $history.Id -ne $script:__ShelfPromptHistoryId) {
            # LASTEXITCODE can belong to an earlier native command. A failed
            # PowerShell statement may leave it unchanged.
            $status = if ($succeeded) { 0 } elseif ($nativeStatus -and $nativeStatus -ne $script:__ShelfLastNativeStatus) { $nativeStatus } else { 1 }
            [Console]::Out.Write("${esc}]133;D;$status;aid=$script:__ShelfTerminalId$bel")
        } else {
            [Console]::Out.Write("${esc}]133;D;aid=$script:__ShelfTerminalId$bel")
        }
        $script:__ShelfSeenPrompt = $true
        $script:__ShelfPromptHistoryId = if ($history) { $history.Id } else { $null }
        $script:__ShelfLastNativeStatus = $nativeStatus
        [Console]::Out.Write("${esc}]133;A;aid=$script:__ShelfTerminalId$bel")
        $location = Get-Location
        if ($script:__ShelfTerminalHost -and $location.Provider.Name -eq 'FileSystem') {
            $cwd = $location.ProviderPath
            if ($cwd -match '^[A-Za-z]:[\\/]' -and $cwd.Length -le 4096) {
                $tail = ($cwd.Substring(3) -split '[\\/]' | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
                $uri = "file://$script:__ShelfTerminalHost/$($cwd.Substring(0, 2))/$tail"
                [Console]::Out.Write("${esc}]7;$uri$bel")
            }
        }
        try {
            # Restore the condition seen by custom prompts without adding a
            # synthetic record to the PowerShell error stream or history.
            if (!$succeeded) { Microsoft.PowerShell.Utility\Write-Error 'Prompt status' -ErrorAction Ignore }
            $text = & $script:__ShelfOriginalPrompt
            "$($text -join '')${esc}]133;B;aid=$script:__ShelfTerminalId$bel"
        } finally {
            if ($nativeVariable) {
                $global:LASTEXITCODE = $nativeStatus
            } else {
                Remove-Variable LASTEXITCODE -Scope Global -ErrorAction Ignore
            }
        }
    }
}
Remove-Item Env:SHELF_TERMINAL_HOST,Env:SHELF_TERMINAL_ID -ErrorAction SilentlyContinue
