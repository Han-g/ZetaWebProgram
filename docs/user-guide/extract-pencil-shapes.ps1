param(
    [Parameter(Mandatory = $true)]
    [string]$SourcePath
)

# Extract only red annotation pixels from the inspected generated artwork.
# Retain the original screenshot separately; generated UI is never reused.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assetDirectory = Join-Path $PSScriptRoot 'assets'
[System.IO.Directory]::CreateDirectory($assetDirectory) | Out-Null
$source = [System.Drawing.Bitmap]::new((Resolve-Path -LiteralPath $SourcePath).Path)
$crops = @(
    @{ Name = 'oval'; X = 40; Y = 935; Width = 202; Height = 110 },
    @{ Name = 'rectangle'; X = 50; Y = 638; Width = 1195; Height = 87 }
)
try {
    foreach ($crop in $crops) {
        if ($crop.X + $crop.Width -gt $source.Width -or $crop.Y + $crop.Height -gt $source.Height) {
            throw 'The source dimensions do not match the inspected annotation image.'
        }
        $result = [System.Drawing.Bitmap]::new($crop.Width, $crop.Height,
            [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $count = 0
        try {
            for ($y = 0; $y -lt $crop.Height; $y++) {
                for ($x = 0; $x -lt $crop.Width; $x++) {
                    # The rectangle surrounds warm-colored generated text.
                    # Clear its known empty center so no letter-colored specks
                    # survive the red-only filter; retain all pencil edges.
                    if ($crop.Name -eq 'rectangle' -and $x -ge 24 -and $x -le 1170 -and $y -ge 17 -and $y -le 69) {
                        continue
                    }
                    $color = $source.GetPixel($crop.X + $x, $crop.Y + $y)
                    if ($color.R -gt 100 -and $color.R -gt $color.G * 1.5 -and $color.R -gt $color.B * 1.3) {
                        $result.SetPixel($x, $y, [System.Drawing.Color]::FromArgb($color.A, $color.R, $color.G, $color.B))
                        $count++
                    }
                }
            }
            $outputPath = Join-Path $assetDirectory ($crop.Name + '.png')
            $result.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
            [pscustomobject]@{ Output = $outputPath; Width = $crop.Width; Height = $crop.Height; RedPixels = $count }
        } finally { $result.Dispose() }
    }
} finally { $source.Dispose() }
