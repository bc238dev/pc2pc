param([string]$Operation)
$ErrorActionPreference = 'Stop'
if ($Operation -in 'load-key', 'save-key') {
    Add-Type -AssemblyName System.Security
    $folder = Join-Path $env:LOCALAPPDATA 'pc2pc-bridge'
    $file = Join-Path $folder 'pairing.dpapi'
    $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($Operation -eq 'load-key') {
        if (Test-Path -LiteralPath $file) {
            $key = [System.Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file), $null, $scope)
            [Console]::WriteLine([Text.Encoding]::ASCII.GetString($key))
        }
    } else {
        $key = [Console]::ReadLine()
        if ($key -notmatch '^[0-9a-f]{64}$') { exit 1 }
        $data = [System.Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::ASCII.GetBytes($key), $null, $scope)
        [void][IO.Directory]::CreateDirectory($folder)
        [IO.File]::WriteAllBytes($file, $data)
    }
    exit 0
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System.Runtime.InteropServices;
public static class ClipboardRevision {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
}
'@
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$marker = 'com.pc2pc-bridge.origin'
while ($null -ne ($line = [Console]::ReadLine())) {
    $response = @{}
    try {
        $request = $line | ConvertFrom-Json
        $response.id = $request.id
        if ($request.op -eq 'read') {
            $response.revision = [string][ClipboardRevision]::GetClipboardSequenceNumber()
            if ($request.since -eq $response.revision) {
                $response.kind = 'unchanged'
                [Console]::WriteLine(($response | ConvertTo-Json -Compress))
                continue
            }
            $response.kind = 'empty'
            $origin = [System.Windows.Forms.Clipboard]::GetData($marker)
            if ($null -ne $origin) { $response.origin = [string]$origin }
            if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
                $response.kind = 'files'
                $response.imageAvailable = [System.Windows.Forms.Clipboard]::ContainsImage()
                $response.paths = @([System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { [string]$_ })
            } elseif ([System.Windows.Forms.Clipboard]::ContainsImage()) {
                $image = [System.Windows.Forms.Clipboard]::GetImage()
                $stream = New-Object System.IO.MemoryStream
                try {
                    $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
                    $response.kind = 'image'
                    $response.data = [Convert]::ToBase64String($stream.ToArray())
                } finally { $stream.Dispose(); $image.Dispose() }
            } elseif ([System.Windows.Forms.Clipboard]::ContainsText()) {
                $response.kind = 'text'
                $response.text = [System.Windows.Forms.Clipboard]::GetText()
            }
        } elseif ($request.op -eq 'write') {
            $content = $request.content
            if ($null -ne $content.expectedRevision -and $content.expectedRevision -ne [string][ClipboardRevision]::GetClipboardSequenceNumber()) {
                $response.skipped = $true
                [Console]::WriteLine(($response | ConvertTo-Json -Compress))
                continue
            }
            $data = New-Object System.Windows.Forms.DataObject
            $bitmap = $null
            $stream = $null
            $dropEffect = $null
            $paths = $null
            try {
                switch ($content.kind) {
                    'text' { $data.SetText([string]$content.text) }
                    'files' { }
                    'image' {
                        $bytes = [Convert]::FromBase64String($content.data)
                        $stream = New-Object System.IO.MemoryStream(,$bytes)
                        $bitmap = [System.Drawing.Image]::FromStream($stream)
                        $data.SetImage($bitmap)
                    }
                    default { throw 'Unsupported clipboard kind' }
                }
                if ($content.kind -eq 'files' -or ($content.kind -eq 'image' -and $content.paths)) {
                        $paths = New-Object System.Collections.Specialized.StringCollection
                        foreach ($path in $content.paths) {
                            if (-not (Test-Path -LiteralPath $path)) { throw 'Missing staged file' }
                            [void]$paths.Add([System.IO.Path]::GetFullPath([string]$path))
                        }
                        if ($paths.Count -eq 0) { throw 'No staged files to publish' }
                        $data.SetFileDropList($paths)
                        # Explorer's Shell copy operation: DROPEFFECT_COPY = 1.
                        $dropEffect = New-Object System.IO.MemoryStream
                        $effectBytes = [BitConverter]::GetBytes([uint32]1)
                        $dropEffect.Write($effectBytes, 0, $effectBytes.Length)
                        $dropEffect.Position = 0
                        $data.SetData('Preferred DropEffect', $false, $dropEffect)
                }
                $data.SetData($marker, [string]$content.origin)
                [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 10, 100)
                if ($null -ne $paths) {
                    $published = [System.Windows.Forms.Clipboard]::GetFileDropList()
                    if ($published.Count -ne $paths.Count) {
                        throw "Windows clipboard file list verification failed: expected $($paths.Count), got $($published.Count)"
                    }
                    for ($i = 0; $i -lt $paths.Count; $i++) {
                        if ($published[$i] -cne $paths[$i] -or -not (Test-Path -LiteralPath $published[$i])) {
                            throw 'Windows clipboard contains an incorrect or missing staged file'
                        }
                    }
                }
            } finally {
                if ($null -ne $bitmap) { $bitmap.Dispose() }
                if ($null -ne $stream) { $stream.Dispose() }
                if ($null -ne $dropEffect) { $dropEffect.Dispose() }
            }
            $response.revision = [string][ClipboardRevision]::GetClipboardSequenceNumber()
        } else { throw 'Unknown operation' }
    } catch { $response.error = $_.Exception.Message }
    [Console]::WriteLine(($response | ConvertTo-Json -Compress -Depth 8))
}
