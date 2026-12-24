$ErrorActionPreference = 'Stop'
$operator = Join-Path $PSScriptRoot '../operate-development-database-lifecycle.ps1'
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($operator, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Operator must parse without errors.' }
foreach ($functionName in @('Test-IngestionDeploymentRecorded','Get-DurableFunctionNames','Assert-Drained','Assert-RestoreSnapshotSelection','Assert-SafetySnapshot','Assert-PlanScope')) {
  $definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName }, $true)
  . ([scriptblock]::Create($definition.Extent.Text))
}
$script:checks = 0
function Check([string]$Name, [scriptblock]$Body, [bool]$Reject = $false) {
  $rejected = $false
  try { & $Body } catch { $rejected = $true }
  if ($rejected -ne $Reject) { throw "Failed: $Name" }
  $script:checks++
}
function Plan([string]$Address, [string[]]$Actions, $Before, $After) {
  return [pscustomobject]@{ variables = [pscustomobject]@{development_database_recovery=[pscustomobject]@{value=[pscustomobject]@{
    final_snapshot_identifier='exact-snapshot';restore_snapshot_identifier='exact-snapshot'
  }}}; resource_changes = @([pscustomobject]@{
    mode='managed'; address=$Address; change=[pscustomobject]@{actions=$Actions;before=$Before;after=$After}
  }) }
}
$safe = [pscustomobject]@{skip_final_snapshot=$false;delete_automated_backups=$false;deletion_protection=$false}
$TargetMode = 'dormant'
Check 'only prepared DB deletion accepted' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('delete') $safe $null) }
foreach ($address in @('module.platform.aws_s3_bucket.candidate_data_exports[0]','module.platform.aws_kms_key.platform','module.platform.aws_secretsmanager_secret.database_url','module.platform.aws_sqs_queue.events')) {
  Check "preserve $address" { Assert-PlanScope (Plan $address @('delete') $safe $null) } $true
}
Check 'replacement refused' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('delete','create') $safe $safe) } $true
foreach ($field in @('skip_final_snapshot','delete_automated_backups','deletion_protection')) {
  $unsafe = $safe | ConvertTo-Json | ConvertFrom-Json; $unsafe.$field = $true
  Check "refuse $field" { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('delete') $unsafe $null) } $true
}
$TargetMode = 'snapshot-prepared'
$before = [pscustomobject]@{deletion_protection=$true;final_snapshot_identifier='old';allocated_storage=20}
$after = [pscustomobject]@{deletion_protection=$false;final_snapshot_identifier='new';allocated_storage=20}
Check 'preparation accepted' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('update') $before $after) }
$after.allocated_storage = 30
Check 'storage mutation refused' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('update') $before $after) } $true
$TargetMode = 'restore'
$restored = [pscustomobject]@{snapshot_identifier='exact-snapshot';storage_encrypted=$true;publicly_accessible=$false;deletion_protection=$true}
Check 'exact protected restore accepted' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('create') $null $restored) }
$stale = Plan 'module.platform.aws_db_instance.postgres[0]' @('create') $null $restored
$stale.variables.development_database_recovery.value.final_snapshot_identifier = 'ai-job-apply-development-shutdown-20261009112116'
$stale.variables.development_database_recovery.value.restore_snapshot_identifier = 'ai-job-apply-development-shutdown-20261009023924'
Check 'pre-transition selection with post-transition final refused' { Assert-PlanScope $stale } $true
Check 'input preflight rejects stale selection before planning' { Assert-RestoreSnapshotSelection $stale.variables.development_database_recovery.value } $true
$substituted = Plan 'module.platform.aws_db_instance.postgres[0]' @('create') $null ([pscustomobject]@{snapshot_identifier='older-snapshot';storage_encrypted=$true;publicly_accessible=$false;deletion_protection=$true})
Check 'planned database must match exact reviewed snapshot' { Assert-PlanScope $substituted } $true
$missing = [pscustomobject]@{final_snapshot_identifier='';restore_snapshot_identifier=''}
Check 'missing final snapshot refused' { Assert-RestoreSnapshotSelection $missing } $true
$caseChanged = [pscustomobject]@{final_snapshot_identifier='exact-snapshot';restore_snapshot_identifier='EXACT-SNAPSHOT'}
Check 'snapshot comparison is exact' { Assert-RestoreSnapshotSelection $caseChanged } $true
$restored.snapshot_identifier = $null
Check 'empty database refused' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('create') $null $restored) } $true
$restored.snapshot_identifier = 'exact-snapshot'; $restored.publicly_accessible = $true
Check 'public restore refused' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('create') $null $restored) } $true
$connectionBefore = [pscustomobject]@{secret_id='arn:aws:secretsmanager:us-east-2:111122223333:secret:database-original'}
$connectionAfter = [pscustomobject]@{secret_id=$connectionBefore.secret_id}
Check 'refresh same connection secret accepted' { Assert-PlanScope (Plan 'module.platform.aws_secretsmanager_secret_version.database_url[0]' @('delete','create') $connectionBefore $connectionAfter) }
$connectionAfter.secret_id = 'arn:aws:secretsmanager:us-east-2:111122223333:secret:unrelated'
Check 'connection secret retarget refused' { Assert-PlanScope (Plan 'module.platform.aws_secretsmanager_secret_version.database_url[0]' @('delete','create') $connectionBefore $connectionAfter) } $true
$TargetMode = 'retained'
Check 'baseline changes refused' { Assert-PlanScope (Plan 'module.platform.aws_db_instance.postgres[0]' @('update') $before $after) } $true
$stale.resource_changes = @()
Check 'retained inputs preserve historical restore snapshot' { Assert-PlanScope $stale }
$TargetMode = 'snapshot-prepared'
Check 'snapshot preparation preserves historical restore snapshot' { Assert-PlanScope $stale }
$TargetMode = 'dormant'
$stale.resource_changes = @([pscustomobject]@{mode='managed';address='module.platform.aws_db_instance.postgres[0]';change=[pscustomobject]@{actions=@('delete');before=$safe;after=$null}})
Check 'dormancy preserves historical restore snapshot' { Assert-PlanScope $stale }
$database = 'ai-job-apply-development'
$ExpectedAccountId = '111122223333'
$snapshot = [pscustomobject]@{DbiResourceId='db-current';DBSnapshotIdentifier='exact-safety';Status='available';Encrypted=$true;DBInstanceIdentifier=$database;KmsKeyId='arn:aws:kms:us-east-2:111122223333:key/test'}
$source = [pscustomobject]@{DBInstanceIdentifier=$database;DbiResourceId='db-current';KmsKeyId=$snapshot.KmsKeyId}
Check 'encrypted available exact-source safety backup needs no restore rehearsal' { Assert-SafetySnapshot $snapshot 'exact-safety' $source }
foreach ($mutation in @(@('DbiResourceId','db-old'),@('DBSnapshotIdentifier','other'),@('Status','creating'),@('Encrypted',$false),@('DBInstanceIdentifier','other'),@('KmsKeyId','arn:aws:kms:us-east-2:999900001111:key/test'))) {
  $changed = $snapshot | ConvertTo-Json | ConvertFrom-Json
  $changed.($mutation[0]) = $mutation[1]
  Check "unsafe backup refuses $($mutation[0])" { Assert-SafetySnapshot $changed 'exact-safety' $source } $true
}
Check 'missing backup refuses' { Assert-SafetySnapshot $null 'exact-safety' $source } $true
Check 'missing physical source refuses' { Assert-SafetySnapshot $snapshot 'exact-safety' $null } $true
# Drain gate: the job import may be deployed, deliberately removed, or unexpectedly missing.
Set-StrictMode -Version Latest
$readiness = "$database-profile-readiness-durable"
$import = "$database-ingestion-durable"
$root = 'synthetic-root'
function terraform {
  if (($args -join ' ') -cne '-chdir=synthetic-root output -no-color -json ingestion_runtime_deployed') { throw "Unexpected Terraform call: $args" }
  $global:LASTEXITCODE = $script:terraformExit
  return $script:recorded
}
function Read-Aws([string[]]$Arguments) {
  $operation = "$($Arguments[0]) $($Arguments[1])"
  if ($operation -ceq $script:failedOperation) { throw "AWS $operation failed." }
  switch -CaseSensitive ($operation) {
    'events list-rules' { return [pscustomobject]@{Rules=@([pscustomobject]@{State=$script:ruleState})} }
    'lambda list-event-source-mappings' { return [pscustomobject]@{EventSourceMappings=@([pscustomobject]@{FunctionArn="arn:aws:lambda:us-east-2:111122223333:function:$database-outbox-starter";State=$script:mappingState})} }
    'apigatewayv2 get-apis' { return [pscustomobject]@{Items=@([pscustomobject]@{Name=$database;ApiId='api'})} }
    'apigatewayv2 get-routes' { return [pscustomobject]@{Items=$script:routes} }
    'ecs list-clusters' { return [pscustomobject]@{clusterArns=@("arn:aws:ecs:us-east-2:111122223333:cluster/$database")} }
    'ecs list-tasks' { return [pscustomobject]@{taskArns=$script:tasks} }
    'lambda list-functions' { return [pscustomobject]@{Functions=@($script:live | ForEach-Object { [pscustomobject]@{FunctionName=$_} })} }
    'lambda list-durable-executions-by-function' {
      $name = $Arguments[3]
      if ($script:live -cnotcontains $name) { throw "Function not found: $name" }
      $script:asked += $name
      return [pscustomobject]@{DurableExecutions=@(if ($script:running -ceq $name) { 'execution' })}
    }
    'sqs list-queues' { return [pscustomobject]@{QueueUrls=@('queue')} }
    'sqs get-queue-attributes' { return [pscustomobject]@{Attributes=[pscustomobject]@{ApproximateNumberOfMessages=$script:messages}} }
    default { throw "Unexpected AWS call: $operation" }
  }
}
function Drain($Recorded, [string[]]$Live, [hashtable]$Fault = @{}) {
  $script:recorded = $Recorded; $script:terraformExit = 0; $script:live = $Live; $script:asked = @()
  $script:failedOperation = ''; $script:running = ''; $script:ruleState = 'DISABLED'; $script:mappingState = 'Disabled'
  $script:routes = @(); $script:tasks = @(); $script:messages = '0'
  foreach ($key in $Fault.Keys) { Set-Variable -Scope Script -Name $key -Value $Fault[$key] }
  Assert-Drained
}
function Refuse([string]$Name, [string]$Message, [scriptblock]$Body) {
  $actual = ''
  try { & $Body } catch { $actual = $_.Exception.Message }
  if (-not $actual.Contains($Message)) { throw "Failed: $Name (got '$actual')" }
  $script:checks++
}
function Asked([string]$Name, [string[]]$Expected) {
  if (($script:asked -join ',') -cne ($Expected -join ',')) { throw "Failed: $Name asked about $($script:asked -join ',')" }
  $script:checks++
}
Check 'import present and idle accepted' { Drain 'true' @($readiness,$import) }
Asked 'import present' @($readiness,$import)
Refuse 'import present and running' 'Durable executions remain.' { Drain 'true' @($readiness,$import) @{running=$import} }
Check 'import deliberately absent accepted' { Drain 'false' @($readiness,"$database-gateway") }
Asked 'import deliberately absent' @($readiness)
Refuse 'import unexpectedly missing' "Function not found: $import" { Drain 'true' @($readiness) }
Refuse 'import recorded as removed but still running' 'Durable executions remain.' { Drain 'false' @($readiness,$import) @{running=$import} }
Refuse 'import only partly removed' 'only partly removed' { Drain 'false' @($readiness,"$database-ingestion-starter") }
Refuse 'incomplete live listing' 'listing is incomplete' { Drain 'false' @() }
Refuse 'failed live listing' 'AWS lambda list-functions failed.' { Drain 'false' @($readiness) @{failedOperation='lambda list-functions'} }
Refuse 'unreadable import record' 'does not record' { Drain 'false' @($readiness) @{terraformExit=1} }
foreach ($unknown in @($null,'','null','False','0','"false"','{}',@('false','true'))) {
  Refuse "unknown import record '$unknown'" 'does not record' { Drain $unknown @($readiness) }
}
foreach ($deployed in @('true','false')) {
  $live = if ($deployed -ceq 'true') { @($readiness,$import) } else { @($readiness) }
  foreach ($case in @(
    @(@{ruleState='ENABLED'},'EventBridge rules are enabled'),
    @(@{mappingState='Enabled'},'queue consumers are enabled'),
    @(@{routes=@('route')},'API routes remain'),
    @(@{tasks=@('task')},'ECS work remains'),
    @(@{running=$readiness},'Durable executions remain'),
    @(@{messages='1'},'Queue/DLQ work remains')
  )) { Refuse "other drain check kept (import deployed: $deployed)" $case[1] { Drain $deployed $live $case[0] } }
}
"Passed $script:checks lifecycle plan safety checks; AWS was not called."
