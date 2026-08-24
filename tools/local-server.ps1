param(
  [string]$Root = "",
  [int]$Port = 8000
)

$ErrorActionPreference = "Stop"
$Root = if ([string]::IsNullOrWhiteSpace($Root)) {
  Split-Path -Parent $PSScriptRoot
} else {
  $Root.Trim('"')
}
$Root = [IO.Path]::GetFullPath($Root).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar))
$RootPrefix = $Root + [IO.Path]::DirectorySeparatorChar
$Listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)

function Get-MimeType([string]$Path) {
  switch ([IO.Path]::GetExtension($Path).ToLowerInvariant()) {
    ".html" { return "text/html; charset=utf-8" }
    ".css" { return "text/css; charset=utf-8" }
    ".js" { return "application/javascript; charset=utf-8" }
    ".json" { return "application/json; charset=utf-8" }
    ".webmanifest" { return "application/manifest+json; charset=utf-8" }
    ".txt" { return "text/plain; charset=utf-8" }
    ".jpg" { return "image/jpeg" }
    ".jpeg" { return "image/jpeg" }
    ".png" { return "image/png" }
    ".webp" { return "image/webp" }
    ".mp3" { return "audio/mpeg" }
    ".wav" { return "audio/wav" }
    ".ico" { return "image/x-icon" }
    default { return "application/octet-stream" }
  }
}

function Write-ResponseHeader([IO.Stream]$Stream, [int]$StatusCode, [string]$StatusText, [hashtable]$Headers) {
  $Builder = New-Object Text.StringBuilder
  [void]$Builder.Append("HTTP/1.1 $StatusCode $StatusText`r`n")
  foreach ($Name in $Headers.Keys) {
    [void]$Builder.Append("$Name`: $($Headers[$Name])`r`n")
  }
  [void]$Builder.Append("Connection: close`r`n`r`n")
  $Bytes = [Text.Encoding]::ASCII.GetBytes($Builder.ToString())
  $Stream.Write($Bytes, 0, $Bytes.Length)
}

function Write-SimpleResponse([IO.Stream]$Stream, [int]$Code, [string]$Text, [string]$Message, [bool]$HeadOnly) {
  $Body = [Text.Encoding]::UTF8.GetBytes($Message)
  Write-ResponseHeader $Stream $Code $Text @{
    "Content-Type" = "text/plain; charset=utf-8"
    "Content-Length" = $Body.Length
  }
  if (-not $HeadOnly) { $Stream.Write($Body, 0, $Body.Length) }
}

function Send-File([IO.Stream]$Stream, [string]$FilePath, [string]$Method, [string]$RangeHeader) {
  $File = [IO.File]::Open($FilePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    [long]$FileLength = $File.Length
    [long]$Start = 0
    [long]$End = [Math]::Max(0, $FileLength - 1)
    $IsPartial = $false

    if ($RangeHeader -and $RangeHeader -match '^bytes=(\d*)-(\d*)$') {
      $StartText = $Matches[1]
      $EndText = $Matches[2]
      if ($StartText) {
        $Start = [long]$StartText
        if ($EndText) { $End = [long]$EndText }
      } elseif ($EndText) {
        $Start = [Math]::Max(0, $FileLength - [long]$EndText)
      }
      $End = [Math]::Min($End, $FileLength - 1)
      if ($Start -ge $FileLength -or $Start -gt $End) {
        Write-ResponseHeader $Stream 416 "Range Not Satisfiable" @{
          "Content-Range" = "bytes */$FileLength"
          "Content-Length" = 0
        }
        return
      }
      $IsPartial = $true
    }

    [long]$ContentLength = if ($FileLength -eq 0) { 0 } else { $End - $Start + 1 }
    $ResponseHeaders = @{
      "Content-Type" = (Get-MimeType $FilePath)
      "Content-Length" = $ContentLength
      "Accept-Ranges" = "bytes"
      "Cache-Control" = "no-cache"
    }

    if ($IsPartial) {
      $ResponseHeaders["Content-Range"] = "bytes $Start-$End/$FileLength"
      Write-ResponseHeader $Stream 206 "Partial Content" $ResponseHeaders
    } else {
      Write-ResponseHeader $Stream 200 "OK" $ResponseHeaders
    }

    if ($Method -eq "HEAD" -or $ContentLength -eq 0) { return }
    $File.Position = $Start
    $Buffer = New-Object byte[] 65536
    [long]$Remaining = $ContentLength
    while ($Remaining -gt 0) {
      $ReadSize = [int][Math]::Min($Buffer.Length, $Remaining)
      $Read = $File.Read($Buffer, 0, $ReadSize)
      if ($Read -le 0) { break }
      $Stream.Write($Buffer, 0, $Read)
      $Remaining -= $Read
    }
  } finally {
    $File.Dispose()
  }
}

try {
  $Listener.Start()
  $Url = "http://127.0.0.1:$Port/"
  Write-Host "Children's book server: $Url"
  Write-Host "Press Ctrl+C to stop."
  Start-Process $Url

  while ($true) {
    $Client = $Listener.AcceptTcpClient()
    $Stream = $null
    $Reader = $null
    try {
      $Stream = $Client.GetStream()
      $Reader = [IO.StreamReader]::new($Stream, [Text.Encoding]::ASCII, $false, 4096, $true)
      $RequestLine = $Reader.ReadLine()
      if (-not $RequestLine) { continue }

      $Parts = $RequestLine.Split(' ')
      if ($Parts.Length -lt 2) {
        Write-SimpleResponse $Stream 400 "Bad Request" "Bad Request" $false
        continue
      }

      $Method = $Parts[0].ToUpperInvariant()
      $RawTarget = $Parts[1]
      $Headers = @{}
      while ($true) {
        $Line = $Reader.ReadLine()
        if ([string]::IsNullOrEmpty($Line)) { break }
        $Colon = $Line.IndexOf(':')
        if ($Colon -gt 0) {
          $Headers[$Line.Substring(0, $Colon).Trim().ToLowerInvariant()] = $Line.Substring($Colon + 1).Trim()
        }
      }

      $HeadOnly = $Method -eq "HEAD"
      if ($Method -ne "GET" -and -not $HeadOnly) {
        Write-SimpleResponse $Stream 405 "Method Not Allowed" "Method Not Allowed" $HeadOnly
        continue
      }

      $UrlPath = ($RawTarget -split '\?', 2)[0]
      $UrlPath = [Uri]::UnescapeDataString($UrlPath)
      if ($UrlPath -eq "/") { $UrlPath = "/index.html" }
      $RelativePath = $UrlPath.TrimStart([char]'/').Replace([char]'/', [IO.Path]::DirectorySeparatorChar)
      $FilePath = [IO.Path]::GetFullPath([IO.Path]::Combine($Root, $RelativePath))

      if (-not $FilePath.StartsWith($RootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        Write-SimpleResponse $Stream 403 "Forbidden" "Forbidden" $HeadOnly
      } elseif (-not [IO.File]::Exists($FilePath)) {
        Write-SimpleResponse $Stream 404 "Not Found" "Not Found" $HeadOnly
      } else {
        Send-File $Stream $FilePath $Method $Headers["range"]
      }
    } catch {
      Write-Warning $_.Exception.Message
    } finally {
      if ($Reader) { $Reader.Dispose() }
      if ($Stream) { $Stream.Dispose() }
      $Client.Close()
    }
  }
} finally {
  $Listener.Stop()
}
