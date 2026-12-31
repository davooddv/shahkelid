param([Parameter(Mandatory=$true)][string]$Spec, [Parameter(Mandatory=$true)][string]$Output, [switch]$Preview)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
if ($Preview) {
  $image = [Drawing.Image]::FromFile($Spec)
  try {
    $small = [Drawing.Bitmap]::new($image, 360, [int]($image.Height * 360 / $image.Width))
    try { $small.Save($Output, [Drawing.Imaging.ImageFormat]::Png) } finally { $small.Dispose() }
  } finally { $image.Dispose() }
  return
}
$a = Get-Content -LiteralPath $Spec -Raw -Encoding UTF8 | ConvertFrom-Json
$story = $a.placement -eq 'story'
$height = if ($story) { 1920 } else { 1350 }
$top = if ($story) { 278 } else { 76 }
$bottom = if ($story) { 1240 } else { 1270 }
$left = 82
$width = 916
$rtl = "$($a.headline) $($a.detail) $($a.cta) $($a.eyebrow)" -match '[\u0600-\u08FF]'
$fontName = if ($rtl) { 'Tahoma' } else { 'Segoe UI' }
$surface = if ($a.palette.surface -match '^#[0-9A-Fa-f]{6}$') { $a.palette.surface } else { '#141A22' }
$accent = if ($a.palette.accent -match '^#[0-9A-Fa-f]{6}$') { $a.palette.accent } else { '#DFC183' }
$large = if ($a.scale -eq 'large') { 10 } else { 0 }
$privateFonts = [Drawing.Text.PrivateFontCollection]::new()
$boldFonts = [Drawing.Text.PrivateFontCollection]::new()
$displayFont = if ($rtl) { 'Tahoma' } else { 'Segoe UI' }
$bmp = [Drawing.Bitmap]::new(1080, $height)
$g = [Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.PixelOffsetMode = 'HighQuality'
$g.InterpolationMode = 'HighQualityBicubic'
$g.TextRenderingHint = 'AntiAliasGridFit'

function Color($hex) { [Drawing.ColorTranslator]::FromHtml($hex) }
function Rect($x,$y,$w,$h) { [Drawing.RectangleF]::new($x,$y,$w,$h) }
function Ink($hex) {
  $color = Color $hex
  $channels = @($color.R, $color.G, $color.B) | ForEach-Object {
    $v = $_ / 255
    if ($v -le 0.04045) { $v / 12.92 } else { [Math]::Pow(($v + 0.055) / 1.055, 2.4) }
  }
  $luminance = 0.2126*$channels[0] + 0.7152*$channels[1] + 0.0722*$channels[2]
  if ($luminance -gt 0.179) { '#000000' } else { '#FFFFFF' }
}
function Fill($color,$x,$y,$w,$h) {
  $brush = [Drawing.SolidBrush]::new((Color $color))
  try { $g.FillRectangle($brush,(Rect $x $y $w $h)) } finally { $brush.Dispose() }
}
function Bleed($y,$h,$accentAtStart) {
  $base = Color $surface
  $tone = Color $accent
  $shade = [Drawing.Color]::FromArgb(
    [int](0.72*$base.R + 0.28*$tone.R), [int](0.72*$base.G + 0.28*$tone.G), [int](0.72*$base.B + 0.28*$tone.B))
  $from = if ($accentAtStart) { $shade } else { $base }
  $to = if ($accentAtStart) { $base } else { $shade }
  $area = Rect 0 $y 1080 $h
  $brush = [Drawing.Drawing2D.LinearGradientBrush]::new($area,$from,$to,90.0)
  try { $g.FillRectangle($brush,$area) } finally { $brush.Dispose() }
}
function Text($role,$value,$color,$size,$min,$x,$y,$w,$h,$lines=1,$bold=$true,$align='Near') {
  if ([string]::IsNullOrWhiteSpace($value)) { return }
  $style = if ($bold) { [Drawing.FontStyle]::Bold } else { [Drawing.FontStyle]::Regular }
  $format = [Drawing.StringFormat]::new([Drawing.StringFormat]::GenericDefault)
  $format.Alignment = $align
  $format.LineAlignment = 'Center'
  $format.FormatFlags = [Drawing.StringFormatFlags]::NoClip
  if ($value -match '[\u0600-\u08FF]') {
    $format.FormatFlags = $format.FormatFlags -bor [Drawing.StringFormatFlags]::DirectionRightToLeft
  } elseif ($rtl -and $align -eq 'Near') { $format.Alignment = 'Far' }
  if ($lines -eq 1) { $format.FormatFlags = $format.FormatFlags -bor [Drawing.StringFormatFlags]::NoWrap }
  $brush = [Drawing.SolidBrush]::new((Color $color))
  $font = $null
  try {
    for ($px = $size; $px -ge $min; $px -= 2) {
      if ($font) { $font.Dispose() }
      $family = if ($bold -and $boldFonts.Families.Length) { $boldFonts.Families[0] }
        else { $privateFonts.Families | Where-Object { $_.IsStyleAvailable($style) } | Select-Object -First 1 }
      $fileStyle = if ($family -and !$family.IsStyleAvailable($style)) { [Drawing.FontStyle]::Regular } else { $style }
      $font = if ($family -and $family.IsStyleAvailable($fileStyle)) { [Drawing.Font]::new($family,$px,$fileStyle,[Drawing.GraphicsUnit]::Pixel) }
        else { [Drawing.Font]::new($(if ($role -eq 'headline') { $displayFont } else { $fontName }),$px,$style,[Drawing.GraphicsUnit]::Pixel) }
      $characters = 0
      $measuredLines = 0
      $bounds = $g.MeasureString($value,$font,[Drawing.SizeF]::new($w,$h),$format,[ref]$characters,[ref]$measuredLines)
      if ($characters -eq $value.Length -and $bounds.Width -le $w -and $bounds.Height -le $h -and $measuredLines -le $lines) {
        $g.DrawString($value,$font,$brush,(Rect $x $y $w $h),$format)
        return
      }
    }
    throw "The $role does not fit at a readable size. Shorten the approved copy."
  } finally {
    if ($font) { $font.Dispose() }
    $brush.Dispose()
    $format.Dispose()
  }
}
function Photo($file,$x,$y,$w,$h,$cover=$true) {
  if (-not $file) { return }
  $img = [Drawing.Image]::FromFile($file)
  try {
    $scale = if ($cover) { [Math]::Max($w/$img.Width,$h/$img.Height) } else { [Math]::Min($w/$img.Width,$h/$img.Height) }
    $targetW = $img.Width*$scale
    $targetH = $img.Height*$scale
    $focus = switch ([string]$a.focus) { 'upper' { 0.2 } 'lower' { 0.8 } default { 0.5 } }
    $horizontal = switch ([string]$a.horizontalFocus) { 'left' { 0.2 } 'right' { 0.8 } default { 0.5 } }
    $saved = $g.Save()
    try {
      $g.SetClip((Rect $x $y $w $h))
      $g.DrawImage($img,(Rect ($x+($w-$targetW)*$horizontal) ($y+($h-$targetH)*$focus) $targetW $targetH))
    } finally { $g.Restore($saved) }
  } finally { $img.Dispose() }
}
function Signature($y=$top) {
  $offset = if ($a.logo) { 58 } else { 0 }
  if ($a.logo) { Photo $a.logo $(if ($rtl) { 954 } else { $left }) ($y+3) 44 44 $false }
  Text brand $a.eyebrow $ink 34 30 $(if ($rtl) { $left } else { $left+$offset }) $y ($width-$offset) 52
}
function CTA($y,$align='Near') {
  if ([string]::IsNullOrWhiteSpace($a.cta)) { return }
  $buttonWidth = if ($align -eq 'Center') { 640 } else { 500 }
  $buttonX = if ($align -eq 'Center') { (1080-$buttonWidth)/2 } elseif ($rtl) { 998-$buttonWidth } else { $left }
  Fill $accent $buttonX $y $buttonWidth 70
  Text 'call to action' $a.cta (Ink $accent) 40 32 ($buttonX+20) $y ($buttonWidth-40) 70 1 $true Center
}
function DrawCopy($y,$inkColor,$size,$titleHeight,$detailHeight,$align='Near') {
  Text headline $a.headline $inkColor ($size+$large) 54 $left $y $width $titleHeight 2 $true $align
  Text 'supporting line' $a.detail $inkColor 40 34 $left ($y+$titleHeight+5) $width $detailHeight 2 $false $align
}
function Shade($y,$h) {
  $area = Rect 0 $y 1080 $h
  $clear = [Drawing.Color]::FromArgb(0,12,15,21)
  $dark = [Drawing.Color]::FromArgb(237,12,15,21)
  $brush = [Drawing.Drawing2D.LinearGradientBrush]::new($area,$clear,$dark,90.0)
  try {
    $stops = [Drawing.Drawing2D.ColorBlend]::new(3)
    $stops.Positions = @(0.0, (240.0/$h), 1.0)
    $stops.Colors = @($clear, $dark, $dark)
    $brush.InterpolationColors = $stops
    $g.FillRectangle($brush,$area)
  } finally { $brush.Dispose() }
}
function Stars($rating,$x,$y) {
  for ($star=0; $star -lt 5; $star++) {
    $start = $x + $star*63
    $points = [Drawing.PointF[]]@(for ($i=0; $i -lt 10; $i++) {
      $radius = if ($i % 2 -eq 0) { 25 } else { 11 }
      $angle = -[Math]::PI/2 + $i*[Math]::PI/5
      [Drawing.PointF]::new($start+27+$radius*[Math]::Cos($angle),$y+26+$radius*[Math]::Sin($angle))
    })
    $muted = [Drawing.SolidBrush]::new((Color '#FFF5E7'))
    $gold = [Drawing.SolidBrush]::new((Color '#A65D15'))
    $outline = [Drawing.Pen]::new((Color '#A65D15'), 3.2)
    $saved = $g.Save()
    try {
      $g.FillPolygon($muted,$points)
      $fraction = [Math]::Min(1,[Math]::Max(0,$rating-$star))
      if ($fraction -gt 0) {
        $g.SetClip((Rect $start $y (52*$fraction) 52))
        $g.FillPolygon($gold,$points)
      }
    } finally { $g.Restore($saved); $muted.Dispose(); $gold.Dispose() }
    try { $g.DrawPolygon($outline,$points) } finally { $outline.Dispose() }
  }
}
function BrandLockup($x,$y,$inkColor) {
  if ($a.logo) {
    Photo $a.logo $x $y 92 92 $false
    Text brand $a.eyebrow $inkColor 39 30 ($x+114) ($y+14) 720 64
  }
  else { Text brand $a.eyebrow $inkColor 38 29 $x $y 760 52 }
}

try {
  if ($a.font) { $privateFonts.AddFontFile($a.font) }
  if ($a.fontBold -and $a.fontBold -ne $a.font) { $boldFonts.AddFontFile($a.fontBold) }
  $ink = Ink $surface
  $cover = $a.crop -ne 'contain'
  $pictureLift = if ($a.treatment -eq 'type-led') { 55 } elseif ($a.treatment -eq 'photo-led') { -24 } else { 0 }
  $ctaY = $bottom-70
  Fill $surface 0 0 1080 $height
  if ($story) {
    Bleed 0 $top $true
    Bleed $bottom ($height-$bottom) $false
  }
  if ($a.version -ge 4 -and $a.angle -in @('trust','offer','product')) {
    $displayFont = 'Bahnschrift'
    $compact = if ($a.density -eq 'compact') { 24 } else { 0 }
    $ivory = '#FFF5E7'
    $dark = '#191314'
    switch ($a.angle) {
      'offer' {
        if ($a.backdrop) { Photo $a.backdrop 0 0 1080 $height }
        $ticket = if ($ink -eq '#FFFFFF') { $accent } else { $surface }
        $ticketInk = Ink $ticket
        $panelY = $top+118-$compact
        $panelHeight = 414-$compact
        $productY = $panelY+$panelHeight-25
        if ($a.photoTreatment -ne 'cutout') { Photo $a.photo 0 0 1080 $height $cover; Shade ($top+50) ($height-$top-50) }
        elseif ($a.photo) { Photo $a.photo (-82) ($productY-25) 1244 $(if ($story) { 731 } else { 694 }) $false }
        BrandLockup 80 $top $ink
        Fill $ticket 74 $panelY 932 $panelHeight
        Fill $ticketInk 104 ($panelY+30) 68 4
        $size = if ($a.headline.Length -le 12) { 156 } else { 108 }
        Text headline $a.headline $ticketInk ($size+$large) 66 104 ($panelY+43) 872 178 2
        Text 'supporting line' $a.detail $ticketInk 50 38 108 ($panelY+221) 856 106 2
        Fill $ticketInk 106 ($panelY+329-$compact) 866 2
        Text 'call to action' $a.cta $ticketInk 37 31 108 ($panelY+337-$compact) 856 57
      }
      'trust' {
        if ($a.backdrop) { Photo $a.backdrop 0 0 1080 $height }
        if ($a.photoTreatment -eq 'cutout') { Photo $a.photo (-50) ($top+559) 1180 716 $false }
        else {
          Photo $a.photo 0 0 1080 $height $cover
          $label = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(225,25,19,20))
          try { $g.FillRectangle($label,(Rect 72 ($top-5) 451 102)) } finally { $label.Dispose() }
        }
        $cardY = $top+106-$compact
        $hasRating = $a.proofRating -gt 0 -and $a.proofRating -le 5
        BrandLockup 87 $top $ivory
        Fill $ivory 74 $cardY 932 (499-$compact)
        Fill '#92313A' 74 $cardY 13 (499-$compact)
        Text headline $a.headline $dark (132+$large) 59 120 ($cardY+26) 830 148 2
        if ($hasRating) { Stars $a.proofRating 120 ($cardY+186) }
        Text 'supporting line' $a.detail $dark 43 34 120 ($cardY+242) 828 64 1
        Text 'proof attribution' $a.proofAttribution $dark 33 29 120 ($cardY+307) 828 53 1 $false
        Fill '#B9A796' 120 ($cardY+369-$compact) 834 2
        if ($a.sourceBadge) {
          Photo $a.sourceBadge 120 ($cardY+397-$compact) 42 42 $false
          Text 'call to action' $a.cta $dark 38 31 182 ($cardY+383-$compact) 756 71
        } else { Text 'call to action' $a.cta $dark 38 31 120 ($cardY+383-$compact) 828 71 }
      }
      'product' {
        if ($a.backdrop) { Photo $a.backdrop 0 0 1080 $height }
        $studioPanel = $a.photoTreatment -eq 'studio-panel'
        if ($studioPanel) {
          $heroY = $top+$(if ($story) { 353 } else { 376 })-$compact
          Fill '#FFFFFF' 0 $heroY 1080 ($height-$heroY)
          Photo $a.photo 0 $heroY 1080 ($height-$heroY) $true
        } elseif ($a.photoTreatment -eq 'cutout') {
          $heroY = $top+357-$compact
          Photo $a.photo 26 $heroY 1122 ($height-$heroY) $false
        } else {
          Photo $a.photo 0 0 1080 $height $cover
          Shade ($bottom-579) ($height-$bottom+579)
        }
        BrandLockup 78 $top $ivory
        $stacked = $studioPanel -or $a.photoTreatment -eq 'cutout'
        $copyY = if ($stacked) { $top+112-$compact } else { $bottom-252-$compact }
        Text headline $a.headline $ivory (117+$large) 56 78 $copyY 926 153 2
        $actionY = if ($stacked) { $copyY+198 } else { $bottom-80 }
        Text 'supporting line' $a.detail $ivory 37 32 84 ($actionY-56) 915 56 1 $false
        Fill $accent 84 ($actionY+19) 70 4
        Text 'call to action' $a.cta $ivory 36 30 180 $actionY 820 57
      }
    }
    $bmp.Save($Output, [Drawing.Imaging.ImageFormat]::Png)
    return
  }
  if ($a.version -ge 3 -and $a.angle -in @('trust','offer','product')) {
    switch ($a.angle) {
      'trust' {
        if (!$rtl) { $displayFont = 'Georgia' }
        $pictureY = $top+460+[int]($pictureLift/2)
        Photo $a.photo 54 $pictureY 972 ($bottom-$pictureY) $cover
        Fill $accent $(if ($rtl) { 936 } else { 104 }) ($top+13) 36 5
        Text brand $a.eyebrow $ink 33 29 104 ($top+33) 872 46
        Text headline $a.headline $ink (128+$large) 56 104 ($top+87) 872 160 2
        Text 'supporting line' $a.detail $ink 47 34 104 ($top+244) 872 87 2
        Text 'proof attribution' $a.proofAttribution $ink 40 34 104 ($top+324) 872 59 1 $false
        Text 'call to action' $a.cta $ink 36 30 104 ($top+390) 872 52 1 $true
      }
      'offer' {
        if (!$rtl) { $displayFont = 'Bahnschrift' }
        $band = if ($story) { 355 } else { 433 }
        $band += [int]($pictureLift / 2)
        $imageY = $top+$band
        $imageEnd = $bottom-108
        Photo $a.photo 0 $imageY 1080 ($imageEnd-$imageY) $cover
        Text brand $a.eyebrow $ink 32 29 $left $top $width 48
        $oneLine = $a.headline.Length -le 12
        $titleHeight = if ($oneLine) { 186 } else { 199 }
        $typeSize = if ($oneLine) { 174 } else { 112 }
        Text headline $a.headline $ink ($typeSize+$large) 64 $left ($top+54) $width $titleHeight $(if ($oneLine) { 1 } else { 2 })
        Text 'supporting line' $a.detail $ink 43 34 $left ($top+30+$titleHeight) $width 107 2 $true
        Fill $accent 0 $imageEnd 1080 108
        Text 'call to action' $a.cta (Ink $accent) 49 34 $left ($imageEnd+14) $width 80
      }
      'product' {
        if (!$rtl) { $displayFont = 'Bahnschrift' }
        $copyY = $bottom-302
        $photoHeight = if ($story -and !$a.storyPhoto) { $copyY+175 } else { $height }
        Fill '#0C0F15' 0 0 1080 $height
        Photo $a.photo 0 0 1080 $photoHeight $cover
        Shade ($copyY-240) ($height-$copyY+240)
        Text brand $a.eyebrow '#FFFFFF' 31 29 $left ($copyY-4) $width 48
        Text headline $a.headline '#FFFFFF' (94+$large) 56 $left ($copyY+45) $width 116 2
        Text 'supporting line' $a.detail '#FFFFFF' 40 34 $left ($copyY+165) $width 61 2 $false
        Text 'call to action' $a.cta '#FFFFFF' 35 30 $left ($bottom-60) $width 46
      }
    }
    $bmp.Save($Output, [Drawing.Imaging.ImageFormat]::Png)
    return
  }
  if ($a.presentation -in @('product-poster', 'brand-poster')) {
    if ($a.backdrop) { Photo $a.backdrop 0 0 1080 $height }
    $white = '#F3F0EC'
    $isBrand = $a.presentation -eq 'brand-poster'
    if ($isBrand -and $a.logo) { Photo $a.logo 890 $top 101 101 $false }
    Text brand $a.eyebrow $white 34 28 $left $top 800 62
    if ($isBrand) {
      Fill $accent $left ($top+83) 68 3
      $copyY = $top+109
      Text headline $a.headline $white 109 58 $left $copyY 910 250 2
      Text 'supporting line' $a.detail $accent 42 34 $left ($copyY+250) 910 59
      if ($a.photo) { Photo $a.photo 506 ($copyY+329) 570 ($ctaY-$copyY-347) $false }
    } else {
      $copyY = $ctaY-191
      $imageY = if ($story) { $top+47 } else { $top+30 }
      Photo $a.photo 80 $imageY 980 ($copyY-$imageY+15-$pictureLift) $false
      Text headline $a.headline $white (100+$large) 58 $left $copyY 900 116 1
      Text 'supporting line' $a.detail $accent 40 34 $left ($copyY+120) 910 56
    }
    Fill $accent $left ($ctaY+3) 900 2
    Text 'call to action' $a.cta $white 36 31 $left ($ctaY+13) 910 56 1 $false
    $bmp.Save($Output, [Drawing.Imaging.ImageFormat]::Png)
    return
  }
  switch ($a.angle) {
    'offer' {
      if ($a.presentation -eq 'offer-poster') {
        if ($a.backdrop) { Photo $a.backdrop 0 0 1080 $height }
        $headlineY = $top + 139
        $imageY = $headlineY + 214 + $pictureLift
        $warm = '#F3F0EC'
        $badgeX = $left + 4
        Fill $accent $badgeX ($top+95) 88 5
        Text brand $a.eyebrow $warm 32 29 $badgeX $top 875 63
        Text headline $a.headline $accent (206+$large) 112 $left $headlineY 900 181 1
        Text 'supporting line' $a.detail $warm 51 39 ($left+4) ($headlineY+172) 880 72 1 $false
        Photo $a.photo 32 $imageY 1016 ($ctaY-$imageY-10) $false
        Fill $accent $left ($ctaY+4) 900 2
        Text 'call to action' $a.cta $warm 38 31 $left ($ctaY+12) 900 56 1 $false
        break
      }
      $pictureY = $top+352+$pictureLift
      Signature
      DrawCopy ($top+66) $ink 136 (175+$pictureLift) 85 Center
      Photo $a.photo 0 $pictureY 1080 ($ctaY-$pictureY-25) $cover
      CTA $ctaY Center
    }
    'brand' {
      $pictureY = $top+335+$pictureLift
      Signature
      Fill $accent $(if ($rtl) { 904 } else { $left }) ($top+64) 94 5
      DrawCopy ($top+84) $ink 88 (120+$pictureLift) 86
      Photo $a.photo $left $pictureY $width ($ctaY-$pictureY-23) $cover
      CTA $ctaY
    }
    'lifestyle' {
      $pictureBottom = $bottom-371-$pictureLift
      Photo $a.photo 0 0 1080 $pictureBottom $cover
      $panelTop = $pictureBottom
      Signature ($panelTop+9)
      DrawCopy ($panelTop+60) $ink 92 (138+$pictureLift) 70
      CTA $ctaY
    }
    'education' {
      $pictureY = $top+227+$pictureLift
      $pictureBottom = $ctaY-114
      Signature
      Text headline $a.headline $ink (84+$large) 54 $left ($top+60) $width (138+$pictureLift) 2
      Photo $a.photo $left $pictureY $width ($pictureBottom-$pictureY) $cover
      Text 'supporting line' $a.detail $ink 41 34 $left ($pictureBottom+12) $width 85 2 $false
      CTA $ctaY
    }
    default {
      $pictureBottom = $bottom-319-$pictureLift
      Signature
      $pictureY = $top+67
      Photo $a.photo 0 $pictureY 1080 ($pictureBottom-$pictureY) $cover
      DrawCopy ($pictureBottom+15) $ink 96 (138+$pictureLift) 70
      CTA $ctaY
    }
  }
  $bmp.Save($Output, [Drawing.Imaging.ImageFormat]::Png)
} finally {
  $g.Dispose()
  $bmp.Dispose()
  $privateFonts.Dispose()
  $boldFonts.Dispose()
}
