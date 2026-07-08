$ErrorActionPreference = 'Stop'

function Esc($s) {
    if ($null -eq $s) { return '' }
    return ($s -replace '&', '&amp;' -replace '<', '&lt;' -replace '>', '&gt;')
}

# Landscape usable ~14400 dxa
$colW = @(2600, 1500, 2600, 2400, 5300)
$headers = @('MongoDB source field (notifications_as)', 'Mongo type (as extracted)', 'PostgreSQL source field (comms.notifications)', 'PG type (physicalType)', 'Change / note')

# Cosmos source extracts everything as String/Boolean (schemaless; structs+arrays stringified).
# Postgres source is strongly typed. Rows: Mongo field, Mongo type, PG field, PG type, note, statusColorKey
$rows = @(
@('_id', 'String', 'cosmos_id', 'character varying', 'RENAMED. The Mongo ObjectId is now carried as cosmos_id. Its primary-key role moves to the new id column.', 'rename'),
@('(not in extract)', '-', 'id', 'uuid (Guid)', 'NEW. Postgres surrogate primary key (gen_random_uuid). No Mongo equivalent.', 'new'),
@('title', 'String', 'title', 'text', 'SAME. Unchanged semantics.', 'same'),
@('content', 'String', 'content', 'text', 'SAME. Unchanged semantics.', 'same'),
@('received_at', 'String', 'received_at', 'timestamp with time zone', 'TYPE CHANGE. Mongo extract pulled it as a String; Postgres exposes a real TIMESTAMPTZ. Downstream date parsing/format differs; also now the partition key (NOT NULL).', 'type'),
@('patient_obj', 'String (struct stringified)', 'patient_id', 'integer', 'SPLIT (1 of 2). patient_obj.Id is surfaced as a typed integer column.', 'split'),
@('patient_obj', 'String (struct stringified)', 'patient_context', 'jsonb', 'SPLIT (2 of 2). Full object is now real JSONB (was a stringified blob). Stores patient PHI verbatim - governance sign-off needed before it lands in the Lakehouse.', 'split'),
@('distro_email', 'String', 'distro_email', 'character varying', 'SAME.', 'same'),
@('distro_name', 'String', 'distro_name', 'character varying', 'SAME.', 'same'),
@('recruiter_email', 'String', 'recruiter_email', 'character varying', 'SAME.', 'same'),
@('is_read', 'Boolean', 'is_read', 'boolean', 'SAME.', 'same'),
@('type', 'String', 'type', 'character varying', 'SAME.', 'same'),
@('communication_type', 'String', 'communication_type', 'character varying', 'SAME.', 'same'),
@('data', 'String (struct stringified)', 'data', 'jsonb', 'TYPE CHANGE. Was a stringified struct; now real JSONB. Parse as JSON, not a string blob.', 'type'),
@('distro_members', 'String (array stringified)', '(not in extract)', '-', 'REMOVED from this source. Normalized into child table comms.notification_distro_members; per-member is_read lives only there. Needs its own Copy activity to reproduce.', 'removed'),
@('sender_id', 'String', 'sender_id', 'character varying', 'SAME.', 'same'),
@('pKey', 'String', 'p_key', 'character varying', 'RENAMED to snake_case. Always a string now.', 'rename'),
@('(not in extract)', '-', 'from_data', 'jsonb', 'NEW in extract. Mongo "from" object was not pulled by the old extract; PG exposes it as from_data JSONB ("from" is a SQL reserved word).', 'new'),
@('(not in extract)', '-', 'updated_at', 'timestamp with time zone', 'NEW in extract. Mongo had updated_at as epoch-ms Number but the old extract did not pull it. NOTE: PG source maps it as TIMESTAMPTZ here (not BIGINT).', 'new'),
@('(not in extract)', '-', 'created_at', 'timestamp with time zone', 'NEW. Did not exist in Mongo at all; added in Postgres (default NOW()).', 'new'),
@('(not in extract)', '-', 'call_sid', 'character varying', 'NEW dedicated column. IMPLEMENTATION NOTE: kept TOP-LEVEL in the actual PG table - contrary to the design doc that said call_sid would be folded into data JSONB (#19646). Confirm with the team which is authoritative.', 'flag'),
@('(not in extract)', '-', 'recording_url', 'text', 'NEW dedicated column. Also kept top-level, not inside data JSONB - same design-vs-implementation discrepancy as call_sid.', 'flag')
)

function Cell($text, $w, $bold, $fill) {
    $shd = ''
    if ($fill) { $shd = "<w:shd w:val=`"clear`" w:color=`"auto`" w:fill=`"$fill`"/>" }
    $rpr = ''
    if ($bold) { $rpr = '<w:rPr><w:b/></w:rPr>' }
    $ppr = '<w:pPr><w:spacing w:after="20"/></w:pPr>'
    return "<w:tc><w:tcPr><w:tcW w:w=`"$w`" w:type=`"dxa`"/>$shd</w:tcPr><w:p>$ppr<w:r>$rpr<w:t xml:space=`"preserve`">$(Esc $text)</w:t></w:r></w:p></w:tc>"
}

$grid = ''
foreach ($w in $colW) { $grid += "<w:gridCol w:w=`"$w`"/>" }

$tbl = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="14400" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:left w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:right w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="999999"/></w:tblBorders></w:tblPr>'
$tbl += "<w:tblGrid>$grid</w:tblGrid>"

$hr = '<w:tr><w:trPr><w:tblHeader/></w:trPr>'
for ($i = 0; $i -lt $headers.Count; $i++) { $hr += Cell $headers[$i] $colW[$i] $true 'D9E2F3' }
$hr += '</w:tr>'
$tbl += $hr

$fillMap = @{ 'same'=$null; 'rename'='FFF2CC'; 'type'='FFF2CC'; 'split'='FCE4D6'; 'new'='E2EFDA'; 'removed'='FCE4D6'; 'flag'='FFD9D9' }

foreach ($r in $rows) {
    $key = $r[5]
    $rowFill = $fillMap[$key]
    $tr = '<w:tr>'
    for ($i = 0; $i -lt 5; $i++) {
        $cellFill = $null
        if ($i -eq 4) { $cellFill = $rowFill }
        $tr += Cell $r[$i] $colW[$i] $false $cellFill
    }
    $tr += '</w:tr>'
    $tbl += $tr
}
$tbl += '</w:tbl>'

function Para($text, $style, $bold) {
    $ppr = ''
    if ($style) { $ppr = "<w:pPr><w:pStyle w:val=`"$style`"/></w:pPr>" }
    $rpr = ''
    if ($bold) { $rpr = '<w:rPr><w:b/></w:rPr>' }
    return "<w:p>$ppr<w:r>$rpr<w:t xml:space=`"preserve`">$(Esc $text)</w:t></w:r></w:p>"
}

$body = ''
$body += Para 'Notifications Source Schema - MongoDB (Cosmos) vs PostgreSQL' 'Heading1' $false
$body += Para 'Field-level comparison of the SOURCE side only. Mongo = Cosmos collection notifications_as (CosmosDbMongoDbApiSource). Postgres = comms.notifications (AzurePostgreSqlSource). Lakehouse sink columns are out of scope.' $null $false
$body += Para 'Mongo extract pulls 15 fields, all typed String/Boolean (schemaless; structs and arrays forced to string via treatStructAsString / treatArrayAsString). Postgres extract pulls 21 strongly-typed columns (uuid, integer, jsonb, boolean, timestamptz).' $null $false
$body += $tbl
$body += Para '' $null $false
$body += Para 'Summary' 'Heading2' $false
$body += Para 'Field count: Mongo 15 -> Postgres 21 (net +6).' $null $false
$body += Para 'Renamed: _id -> cosmos_id; pKey -> p_key.' $null $false
$body += Para 'Split: patient_obj -> patient_id (integer) + patient_context (jsonb).' $null $false
$body += Para 'Removed from this source: distro_members (now child table comms.notification_distro_members).' $null $false
$body += Para 'Added in Postgres: id, from_data, updated_at, created_at, call_sid, recording_url.' $null $false
$body += Para 'Type fidelity: every Mongo field arrives as String/Boolean; Postgres preserves real types. Biggest impact is received_at (String -> TIMESTAMPTZ) and data / patient_context (stringified -> JSONB).' $null $false
$body += Para 'Watch item: call_sid and recording_url are dedicated top-level columns in the real PG table, NOT folded into data JSONB as the migration design doc stated. Confirm which is authoritative before consumers rely on either shape.' $null $false

$sectPr = '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'

$document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
$body + $sectPr + '</w:body></w:document>'

$styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
'<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="18"/></w:rPr></w:style>' +
'<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
'<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>' +
'<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>' +
'</w:styles>'

$contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
'<Default Extension="xml" ContentType="application/xml"/>' +
'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
'<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
'</Types>'

$rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
'</Relationships>'

$docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
'</Relationships>'

$work = Join-Path $env:TEMP 'docx_build_cmp'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Path $work | Out-Null
New-Item -ItemType Directory -Path (Join-Path $work 'word') | Out-Null

$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $work 'ContentTypes.xml'), $contentTypes, $utf8)
[System.IO.File]::WriteAllText((Join-Path $work 'rels.xml'), $rels, $utf8)
[System.IO.File]::WriteAllText((Join-Path $work 'word\document.xml'), $document, $utf8)
[System.IO.File]::WriteAllText((Join-Path $work 'word\styles.xml'), $styles, $utf8)
[System.IO.File]::WriteAllText((Join-Path $work 'word\document.xml.rels'), $docRels, $utf8)

$out = 'C:\Users\zeeshan.sajid_dmclin\Desktop\notification_as\notifications-mongo-vs-postgres-source-comparison.docx'
if (Test-Path $out) { Remove-Item -Force $out }
Add-Type -AssemblyName System.IO.Compression
$fs = [System.IO.File]::Open($out, [System.IO.FileMode]::Create)
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
$pairs = @(
  @('ContentTypes.xml', '[Content_Types].xml'),
  @('rels.xml', '_rels/.rels'),
  @('word\document.xml', 'word/document.xml'),
  @('word\styles.xml', 'word/styles.xml'),
  @('word\document.xml.rels', 'word/_rels/document.xml.rels')
)
foreach ($p in $pairs) {
  $entry = $zip.CreateEntry($p[1], [System.IO.Compression.CompressionLevel]::Optimal)
  $es = $entry.Open()
  $bytes = [System.IO.File]::ReadAllBytes((Join-Path $work $p[0]))
  $es.Write($bytes, 0, $bytes.Length); $es.Close()
}
$zip.Dispose(); $fs.Close()
Remove-Item -Recurse -Force $work

# validate
$z = [System.IO.Compression.ZipFile]::OpenRead($out)
$e = $z.Entries | Where-Object { $_.FullName -eq 'word/document.xml' }
$r = New-Object System.IO.StreamReader($e.Open())
$xml = $r.ReadToEnd(); $r.Close(); $z.Dispose()
$doc = New-Object System.Xml.XmlDocument
$doc.LoadXml($xml)
$ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
$ns.AddNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main')
Write-Output ("Created: $out")
Write-Output ("Size: " + (Get-Item $out).Length + " bytes")
Write-Output ("Table rows incl header: " + $doc.SelectNodes('//w:tbl/w:tr', $ns).Count)
