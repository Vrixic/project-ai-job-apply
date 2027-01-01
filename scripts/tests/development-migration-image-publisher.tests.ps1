$ErrorActionPreference = "Stop"

$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
. (Join-Path $repositoryRoot "scripts/lib/terraform-toolchain.ps1")
. (Join-Path $repositoryRoot "scripts/lib/migration-image-scan-gate.ps1")
$publisherPath = Join-Path $repositoryRoot "scripts\publish-development-migration-image.ps1"
$source = Get-Content -LiteralPath $publisherPath -Raw
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
if (@($errors).Count -ne 0) { throw "The development migration image publisher did not parse." }

foreach ($functionName in @(
    "Get-OptionalProperty", "Get-FileSha256", "Get-TextSha256",
    "Get-DockerBuildxPluginPath",
    "ConvertTo-CanonicalUtcWholeSecond", "ConvertFrom-PublicationReceiptJson",
    "Resolve-OperatorPath", "Resolve-DockerAuthDirectory", "Write-JsonFile",
    "Invoke-AwsScanJson",
    "Assert-RepositoryShape", "Resolve-OciBlobPath", "Get-OciLayoutIdentity",
    "Assert-DeterministicOciIdentity", "Assert-RemoteOciImage", "Assert-PlatformHandoff",
    "Assert-ExactPropertySet", "Test-CanonicalUtcTimestamp", "Get-CanonicalReceiptPropertyNames",
    "Assert-ResumablePublicationReceipt", "Resolve-PublicationResumeMode", "Assert-PublicationReceipt",
    "Invoke-LocalMigrationImageBuild"
  )) {
  $functions = @($ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $functionName
      }, $true))
  if ($functions.Count -ne 1) { throw "$functionName must be defined exactly once." }
  Invoke-Expression $functions[0].Extent.Text
}

$terraformDirectory = Join-Path $repositoryRoot 'infrastructure/terraform/environments/development'
$operatorRoot = Join-Path $terraformDirectory '.terraform/development-migration-image'
$authFixture = Join-Path $operatorRoot ('docker-auth-' + ('a' * 32))
if ((Resolve-DockerAuthDirectory $authFixture) -cne [IO.Path]::GetFullPath($authFixture)) { throw 'Exact generated Docker auth path rejected.' }
foreach ($badPath in @($repositoryRoot, $operatorRoot, (Join-Path $operatorRoot 'docker-auth'),
    (Join-Path $operatorRoot ('docker-auth-' + ('a' * 31))), (Join-Path $authFixture 'nested'),
    (Join-Path $operatorRoot '../docker-auth-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))) {
  try { $null = Resolve-DockerAuthDirectory $badPath; throw 'Unsafe Docker auth path accepted.' }
  catch { if ($_.Exception.Message -ceq 'Unsafe Docker auth path accepted.') { throw } }
}

$account = "123456789012"
$region = "us-east-2"
$repositoryName = "ai-job-apply/migration"
$repositoryUri = "$account.dkr.ecr.$region.amazonaws.com/$repositoryName"
$repositoryArn = "arn:aws:ecr:$region`:$account`:repository/$repositoryName"
$kmsArn = "arn:aws:kms:$region`:$account`:key/11111111-2222-3333-4444-555555555555"
$repository = [pscustomobject]@{
  repositoryName = $repositoryName; repositoryUri = $repositoryUri; repositoryArn = $repositoryArn
  registryId = $account; imageTagMutability = "IMMUTABLE"
  imageScanningConfiguration = [pscustomobject]@{ scanOnPush = $true }
  encryptionConfiguration = [pscustomobject]@{ encryptionType = "KMS"; kmsKey = $kmsArn }
}
$null = Assert-RepositoryShape -Repository $repository -ExpectedName $repositoryName `
  -ExpectedUri $repositoryUri -ExpectedArn $repositoryArn -ExpectedAccount $account `
  -ExpectedRegion $region -ExpectedKmsArn $kmsArn
foreach ($mutation in @(
    @{ property = "imageTagMutability"; value = "MUTABLE" },
    @{ property = "registryId"; value = "999999999999" },
    @{ property = "imageScanningConfiguration"; value = [pscustomobject]@{ scanOnPush = $false } }
  )) {
  $copy = $repository | Select-Object *; $copy.($mutation.property) = $mutation.value
  try { $null = Assert-RepositoryShape -Repository $copy -ExpectedName $repositoryName -ExpectedUri $repositoryUri -ExpectedArn $repositoryArn -ExpectedAccount $account -ExpectedRegion $region -ExpectedKmsArn $kmsArn; throw "bad repository accepted" } catch { if ($_.Exception.Message -eq "bad repository accepted") { throw } }
}

$sourceSha = "a" * 40
$created = "2026-08-13T12:00:00Z"
$layoutRoot = Join-Path ([IO.Path]::GetTempPath()) ("migration-oci-tests-{0}" -f [guid]::NewGuid().ToString("N"))
function New-TestLayout {
  param([Parameter(Mandatory)][string]$Path, [string]$Os = "linux", [string]$Architecture = "amd64", [int]$PlatformCount = 1, [string]$Revision = $sourceSha)
  $blobRoot = Join-Path $Path "blobs\sha256"
  $null = New-Item -ItemType Directory -Path $blobRoot -Force
  [IO.File]::WriteAllText((Join-Path $Path "oci-layout"), '{"imageLayoutVersion":"1.0.0"}', [Text.UTF8Encoding]::new($false))
  $layerBytes = [Text.Encoding]::UTF8.GetBytes("compressed-layer")
  $layerHash = (Get-TextSha256 -Value "compressed-layer")
  [IO.File]::WriteAllBytes((Join-Path $blobRoot $layerHash), $layerBytes)
  $layerDigest = "sha256:$layerHash"
  $diffId = "sha256:" + ("d" * 64)
  $configObject = [ordered]@{
    created = $created; architecture = "amd64"; os = "linux"
    config = [ordered]@{
      User = "65532:65532"; WorkingDir = "/migration"; Entrypoint = @("/usr/local/bin/node")
      Cmd = @("runner/dist/src/main.js")
      Labels = [ordered]@{
        "org.opencontainers.image.revision" = $Revision
        "org.opencontainers.image.created" = $created
        "org.opencontainers.image.title" = "ai-job-apply-migration"
      }
    }
    rootfs = [ordered]@{ type = "layers"; diff_ids = @($diffId) }
  }
  $configJson = $configObject | ConvertTo-Json -Depth 20 -Compress
  $configHash = Get-TextSha256 -Value $configJson
  [IO.File]::WriteAllText((Join-Path $blobRoot $configHash), $configJson, [Text.UTF8Encoding]::new($false))
  $manifestObject = [ordered]@{
    schemaVersion = 2; mediaType = "application/vnd.oci.image.manifest.v1+json"
    config = [ordered]@{ mediaType = "application/vnd.oci.image.config.v1+json"; digest = "sha256:$configHash"; size = [Text.Encoding]::UTF8.GetByteCount($configJson) }
    layers = @([ordered]@{ mediaType = "application/vnd.oci.image.layer.v1.tar+gzip"; digest = $layerDigest; size = $layerBytes.Length })
  }
  $manifestJson = $manifestObject | ConvertTo-Json -Depth 20 -Compress
  $manifestHash = Get-TextSha256 -Value $manifestJson
  [IO.File]::WriteAllText((Join-Path $blobRoot $manifestHash), $manifestJson, [Text.UTF8Encoding]::new($false))
  $descriptors = @()
  for ($index = 0; $index -lt $PlatformCount; $index++) {
    $descriptors += [ordered]@{
      mediaType = "application/vnd.oci.image.manifest.v1+json"; digest = "sha256:$manifestHash"
      size = [Text.Encoding]::UTF8.GetByteCount($manifestJson); platform = [ordered]@{ architecture = $Architecture; os = $Os }
    }
  }
  $indexJson = ([ordered]@{ schemaVersion = 2; mediaType = "application/vnd.oci.image.index.v1+json"; manifests = $descriptors } | ConvertTo-Json -Depth 20 -Compress)
  $indexHash = Get-TextSha256 -Value $indexJson
  [IO.File]::WriteAllText((Join-Path $blobRoot $indexHash), $indexJson, [Text.UTF8Encoding]::new($false))
  $outerJson = ([ordered]@{
      schemaVersion = 2; mediaType = "application/vnd.oci.image.index.v1+json"
      manifests = @([ordered]@{ mediaType = "application/vnd.oci.image.index.v1+json"; digest = "sha256:$indexHash"; size = [Text.Encoding]::UTF8.GetByteCount($indexJson) })
    } | ConvertTo-Json -Depth 20 -Compress)
  [IO.File]::WriteAllText((Join-Path $Path "index.json"), $outerJson, [Text.UTF8Encoding]::new($false))
  return [pscustomobject]@{ IndexJson = $indexJson; IndexDigest = "sha256:$indexHash"; ManifestJson = $manifestJson; ManifestDigest = "sha256:$manifestHash"; ConfigDigest = "sha256:$configHash"; LayerDigest = $layerDigest }
}

try {
  $canonicalPath = Join-Path $layoutRoot "canonical"
  $fixture = New-TestLayout -Path $canonicalPath
  $identity = Get-OciLayoutIdentity -LayoutPath $canonicalPath -ExpectedSourceSha $sourceSha -ExpectedCreated $created
  if ($identity.IndexDigest -cne $fixture.IndexDigest -or $identity.PlatformDigest -cne $fixture.ManifestDigest -or $identity.ConfigDigest -cne $fixture.ConfigDigest) { throw "canonical OCI identity rejected" }
  $null = Assert-DeterministicOciIdentity -First $identity -Second $identity
  foreach ($case in @(
      @{ name = "wrong-os"; os = "windows"; arch = "amd64"; count = 1 },
      @{ name = "wrong-arch"; os = "linux"; arch = "arm64"; count = 1 },
      @{ name = "missing-platform"; os = "linux"; arch = "amd64"; count = 0 },
      @{ name = "extra-platform"; os = "linux"; arch = "amd64"; count = 2 }
    )) {
    $path = Join-Path $layoutRoot $case.name; $null = New-TestLayout -Path $path -Os $case.os -Architecture $case.arch -PlatformCount $case.count
    try { $null = Get-OciLayoutIdentity -LayoutPath $path -ExpectedSourceSha $sourceSha -ExpectedCreated $created; throw "mutated platform accepted" } catch { if ($_.Exception.Message -eq "mutated platform accepted") { throw } }
  }
  $wrongLabelPath = Join-Path $layoutRoot "wrong-label"
  $null = New-TestLayout -Path $wrongLabelPath -Revision ("e" * 40)
  try { $null = Get-OciLayoutIdentity -LayoutPath $wrongLabelPath -ExpectedSourceSha $sourceSha -ExpectedCreated $created; throw "wrong source label accepted" } catch { if ($_.Exception.Message -eq "wrong source label accepted") { throw } }
  $nondeterministic = $identity | Select-Object *; $nondeterministic.ConfigDigest = "sha256:" + ("9" * 64)
  try { $null = Assert-DeterministicOciIdentity -First $identity -Second $nondeterministic; throw "nondeterminism accepted" } catch { if ($_.Exception.Message -eq "nondeterminism accepted") { throw } }

  $indexDetail = [pscustomobject]@{ imageDigest = $identity.IndexDigest; imageTags = @($sourceSha) }
  $indexImage = [pscustomobject]@{ imageId = [pscustomobject]@{ imageDigest = $identity.IndexDigest }; imageManifest = $fixture.IndexJson }
  $platformImage = [pscustomobject]@{ imageId = [pscustomobject]@{ imageDigest = $identity.PlatformDigest }; imageManifest = $fixture.ManifestJson }
  $scan = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "COMPLETE" }; imageScanFindings = [pscustomobject]@{ findingSeverityCounts = [pscustomobject]@{} } }
  $remote = Assert-RemoteOciImage -IndexDetail $indexDetail -IndexImage $indexImage -PlatformImage $platformImage -Scan $scan -ExpectedTag $sourceSha -ExpectedIndexDigest $identity.IndexDigest -ExpectedPlatformDigest $identity.PlatformDigest -ExpectedConfigDigest $identity.ConfigDigest -ExpectedCompressedLayerSetSha256 $identity.CompressedLayerSetSha256
  if ($remote.PlatformDigest -cne $identity.PlatformDigest) { throw "canonical remote OCI rejected" }
  $emptyCountsScan = [pscustomobject]@{
    imageScanStatus = [pscustomobject]@{ status = "COMPLETE" }
    imageScanFindings = [pscustomobject]@{}
  }
  $emptyCountsRemote = Assert-RemoteOciImage -IndexDetail $indexDetail -IndexImage $indexImage `
    -PlatformImage $platformImage -Scan $emptyCountsScan -ExpectedTag $sourceSha `
    -ExpectedIndexDigest $identity.IndexDigest -ExpectedPlatformDigest $identity.PlatformDigest `
    -ExpectedConfigDigest $identity.ConfigDigest `
    -ExpectedCompressedLayerSetSha256 $identity.CompressedLayerSetSha256
  if ($emptyCountsRemote.Critical -ne 0 -or $emptyCountsRemote.High -ne 0) {
    throw "an omitted zero-finding severity map was not accepted"
  }
  # The two accepted Alpine findings (exact id and severity) are the only High/Critical results allowed.
  $acceptedFindings = @(
    [pscustomobject]@{ name = "CVE-2026-4738"; severity = "CRITICAL" },
    [pscustomobject]@{ name = "CVE-2026-107891"; severity = "HIGH" }
  )
  function New-FindingsScan {
    param([hashtable]$Counts, [object[]]$Findings, [switch]$OmitFindings, [switch]$Paginated)
    $envelope = [pscustomobject]@{ findingSeverityCounts = [pscustomobject]$Counts }
    if (-not $OmitFindings) { $envelope | Add-Member -NotePropertyName findings -NotePropertyValue @($Findings) }
    $result = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "COMPLETE" }; imageScanFindings = $envelope }
    if ($Paginated) { $result | Add-Member -NotePropertyName nextToken -NotePropertyValue "more" }
    return $result
  }
  $acceptedScan = New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 1 } -Findings $acceptedFindings
  $acceptedRemote = Assert-RemoteOciImage -IndexDetail $indexDetail -IndexImage $indexImage `
    -PlatformImage $platformImage -Scan $acceptedScan -ExpectedTag $sourceSha `
    -ExpectedIndexDigest $identity.IndexDigest -ExpectedPlatformDigest $identity.PlatformDigest `
    -ExpectedConfigDigest $identity.ConfigDigest `
    -ExpectedCompressedLayerSetSha256 $identity.CompressedLayerSetSha256
  if ($acceptedRemote.Critical -ne 0 -or $acceptedRemote.High -ne 0 -or
      (@($acceptedRemote.AcceptedFindings) -join ",") -cne "CVE-2026-107891,CVE-2026-4738") {
    throw "the two accepted findings were not set aside exactly"
  }
  $null = Assert-PlatformHandoff -BatchImage $platformImage -Identity $identity
  foreach ($mutation in @(
      @{ name = "index-confusion"; index = "sha256:" + ("1" * 64); platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = $scan },
      @{ name = "platform-confusion"; index = $identity.IndexDigest; platform = "sha256:" + ("2" * 64); config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = $scan },
      @{ name = "config-confusion"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = "sha256:" + ("3" * 64); layers = $identity.CompressedLayerSetSha256; scan = $scan },
      @{ name = "layer-confusion"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = "4" * 64; scan = $scan },
      @{ name = "incomplete-scan"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "IN_PROGRESS" }; imageScanFindings = [pscustomobject]@{ findingSeverityCounts = [pscustomobject]@{} } } },
      @{ name = "missing-scan-status"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = [pscustomobject]@{ imageScanFindings = [pscustomobject]@{} } },
      @{ name = "missing-scan-findings"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "COMPLETE" } } },
      @{ name = "vulnerable-scan"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "COMPLETE" }; imageScanFindings = [pscustomobject]@{ findingSeverityCounts = [pscustomobject]@{ HIGH = 1 } } } }
      @{ name = "critical-scan"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = [pscustomobject]@{ imageScanStatus = [pscustomobject]@{ status = "COMPLETE" }; imageScanFindings = [pscustomobject]@{ findingSeverityCounts = [pscustomobject]@{ CRITICAL = 1 } } } }
      @{ name = "accepted-plus-new-high"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 2 } -Findings ($acceptedFindings + [pscustomobject]@{ name = "CVE-2026-9999"; severity = "HIGH" })) },
      @{ name = "accepted-plus-new-critical"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 2; HIGH = 1 } -Findings ($acceptedFindings + [pscustomobject]@{ name = "CVE-2026-9998"; severity = "CRITICAL" })) },
      @{ name = "accepted-id-wrong-severity"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ HIGH = 2 } -Findings @([pscustomobject]@{ name = "CVE-2026-4738"; severity = "HIGH" }, [pscustomobject]@{ name = "CVE-2026-107891"; severity = "HIGH" })) },
      @{ name = "findings-list-incomplete"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 2 } -Findings $acceptedFindings) },
      @{ name = "findings-list-missing"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 1 } -OmitFindings) },
      @{ name = "findings-paginated"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 1 } -Findings $acceptedFindings -Paginated) },
      @{ name = "only-one-accepted-listed"; index = $identity.IndexDigest; platform = $identity.PlatformDigest; config = $identity.ConfigDigest; layers = $identity.CompressedLayerSetSha256; scan = (New-FindingsScan -Counts @{ CRITICAL = 1; HIGH = 1 } -Findings @($acceptedFindings[1], [pscustomobject]@{ name = "CVE-2026-9997"; severity = "CRITICAL" })) }
    )) {
    try { $null = Assert-RemoteOciImage -IndexDetail $indexDetail -IndexImage $indexImage -PlatformImage $platformImage -Scan $mutation.scan -ExpectedTag $sourceSha -ExpectedIndexDigest $mutation.index -ExpectedPlatformDigest $mutation.platform -ExpectedConfigDigest $mutation.config -ExpectedCompressedLayerSetSha256 $mutation.layers; throw "$($mutation.name) accepted" } catch { if ($_.Exception.Message -eq "$($mutation.name) accepted") { throw } }
  }
} finally {
  if (Test-Path -LiteralPath $layoutRoot -PathType Container) { Remove-Item -LiteralPath $layoutRoot -Recurse -Force }
}

$boundary = [pscustomobject]@{ BoundarySha256 = "2" * 64; RepositoryName = $repositoryName; RepositoryUri = $repositoryUri }
$receipt = [pscustomobject]@{
  schemaVersion = 2; kind = "development-migration-image-publication"; environment = "development"; region = $region
  sourceSha = $sourceSha; boundarySha256 = $boundary.BoundarySha256; repositoryName = $repositoryName; repositoryUri = $repositoryUri
  sourceTag = $sourceSha; handoffTag = "$sourceSha-linux-amd64"; platform = "linux/amd64"; created = $created
  indexDigest = $identity.IndexDigest; platformDigest = $identity.PlatformDigest; configDigest = $identity.ConfigDigest
  compressedLayerSetSha256 = $identity.CompressedLayerSetSha256; rootfsDiffIdSetSha256 = $identity.RootfsDiffIdSetSha256
  phase = "verified"; imageUri = "$repositoryUri@$($identity.PlatformDigest)"; scanStatus = "COMPLETE"; criticalFindings = 0; highFindings = 0
  publicationStartedAt = "2026-08-13T20:33:10.2160450+00:00"; publicationCompletedAt = "2026-08-13T20:35:18.8312542+00:00"
}
$null = Assert-PublicationReceipt -Receipt $receipt -Boundary $boundary -ExpectedRegion $region -ExpectedSourceSha $sourceSha -ExpectedCreated $created
$receiptJson = $receipt | ConvertTo-Json -Depth 20
$receiptJsonSha = Get-TextSha256 -Value $receiptJson
$receiptFromJson = ConvertFrom-PublicationReceiptJson -Json $receiptJson
if ($receiptFromJson.created -isnot [string] -or
    $receiptFromJson.publicationStartedAt -isnot [string] -or
    $receiptFromJson.publicationCompletedAt -isnot [string]) {
  throw "Receipt JSON timestamps were not preserved as exact strings."
}
$null = Assert-PublicationReceipt -Receipt $receiptFromJson -Boundary $boundary -ExpectedRegion $region `
  -ExpectedSourceSha $sourceSha -ExpectedCreated $created
if ((Get-TextSha256 -Value $receiptJson) -cne $receiptJsonSha) { throw "Receipt JSON bytes changed during validation." }

foreach ($timestampMutation in @(
    @{ name = "Z publication timestamp"; from = "2026-08-13T20:33:10.2160450+00:00"; to = "2026-08-13T20:33:10.2160450Z" },
    @{ name = "short fractional timestamp"; from = "2026-08-13T20:33:10.2160450+00:00"; to = "2026-08-13T20:33:10.216045+00:00" },
    @{ name = "nonzero offset timestamp"; from = "2026-08-13T20:33:10.2160450+00:00"; to = "2026-08-13T20:33:10.2160450+01:00" },
    @{ name = "completion before start"; from = "2026-08-13T20:35:18.8312542+00:00"; to = "2026-08-13T20:32:18.8312542+00:00" },
    @{ name = "offset created timestamp"; from = $created; to = "2026-08-13T12:00:00+00:00" }
  )) {
  $mutatedJson = $receiptJson.Replace($timestampMutation.from, $timestampMutation.to)
  try {
    $mutatedReceipt = ConvertFrom-PublicationReceiptJson -Json $mutatedJson
    $null = Assert-PublicationReceipt -Receipt $mutatedReceipt -Boundary $boundary -ExpectedRegion $region `
      -ExpectedSourceSha $sourceSha -ExpectedCreated $created
    throw "$($timestampMutation.name) accepted"
  } catch { if ($_.Exception.Message -eq "$($timestampMutation.name) accepted") { throw } }
}
$nonStringTimestampJson = $receiptJson.Replace('"2026-08-13T20:33:10.2160450+00:00"', '123')
try {
  $nonStringTimestampReceipt = ConvertFrom-PublicationReceiptJson -Json $nonStringTimestampJson
  $null = Assert-PublicationReceipt -Receipt $nonStringTimestampReceipt -Boundary $boundary -ExpectedRegion $region `
    -ExpectedSourceSha $sourceSha -ExpectedCreated $created
  throw "non-string publication timestamp accepted"
} catch { if ($_.Exception.Message -eq "non-string publication timestamp accepted") { throw } }
try { $null = ConvertFrom-PublicationReceiptJson -Json ($receiptJson.Substring(0, $receiptJson.Length - 1)); throw "malformed receipt JSON accepted" }
catch { if ($_.Exception.Message -eq "malformed receipt JSON accepted") { throw } }

$utcWholeSecond = [datetime]::SpecifyKind([datetime]"2026-08-13T12:00:00", [DateTimeKind]::Utc)
if ((ConvertTo-CanonicalUtcWholeSecond -Value $utcWholeSecond -Description "test timestamp") -cne $created) {
  throw "UTC whole-second DateTime was not canonicalized."
}
foreach ($badDateTime in @(
    [datetime]::SpecifyKind([datetime]"2026-08-13T12:00:00", [DateTimeKind]::Local),
    [datetime]::SpecifyKind([datetime]"2026-08-13T12:00:00", [DateTimeKind]::Unspecified),
    $utcWholeSecond.AddTicks(1)
  )) {
  try { $null = ConvertTo-CanonicalUtcWholeSecond -Value $badDateTime -Description "test timestamp"; throw "noncanonical DateTime accepted" }
  catch { if ($_.Exception.Message -eq "noncanonical DateTime accepted") { throw } }
}
foreach ($property in @("imageUri", "handoffTag")) {
  $copy = $receipt | Select-Object *
  $copy.$property = if ($property -like "*Sha256") { "5" * 64 } elseif ($property -eq "imageUri") { "$repositoryUri@$($identity.IndexDigest)" } elseif ($property -eq "handoffTag") { "wrong" } else { "sha256:" + ("5" * 64) }
  try { $null = Assert-PublicationReceipt -Receipt $copy -Boundary $boundary -ExpectedRegion $region -ExpectedSourceSha $sourceSha -ExpectedCreated $created; throw "tampered $property accepted" } catch { if ($_.Exception.Message -eq "tampered $property accepted") { throw } }
}

$publishing = $receipt | Select-Object *
$publishing.phase = "publishing"; $publishing.imageUri = ""; $publishing.scanStatus = ""
$publishing.criticalFindings = -1; $publishing.highFindings = -1; $publishing.publicationCompletedAt = ""
foreach ($case in @(
    @{ index = $false; platform = $false; receipt = $false; value = $null; mode = "new-publication" },
    @{ index = $false; platform = $false; receipt = $true; value = $publishing; mode = "resume-push" },
    @{ index = $false; platform = $true; receipt = $true; value = $publishing; mode = "resume-index" },
    @{ index = $true; platform = $true; receipt = $true; value = $publishing; mode = "resume-readback" }
  )) {
  $mode = Resolve-PublicationResumeMode -RemoteIndexExists $case.index -RemotePlatformExists $case.platform -ReceiptExists $case.receipt -Receipt $case.value -Expected $publishing
  if ($mode -cne $case.mode) { throw "recovery mode mismatch" }
}
foreach ($bad in @(
    @{ index = $true; platform = $false; receipt = $true; value = $publishing },
    @{ index = $true; platform = $true; receipt = $false; value = $null },
    @{ index = $false; platform = $true; receipt = $false; value = $null },
    @{ index = $false; platform = $false; receipt = $true; value = ($receipt | Select-Object *) }
  )) {
  try { $null = Resolve-PublicationResumeMode -RemoteIndexExists $bad.index -RemotePlatformExists $bad.platform -ReceiptExists $bad.receipt -Receipt $bad.value -Expected $publishing; throw "unsafe recovery accepted" } catch { if ($_.Exception.Message -eq "unsafe recovery accepted") { throw } }
}

$v1 = $publishing | Select-Object *; $v1.schemaVersion = 1
try { $null = Resolve-PublicationResumeMode -RemoteIndexExists $false -RemotePlatformExists $false -ReceiptExists $true -Receipt $v1 -Expected $publishing; throw "v1 receipt accepted" } catch { if ($_.Exception.Message -eq "v1 receipt accepted") { throw } }

$terraformDirectory = [IO.Path]::GetFullPath((Join-Path $repositoryRoot "infrastructure\terraform\environments\development"))
$terraformRoot = [IO.Path]::GetFullPath((Join-Path $terraformDirectory ".terraform"))
$operatorRoot = Join-Path $terraformRoot "development-migration-image"
$expectedPath = [IO.Path]::GetFullPath((Join-Path $operatorRoot "receipt-test.json"))
if ((Resolve-OperatorPath -Candidate ".terraform\development-migration-image\receipt-test.json") -cne $expectedPath) { throw "operator path rejected" }
try { $null = Resolve-OperatorPath -Candidate "..\outside.json"; throw "traversal accepted" } catch { if ($_.Exception.Message -eq "traversal accepted") { throw } }

$atomicRoot = Join-Path ([IO.Path]::GetTempPath()) ("migration-publisher-atomic-{0}" -f [guid]::NewGuid().ToString("N"))
$atomicPath = Join-Path $atomicRoot "receipt.json"
try {
  $null = New-Item -ItemType Directory -Path $atomicRoot
  [IO.File]::WriteAllText($atomicPath, '{"phase":"publishing"}', [Text.UTF8Encoding]::new($false))
  $locked = [IO.File]::Open($atomicPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
  try {
    if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
      try { Write-JsonFile -Path $atomicPath -Value ([ordered]@{ phase = "verified" }) -AllowReplace; throw "locked replacement accepted" }
      catch { if ($_.Exception.Message -eq "locked replacement accepted") { throw } }
    } else {
      Write-JsonFile -Path $atomicPath -Value ([ordered]@{ phase = "verified" }) -AllowReplace
      $buffer = [byte[]]::new($locked.Length)
      if ($locked.Read($buffer, 0, $buffer.Length) -ne $buffer.Length -or
        [Text.Encoding]::UTF8.GetString($buffer) -cne '{"phase":"publishing"}') {
        throw "atomic replacement changed the open original file"
      }
    }
  } finally { $locked.Dispose() }
  if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT -and
    (Get-Content -LiteralPath $atomicPath -Raw) -cne '{"phase":"publishing"}') {
    throw "failed finalization damaged receipt"
  }
  Write-JsonFile -Path $atomicPath -Value ([ordered]@{ phase = "verified" }) -AllowReplace
  if ([string](Get-Content -LiteralPath $atomicPath -Raw | ConvertFrom-Json).phase -cne "verified") { throw "atomic finalization failed" }
} finally {
  if (Test-Path -LiteralPath $atomicRoot -PathType Container) { Remove-Item -LiteralPath $atomicRoot -Recurse -Force }
}

foreach ($required in @(
    '[ValidateSet("LocalBuild", "Status", "Publish", "Verify")]',
    '$requiresCloud = $Action -ne "LocalBuild"', 'AwsContacted            = $false',
    'VulnerabilityScanRun    = $false', 'pnpm contracts:generate',
    'pnpm turbo run test', '--filter=@ai-job-apply/database-migrations',
    '--provenance=false', '--sbom=false', 'rewrite-timestamp=true', 'SOURCE_DATE_EPOCH=$commitEpoch',
    'Get-OciLayoutIdentity', 'Assert-DeterministicOciIdentity', 'Assert-PlatformHandoff',
    '(?:Image)?ScanNotFoundException',
    'oci-layout://', '--network none', '--read-only', '--cap-drop ALL', 'migration-runtime-smoke:ok',
    'profile/dist/src/run-private-feature-acceptance.js',
    'profile/migrations/0007_candidate_rights_export_null_omission.sql',
    'profile/migrations/0008_ugc_contribution_consents.sql',
    'profile/migrations/0009_ugc_contribution_consent_candidate_rights.sql',
    'profile/migrations/0010_restricted_answer_vault.sql',
    'jobs/dist/src/search-acceptance.js', 'jobs/dist/src/run-search-acceptance.js',
    'documents/dist/src/run-document-processing-acceptance.js',
    'matching/dist/src/run-private-feature-acceptance.js',
    'runner/dist/src/restore-verifier-cli.js', 'runner/restore-manifest.v1.json',
    'jobs/migrations/0009_provider_ingestion_sources.sql',
    'jobs/migrations/0010_public_job_truth_fields.sql',
    'jobs/migrations/0011_positive_source_withdrawal.sql',
    'jobs/migrations/0012_candidate_rights.sql',
    'jobs/migrations/0013_public_job_sitemap.sql',
    'jobs/migrations/0014_job_contribution_intake.sql',
    'jobs/migrations/0015_source_revalidation_lifecycle.sql',
    'jobs/migrations/0016_job_contribution_candidate_rights.sql',
    'jobs/migrations/0017_job_contribution_processing.sql',
    'jobs/migrations/0018_job_contribution_processing_delivery.sql',
    'jobs/migrations/0019_job_contribution_provider_publication.sql',
    'jobs/migrations/0020_contribution_trust_reprocessing.sql',
    'jobs/migrations/0021_development_contribution_operation_lease.sql',
    'jobs/migrations/0022_development_contribution_provider_leases.sql',
    'jobs/migrations/0023_contribution_verification_refresh.sql',
    'jobs/migrations/0024_contribution_appeal_restoration.sql',
    'jobs/migrations/0025_job_report_retention.sql',
    'jobs/migrations/0026_moderation_case_retention.sql',
    'jobs/migrations/0027_candidate_report_export_status.sql',
    'jobs/migrations/0028_workday_job_contributions.sql',
    'jobs/migrations/0029_contribution_automatic_rejection.sql',
    'jobs/migrations/0030_trust_accepted_contributed_page.sql',
    'jobs/migrations/0031_shared_job_safety.sql',
    'jobs/migrations/0032_catalog_delisting.sql',
    'jobs/migrations/0033_website_job_contributions.sql',
    'jobs/migrations/0034_suggested_departments.sql',
    'jobs/migrations/0035_job_skills.sql',
    'matching/migrations/0003_private_saved_page_captures.sql',
    'trust/dist/src/migrate.js',
    'trust/migrations/0001_ugc_trust_foundation.sql',
    'trust/migrations/0002_candidate_rights.sql',
    'trust/migrations/0003_decision_signals.sql',
    'trust/migrations/0004_accepted_independent_evidence.sql',
    'trust/migrations/0005_development_test_removal.sql',
    'trust/migrations/0006_reviewer_checked_public_page.sql',
    'trust/migrations/0007_automated_review.sql',
  'applications/dist/src/migrate.js',
  'applications/migrations/0001_applications_foundation.sql',
  'applications/migrations/0002_candidate_rights.sql',
  'applications/migrations/0003_manual_submission.sql',
    'applications/dist/src/migrate.js',
    'applications/migrations/0001_applications_foundation.sql',
    'applications/migrations/0002_candidate_rights.sql',
    'applications/migrations/0003_manual_submission.sql',
    'profile,jobs,documents,matching,billing,trust,applications,notifications',
    'notifications/migrations/0001_inbox_and_preferences.sql',
    'notifications/migrations/0002_candidate_rights.sql',
    'notifications/migrations/0003_delivery.sql',
    'notifications:["0001_inbox_and_preferences.sql","0002_candidate_rights.sql","0003_delivery.sql"]',
    'matching:["0001_saved_jobs.sql","0002_candidate_rights.sql","0003_private_saved_page_captures.sql"]',
    'billing:["0001_entitlement_projection.sql","0002_candidate_rights.sql","0003_metered_usage.sql"]',
    'profile:["0001_foundation.sql","0002_serverless_outbox.sql","0003_retire_legacy_dispatch.sql","0004_profile_fact_versions.sql","0005_resume_fact_proposals.sql","0006_candidate_rights.sql","0007_candidate_rights_export_null_omission.sql","0008_ugc_contribution_consents.sql","0009_ugc_contribution_consent_candidate_rights.sql","0010_restricted_answer_vault.sql","0011_active_candidate_lease.sql","0012_profile_sections.sql","0013_profile_sections_candidate_rights.sql","0014_retire_profile_facts.sql","0015_profile_personal_pronouns_languages.sql"]',
    'documents:["0001_resume_intake.sql","0002_resume_processing.sql","0003_candidate_rights.sql","0004_resume_deletion.sql","0005_resume_purge.sql","0006_cover_letters.sql","0007_cover_letter_work_authorizations.sql","0008_cover_letter_provider_responses.sql","0009_cover_letter_provider_failure.sql","0010_temporary_material_completion.sql","0011_native_material_allocations.sql","0012_native_material_launch_claim.sql","0013_native_material_ready.sql","0014_native_resume_generations.sql","0015_native_resume_observation.sql","0016_native_application_disposal.sql","0017_native_resume_launch_rejection.sql","0018_native_resume_legacy_launch_rejection.sql","0019_native_resume_purge_seals_epoch.sql","0020_resume_purge_reports_native_blockers.sql","0021_resume_purge_settles_absent_native_task.sql","0022_cover_letter_joins_bound_resume.sql","0023_cover_letter_refused_launch_and_retry.sql"]',
    'trust:["0001_ugc_trust_foundation.sql","0002_candidate_rights.sql","0003_decision_signals.sql","0004_accepted_independent_evidence.sql","0005_development_test_removal.sql","0006_reviewer_checked_public_page.sql","0007_automated_review.sql"],applications:["0001_applications_foundation.sql","0002_candidate_rights.sql","0003_manual_submission.sql","0004_packet_preparation.sql","0005_preparation_dispatch.sql","0006_vault_approval_binding.sql","0007_document_field_hashes.sql","0008_temporary_material_bindings.sql","0009_restricted_packet_values.sql","0010_native_resume_requests.sql","0011_native_resume_execution_receipts.sql","0012_native_resume_execution_observation.sql","0013_native_material_withdrawals.sql","0014_native_material_cleanup_queue.sql","0015_legacy_receipt_archive.sql","0016_cover_letter_bedrock_notice.sql","0017_resume_refused_while_cover_letter_active.sql","0018_application_job_copy.sql"]',
    'contributor.migrations.map(x=>`${x.version}.sql`).sort().join(",")!==names.join(",")',
    'createHash("sha256").update(bytes).digest("hex")!==migration.checksum',
    'manifest.manifestId!=="d3-application-lifecycle-profile-jobs-documents-matching-billing-trust-applications-v1"',
    'manifest.contributors.length!==8',
    'manifest.contributors.flatMap(x=>x.schemas).length!==13',
    'manifest.contributors.flatMap(x=>x.relations).length!==106',
    'manifest.contributors.flatMap(x=>x.migrations).length!==107',
    'createRequire', './${owner}/package.json',
    'schemaVersion     = 2', 'indexDigest', 'platformDigest', 'rootfsDiffIdSetSha256',
    'compressedLayerSetSha256', 'imageUri = "$($boundary.RepositoryUri)@$($readback.PlatformDigest)"',
    'ReviewedReceiptSha256', '[IO.File]::Replace($temporary, $Path, $backup)',
    "docker info --format '{{json .ClientInfo.Plugins}}'", 'Exactly one Docker Buildx CLI plugin must be installed.',
    '$dockerAuthPluginDirectory = Join-Path $dockerAuthDirectory "cli-plugins"',
    'Copy-Item -LiteralPath $buildxPluginPath -Destination',
    'TerraformChanged        = $false', 'MigrationExecuted       = $false'
  )) {
  if (-not $source.Contains($required)) { throw "Migration image publisher guard is missing: $required" }
}
$pluginCopy = $source.IndexOf('Copy-Item -LiteralPath $buildxPluginPath -Destination', [StringComparison]::Ordinal)
$isolatedDockerConfig = $source.IndexOf('$env:DOCKER_CONFIG = $dockerAuthDirectory', [StringComparison]::Ordinal)
if ($pluginCopy -lt 0 -or $isolatedDockerConfig -lt 0 -or $pluginCopy -gt $isolatedDockerConfig) {
  throw "Buildx must be copied into the isolated Docker configuration before it becomes active."
}
$localBuildBranch = $source.IndexOf('if ($Action -eq "LocalBuild")', [StringComparison]::Ordinal)
$backendInitialization = $source.LastIndexOf('Initialize-Backend', [StringComparison]::Ordinal)
if ($localBuildBranch -lt 0 -or $backendInitialization -lt 0 -or $localBuildBranch -gt $backendInitialization) {
  throw "LocalBuild must exit before Terraform-state and AWS-boundary initialization."
}
$requiredEntrypointSet = 'for(const entrypoint of ["profile/dist/src/run-private-feature-acceptance.js","profile/migrations/0007_candidate_rights_export_null_omission.sql","profile/migrations/0008_ugc_contribution_consents.sql","profile/migrations/0009_ugc_contribution_consent_candidate_rights.sql","profile/migrations/0010_restricted_answer_vault.sql","jobs/dist/src/search-acceptance.js","jobs/dist/src/run-search-acceptance.js","documents/dist/src/run-document-processing-acceptance.js","matching/dist/src/run-private-feature-acceptance.js","runner/dist/src/restore-verifier-cli.js","runner/restore-manifest.v1.json","jobs/migrations/0009_provider_ingestion_sources.sql","jobs/migrations/0010_public_job_truth_fields.sql","jobs/migrations/0011_positive_source_withdrawal.sql","jobs/migrations/0012_candidate_rights.sql","jobs/migrations/0013_public_job_sitemap.sql","jobs/migrations/0014_job_contribution_intake.sql","jobs/migrations/0015_source_revalidation_lifecycle.sql","jobs/migrations/0016_job_contribution_candidate_rights.sql","jobs/migrations/0017_job_contribution_processing.sql","jobs/migrations/0018_job_contribution_processing_delivery.sql","jobs/migrations/0019_job_contribution_provider_publication.sql","jobs/migrations/0020_contribution_trust_reprocessing.sql","jobs/migrations/0021_development_contribution_operation_lease.sql","jobs/migrations/0022_development_contribution_provider_leases.sql","jobs/migrations/0023_contribution_verification_refresh.sql","jobs/migrations/0024_contribution_appeal_restoration.sql","jobs/migrations/0025_job_report_retention.sql","jobs/migrations/0026_moderation_case_retention.sql","jobs/migrations/0027_candidate_report_export_status.sql","jobs/migrations/0028_workday_job_contributions.sql","jobs/migrations/0029_contribution_automatic_rejection.sql","jobs/migrations/0030_trust_accepted_contributed_page.sql","jobs/migrations/0031_shared_job_safety.sql","jobs/migrations/0032_catalog_delisting.sql","jobs/migrations/0033_website_job_contributions.sql","jobs/migrations/0034_suggested_departments.sql","jobs/migrations/0035_job_skills.sql","matching/migrations/0003_private_saved_page_captures.sql","trust/dist/src/migrate.js","trust/migrations/0001_ugc_trust_foundation.sql","trust/migrations/0002_candidate_rights.sql","trust/migrations/0003_decision_signals.sql","trust/migrations/0004_accepted_independent_evidence.sql","trust/migrations/0005_development_test_removal.sql","trust/migrations/0006_reviewer_checked_public_page.sql","trust/migrations/0007_automated_review.sql","applications/dist/src/run-legacy-receipt-transition.js","applications/dist/src/migrate.js","applications/migrations/0001_applications_foundation.sql","applications/migrations/0002_candidate_rights.sql","applications/migrations/0003_manual_submission.sql","applications/migrations/0004_packet_preparation.sql","applications/migrations/0005_preparation_dispatch.sql","applications/migrations/0006_vault_approval_binding.sql","applications/migrations/0007_document_field_hashes.sql","applications/migrations/0008_temporary_material_bindings.sql","applications/migrations/0009_restricted_packet_values.sql","applications/migrations/0010_native_resume_requests.sql","applications/migrations/0011_native_resume_execution_receipts.sql","applications/migrations/0012_native_resume_execution_observation.sql","applications/migrations/0015_legacy_receipt_archive.sql","applications/migrations/0016_cover_letter_bedrock_notice.sql","applications/migrations/0017_resume_refused_while_cover_letter_active.sql","applications/migrations/0018_application_job_copy.sql","documents/migrations/0006_cover_letters.sql","documents/migrations/0007_cover_letter_work_authorizations.sql","documents/migrations/0008_cover_letter_provider_responses.sql","documents/migrations/0009_cover_letter_provider_failure.sql","documents/migrations/0010_temporary_material_completion.sql","documents/migrations/0011_native_material_allocations.sql","documents/migrations/0012_native_material_launch_claim.sql","documents/migrations/0013_native_material_ready.sql","documents/migrations/0014_native_resume_generations.sql","documents/migrations/0015_native_resume_observation.sql","documents/migrations/0016_native_application_disposal.sql","documents/migrations/0017_native_resume_launch_rejection.sql","documents/migrations/0018_native_resume_legacy_launch_rejection.sql","documents/migrations/0019_native_resume_purge_seals_epoch.sql","documents/migrations/0020_resume_purge_reports_native_blockers.sql","documents/migrations/0021_resume_purge_settles_absent_native_task.sql","documents/migrations/0022_cover_letter_joins_bound_resume.sql","documents/migrations/0023_cover_letter_refused_launch_and_retry.sql","profile/migrations/0011_active_candidate_lease.sql","notifications/migrations/0001_inbox_and_preferences.sql","notifications/migrations/0002_candidate_rights.sql","notifications/migrations/0003_delivery.sql"])await access(entrypoint)'
if (-not $source.Contains($requiredEntrypointSet)) {
  throw "The migration runtime smoke gate does not require the exact acceptance entrypoint set."
}
foreach ($forbidden in @("terraform apply", "ecs run-task", "register-task-definition", "BatchDeleteImage")) {
  if ($source.IndexOf($forbidden, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "Forbidden operation: $forbidden" }
}

$dockerfile = Get-Content -LiteralPath (Join-Path $repositoryRoot "Dockerfile.migration") -Raw
foreach ($required in @(
  'pnpm --filter @ai-job-apply/jobs-service... build',
  '@ai-job-apply/matching-service build',
  '@ai-job-apply/matching-service deploy --prod --legacy /migration/matching',
  '@ai-job-apply/billing-service build',
  '@ai-job-apply/billing-service deploy --prod --legacy /migration/billing',
  '@ai-job-apply/trust-service build',
  '@ai-job-apply/trust-service deploy --prod --legacy /migration/trust',
  'runner/dist/src/restore-verifier-cli.js',
  'runner/restore-manifest.v1.json',
  'profile/dist/src/run-private-feature-acceptance.js',
  'profile/migrations/0007_candidate_rights_export_null_omission.sql',
  'profile/migrations/0008_ugc_contribution_consents.sql',
  'profile/migrations/0009_ugc_contribution_consent_candidate_rights.sql',
  'profile/migrations/0010_restricted_answer_vault.sql',
  'matching/dist/src/run-private-feature-acceptance.js',
  'matching/migrations/0003_private_saved_page_captures.sql',
  'jobs/migrations/0009_provider_ingestion_sources.sql',
  'jobs/migrations/0010_public_job_truth_fields.sql',
  'jobs/migrations/0011_positive_source_withdrawal.sql',
  'jobs/migrations/0014_job_contribution_intake.sql',
  'jobs/migrations/0015_source_revalidation_lifecycle.sql',
  'jobs/migrations/0016_job_contribution_candidate_rights.sql',
  'jobs/migrations/0017_job_contribution_processing.sql',
  'jobs/migrations/0018_job_contribution_processing_delivery.sql',
  'jobs/migrations/0019_job_contribution_provider_publication.sql',
  'jobs/migrations/0020_contribution_trust_reprocessing.sql',
  'jobs/migrations/0021_development_contribution_operation_lease.sql',
  'jobs/migrations/0022_development_contribution_provider_leases.sql',
  'jobs/migrations/0023_contribution_verification_refresh.sql',
  'jobs/migrations/0024_contribution_appeal_restoration.sql',
    'jobs/migrations/0025_job_report_retention.sql',
    'jobs/migrations/0026_moderation_case_retention.sql',
    'jobs/migrations/0027_candidate_report_export_status.sql',
    'jobs/migrations/0028_workday_job_contributions.sql',
    'jobs/migrations/0029_contribution_automatic_rejection.sql',
    'jobs/migrations/0030_trust_accepted_contributed_page.sql',
    'jobs/migrations/0031_shared_job_safety.sql',
    'jobs/migrations/0032_catalog_delisting.sql',
    'jobs/migrations/0033_website_job_contributions.sql',
    'jobs/migrations/0034_suggested_departments.sql',
    'jobs/migrations/0035_job_skills.sql',
  'trust/dist/src/migrate.js',
  'trust/migrations/0001_ugc_trust_foundation.sql',
  'trust/migrations/0002_candidate_rights.sql',
  'trust/migrations/0003_decision_signals.sql',
  'trust/migrations/0004_accepted_independent_evidence.sql',
  'trust/migrations/0005_development_test_removal.sql',
  'trust/migrations/0006_reviewer_checked_public_page.sql',
  'trust/migrations/0007_automated_review.sql',
  'applications/dist/src/migrate.js',
  'applications/migrations/0001_applications_foundation.sql',
  'applications/migrations/0002_candidate_rights.sql',
  'applications/migrations/0003_manual_submission.sql',
  'restore-verifier-package-smoke:ok',
  'file:///migration/${owner}/package.json',
  'source.manifest.contributors.length!==8',
  'source.manifest.contributors.flatMap(x=>x.schemas).length!==13',
  'source.manifest.contributors.flatMap(x=>x.relations).length!==106',
  'source.manifest.contributors.flatMap(x=>x.migrations).length!==107',
  'applications/migrations/0011_native_resume_execution_receipts.sql',
  'applications/migrations/0012_native_resume_execution_observation.sql',
  'documents/migrations/0018_native_resume_legacy_launch_rejection.sql',
  'documents/migrations/0019_native_resume_purge_seals_epoch.sql',
  'documents/migrations/0020_resume_purge_reports_native_blockers.sql',
  'documents/migrations/0021_resume_purge_settles_absent_native_task.sql',
  'expected exactly eight generated .modules.yaml files',
  'FROM node:24.18.0-alpine3.23@sha256:595398b0081eacda8e1c4c5b97b76cd1020e4d58a8ebcb4843b9bca1e79e7436 AS runtime',
  'libcrypto3-3.5.10-r0.apk',
  'e36330f81a5177dcb9d77d14ea8a19563269a45d5bf7e8f8b6f4d54d4a51f86f',
  'libssl3-3.5.10-r0.apk',
  '789b9a61675f4c0318818a892b3d5764837d3e9d72683cd86b92d392385c4fa3',
  'zlib-1.4-r0.apk',
  '22ff5ae6b704ac1786d6565dcb3f5dde489e44a5038297a565382b76f656ee08',
  'apk add --no-network /tmp/musl.apk /tmp/musl-utils.apk /tmp/busybox.apk /tmp/busybox-binsh.apk /tmp/ssl_client.apk /tmp/libcrypto3.apk /tmp/libssl3.apk /tmp/zlib.apk ca-certificates-bundle',
  'musl-1.2.5-r25.apk',
  'adfba4e6a8026180c4acbdb154eb1b03b85249e8daf65737d4678bb5cacb0a00',
  'musl-utils-1.2.5-r25.apk',
  'b0c38569382512982b64b95ce1482016760260059f4a76e43e806d209b8c9d43',
  'busybox-1.37.0-r34.apk',
  'fa7fad070289ba79cc3c776f0f4155213a9dc004832ffea9bb8a780ca37ed163',
  'busybox-binsh-1.37.0-r34.apk',
  'c05e9ff1e83dcaafa69e8b2cddd20d14333efd261b21942cd25eae91b73c6ec4',
  'ssl_client-1.37.0-r34.apk',
  '3b9f089cdf83b7191dd3f78ddfdc164d9e2f877df08948b712d91a95c2badc26',
  'apk info -e "libcrypto3=3.5.10-r0"',
  'apk info -e "libssl3=3.5.10-r0"',
  'apk info -e "zlib=1.4-r0"',
  'apk del apk-tools',
  'rm -f /tmp/musl.apk /tmp/musl-utils.apk /tmp/busybox.apk /tmp/busybox-binsh.apk /tmp/ssl_client.apk /tmp/libcrypto3.apk /tmp/libssl3.apk /tmp/zlib.apk',
  'rm -rf /usr/local/lib/node_modules /opt/yarn-v1.22.22',
  '/var/log/apk.log',
  'test ! -e /sbin/apk',
  'test -f /lib/apk/db/installed',
  'ENTRYPOINT ["/usr/local/bin/node"]'
)) {
  if (-not $dockerfile.Contains($required)) {
    throw "The migration Dockerfile package boundary is missing: $required"
  }
}
if ($dockerfile.Contains('gcr.io/distroless') -or $dockerfile.Contains('FROM scratch AS runtime')) {
  throw "The migration runtime must retain the pinned Alpine package metadata required by ECR scanning."
}
if ($dockerfile.Contains('apk upgrade')) {
  throw "The migration runtime must use checksum-pinned security packages instead of a moving upgrade."
}
& node --test (Join-Path $PSScriptRoot "development-migration-runtime-smoke.test.mjs")
if ($LASTEXITCODE -ne 0) { throw "The exact production migration runtime smoke regressions failed." }
& (Join-Path $PSScriptRoot "development-migration-source-validation.tests.ps1")
Write-Host "Development migration image publisher OCI guard tests passed."
