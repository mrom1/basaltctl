# Builds resources\icon.png (512 px) and resources\icon.ico (16-256 px) from resources\icon-source.svg:
# Basalt's own icon (serve\web\favicon.svg in a Basalt release) with its dark-scheme colours written in, as
# its favicon-32.png shows them; an .ico cannot follow the colour scheme. (mark.svg, the version on a dark
# rounded square, read as a dark blob at taskbar and tray sizes.) Windows PowerShell 5.1; needs Microsoft Edge.
#   powershell -ExecutionPolicy Bypass -File tools\make-icon.ps1
$ErrorActionPreference = 'Stop'
$resources = Join-Path $PSScriptRoot '..\resources' | Resolve-Path
$png = Join-Path $resources 'icon.png'
$ico = Join-Path $resources 'icon.ico'

# 1. Render the SVG at 512 px on a transparent background with headless Edge.
$work = Join-Path $env:TEMP ('bd-icon-' + [guid]::NewGuid())
New-Item -ItemType Directory $work | Out-Null
try {
  Copy-Item (Join-Path $resources 'icon-source.svg') (Join-Path $work 'mark.svg')
  '<!doctype html><html><body style="margin:0;background:transparent"><img src="mark.svg" style="width:512px;height:512px;display:block"></body></html>' |
    Out-File -Encoding ascii (Join-Path $work 'icon.html')
  $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
  $page = 'file:///' + ($work -replace '\\', '/') + '/icon.html'
  $p = Start-Process -FilePath $edge -PassThru -WindowStyle Hidden -ArgumentList @(
    '--headless=new', '--disable-gpu', '--hide-scrollbars', "--user-data-dir=$work\profile",
    '--default-background-color=00000000', '--window-size=512,512', "--screenshot=$png", $page)
  $p.WaitForExit(30000) | Out-Null
} finally {
  Remove-Item -Recurse -Force $work
}

# 2. Scale to each size. Below 256 px the entries are classic 32-bit DIBs (older Windows code cannot read
#    PNG entries there); 256 px is stored as PNG, as Windows' own icons do.
Add-Type -AssemblyName System.Drawing
$src = [Drawing.Bitmap]::FromFile($png)
$sizes = 16, 24, 32, 48, 64, 128, 256
function Scaled([int]$s) {
  $b = New-Object Drawing.Bitmap $s, $s, ([Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($b)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'HighQuality'
  $g.PixelOffsetMode = 'HighQuality'; $g.CompositingQuality = 'HighQuality'
  $g.DrawImage($src, 0, 0, $s, $s); $g.Dispose()
  return $b
}
$entries = foreach ($s in $sizes) {
  $b = Scaled $s
  $ms = New-Object IO.MemoryStream
  if ($s -ge 256) {
    $b.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
  } else {
    $w = New-Object IO.BinaryWriter $ms
    $maskRow = [int]([math]::Ceiling($s / 32.0) * 4)
    # BITMAPINFOHEADER; the height counts the pixel rows and the AND mask rows.
    $w.Write([uint32]40); $w.Write([int32]$s); $w.Write([int32]($s * 2)); $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]0); $w.Write([uint32]($s * $s * 4 + $maskRow * $s)); $w.Write([int32]0); $w.Write([int32]0)
    $w.Write([uint32]0); $w.Write([uint32]0)
    for ($y = $s - 1; $y -ge 0; $y--) {
      for ($x = 0; $x -lt $s; $x++) { $c = $b.GetPixel($x, $y); $w.Write([byte]$c.B); $w.Write([byte]$c.G); $w.Write([byte]$c.R); $w.Write([byte]$c.A) }
    }
    $w.Write((New-Object byte[] ($maskRow * $s)))  # all-zero mask: the alpha channel does the masking
    $w.Flush()
  }
  $b.Dispose()
  , $ms.ToArray()
}
$src.Dispose()

$out = New-Object IO.MemoryStream
$w = New-Object IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$entries[$i].Length); $w.Write([uint32]$offset)
  $offset += $entries[$i].Length
}
foreach ($e in $entries) { $w.Write($e) }
$w.Flush()
[IO.File]::WriteAllBytes($ico, $out.ToArray())
"Wrote $png and $ico ($($sizes -join ', ') px)"
