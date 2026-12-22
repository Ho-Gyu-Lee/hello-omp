#requires -version 5

$ErrorActionPreference = 'Stop'
$PSNativeCommandArgumentPassing = 'Legacy'

$TRIM_CHARS = [char[]]@('\', '/')
$REPO_ROOT_REFUSAL = "refusing to use setup repo root as omp config dir; set PI_CODING_AGENT_DIR to a separate directory"
$TOP_LEVEL_RULES = @('WATCHDOG.md', 'PERSONALITY.md', 'TITLE_SYSTEM.md')
$RETIRED_BUNDLED_AGENTS = @('reviewer.md', 'plan.md')

function Copy-WithOkfPaths([string]$source, [string]$destination)
{
    & bun $sFillOkfPaths $source $destination --okf-dir $sOkfAbs --okf-source-dir $sOkfSourceAbs
    if ($LASTEXITCODE -ne 0)
    {
        Write-Error "filling OKF paths in $source failed"
        exit $LASTEXITCODE
    }
}

function Set-OmpSettings([string]$path)
{
    foreach ($line in Get-Content -LiteralPath $path)
    {
        $trimmed = $line.Trim()
        if ($trimmed -eq '' -or $trimmed.StartsWith('#'))
        {
            continue
        }

        $parts = $trimmed -split '\s+', 2
        if ($parts.Count -lt 2)
        {
            continue
        }

        $key = $parts[0]
        $value = $parts[1] -replace '"', '\"'
        & omp config set $key $value | Out-Null
        if ($LASTEXITCODE -ne 0)
        {
            Write-Error "failed to set $key"
            exit $LASTEXITCODE
        }

        Write-Host "  set $key"
    }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$scriptFull = [System.IO.Path]::GetFullPath($scriptDir).TrimEnd($TRIM_CHARS)
$envConfigDir = [Environment]::GetEnvironmentVariable('PI_CODING_AGENT_DIR')
if (-not [string]::IsNullOrWhiteSpace($envConfigDir))
{
    $envConfigFull = [System.IO.Path]::GetFullPath($envConfigDir).TrimEnd($TRIM_CHARS)
    if ([string]::Equals($scriptFull, $envConfigFull, [System.StringComparison]::OrdinalIgnoreCase))
    {
        Write-Error $REPO_ROOT_REFUSAL
        exit 1
    }
}

if (-not (Get-Command omp -ErrorAction SilentlyContinue))
{
    Write-Error "omp not found on PATH. Install: irm https://omp.sh/install.ps1 | iex"
    exit 1
}

if (-not (Get-Command bun -ErrorAction SilentlyContinue))
{
    Write-Error "bun not found on PATH; Bun 1.2.21+ is required for the OKF validation, OKF/skill deployment and managed-item sync scripts"
    exit 1
}

& omp config get task.capEffortAtParent | Out-Null
if ($LASTEXITCODE -ne 0)
{
    Write-Error "omp 19.8.7 or newer is required (task.capEffortAtParent setting missing)"
    exit 1
}

$configDir = (omp config path).Trim()
if ([string]::IsNullOrWhiteSpace($configDir))
{
    Write-Error "could not resolve omp config dir"
    exit 1
}

$configFull = [System.IO.Path]::GetFullPath($configDir).TrimEnd($TRIM_CHARS)
if ([string]::Equals($scriptFull, $configFull, [System.StringComparison]::OrdinalIgnoreCase))
{
    Write-Error $REPO_ROOT_REFUSAL
    exit 1
}

New-Item -ItemType Directory -Force $configDir | Out-Null
& bun (Join-Path $scriptDir 'scripts\deploy-skills.ts') --check $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "setup path preflight failed"
    exit $LASTEXITCODE
}

& bun (Join-Path $scriptDir 'scripts\deploy-okf.ts') --check $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "OKF local knowledge preflight failed"
    exit $LASTEXITCODE
}

& bun (Join-Path $scriptDir 'scripts\setup-lsp.ts') --check $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "LSP config preflight failed"
    exit $LASTEXITCODE
}

$sOkfAbs = (Join-Path $configDir 'okf') -replace '\\', '/'
$sOkfSourceAbs = (Join-Path $scriptDir 'okf') -replace '\\', '/'
$sFillOkfPaths = Join-Path $scriptDir 'scripts\FillOkfPaths.ts'

Write-Host "omp config dir: $configDir"

Write-Host "[1/8] applying model settings..."
Set-OmpSettings (Join-Path $scriptDir 'config\settings.conf')

Write-Host "[2/8] deploying global/advisor rules (AGENTS.md, RULES.md, WATCHDOG.md, PERSONALITY.md, TITLE_SYSTEM.md, ttsr/*.md, model-instructions/*.md)..."
$agentsMd = Join-Path $configDir 'AGENTS.md'
if ((Test-Path $agentsMd) -and -not (Test-Path "$agentsMd.bak"))
{
    Copy-Item $agentsMd "$agentsMd.bak" -Force
}

Copy-WithOkfPaths (Join-Path $scriptDir 'rules\AGENTS.md') $agentsMd
$rulesMd = Join-Path $configDir 'RULES.md'
if ((Test-Path $rulesMd) -and -not (Test-Path "$rulesMd.bak"))
{
    Copy-Item $rulesMd "$rulesMd.bak" -Force
}

Copy-WithOkfPaths (Join-Path $scriptDir 'rules\RULES.md') $rulesMd
foreach ($topRule in $TOP_LEVEL_RULES)
{
    $topRuleDst = Join-Path $configDir $topRule
    if ((Test-Path $topRuleDst) -and -not (Test-Path "$topRuleDst.bak"))
    {
        Copy-Item $topRuleDst "$topRuleDst.bak" -Force
    }

    Copy-Item -LiteralPath (Join-Path $scriptDir "rules\$topRule") -Destination $topRuleDst -Force
}

if ($env:PI_CODING_AGENT_DIR)
{
    Write-Warning "PI_CODING_AGENT_DIR is set; OMP 18.18.7 and older look up TITLE_SYSTEM.md in the generic config base, so on those versions the copy in $configDir is not used for titles"
}

$ttsrDir = Join-Path $scriptDir 'ttsr'
$srcTtsr = @()
if (Test-Path -LiteralPath $ttsrDir)
{
    $srcTtsr = @(Get-ChildItem -LiteralPath $ttsrDir -File -Filter *.md)
}

if ($srcTtsr.Count -gt 0)
{
    $rulesDst = Join-Path $configDir 'rules'
    New-Item -ItemType Directory -Force $rulesDst | Out-Null
    foreach ($ttsrRule in $srcTtsr)
    {
        Copy-Item -LiteralPath $ttsrRule.FullName -Destination (Join-Path $rulesDst $ttsrRule.Name) -Force
    }
}

Write-Host "  deployed $($srcTtsr.Count) TTSR rule(s)"

$modelInstructionsDir = Join-Path $scriptDir 'model-instructions'
$srcModelInstructions = @()
if (Test-Path -LiteralPath $modelInstructionsDir)
{
    $srcModelInstructions = @(Get-ChildItem -LiteralPath $modelInstructionsDir -File -Filter *.md)
}

if ($srcModelInstructions.Count -gt 0)
{
    $modelInstructionsDst = Join-Path $configDir 'model-instructions'
    New-Item -ItemType Directory -Force $modelInstructionsDst | Out-Null
    foreach ($modelInstruction in $srcModelInstructions)
    {
        Copy-Item -LiteralPath $modelInstruction.FullName -Destination (Join-Path $modelInstructionsDst $modelInstruction.Name) -Force
    }
}

Write-Host "  deployed $($srcModelInstructions.Count) per-model instruction file(s)"

Write-Host "[3/8] validating and deploying OKF bundle..."
& bun (Join-Path $scriptDir 'scripts\validate-okf.ts') (Join-Path $scriptDir 'okf')
if ($LASTEXITCODE -ne 0)
{
    Write-Error "OKF conformance validation failed"
    exit $LASTEXITCODE
}

& bun (Join-Path $scriptDir 'scripts\deploy-okf.ts') $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "OKF deployment failed"
    exit $LASTEXITCODE
}

Write-Host "[4/8] deploying extensions (if any)..."
$extensionsDir = Join-Path $scriptDir 'extensions'
$srcExtensions = @()
if (Test-Path $extensionsDir)
{
    $srcExtensions = @(Get-ChildItem -Path $extensionsDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.js', '.ts' })
}

if ($srcExtensions.Count -gt 0)
{
    $extensionsDst = Join-Path $configDir 'extensions'
    New-Item -ItemType Directory -Force $extensionsDst | Out-Null
    foreach ($extension in $srcExtensions)
    {
        Copy-Item $extension.FullName (Join-Path $extensionsDst $extension.Name) -Force
    }

    Write-Host "  deployed $($srcExtensions.Count) extension(s)"
}
else
{
    Write-Host "  none"
}

Write-Host "[5/8] deploying agent overrides/custom agents (if any)..."
$agentsDst = Join-Path $configDir 'agents'
foreach ($retiredAgent in $RETIRED_BUNDLED_AGENTS)
{
    $retiredRole = [System.IO.Path]::GetFileNameWithoutExtension($retiredAgent)
    $retiredMarker = "# source: omp v16.3.8 bundled ${retiredRole}; only thinkingLevel changed high -> xhigh."
    $srcRetired = Join-Path (Join-Path $scriptDir 'agents') $retiredAgent
    $dstRetired = Join-Path $agentsDst $retiredAgent
    if (-not (Test-Path -LiteralPath $srcRetired) -and (Test-Path -LiteralPath $dstRetired))
    {
        $retiredLines = Get-Content -LiteralPath $dstRetired -Encoding UTF8
        if ($retiredLines -ccontains $retiredMarker)
        {
            Remove-Item -LiteralPath $dstRetired -Force
        }
    }
}

$srcAgents = @(Get-ChildItem (Join-Path $scriptDir 'agents') -Filter *.md -ErrorAction SilentlyContinue)
if ($srcAgents.Count -gt 0)
{
    New-Item -ItemType Directory -Force $agentsDst | Out-Null
    foreach ($agent in $srcAgents)
    {
        Copy-WithOkfPaths $agent.FullName (Join-Path $agentsDst $agent.Name)
    }

    Write-Host "  deployed $($srcAgents.Count) agent file(s)"
}
else
{
    Write-Host "  none - using omp built-in agents (models via roles)"
}

Write-Host "[6/8] deploying commands (if any)..."
$commandsDir = Join-Path $scriptDir 'commands'
$srcCommands = @()
if (Test-Path -LiteralPath $commandsDir)
{
    $srcCommands = @(Get-ChildItem -LiteralPath $commandsDir -File -Filter *.md)
}

if ($srcCommands.Count -gt 0)
{
    $commandsDst = Join-Path $configDir 'commands'
    New-Item -ItemType Directory -Force $commandsDst | Out-Null
    foreach ($command in $srcCommands)
    {
        Copy-Item -LiteralPath $command.FullName -Destination (Join-Path $commandsDst $command.Name) -Force
    }

    Write-Host "  deployed $($srcCommands.Count) command(s)"
}
else
{
    Write-Host "  none"
}

Write-Host "[7/8] deploying bundled skills..."
& bun (Join-Path $scriptDir 'scripts\deploy-skills.ts') $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "skill deployment failed"
    exit $LASTEXITCODE
}

Write-Host "[8/8] deploying shared LSP config, checking language servers, retiring removed managed items and verifying settings..."
& bun (Join-Path $scriptDir 'scripts\setup-lsp.ts') $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "LSP config deployment failed"
    exit $LASTEXITCODE
}

& bun (Join-Path $scriptDir 'scripts\sync-managed.ts') $configDir
if ($LASTEXITCODE -ne 0)
{
    Write-Error "managed item sync failed"
    exit $LASTEXITCODE
}

Write-Host ""
Write-Host "done. verifying modelRoles:"
omp config get modelRoles
