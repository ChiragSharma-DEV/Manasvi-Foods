param(
  [string]$BackupFile = "",
  [string]$ContainerName = "manasvi-foods-postgres",
  [string]$PgUser = "canteen"
)

$ErrorActionPreference = "Stop"
if (-not $BackupFile) {
  $Latest = Get-ChildItem -Path "./backups" -Filter "manasvi_foods_*.sql" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($Latest) { $BackupFile = $Latest.FullName }
}

if (-not $BackupFile -or -not (Test-Path $BackupFile)) {
  throw "[RestoreTest] No backup file found."
}

$TempDb = "manasvi_restore_verify"
Write-Host "[RestoreTest] Verifying backup $BackupFile into $TempDb..."

docker exec $ContainerName psql -U $PgUser -d postgres -c "DROP DATABASE IF EXISTS $TempDb;" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "psql DROP DATABASE failed" }
docker exec $ContainerName psql -U $PgUser -d postgres -c "CREATE DATABASE $TempDb;" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "psql CREATE DATABASE failed" }

Get-Content -Path $BackupFile -Raw | docker exec -i $ContainerName psql -U $PgUser -d $TempDb | Out-Null
if ($LASTEXITCODE -ne 0) { throw "psql restore failed" }
$VerifyOut = docker exec $ContainerName psql -U $PgUser -d $TempDb -t -A -c "SELECT (SELECT COUNT(*) FROM tenants) || ',' || (SELECT COUNT(*) FROM menu_items) || ',' || (SELECT COUNT(*) FROM users);"
if ($LASTEXITCODE -ne 0 -or -not $VerifyOut) { throw "Restore verification query failed" }

docker exec $ContainerName psql -U $PgUser -d postgres -c "DROP DATABASE IF EXISTS $TempDb;" | Out-Null
Write-Host "[RestoreTest] PASSED. Restored counts (tenants,menu_items,users) = $VerifyOut"
