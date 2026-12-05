#!/usr/bin/env sh
set -eu

REPO_ROOT_REFUSAL="ERROR: refusing to use setup repo root as omp config dir; set PI_CODING_AGENT_DIR to a separate directory"

NormalizePathForCompare()
{
    normalized=$(printf '%s' "$1" | sed 's|\\|/|g')
    case "$normalized" in
        [A-Za-z]:/*)
            drive=$(printf '%s' "${normalized%%:*}" | tr 'A-Z' 'a-z')
            normalized="/${drive}${normalized#?:}"
            ;;
    esac

    normalized=${normalized%/}
    printf '%s' "$normalized"
}

RenderOmp()
{
    bun "${sScriptDir}/scripts/render-target.ts" omp "$@"
}

ApplySettingsFile()
{
    settingsFile=$1
    while IFS= read -r line || [ -n "${line}" ]
    do
        case "${line}" in
            ''|\#*)
                continue
                ;;
        esac

        key=${line%% *}
        value=${line#* }
        omp config set "${key}" "${value}" >/dev/null
        echo "  set ${key}"
    done < "${settingsFile}"
}

cli=0
for argument in "$@"
do
    case "$argument" in
        --cli)
            cli=1
            ;;
        *)
            echo "ERROR: unknown argument: $argument (supported: --cli)" >&2
            exit 2
            ;;
    esac
done

sScriptDir="$(cd "$(dirname "$0")" && pwd)"
scriptDirCmp=$(NormalizePathForCompare "${sScriptDir}")
if [ -n "${PI_CODING_AGENT_DIR:-}" ]
then
    envConfigDirCmp=$(NormalizePathForCompare "${PI_CODING_AGENT_DIR}")
    if [ "${envConfigDirCmp}" = "${scriptDirCmp}" ]
    then
        echo "${REPO_ROOT_REFUSAL}" >&2
        exit 1
    fi
fi

if ! command -v omp >/dev/null 2>&1
then
    echo "ERROR: omp not found on PATH. Install: curl -fsSL https://omp.sh/install | sh" >&2
    exit 1
fi

if ! command -v bun >/dev/null 2>&1
then
    echo "ERROR: bun not found on PATH; Bun 1.2.21+ is required for the OKF validation, OKF/skill deployment and managed-item sync scripts" >&2
    exit 1
fi

if ! omp config get task.perCallModel >/dev/null
then
    echo "ERROR: omp 18.14.2 or newer is required (task.perCallModel setting missing)" >&2
    exit 1
fi

configDir="$(omp config path)"
if [ -z "${configDir}" ]
then
    echo "ERROR: could not resolve omp config dir (omp config path returned empty)" >&2
    exit 1
fi

configDirCmp=$(NormalizePathForCompare "${configDir}")
if [ "${configDirCmp}" = "${scriptDirCmp}" ]
then
    echo "${REPO_ROOT_REFUSAL}" >&2
    exit 1
fi

mkdir -p "${configDir}"
bun "${sScriptDir}/scripts/deploy-skills.ts" --check "${configDir}"
bun "${sScriptDir}/scripts/deploy-okf.ts" --check "${configDir}"
okfAbs=$(printf '%s' "${configDir}/okf" | sed 's|\\|/|g')
okfSourceAbs=$(printf '%s' "${sScriptDir}/okf" | sed 's|\\|/|g')
if [ "$cli" -eq 1 ]
then
    if ! bun "${sScriptDir}/scripts/deploy-cli.ts" --target recorded --check --okf-dir "${okfAbs}"
    then
        echo "ERROR: CLI deployment preflight failed (register a target first with: bun scripts/deploy-cli.ts --target claude|codex|all)" >&2
        exit 1
    fi
fi

echo "omp config dir: ${configDir}"

echo "[1/8] applying model settings..."
ApplySettingsFile "${sScriptDir}/config/settings.conf"

echo "[2/8] deploying global/advisor rules (AGENTS.md, RULES.md, WATCHDOG.md, PERSONALITY.md, TITLE_SYSTEM.md, ttsr/*.md)..."
if [ -f "${configDir}/AGENTS.md" ] && [ ! -f "${configDir}/AGENTS.md.bak" ]
then
    cp "${configDir}/AGENTS.md" "${configDir}/AGENTS.md.bak"
fi

RenderOmp "${sScriptDir}/rules/AGENTS.md" "${configDir}/AGENTS.md" --okf-dir "${okfAbs}" --okf-source-dir "${okfSourceAbs}"
if [ -f "${configDir}/RULES.md" ] && [ ! -f "${configDir}/RULES.md.bak" ]
then
    cp "${configDir}/RULES.md" "${configDir}/RULES.md.bak"
fi

RenderOmp "${sScriptDir}/rules/RULES.md" "${configDir}/RULES.md" --okf-dir "${okfAbs}" --okf-source-dir "${okfSourceAbs}"
for topRule in WATCHDOG.md PERSONALITY.md TITLE_SYSTEM.md
do
    if [ -f "${configDir}/${topRule}" ] && [ ! -f "${configDir}/${topRule}.bak" ]
    then
        cp "${configDir}/${topRule}" "${configDir}/${topRule}.bak"
    fi

    RenderOmp "${sScriptDir}/rules/${topRule}" "${configDir}/${topRule}"
done

if [ -n "${PI_CODING_AGENT_DIR:-}" ]
then
    echo "  WARNING: PI_CODING_AGENT_DIR is set; OMP 18.18.7 and older look up TITLE_SYSTEM.md in the generic config base, so on those versions the copy in ${configDir} is not used for titles" >&2
fi

count=0
for ttsrRule in "${sScriptDir}/ttsr/"*.md
do
    if [ ! -f "$ttsrRule" ]
    then
        continue
    fi

    if [ "$count" -eq 0 ]
    then
        mkdir -p "${configDir}/rules"
    fi

    cp "$ttsrRule" "${configDir}/rules/$(basename "$ttsrRule")"
    count=$((count + 1))
done

echo "  deployed ${count} TTSR rule(s)"

echo "[3/8] validating and deploying OKF bundle..."
if ! bun "${sScriptDir}/scripts/validate-okf.ts" "${sScriptDir}/okf"
then
    echo "ERROR: OKF conformance validation failed" >&2
    exit 1
fi

bun "${sScriptDir}/scripts/deploy-okf.ts" "${configDir}"

echo "[4/8] deploying extensions (if any)..."
count=0
for extension in "${sScriptDir}/extensions/"*.js "${sScriptDir}/extensions/"*.ts
do
    if [ ! -f "$extension" ]
    then
        continue
    fi

    if [ "$count" -eq 0 ]
    then
        mkdir -p "${configDir}/extensions"
    fi

    cp "$extension" "${configDir}/extensions/$(basename "$extension")"
    count=$((count + 1))
done

if [ "$count" -gt 0 ]
then
    echo "  deployed ${count} extension(s)"
else
    echo "  none"
fi

echo "[5/8] deploying agent overrides/custom agents (if any)..."
for retiredAgent in reviewer.md plan.md
do
    retiredRole=${retiredAgent%.md}
    retiredMarker="# source: omp v16.3.8 bundled ${retiredRole}; only thinkingLevel changed high -> xhigh."
    if [ ! -f "${sScriptDir}/agents/${retiredAgent}" ] && [ -f "${configDir}/agents/${retiredAgent}" ] && grep -Fqx "${retiredMarker}" "${configDir}/agents/${retiredAgent}"
    then
        rm -f "${configDir}/agents/${retiredAgent}"
    fi
done

if ls "${sScriptDir}/agents/"*.md >/dev/null 2>&1
then
    mkdir -p "${configDir}/agents"
    count=0
    for agent in "${sScriptDir}/agents/"*.md
    do
        RenderOmp "$agent" "${configDir}/agents/$(basename "$agent")" --okf-dir "${okfAbs}" --okf-source-dir "${okfSourceAbs}"
        count=$((count + 1))
    done

    echo "  deployed ${count} agent file(s)"
else
    echo "  none — using omp built-in agents (models via roles)"
fi

echo "[6/8] deploying commands (if any)..."
count=0
for commandFile in "${sScriptDir}/commands/"*.md
do
    if [ ! -f "$commandFile" ]
    then
        continue
    fi

    if [ "$count" -eq 0 ]
    then
        mkdir -p "${configDir}/commands"
    fi

    RenderOmp "$commandFile" "${configDir}/commands/$(basename "$commandFile")"
    count=$((count + 1))
done

if [ "$count" -gt 0 ]
then
    echo "  deployed ${count} command(s)"
else
    echo "  none"
fi

echo "[7/8] deploying bundled skills..."
bun "${sScriptDir}/scripts/deploy-skills.ts" "${configDir}"

echo "[8/8] retiring removed managed items and verifying settings..."
bun "${sScriptDir}/scripts/sync-managed.ts" "${configDir}"

if [ "$cli" -eq 1 ]
then
    echo "[CLI] deploying registered Claude Code / Codex homes..."
    bun "${sScriptDir}/scripts/deploy-cli.ts" --target recorded --okf-dir "${okfAbs}"
fi

echo ""
echo "done. verifying modelRoles:"
omp config get modelRoles
