param(
    [Parameter(Mandatory)] [string] $Preview,
    [Parameter(Mandatory)] [string] $Out,
    [ValidateRange(1, 24)] [int] $Limit = 24
)

$ErrorActionPreference = 'Stop'
if ($Preview -cnotmatch '^https://yomirra-[a-z0-9]+-rzqllhs-projects\.vercel\.app$') {
    throw 'Expected an authorized Yomirra Preview origin'
}

$responsePath = Join-Path ([IO.Path]::GetTempPath()) ('yomirra-preview-' + [guid]::NewGuid().ToString('N') + '.json')
$uuid = '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$records = @()
$attempts = @()
$cohort = @(
    @{ stratum = 'latest'; limit = [Math]::Ceiling($Limit / 2) }
    @{ stratum = 'popular'; limit = [Math]::Floor($Limit / 2) }
)

function Read-Preview([string] $Path) {
    $status = vercel curl $Path --deployment $Preview -- --silent --show-error --max-time 10 --output $responsePath --write-out '%{http_code}' 2>$null
    if ($LASTEXITCODE -ne 0 -or ($status -join '') -ne '200') { return $null }
    try { (Get-Content -LiteralPath $responsePath -Raw | ConvertFrom-Json -ErrorAction Stop).data }
    catch { $null }
}

try {
    foreach ($part in $cohort) {
        if ($part.limit -eq 0) { continue }
        $listing = Read-Preview "/api/sources/mangadex/$($part.stratum)?page=1"
        $selected = 0
        foreach ($work in $listing.mangas) {
            if ($selected -ge $part.limit) { break }
            $id = $work.id
            if ($id -notmatch $uuid -or !$seen.Add($id)) { continue }
            $selected++
            $attempt = [ordered]@{ id = $id; strand = $part.stratum; result = 'unverified-listing' }
            $attempts += $attempt
            if ($work.contentRating -ne 'safe') { continue }

            $detail = Read-Preview "/api/sources/mangadex/manga/$id"
            if ($detail.id -ne $id -or $detail.contentRating -ne 'safe') {
                $attempt.result = 'unverified-detail'
                continue
            }

            $feed = Read-Preview "/api/sources/mangadex/manga/$id/chapters"
            $release = $feed | Where-Object {
                $_.mangaId -eq $id -and $_.id -match $uuid -and $_.pageCount -gt 0 -and
                $_.isLocked -eq $false -and $_.language -in @('en', 'id')
            } | Sort-Object date -Descending | Select-Object -First 1
            $chapters = @()
            if ($release) {
                $manifest = Read-Preview "/api/sources/mangadex/manga/$id/chapters/$($release.id)/pages"
                if ($manifest.chapterId -eq $release.id -and $manifest.pages -is [array] -and
                    @($manifest.pages | Where-Object { $_.url -is [string] -and $_.url.Trim() }).Count -gt 0) {
                    $chapters += [ordered]@{
                        id = $release.id; mangaId = $id; language = $release.language; date = $release.date
                        chapterNumber = $release.chapterNumber; pageCount = $release.pageCount
                    }
                }
            }
            $attempt.result = if ($chapters.Count) { 'readable' } else { 'no-verified-pages' }
            $records += [ordered]@{
                id = $id; strand = $part.stratum; title = $detail.title; format = $detail.format
                status = $detail.status; contentRating = $detail.contentRating
                aliases = @($detail.alternativeTitles | Where-Object { $_ }); author = $detail.author
                genres = @($detail.genres | Where-Object { $_ }); chapters = $chapters
            }
        }
        for (; $selected -lt $part.limit; $selected++) {
            $attempts += [ordered]@{ strand = $part.stratum; result = 'no-additional-listing-record' }
        }
    }

    [ordered]@{
        preview = $Preview; provider = 'mangadex'; observedAt = [datetime]::UtcNow.ToString('o')
        attempts = $attempts; records = $records
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Out -Encoding utf8
    [ordered]@{
        sample = $attempts.Count; verifiedMetadata = $records.Count
        readable = @($attempts | Where-Object { $_.result -eq 'readable' }).Count
    } | ConvertTo-Json -Compress
} finally {
    if (Test-Path -LiteralPath $responsePath) { Remove-Item -LiteralPath $responsePath }
}
