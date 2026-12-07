param(
  [string]$BackupDir = "./backups",
  [string]$ContainerName = "manasvi-foods-postgres",
  [string]$PgUser = "canteen",
  [string]$PgDb = "canteen_db",
  [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$Stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
$SqlFile = Join-Path $BackupDir "manasvi_foods_$Stamp.sql"

Write-Host "[Backup] Dumping $PgDb from container $ContainerName -> $SqlFile"
docker exec $ContainerName pg_dump -U $PgUser -d $PgDb --no-owner --no-privileges | Out-File -FilePath $SqlFile -Encoding utf8
if ($LASTEXITCODE -ne 0) {
  throw "[Backup] pg_dump failed with exit code $LASTEXITCODE"
}

$Cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -Filter "manasvi_foods_*.sql*" | Where-Object { $_.LastWriteTime -lt $Cutoff } | Remove-Item -Force

$Size = (Get-Item $SqlFile).Length
Write-Host "[Backup] Done. File=$SqlFile Size=$Size bytes"
