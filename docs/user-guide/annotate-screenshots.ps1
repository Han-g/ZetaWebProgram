param(
    [Parameter(Mandatory = $true)]
    [string]$ManifestPath
)

# Compose annotations onto exact screenshot pixels. No website rendering or
# generated UI is involved. All coordinates are pixels in the cropped image.
# Manifest format: { "pages": [{ "source": "...png", "output": "...png",
#   "crop": { "x": 0, "y": 0, "width": 1280, "height": 900 },
#   "overlays": [{ "shape": "oval", "x": 30, "y": 20,
#                  "width": 220, "height": 80 }] }] }
# Omit crop to retain the full screenshot. shape accepts oval or rectangle.
# Paths are absolute or relative to the manifest directory.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$manifestFullPath = (Resolve-Path -LiteralPath $ManifestPath).Path
$manifestDirectory = Split-Path -Parent $manifestFullPath
$manifest = Get-Content -LiteralPath $manifestFullPath -Raw -Encoding UTF8 | ConvertFrom-Json
$assetDirectory = Join-Path $PSScriptRoot 'assets'

function Resolve-ManifestPath([string]$Value) {
    if ([System.IO.Path]::IsPathRooted($Value)) { return $Value }
    return [System.IO.Path]::GetFullPath((Join-Path $manifestDirectory $Value))
}

function Draw-PencilRectangle($Graphics, $Shape, [System.Drawing.Rectangle]$Bounds) {
    # Nine-slice the empty-center frame so a tall outline keeps thin pencil
    # strokes instead of stretching its top and bottom strokes into thick bars.
    $left = [Math]::Min(30, [int]($Bounds.Width / 3))
    $right = $left
    $top = [Math]::Min(18, [int]($Bounds.Height / 3))
    $bottom = $top
    $sourceX = @(0, 30, ($Shape.Width - 30), $Shape.Width)
    $sourceY = @(0, 18, ($Shape.Height - 18), $Shape.Height)
    $targetX = @($Bounds.X, ($Bounds.X + $left), ($Bounds.Right - $right), $Bounds.Right)
    $targetY = @($Bounds.Y, ($Bounds.Y + $top), ($Bounds.Bottom - $bottom), $Bounds.Bottom)
    for ($row = 0; $row -lt 3; $row++) {
        for ($column = 0; $column -lt 3; $column++) {
            if ($row -eq 1 -and $column -eq 1) { continue }
            $sourceRect = [System.Drawing.Rectangle]::new($sourceX[$column], $sourceY[$row],
                ($sourceX[$column + 1] - $sourceX[$column]), ($sourceY[$row + 1] - $sourceY[$row]))
            $targetRect = [System.Drawing.Rectangle]::new($targetX[$column], $targetY[$row],
                ($targetX[$column + 1] - $targetX[$column]), ($targetY[$row + 1] - $targetY[$row]))
            $Graphics.DrawImage($Shape, $targetRect, $sourceRect, [System.Drawing.GraphicsUnit]::Pixel)
        }
    }
}

foreach ($page in $manifest.pages) {
    $sourcePath = Resolve-ManifestPath $page.source
    $outputPath = Resolve-ManifestPath $page.output
    if ([string]::Equals($sourcePath, $outputPath, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The output must differ from the original screenshot path.'
    }
    $source = [System.Drawing.Bitmap]::new($sourcePath)
    $result = $null
    $graphics = $null
    try {
        if ($null -ne $page.crop) {
            $crop = [System.Drawing.Rectangle]::new(
                [int]$page.crop.x, [int]$page.crop.y,
                [int]$page.crop.width, [int]$page.crop.height)
        } else {
            $crop = [System.Drawing.Rectangle]::new(0, 0, $source.Width, $source.Height)
        }
        if ($crop.X -lt 0 -or $crop.Y -lt 0 -or $crop.Width -le 0 -or $crop.Height -le 0 -or
            $crop.Right -gt $source.Width -or $crop.Bottom -gt $source.Height) {
            throw "Crop outside screenshot bounds: $sourcePath"
        }
        $result = $source.Clone($crop, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $graphics = [System.Drawing.Graphics]::FromImage($result)
        $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
        $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        foreach ($overlay in $page.overlays) {
            if ($overlay.shape -notin @('oval', 'rectangle')) {
                throw "Unsupported shape: $($overlay.shape)"
            }
            $bounds = [System.Drawing.Rectangle]::new(
                [int]$overlay.x, [int]$overlay.y,
                [int]$overlay.width, [int]$overlay.height)
            if ($bounds.X -lt 0 -or $bounds.Y -lt 0 -or $bounds.Width -le 0 -or $bounds.Height -le 0 -or
                $bounds.Right -gt $result.Width -or $bounds.Bottom -gt $result.Height) {
                throw "Overlay outside cropped screenshot bounds: $outputPath"
            }
            $shape = [System.Drawing.Bitmap]::new((Join-Path $assetDirectory ($overlay.shape + '.png')))
            try {
                if ($overlay.shape -eq 'rectangle') { Draw-PencilRectangle $graphics $shape $bounds }
                else { $graphics.DrawImage($shape, $bounds) }
            }
            finally { $shape.Dispose() }
        }
        $graphics.Dispose()
        $graphics = $null
        $outputDirectory = Split-Path -Parent $outputPath
        [System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null
        $result.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
        [pscustomobject]@{ Output = $outputPath; Width = $result.Width; Height = $result.Height }
    } finally {
        if ($null -ne $graphics) { $graphics.Dispose() }
        if ($null -ne $result) { $result.Dispose() }
        $source.Dispose()
    }
}
