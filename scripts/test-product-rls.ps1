$ErrorActionPreference = "Stop"
$env:SUPABASE_TELEMETRY_DISABLED = "1"

$statusOutput = & supabase status --output env
if ($LASTEXITCODE -ne 0) {
  throw "Local Supabase is not available. Start it with 'supabase start' before running product RLS tests."
}

$localValues = @{}
foreach ($line in $statusOutput) {
  $separator = $line.IndexOf("=")
  if ($separator -gt 0) {
    $localValues[$line.Substring(0, $separator)] = $line.Substring($separator + 1).Trim('"')
  }
}

if (-not $localValues.API_URL -or -not $localValues.PUBLISHABLE_KEY -or -not $localValues.SERVICE_ROLE_KEY) {
  throw "Supabase status did not return the required local test connection values."
}

$env:AGROHUB_LOCAL_SUPABASE_URL = $localValues.API_URL
$env:AGROHUB_LOCAL_SUPABASE_PUBLISHABLE_KEY = $localValues.PUBLISHABLE_KEY
$env:AGROHUB_LOCAL_SUPABASE_SERVICE_ROLE_KEY = $localValues.SERVICE_ROLE_KEY

npm run test:products:rls:runner
exit $LASTEXITCODE
