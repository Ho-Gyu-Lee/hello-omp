import { constants, copyFile, link, lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BuildGuardModule, GUARD_MODULE_NAME, KNOWLEDGE_FILE_NAME, type KnowledgeConfig } from "../hooks/GuardHook";
import { AcquireLock, ArchiveRecord, CheckPathProtection, DefaultFileMode, DescribeLock, FoldItemKey, InspectLock, IsRegistered, LoadRecord, NewRecord, ReleaseLock, ReplaceFile, SaveRecord, Stamp, StateDir, WriteExclusiveTemp, type CliRecord, type CliTarget, type EntryRecord, type GuardStage, type ItemBackup, type ItemRecord, type ProtectedTarget, type SettingRecord, type TrustRecord } from "./lib/cli-manifest";
import { CodexAppServer, type ConfigEdit, type HookEntry } from "./lib/codex-app-server";
import { DeployStop, GetEntry, HashFile, HashTree, IsWithin, OS_METADATA_PATTERN } from "./lib/managed";
import { FRONTMATTER_PATTERN, ListConcepts, ReadConcept, type Concept } from "./lib/okf-concepts";
import { RenderTarget } from "./lib/render";

type Options = { target: string | null; okfDir: string | null; check: boolean; status: boolean; expectHead: string | null; uninstall: boolean; codexBin: string | null; claudeBin: string | null };

type ThreadRole = { model: string; effort: string };

type DelegateRole = { driverKind: string; model: string; effort: string; approval?: boolean };

type AgentRole = { model: string; effort: string; tools?: string[]; approval?: boolean };

type RoleTarget = { thread?: ThreadRole; inherit?: boolean; delegate?: DelegateRole; agent?: AgentRole };

type CliRole = { name: string; label: string; body?: string; description?: string; claude?: RoleTarget; codex?: RoleTarget };

type CliConfig = { version: number; claude: { model: string; effort: string; autoUpdatesChannel: string }; codex: { model: string; effort: string }; roles: CliRole[] };

type SourceFile = { rel: string; bytes: Uint8Array };

type SkillSource = { name: string; dirs: string[]; files: SourceFile[] };

type CommandSource = { name: string; path: string; text: string };

type Sources = {
    repoRoot: string;
    okfDir: string;
    okfDisplay: string;
    okfSourceDisplay: string;
    config: CliConfig;
    concepts: Concept[];
    texts: Map<string, string>;
    skills: SkillSource[];
    commands: CommandSource[];
    guardHook: Uint8Array;
    guardModule: string;
    repoHead: string | null;
    dirty: boolean | null;
};

type PlannedFile = { rel: string; kind: "file"; bytes: Uint8Array; hash: string };

type PlannedTree = { rel: string; kind: "tree"; dirs: string[]; files: Map<string, Uint8Array>; hash: string };

type PlannedItem = PlannedFile | PlannedTree;

type PlannedSetting = { id: string; file: string; path: string[]; value: unknown };

type PlannedEntries = { id: string; file: string; path: string[]; items: unknown[]; guard: boolean };

type TargetContent = {
    target: CliTarget;
    home: string;
    homeDisplay: string;
    items: PlannedItem[];
    settings: PlannedSetting[];
    entries: PlannedEntries[];
    skillNames: string[];
    guardHookPath: string;
    hookRels: string[];
    hookLines: Map<string, string>;
};

type ItemActionKind = "create" | "backup-create" | "update" | "unchanged" | "conflict";

type ItemAction = { item: PlannedItem; action: ItemActionKind; current: string | null; previous: ItemRecord | null; inheritedFrom: string | null; backup: ItemBackup | null; guard: boolean };

type RetireAction = { rel: string; record: ItemRecord; action: "retire" | "keep" | "gone" };

type SettingAction = { setting: PlannedSetting; action: "set" | "unchanged" | "conflict"; current: ValueState; previous: SettingRecord | null; next: SettingRecord | null };

type SettingRetire = { id: string; record: SettingRecord; action: "revert" | "keep"; current: ValueState };

type EntryAction = { entries: PlannedEntries; current: unknown[]; ownedBefore: unknown[]; add: unknown[]; remove: unknown[]; skipped: boolean; previous: EntryRecord | null };

type EntryRetire = { id: string; record: EntryRecord; remove: unknown[] };

type EntryChange = { id: string; file: string; path: string[]; ownedBefore: unknown[]; desired: unknown[]; add: unknown[] };

type JsonUpdate = { applied: boolean; bytes: Uint8Array | null };

type ValueState = { present: boolean; value: unknown };

type CodexConfigState = { config: Record<string, unknown>; version: string | null };

type TargetPlan = {
    content: TargetContent;
    record: CliRecord | null;
    items: ItemAction[];
    retires: RetireAction[];
    settings: SettingAction[];
    settingRetires: SettingRetire[];
    entries: EntryAction[];
    entryRetires: EntryRetire[];
    guardConflict: string[];
    trustBlockers: string[];
    stamp: string;
};

type Counters = { created: number; updated: number; unchanged: number; conflicts: number; retired: number; changes: number };

type HookRun = { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean };

type ShellInvocation = { label: string; cmd: string[]; verbatim: boolean };

const TARGET_NAMES: CliTarget[] = ["claude", "codex"];
const PLACEHOLDER_NAMES = ["__OKF_DIR__", "__OKF_SOURCE_DIR__", "__CLI_HOME__", "__SKILL_DIR__"];
const INSTRUCTION_FILES: Record<CliTarget, string> = { claude: "CLAUDE.md", codex: "AGENTS.md" };
const RULE_SOURCES = ["rules/RULES.md", "rules/AGENTS.md", "rules/PERSONALITY.md"];
const ROLE_BODY_DRIVERS: Record<string, CliTarget> = { claudeAgent: "claude", codex: "codex" };
const CLAUDE_SETTINGS_FILE = "settings.json";
const CODEX_HOOKS_FILE = "hooks.json";
const CODEX_CONFIG_FILE = "config.toml";
const CODEX_OVERRIDE_FILE = "AGENTS.override.md";
const CLAUDE_HOOK_MATCHER = "Bash|PowerShell|^mcp__";
const CODEX_GUARD_MATCHER = "^(Bash|mcp__.*)$";
const CODEX_KNOWLEDGE_MATCHER = "^(apply_patch|Edit|Write)$";
const HOOK_TIMEOUT_SECONDS = 30;
const HOOK_DIR = "hello-omp/hooks";
const GUARD_HOOK_NAME = "GuardHook.ts";
const NAMESPACE_DIRS = ["rules/hello-omp", "hello-omp/hooks", "hello-omp/agents/claude", "hello-omp/agents/codex", "hello-omp/agents", "hello-omp"];
const APP_SERVER_TIMEOUT_MS = 60000;
const SELF_TEST_TIMEOUT_MS = 30000;
const COMMAND_SECTION_TITLE = "## 사용자가 직접 호출했을 때";
const ROLE_TABLE_INTRO = "검토자 provider는 결과를 확정한 쪽(코드는 실제로 쓴 모델, 설계는 설계 문서를 확정한 메인)의 반대로 고른다. 모델 ID와 추론 강도 옵션 키는 `delegate_task` 전에 `orchestrator_capabilities`로 확인한다.";
const ROLE_TABLE_HEADER = "| 역할 | 다른 provider에 맡길 때 (T3 `delegate_task`) | 이 CLI 안에서 맡길 때 |\n|---|---|---|";
const APPROVAL_SUFFIX = "(사용자 승인 후)";
const DANGER_SAMPLES = ["rm -rf ./homp-probe-missing", "docker volume rm homp-probe"];
const SAFE_SAMPLE = "git status";
const KNOWLEDGE_PROBE_PATCH = "*** Begin Patch\n*** Update File: homp-probe.unmatched-extension\n*** End Patch";
const HOOK_PATH_ALLOWED = /^[\p{L}\p{N}._\-/:\\~+@]+$/u;
const RULE_PATH_FORBIDDEN = /[()]/;
const RUST_WHITESPACE = /[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;
const SAFE_SCALAR = /^[A-Za-z0-9._-]+$/;
const CODEX_SKILL_NAME_LIMIT = 64;
const TEST_EXIT_VARIABLE = "HELLO_OMP_TEST_EXIT_AFTER";
const TEST_EXIT_CODE = 99;
const TEST_PAUSE_STAGE_VARIABLE = "HELLO_OMP_TEST_PAUSE_AT";
const TEST_PAUSE_FILE_VARIABLE = "HELLO_OMP_TEST_PAUSE_FILE";
const TEST_PAUSE_LIMIT_MS = 120000;
const CONFIG_MODIFIED_TEXT = "Configuration was modified since last read";
const STATE_REL = ".hello-omp";
const USAGE = "사용법: bun scripts/deploy-cli.ts --target <claude|codex|all|recorded> [--okf-dir <경로>] [--check] [--uninstall] [--codex-bin <경로>] [--claude-bin <경로>]\n       bun scripts/deploy-cli.ts --status [--expect-head <sha>]";
const GUARD_STAGE_TEXT: Record<GuardStage, string> = {
    "none": "가드 미확인",
    "conflict": "가드 충돌(실행·신뢰·등록 안 함)",
    "trust-stopped": "신뢰 단계 중단",
    "test-failed": "판정 시험 실패",
    "tested": "① 판정 시험 통과",
    "trusted": "① 판정 시험 통과 ② 신뢰 등록 완료",
};

const UTF8 = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { ignoreBOM: true });

function TestExit(stage: string): void
{
    if (Bun.env[TEST_EXIT_VARIABLE] === stage)
    {
        console.log(`시험용 강제 종료: ${stage} 단계 직후`);
        process.exit(TEST_EXIT_CODE);
    }
}

async function TestPause(stage: string): Promise<void>
{
    const file = Bun.env[TEST_PAUSE_FILE_VARIABLE];

    if (Bun.env[TEST_PAUSE_STAGE_VARIABLE] !== stage || file === undefined)
    {
        return;
    }

    await Bun.write(`${file}.ready`, stage);

    for (let waited = 0; waited < TEST_PAUSE_LIMIT_MS && !(await Bun.file(`${file}.go`).exists()); waited += 100)
    {
        await Bun.sleep(100);
    }
}

function Slash(path: string): string
{
    return path.replaceAll("\\", "/");
}

function Sha256(bytes: Uint8Array | string): string
{
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function ErrorText(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

function ParseArguments(argv: string[]): Options | null
{
    const options: Options = { target: null, okfDir: null, check: false, status: false, expectHead: null, uninstall: false, codexBin: null, claudeBin: null };
    const valued: Record<string, keyof Options> = { "--target": "target", "--okf-dir": "okfDir", "--expect-head": "expectHead", "--codex-bin": "codexBin", "--claude-bin": "claudeBin" };

    for (let index = 0; index < argv.length; index++)
    {
        const argument = argv[index];
        const key = Object.hasOwn(valued, argument) ? valued[argument] : undefined;

        if (key !== undefined)
        {
            const value = argv[index + 1];

            if (value === undefined || value.startsWith("--"))
            {
                return null;
            }

            (options as Record<string, unknown>)[key] = value;
            index++;
        }
        else if (argument === "--check")
        {
            options.check = true;
        }
        else if (argument === "--status")
        {
            options.status = true;
        }
        else if (argument === "--uninstall")
        {
            options.uninstall = true;
        }
        else
        {
            return null;
        }
    }

    if (options.status)
    {
        return options.target === null && !options.check && !options.uninstall ? options : null;
    }

    if (options.expectHead !== null || options.target === null || !["claude", "codex", "all", "recorded"].includes(options.target))
    {
        return null;
    }

    return options;
}

function HomeFor(target: CliTarget): string
{
    const configured = target === "claude" ? Bun.env.CLAUDE_CONFIG_DIR : Bun.env.CODEX_HOME;
    return resolve(configured !== undefined && configured !== "" ? configured : join(homedir(), target === "claude" ? ".claude" : ".codex"));
}

function RunGit(repoRoot: string, args: string[]): string | null
{
    const git = Bun.which("git");

    if (!git)
    {
        return null;
    }

    const result = Bun.spawnSync({ cmd: [git, "-C", repoRoot, ...args], stdout: "pipe", stderr: "pipe" });
    return result.exitCode === 0 ? result.stdout.toString() : null;
}

function RunOmp(args: string[]): string | null
{
    const omp = Bun.which("omp");

    if (!omp)
    {
        return null;
    }

    const result = Bun.spawnSync({ cmd: [omp, ...args], stdout: "pipe", stderr: "pipe" });

    if (result.exitCode !== 0)
    {
        throw new DeployStop(`omp ${args.join(" ")} 실행이 실패했다: ${result.stderr.toString().trim() || result.stdout.toString().trim()}`);
    }

    return result.stdout.toString();
}

function ReadVersion(binary: string): string
{
    const result = Bun.spawnSync({ cmd: [binary, "--version"], stdout: "pipe", stderr: "pipe" });
    return result.exitCode === 0 ? result.stdout.toString().trim() : `버전 확인 실패(종료 코드 ${result.exitCode})`;
}

async function ResolveBinary(given: string | null, name: string): Promise<string | null>
{
    if (given !== null)
    {
        const path = resolve(given);
        return (await GetEntry(path))?.isFile() ? path : null;
    }

    return Bun.which(name);
}

function RenderText(text: string, target: CliTarget, placeholders: Record<string, string>, source: string, errors: string[]): string
{
    let rendered: string;

    try
    {
        rendered = RenderTarget(text, target, placeholders, source);
    }
    catch (error)
    {
        errors.push(`렌더 오류: ${ErrorText(error)}`);
        return "";
    }

    for (const name of PLACEHOLDER_NAMES)
    {
        if (rendered.includes(name))
        {
            errors.push(`렌더 오류: ${source}의 ${target} 렌더 결과에 치환되지 않은 ${name}가 남았다`);
        }
    }

    return rendered;
}

function StripFrontmatter(text: string): string
{
    return text.replace(FRONTMATTER_PATTERN, "");
}

function ParseFrontmatter(text: string, source: string, errors: string[]): Record<string, unknown>
{
    const match = text.match(FRONTMATTER_PATTERN);

    if (!match)
    {
        return {};
    }

    try
    {
        const value = Bun.YAML.parse(match[1]);
        return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    }
    catch (error)
    {
        errors.push(`frontmatter 오류: ${source}: ${ErrorText(error)}`);
        return {};
    }
}

function TomlString(value: string): string
{
    let escaped = "";

    for (const character of value)
    {
        const code = character.codePointAt(0) ?? 0;

        if (character === "\"")
        {
            escaped += "\\\"";
        }
        else if (character === "\\")
        {
            escaped += "\\\\";
        }
        else if (character === "\n")
        {
            escaped += "\\n";
        }
        else if (character === "\t")
        {
            escaped += "\\t";
        }
        else if (code < 0x20 || code === 0x7f)
        {
            escaped += `\\u${code.toString(16).padStart(4, "0")}`;
        }
        else
        {
            escaped += character;
        }
    }

    return `"${escaped}"`;
}

function VerifyFrontmatter(text: string, expected: Record<string, unknown>, source: string, errors: string[]): void
{
    const parsed = ParseFrontmatter(text, source, errors);

    for (const [key, value] of Object.entries(expected))
    {
        if (!Bun.deepEquals(parsed[key], value))
        {
            errors.push(`생성 검증 오류: ${source}의 frontmatter ${key}가 다시 파싱한 값 ${JSON.stringify(parsed[key])}와 기대값 ${JSON.stringify(value)}이 다르다`);
        }
    }
}

function ValidateConfig(value: unknown, errors: string[]): CliConfig
{
    const config = value as CliConfig;
    const scalars: [string, unknown][] = [["claude.model", config?.claude?.model], ["claude.effort", config?.claude?.effort], ["claude.autoUpdatesChannel", config?.claude?.autoUpdatesChannel], ["codex.model", config?.codex?.model], ["codex.effort", config?.codex?.effort]];

    for (const [name, scalar] of scalars)
    {
        if (typeof scalar !== "string" || !SAFE_SCALAR.test(scalar))
        {
            errors.push(`config/cli.json 오류: ${name}가 영문·숫자·._- 로 된 문자열이 아니다`);
        }
    }

    if (!Array.isArray(config?.roles))
    {
        errors.push("config/cli.json 오류: roles가 배열이 아니다");
        return config;
    }

    for (const role of config.roles)
    {
        if (typeof role?.name !== "string" || !SAFE_SCALAR.test(role.name) || typeof role.label !== "string")
        {
            errors.push(`config/cli.json 오류: 역할 ${JSON.stringify(role?.name)}의 name·label 형식이 맞지 않는다`);
            continue;
        }

        for (const target of TARGET_NAMES)
        {
            const entry = role[target];
            const delegate = entry?.delegate;
            const agent = entry?.agent;

            if (delegate && (ROLE_BODY_DRIVERS[delegate.driverKind] === undefined || !SAFE_SCALAR.test(delegate.model) || !SAFE_SCALAR.test(delegate.effort)))
            {
                errors.push(`config/cli.json 오류: ${role.name}.${target}.delegate의 driverKind·model·effort 형식이 맞지 않는다`);
            }

            if (agent && (!SAFE_SCALAR.test(agent.model) || !SAFE_SCALAR.test(agent.effort) || (agent.tools !== undefined && !agent.tools.every(tool => SAFE_SCALAR.test(tool)))))
            {
                errors.push(`config/cli.json 오류: ${role.name}.${target}.agent의 model·effort·tools 형식이 맞지 않는다`);
            }

            if (agent && role.body && typeof role.description !== "string")
            {
                errors.push(`config/cli.json 오류: ${role.name}에 에이전트 description이 없다`);
            }
        }
    }

    return config;
}

async function ReadTreeSource(root: string, name: string, errors: string[]): Promise<SkillSource>
{
    const skill: SkillSource = { name, dirs: [], files: [] };

    async function Visit(directory: string, prefix: string): Promise<void>
    {
        for (const entryName of (await readdir(directory)).sort())
        {
            if (OS_METADATA_PATTERN.test(entryName))
            {
                continue;
            }

            const path = join(directory, entryName);
            const rel = prefix === "" ? entryName : `${prefix}/${entryName}`;
            const entry = await lstat(path);

            if (entry.isDirectory())
            {
                skill.dirs.push(rel);
                await Visit(path, rel);
            }
            else if (entry.isFile())
            {
                skill.files.push({ rel, bytes: await Bun.file(path).bytes() });
            }
            else
            {
                errors.push(`소스 오류: 스킬 ${name}의 ${path}는 링크라 배포하지 않는다`);
            }
        }
    }

    await Visit(root, "");
    return skill;
}

async function LoadSources(repoRoot: string, okfDir: string, errors: string[]): Promise<Sources>
{
    const config = ValidateConfig(await Bun.file(join(repoRoot, "config", "cli.json")).json(), errors);
    const okfDisplay = Slash(okfDir);
    const concepts: Concept[] = [];
    const conceptFiles = await ListConcepts(okfDir);

    if (conceptFiles.length === 0)
    {
        errors.push(`사전 점검: --okf-dir ${okfDir}에 OKF 개념이 없다`);
    }

    for (const file of conceptFiles)
    {
        try
        {
            concepts.push(await ReadConcept(file.rel, file.path, okfDisplay));
        }
        catch (error)
        {
            errors.push(`OKF 오류: ${ErrorText(error)}`);
        }
    }

    const texts = new Map<string, string>();
    const textRels = [...RULE_SOURCES, ...(Array.isArray(config.roles) ? config.roles.flatMap(role => role.body ? [role.body] : []) : [])];

    for (const rel of textRels)
    {
        texts.set(rel, UTF8_DECODER.decode(await Bun.file(join(repoRoot, ...rel.split("/"))).bytes()));
    }

    const commands: CommandSource[] = [];

    for (const name of (await readdir(join(repoRoot, "commands"))).sort())
    {
        if (name.endsWith(".md") && (await lstat(join(repoRoot, "commands", name))).isFile())
        {
            const path = join(repoRoot, "commands", name);
            commands.push({ name: name.slice(0, -".md".length), path, text: UTF8_DECODER.decode(await Bun.file(path).bytes()) });
        }
    }

    const skills: SkillSource[] = [];

    for (const name of (await readdir(join(repoRoot, "skills"))).sort())
    {
        const root = join(repoRoot, "skills", name);

        if (OS_METADATA_PATTERN.test(name) || !(await lstat(root)).isDirectory())
        {
            continue;
        }

        if (!(await GetEntry(join(root, "SKILL.md")))?.isFile())
        {
            errors.push(`소스 오류: ${root}에 SKILL.md가 없다`);
            continue;
        }

        skills.push(await ReadTreeSource(root, name, errors));
    }

    const head = RunGit(repoRoot, ["rev-parse", "HEAD"]);
    const status = RunGit(repoRoot, ["status", "--porcelain"]);

    return {
        repoRoot,
        okfDir,
        okfDisplay,
        okfSourceDisplay: `${Slash(repoRoot)}/okf`,
        config,
        concepts,
        texts,
        skills,
        commands,
        guardHook: await Bun.file(join(repoRoot, "hooks", GUARD_HOOK_NAME)).bytes(),
        guardModule: BuildGuardModule(await Bun.file(join(repoRoot, "extensions", GUARD_MODULE_NAME)).text()),
        repoHead: head === null ? null : head.trim(),
        dirty: status === null ? null : status.trim() !== "",
    };
}

function BasePlaceholders(sources: Sources, homeDisplay: string): Record<string, string>
{
    return { __OKF_DIR__: sources.okfDisplay, __OKF_SOURCE_DIR__: sources.okfSourceDisplay, __CLI_HOME__: homeDisplay };
}

function ConceptSection(concepts: Concept[]): string
{
    const sorted = [...concepts].sort((left, right) =>
    {
        const leftName = `${left.name}.md`;
        const rightName = `${right.name}.md`;
        return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
    });
    const lines = sorted.map(concept => `- ${concept.displayTitle} (/${concept.rel}) — ${concept.description}${concept.globs.length > 0 ? ` [편집 대상: ${concept.globs.join(", ")}]` : ""}`);
    return `## OKF 개념 목록\n\n${lines.join("\n")}`;
}

function DelegateCell(role: CliRole, delegate: DelegateRole, homeDisplay: string): string
{
    const parts = [`\`target.driverKind: "${delegate.driverKind}"\``, `모델 \`${delegate.model}\``, `추론 강도 \`${delegate.effort}\``];

    if (role.body)
    {
        parts.push(`역할 본문 \`${homeDisplay}/hello-omp/agents/${ROLE_BODY_DRIVERS[delegate.driverKind]}/${role.name}.md\``);
    }

    return parts.join(", ");
}

function RoleSection(target: CliTarget, config: CliConfig, homeDisplay: string): string
{
    const rows: string[] = [];

    for (const role of config.roles)
    {
        const entry = role[target] ?? {};
        let delegateCell = "-";
        let localCell = "-";

        if (entry.thread)
        {
            localCell = `스레드 모델 \`${entry.thread.model}\`·추론 강도 \`${entry.thread.effort}\`(T3 스레드에서 바꿀 수 있음)`;
        }
        else
        {
            if (entry.delegate)
            {
                delegateCell = DelegateCell(role, entry.delegate, homeDisplay) + (entry.delegate.approval ? APPROVAL_SUFFIX : "");
            }

            if (entry.inherit)
            {
                localCell = "기본 하위 에이전트(모델 상속)";
            }
            else if (entry.agent)
            {
                localCell = `\`${role.name}\` 에이전트(\`${entry.agent.model}\`·\`${entry.agent.effort}\`)` + (entry.agent.approval ? APPROVAL_SUFFIX : "");
            }
        }

        rows.push(`| ${role.label} | ${delegateCell} | ${localCell} |`);
    }

    return `## 역할별 모델\n\n${ROLE_TABLE_INTRO}\n\n${ROLE_TABLE_HEADER}\n${rows.join("\n")}`;
}

function PlanFile(rel: string, content: string | Uint8Array): PlannedFile
{
    const bytes = typeof content === "string" ? UTF8.encode(content) : content;
    return { rel, kind: "file", bytes, hash: Sha256(bytes) };
}

function HashPlannedTree(dirs: string[], files: Map<string, Uint8Array>): string
{
    const children = new Map<string, { name: string; rel: string; directory: boolean }[]>();

    function Add(rel: string, directory: boolean): void
    {
        const slash = rel.lastIndexOf("/");
        const parent = slash === -1 ? "" : rel.slice(0, slash);
        const list = children.get(parent) ?? [];
        list.push({ name: rel.slice(slash + 1), rel, directory });
        children.set(parent, list);
    }

    for (const rel of dirs)
    {
        Add(rel, true);
    }

    for (const rel of files.keys())
    {
        Add(rel, false);
    }

    const entries: string[] = [];

    function Visit(prefix: string): void
    {
        const list = (children.get(prefix) ?? []).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

        for (const child of list)
        {
            if (child.directory)
            {
                entries.push(`${child.rel}/`);
                Visit(child.rel);
            }
            else
            {
                entries.push(`${child.rel} ${Sha256(files.get(child.rel) as Uint8Array)}`);
            }
        }
    }

    Visit("");
    return Sha256(entries.join("\n"));
}

function MergeCommand(skillText: string, commandBody: string, source: string, errors: string[]): string
{
    const section = /^# .*$/m.test(commandBody) ? commandBody.replace(/^# .*$/m, COMMAND_SECTION_TITLE) : `${COMMAND_SECTION_TITLE}\n\n${commandBody}`;
    const frontmatterLength = skillText.match(FRONTMATTER_PATTERN)?.[0].length ?? 0;
    const body = skillText.slice(frontmatterLength);
    const heading = body.match(/^# .*(?:\n|$)/m);

    if (!heading || heading.index === undefined)
    {
        errors.push(`렌더 오류: ${source}에 명령 절을 끼울 첫 # 제목이 없다`);
        return skillText;
    }

    const afterHeading = heading.index + heading[0].length;
    const nextSection = body.slice(afterHeading).match(/^## /m);

    if (!nextSection || nextSection.index === undefined)
    {
        return `${skillText.trimEnd()}\n\n${section.trimEnd()}\n`;
    }

    const insertAt = frontmatterLength + afterHeading + nextSection.index;
    return `${skillText.slice(0, insertAt)}${section.trimEnd()}\n\n${skillText.slice(insertAt)}`;
}

function CommandParts(command: CommandSource, target: CliTarget, placeholders: Record<string, string>, errors: string[]): { metadata: Record<string, unknown>; body: string }
{
    const metadata = ParseFrontmatter(command.text, command.path, errors);
    const rendered = RenderText(command.text, target, placeholders, command.path, errors);
    return { metadata, body: StripFrontmatter(rendered).replace(/^\n+/, "") };
}

function BuildSkills(sources: Sources, target: CliTarget, homeDisplay: string, errors: string[]): PlannedTree[]
{
    const trees: PlannedTree[] = [];
    const skillNames = new Set(sources.skills.map(skill => skill.name));

    for (const skill of sources.skills)
    {
        const skillDir = `${homeDisplay}/skills/${skill.name}`;
        const placeholders = { ...BasePlaceholders(sources, homeDisplay), __SKILL_DIR__: skillDir };
        const command = sources.commands.find(entry => entry.name === skill.name) ?? null;
        const files = new Map<string, Uint8Array>();

        for (const file of skill.files)
        {
            if (!file.rel.endsWith(".md"))
            {
                files.set(file.rel, file.bytes);
                continue;
            }

            const source = `skills/${skill.name}/${file.rel}`;
            let text = RenderText(UTF8_DECODER.decode(file.bytes), target, placeholders, source, errors);

            if (file.rel === "SKILL.md" && command)
            {
                text = MergeCommand(text, CommandParts(command, target, placeholders, errors).body, source, errors);
            }

            files.set(file.rel, UTF8.encode(text));
        }

        trees.push({ rel: `skills/${skill.name}`, kind: "tree", dirs: [...skill.dirs], files, hash: HashPlannedTree(skill.dirs, files) });
    }

    for (const command of sources.commands)
    {
        if (skillNames.has(command.name))
        {
            continue;
        }

        const skillDir = `${homeDisplay}/skills/${command.name}`;
        const placeholders = { ...BasePlaceholders(sources, homeDisplay), __SKILL_DIR__: skillDir };
        const { metadata, body } = CommandParts(command, target, placeholders, errors);
        const description = metadata.description;
        const argumentHint = metadata["argument-hint"];

        if (typeof description !== "string" || description.trim() === "")
        {
            errors.push(`소스 오류: ${command.path}에 description이 없다`);
            continue;
        }

        const expected: Record<string, unknown> = { name: command.name, description };
        const lines = ["---", `name: ${command.name}`, `description: ${JSON.stringify(description)}`];

        if (target === "claude")
        {
            if (typeof argumentHint === "string")
            {
                lines.push(`argument-hint: ${JSON.stringify(argumentHint)}`);
                expected["argument-hint"] = argumentHint;
            }

            lines.push("disable-model-invocation: true");
            expected["disable-model-invocation"] = true;
        }

        const skillText = `${lines.join("\n")}\n---\n\n${body.trimEnd()}\n`;
        const source = `skills/${command.name}/SKILL.md(${target} 생성본)`;
        VerifyFrontmatter(skillText, expected, source, errors);
        const files = new Map<string, Uint8Array>([["SKILL.md", UTF8.encode(skillText)]]);
        const dirs: string[] = [];

        if (target === "codex")
        {
            const policy = "policy:\n  allow_implicit_invocation: false\n";
            const parsed = Bun.YAML.parse(policy) as { policy?: { allow_implicit_invocation?: unknown } };

            if (parsed.policy?.allow_implicit_invocation !== false)
            {
                errors.push(`생성 검증 오류: skills/${command.name}/agents/openai.yaml의 policy가 다시 파싱되지 않는다`);
            }

            dirs.push("agents");
            files.set("agents/openai.yaml", UTF8.encode(policy));
        }

        trees.push({ rel: `skills/${command.name}`, kind: "tree", dirs, files, hash: HashPlannedTree(dirs, files) });
    }

    if (target === "codex")
    {
        for (const tree of trees)
        {
            const name = tree.rel.slice("skills/".length);

            if (name.length > CODEX_SKILL_NAME_LIMIT)
            {
                errors.push(`생성 검증 오류: Codex 스킬 이름 ${name}이 ${CODEX_SKILL_NAME_LIMIT}자를 넘는다`);
            }
        }
    }

    return trees;
}

function BuildAgents(sources: Sources, target: CliTarget, homeDisplay: string, errors: string[]): PlannedFile[]
{
    const files: PlannedFile[] = [];

    for (const role of sources.config.roles)
    {
        const entry = role[target];

        if (role.body && entry?.agent)
        {
            const agent = entry.agent;
            const body = StripFrontmatter(RenderText(sources.texts.get(role.body) ?? "", target, BasePlaceholders(sources, homeDisplay), role.body, errors)).trim();
            const description = role.description ?? "";

            if (target === "claude")
            {
                const lines = ["---", `name: ${role.name}`, `description: ${JSON.stringify(description)}`];
                const expected: Record<string, unknown> = { name: role.name, description, model: agent.model, effort: agent.effort };

                if (agent.tools)
                {
                    lines.push(`tools: ${JSON.stringify(agent.tools.join(", "))}`);
                    expected.tools = agent.tools.join(", ");
                }

                lines.push(`model: ${JSON.stringify(agent.model)}`, `effort: ${JSON.stringify(agent.effort)}`, "---");
                const text = `${lines.join("\n")}\n\n${body}\n`;
                VerifyFrontmatter(text, expected, `agents/${role.name}.md(claude 생성본)`, errors);
                files.push(PlanFile(`agents/${role.name}.md`, text));
            }
            else
            {
                const text = [`name = ${TomlString(role.name)}`, `description = ${TomlString(description)}`, `developer_instructions = ${TomlString(`${body}\n`)}`, `model = ${TomlString(agent.model)}`, `model_reasoning_effort = ${TomlString(agent.effort)}`, ""].join("\n");

                try
                {
                    const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
                    const expected = { name: role.name, description, developer_instructions: `${body}\n`, model: agent.model, model_reasoning_effort: agent.effort };

                    if (!Bun.deepEquals(parsed, expected))
                    {
                        errors.push(`생성 검증 오류: agents/${role.name}.toml을 다시 파싱한 값이 기대값과 다르다`);
                    }
                }
                catch (error)
                {
                    errors.push(`생성 검증 오류: agents/${role.name}.toml이 TOML로 파싱되지 않는다: ${ErrorText(error)}`);
                }

                files.push(PlanFile(`agents/${role.name}.toml`, text));
            }
        }

        const delegate = entry?.delegate;

        if (role.body && delegate)
        {
            const driver = ROLE_BODY_DRIVERS[delegate.driverKind];
            const body = StripFrontmatter(RenderText(sources.texts.get(role.body) ?? "", driver, BasePlaceholders(sources, homeDisplay), role.body, errors)).trim();
            files.push(PlanFile(`hello-omp/agents/${driver}/${role.name}.md`, `${body}\n`));
        }
    }

    return files;
}

function BuildContent(sources: Sources, target: CliTarget, home: string, errors: string[]): TargetContent
{
    const homeDisplay = Slash(home);
    const placeholders = BasePlaceholders(sources, homeDisplay);
    const parts = [`# hello-omp CLI 지침 (생성본) HOMP-CLI-${target}-BEGIN`];

    for (const rel of RULE_SOURCES)
    {
        parts.push(RenderText(sources.texts.get(rel) ?? "", target, placeholders, rel, errors).trim());
    }

    parts.push(ConceptSection(sources.concepts), RoleSection(target, sources.config, homeDisplay), "HOMP-CLI-END");
    const items: PlannedItem[] = [PlanFile(INSTRUCTION_FILES[target], `${parts.join("\n\n")}\n`.replaceAll("\r\n", "\n"))];
    const skills = BuildSkills(sources, target, homeDisplay, errors);
    items.push(...BuildAgents(sources, target, homeDisplay, errors), ...skills);

    const onEdit = sources.concepts.filter(concept => concept.globs.length > 0);
    const knowledge: KnowledgeConfig = { rules: onEdit.map(concept => ({ globs: concept.globs, concepts: [`${sources.okfDisplay}/${concept.rel}`] })) };
    const hookRels = [`${HOOK_DIR}/${GUARD_HOOK_NAME}`, `${HOOK_DIR}/${GUARD_MODULE_NAME}`, `${HOOK_DIR}/${KNOWLEDGE_FILE_NAME}`];
    items.push(PlanFile(hookRels[0], sources.guardHook), PlanFile(hookRels[1], sources.guardModule), PlanFile(hookRels[2], `${JSON.stringify(knowledge, null, 4)}\n`));

    const bunPath = Slash(process.execPath);
    const guardHookPath = `${homeDisplay}/${HOOK_DIR}/${GUARD_HOOK_NAME}`;
    const settings: PlannedSetting[] = [];
    const entries: PlannedEntries[] = [];
    const hookLines = new Map<string, string>();

    if (target === "claude")
    {
        for (const concept of onEdit)
        {
            const paths = concept.globs.map(glob => `**/${glob}`);
            const text = `---\npaths:\n${paths.map(path => `  - ${JSON.stringify(path)}`).join("\n")}\n---\n\n${concept.body}\n`;
            VerifyFrontmatter(text, { paths }, `rules/hello-omp/${concept.name}.md`, errors);
            items.push(PlanFile(`rules/hello-omp/${concept.name}.md`, text));
        }

        const model = sources.config.claude.model;
        settings.push(Setting(CLAUDE_SETTINGS_FILE, ["model"], model), Setting(CLAUDE_SETTINGS_FILE, ["modelSettings", model, "effortLevel"], sources.config.claude.effort), Setting(CLAUDE_SETTINGS_FILE, ["autoUpdatesChannel"], sources.config.claude.autoUpdatesChannel));
        const readPaths = [sources.okfDisplay, ...skills.map(tree => `${homeDisplay}/${tree.rel}`)];

        for (const path of readPaths)
        {
            if (RULE_PATH_FORBIDDEN.test(path))
            {
                errors.push(`사전 점검: Claude Read 권한 규칙에 넣을 경로 ${path}에 괄호가 있어 규칙 문법으로 쓸 수 없다`);
            }
        }

        entries.push({ id: `${CLAUDE_SETTINGS_FILE}:permissions.allow`, file: CLAUDE_SETTINGS_FILE, path: ["permissions", "allow"], items: readPaths.map(path => `Read(${ClaudeAbsoluteRule(path)}/**)`), guard: false });
        entries.push({ id: `${CLAUDE_SETTINGS_FILE}:hooks.PreToolUse`, file: CLAUDE_SETTINGS_FILE, path: ["hooks", "PreToolUse"], items: [{ matcher: CLAUDE_HOOK_MATCHER, hooks: [{ type: "command", command: bunPath, args: [guardHookPath, "claude"], timeout: HOOK_TIMEOUT_SECONDS, onFailure: "block" }] }], guard: true });
        hookLines.set("claude", `${bunPath} ${guardHookPath} claude`);
    }
    else
    {
        settings.push(Setting(CODEX_CONFIG_FILE, ["model"], sources.config.codex.model), Setting(CODEX_CONFIG_FILE, ["model_reasoning_effort"], sources.config.codex.effort));
        const guardLine = `${bunPath} ${guardHookPath} codex`;
        const knowledgeLine = `${bunPath} ${guardHookPath} codex-knowledge`;
        entries.push({
            id: `${CODEX_HOOKS_FILE}:hooks.PreToolUse`,
            file: CODEX_HOOKS_FILE,
            path: ["hooks", "PreToolUse"],
            items: [
                { matcher: CODEX_GUARD_MATCHER, hooks: [{ type: "command", command: guardLine, commandWindows: guardLine, timeout: HOOK_TIMEOUT_SECONDS, onFailure: "block" }] },
                { matcher: CODEX_KNOWLEDGE_MATCHER, hooks: [{ type: "command", command: knowledgeLine, commandWindows: knowledgeLine, timeout: HOOK_TIMEOUT_SECONDS }] },
            ],
            guard: true,
        });
        hookLines.set("codex", guardLine);
        hookLines.set("codex-knowledge", knowledgeLine);
    }

    for (const path of [bunPath, guardHookPath])
    {
        if (!HOOK_PATH_ALLOWED.test(path))
        {
            errors.push(`사전 점검: hook 명령에 들어갈 경로 ${path}에 허용 문자(글자·숫자·. _ - / : \\ ~ + @) 밖의 문자가 있어 셸과 무관한 호출을 보장할 수 없다`);
        }
    }

    return { target, home, homeDisplay, items, settings, entries, skillNames: skills.map(tree => tree.rel.slice("skills/".length)), guardHookPath, hookRels, hookLines };
}

function Setting(file: string, path: string[], value: unknown): PlannedSetting
{
    return { id: `${file}:${path.map(segment => segment.includes(".") ? JSON.stringify(segment) : segment).join(".")}`, file, path, value };
}

function ClaudeAbsoluteRule(path: string): string
{
    const drive = path.match(/^([A-Za-z]):\/(.*)$/);
    return drive ? `//${drive[1].toLowerCase()}/${drive[2]}` : `/${path}`;
}

function IsPlainObject(value: unknown): value is Record<string, unknown>
{
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ReadPath(root: Record<string, unknown>, path: string[]): ValueState
{
    let current: unknown = root;

    for (const segment of path)
    {
        if (!IsPlainObject(current) || !Object.hasOwn(current, segment))
        {
            return { present: false, value: undefined };
        }

        current = current[segment];
    }

    return { present: true, value: current };
}

function CheckPathShape(root: Record<string, unknown>, path: string[], leafArray: boolean, label: string): string | null
{
    let current: unknown = root;

    for (let index = 0; index < path.length; index++)
    {
        if (!IsPlainObject(current))
        {
            return `${label}의 ${path.slice(0, index).join(".")}가 객체가 아니라 관리 키를 쓸 수 없다`;
        }

        if (!Object.hasOwn(current, path[index]))
        {
            return null;
        }

        current = current[path[index]];
    }

    return leafArray && !Array.isArray(current) ? `${label}의 ${path.join(".")}가 배열이 아니라 관리 항목을 쓸 수 없다` : null;
}

function WritePath(root: Record<string, unknown>, path: string[], value: unknown): void
{
    let current = root;

    for (const segment of path.slice(0, -1))
    {
        if (!IsPlainObject(current[segment]))
        {
            current[segment] = {};
        }

        current = current[segment] as Record<string, unknown>;
    }

    current[path[path.length - 1]] = value;
}

function DeletePath(root: Record<string, unknown>, path: string[]): void
{
    const chain: Record<string, unknown>[] = [root];

    for (const segment of path.slice(0, -1))
    {
        const next = chain[chain.length - 1][segment];

        if (!IsPlainObject(next))
        {
            return;
        }

        chain.push(next);
    }

    delete chain[chain.length - 1][path[path.length - 1]];

    for (let index = chain.length - 1; index > 0; index--)
    {
        if (Object.keys(chain[index]).length > 0)
        {
            break;
        }

        delete chain[index - 1][path[index - 1]];
    }
}

async function ReadBytes(path: string): Promise<Uint8Array | null>
{
    const entry = await GetEntry(path);

    if (!entry)
    {
        return null;
    }

    if (!entry.isFile())
    {
        throw new DeployStop(`${path}가 일반 파일이 아니라 읽지 않는다`);
    }

    return await readFile(path);
}

function SameBytes(left: Uint8Array | null, right: Uint8Array | null): boolean
{
    if (left === null || right === null)
    {
        return left === right;
    }

    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function ParseJsonObject(bytes: Uint8Array | null, path: string): Record<string, unknown>
{
    if (bytes === null)
    {
        return {};
    }

    let value: unknown;

    try
    {
        value = JSON.parse(new TextDecoder().decode(bytes));
    }
    catch (error)
    {
        throw new DeployStop(`${path}가 올바른 JSON이 아니라 관리 키를 쓸 수 없다: ${ErrorText(error)}`);
    }

    if (!IsPlainObject(value))
    {
        throw new DeployStop(`${path}의 최상위가 JSON 객체가 아니다`);
    }

    return value;
}

async function CasJsonUpdate(path: string, update: (root: Record<string, unknown>) => boolean): Promise<JsonUpdate>
{
    const before = await ReadBytes(path);
    const root = ParseJsonObject(before, path);
    const original = JSON.stringify(root);

    if (!update(root))
    {
        return { applied: false, bytes: before };
    }

    if (JSON.stringify(root) === original)
    {
        return { applied: true, bytes: before };
    }

    const bytes = UTF8.encode(`${JSON.stringify(root, null, 2)}\n`);
    const existing = await stat(path).catch(() => null);
    const temporary = await WriteExclusiveTemp(dirname(path), basename(path), bytes, existing ? existing.mode & 0o777 : DefaultFileMode());

    try
    {
        if (!(await ReplaceFile(temporary, path, async () => SameBytes(await ReadBytes(path), before))))
        {
            await unlink(temporary);
            return { applied: false, bytes: before };
        }
    }
    catch (error)
    {
        await unlink(temporary).catch(() => undefined);
        throw error;
    }

    return { applied: true, bytes };
}

async function HashEntry(path: string): Promise<string | null>
{
    const entry = await GetEntry(path);

    if (!entry)
    {
        return null;
    }

    if (entry.isFile())
    {
        return await HashFile(path);
    }

    if (entry.isDirectory())
    {
        return await HashTree(path);
    }

    return "link";
}

function ItemPath(home: string, rel: string): string
{
    return join(home, ...rel.split("/"));
}

function BackupRel(stamp: string, rel: string): string
{
    return `${STATE_REL}/backup/${stamp}/${rel}`;
}

function StageRel(stamp: string, rel: string): string
{
    return `${STATE_REL}/stage-${stamp}/${rel}`;
}

function PendingRel(rel: string): string
{
    return `${STATE_REL}/pending/${rel}`;
}

function RetiredRel(stamp: string, rel: string): string
{
    return `${STATE_REL}/retired/${stamp}/${rel}`;
}

function AcceptedHashes(record: ItemRecord): string[]
{
    return [record.hash, record.next].filter((hash): hash is string => typeof hash === "string");
}

function AcceptedValues(record: SettingRecord): ValueState[]
{
    const values: ValueState[] = [{ present: true, value: record.to }];

    if (record.pending)
    {
        values.push({ present: !record.fromAbsent, value: record.from });
    }

    return values;
}

function SameState(left: ValueState, right: ValueState): boolean
{
    return left.present === right.present && (!left.present || Bun.deepEquals(left.value, right.value));
}

function ContainsValue(list: unknown[], value: unknown): boolean
{
    return list.some(item => Bun.deepEquals(item, value));
}

function KeyPath(path: string[]): string
{
    return path.map(segment => /^[A-Za-z0-9_-]+$/.test(segment) ? segment : `"${segment.replace(/[\\"]/g, "\\$&")}"`).join(".");
}

async function ReadCodexConfig(server: CodexAppServer, home: string): Promise<CodexConfigState>
{
    const result = await server.ReadConfig(home);
    const user = (result.layers ?? []).find(layer => layer.name.type === "user" && !layer.name.profile);
    return { config: IsPlainObject(user?.config) ? user.config : {}, version: user?.version ?? null };
}

class CodexConnection
{
    #mBinary: string;
    #mServer: CodexAppServer | null = null;

    constructor(binary: string)
    {
        this.#mBinary = binary;
    }

    async Get(home: string): Promise<CodexAppServer>
    {
        if (this.#mServer === null)
        {
            await mkdir(home, { recursive: true });
            this.#mServer = await CodexAppServer.Start(this.#mBinary, APP_SERVER_TIMEOUT_MS);
        }

        return this.#mServer;
    }

    async Close(): Promise<void>
    {
        await this.#mServer?.Close();
        this.#mServer = null;
    }
}

async function ReadSettingsFile(home: string, file: string, codex: CodexConnection | null): Promise<Record<string, unknown>>
{
    const path = join(home, file);
    const bytes = await ReadBytes(path);

    if (file !== CODEX_CONFIG_FILE)
    {
        return ParseJsonObject(bytes, path);
    }

    if (bytes === null)
    {
        return {};
    }

    try
    {
        const parsed: unknown = Bun.TOML.parse(new TextDecoder().decode(bytes));
        return IsPlainObject(parsed) ? parsed : {};
    }
    catch (error)
    {
        if (!codex)
        {
            throw new DeployStop(`${path}를 TOML로 읽지 못했다: ${ErrorText(error)}`);
        }

        return (await ReadCodexConfig(await codex.Get(home), home)).config;
    }
}

async function PlanTarget(content: TargetContent, record: CliRecord | null, codex: CodexConnection | null, errors: string[]): Promise<TargetPlan>
{
    const home = content.home;
    const stamp = Stamp();
    const items: ItemAction[] = [];
    const plannedRels = new Set(content.items.map(item => item.rel));
    const inheritedRels = new Set<string>();
    const stateStats = record === null ? [] : await Promise.all([stat(StateDir(home)).catch(() => null), stat(join(home, STATE_REL.toUpperCase())).catch(() => null)]);
    const caseInsensitive = stateStats.length === 2 && stateStats[0] !== null && stateStats[1] !== null && stateStats[0].dev === stateStats[1].dev && stateStats[0].ino === stateStats[1].ino;

    for (const item of content.items)
    {
        let previous = record?.items[item.rel] ?? null;
        let inheritedFrom: string | null = null;

        if (previous === null && caseInsensitive)
        {
            const folded = FoldItemKey(item.rel);
            const twin = Object.keys(record?.items ?? {}).find(rel => !plannedRels.has(rel) && !inheritedRels.has(rel) && FoldItemKey(rel) === folded);

            if (twin !== undefined)
            {
                previous = (record as CliRecord).items[twin];
                inheritedFrom = twin;
                inheritedRels.add(twin);
            }
        }

        const current = await HashEntry(ItemPath(home, item.rel));
        let action: ItemActionKind;
        let backup: ItemBackup | null = previous?.backup ?? null;

        if (previous === null)
        {
            action = current === null ? "create" : "backup-create";
            backup = current === null ? null : { path: BackupRel(stamp, item.rel), hash: current };
        }
        else if (previous.hash === null && previous.backup && !(await GetEntry(ItemPath(home, previous.backup.path))))
        {
            action = current === null ? "create" : "backup-create";
            backup = current === null ? null : { path: previous.backup.path, hash: current };
        }
        else if (current === item.hash)
        {
            action = "unchanged";
        }
        else if (current === null && previous.hash === null)
        {
            action = "create";
        }
        else if (current !== null && AcceptedHashes(previous).includes(current))
        {
            action = "update";
        }
        else
        {
            action = "conflict";
        }

        items.push({ item, action, current, previous, inheritedFrom, backup, guard: content.hookRels.includes(item.rel) });
    }

    const retires: RetireAction[] = [];

    for (const [rel, itemRecord] of Object.entries(record?.items ?? {}))
    {
        if (plannedRels.has(rel) || inheritedRels.has(rel))
        {
            continue;
        }

        const current = await HashEntry(ItemPath(home, rel));
        retires.push({ rel, record: itemRecord, action: current === null ? "gone" : AcceptedHashes(itemRecord).includes(current) ? "retire" : "keep" });
    }

    const files = new Map<string, Record<string, unknown>>();

    for (const file of new Set([...content.settings.map(setting => setting.file), ...content.entries.map(entry => entry.file), ...Object.values(record?.settings ?? {}).map(setting => setting.file), ...Object.values(record?.entries ?? {}).map(entry => entry.file)]))
    {
        try
        {
            files.set(file, await ReadSettingsFile(home, file, codex));
        }
        catch (error)
        {
            errors.push(`사전 점검: ${ErrorText(error)}`);
            files.set(file, {});
        }
    }

    const settings: SettingAction[] = [];

    for (const setting of content.settings)
    {
        const root = files.get(setting.file) ?? {};
        const shape = CheckPathShape(root, setting.path, false, join(home, setting.file));

        if (shape)
        {
            errors.push(`사전 점검: ${shape}`);
            continue;
        }

        const current = ReadPath(root, setting.path);
        const previous = record?.settings[setting.id] ?? null;
        const original = previous ? previous.original : current.value;
        const originalAbsent = previous ? previous.originalAbsent : !current.present;

        if (SameState(current, { present: true, value: setting.value }))
        {
            settings.push({ setting, action: "unchanged", current, previous, next: { file: setting.file, path: setting.path, original, originalAbsent, from: current.value, fromAbsent: false, to: setting.value } });
        }
        else if (previous === null || AcceptedValues(previous).some(value => SameState(value, current)))
        {
            settings.push({ setting, action: "set", current, previous, next: { file: setting.file, path: setting.path, original, originalAbsent, from: current.value, fromAbsent: !current.present, to: setting.value, pending: true } });
        }
        else
        {
            settings.push({ setting, action: "conflict", current, previous, next: null });
        }
    }

    const plannedSettingIds = new Set(content.settings.map(setting => setting.id));
    const settingRetires: SettingRetire[] = [];

    for (const [id, settingRecord] of Object.entries(record?.settings ?? {}))
    {
        if (plannedSettingIds.has(id))
        {
            continue;
        }

        const current = ReadPath(files.get(settingRecord.file) ?? {}, settingRecord.path);
        const action = AcceptedValues(settingRecord).some(value => SameState(value, current)) ? "revert" : "keep";
        settingRetires.push({ id, record: settingRecord, action, current });
    }

    const guardConflict = items.filter(action => action.guard && action.action === "conflict").map(action => action.item.rel);
    const entries: EntryAction[] = [];

    for (const planned of content.entries)
    {
        const root = files.get(planned.file) ?? {};
        const shape = CheckPathShape(root, planned.path, true, join(home, planned.file));

        if (shape)
        {
            errors.push(`사전 점검: ${shape}`);
            continue;
        }

        const currentValue = ReadPath(root, planned.path);
        const current = Array.isArray(currentValue.value) ? currentValue.value : [];
        const previous = record?.entries[planned.id] ?? null;
        const ownedBefore = previous ? [...previous.owned, ...previous.removing] : [];
        const skipped = planned.guard && guardConflict.length > 0;
        const remove = skipped ? [] : ownedBefore.filter(item => ContainsValue(current, item) && !ContainsValue(planned.items, item));
        const add = skipped ? [] : planned.items.filter(item => !ContainsValue(current, item));
        entries.push({ entries: planned, current, ownedBefore, add, remove, skipped, previous });
    }

    const plannedEntryIds = new Set(content.entries.map(entry => entry.id));
    const entryRetires: EntryRetire[] = [];

    for (const [id, entryRecord] of Object.entries(record?.entries ?? {}))
    {
        if (plannedEntryIds.has(id))
        {
            continue;
        }

        const currentValue = ReadPath(files.get(entryRecord.file) ?? {}, entryRecord.path);
        const current = Array.isArray(currentValue.value) ? currentValue.value : [];
        entryRetires.push({ id, record: entryRecord, remove: [...entryRecord.owned, ...entryRecord.removing].filter(item => ContainsValue(current, item)) });
    }

    const trustBlockers = content.target === "codex" && guardConflict.length === 0 ? PredictTrustBlockers(content, files.get(CODEX_HOOKS_FILE) ?? {}, entries) : [];
    return { content, record, items, retires, settings, settingRetires, entries, entryRetires, guardConflict, trustBlockers, stamp };
}

function PredictTrustBlockers(content: TargetContent, hooksRoot: Record<string, unknown>, entries: EntryAction[]): string[]
{
    const lines = [...content.hookLines.values()];
    const events = IsPlainObject(hooksRoot.hooks) ? hooksRoot.hooks : {};
    const blockers: string[] = [];

    for (const [event, groups] of Object.entries(events))
    {
        const action = entries.find(entry => entry.entries.guard && entry.entries.path[1] === event);
        const desired = action ? action.entries.items : [];
        const final = action ? MergeOwned(action.current, action.ownedBefore, desired).next : Array.isArray(groups) ? groups : [];
        const ours = final.filter(group => IsPlainObject(group) && Array.isArray(group.hooks) && group.hooks.some(handler => IsPlainObject(handler) && [handler.command, handler.commandWindows].some(command => typeof command === "string" && lines.includes(command))));

        if (ours.length !== desired.length || ours.some(group => !ContainsValue(desired, group)))
        {
            blockers.push(`${Describe(content.home, CODEX_HOOKS_FILE)} hooks.${event}에 우리 hook 명령을 쓰는 다른 정의가 있어 Codex hook 목록이 이번 정의와 맞지 않는다`);
        }
    }

    return blockers;
}

function ProtectionTarget(plan: TargetPlan): ProtectedTarget
{
    const stamp = plan.stamp;
    const paths: (string | undefined)[] = [`${STATE_REL}/managed.json`, `${STATE_REL}/lock`];

    for (const action of plan.items)
    {
        const rel = action.item.rel;
        paths.push(rel, PendingRel(rel), BackupRel(stamp, rel), StageRel(stamp, rel), RetiredRel(stamp, `pending/${rel}`), action.backup?.path, action.previous?.backup?.path);
    }

    for (const retire of plan.retires)
    {
        paths.push(retire.rel, RetiredRel(stamp, retire.rel), retire.record.backup?.path);
    }

    for (const entry of Object.values(plan.record?.items ?? {}))
    {
        paths.push(entry.swap?.held, entry.swap?.staged);
    }

    paths.push(...plan.settings.map(action => action.setting.file), ...plan.settingRetires.map(retire => retire.record.file), ...plan.entries.map(action => action.entries.file), ...plan.entryRetires.map(retire => retire.record.file));
    return { target: plan.content.target, home: plan.content.home, writes: [...new Set(paths.filter((path): path is string => path !== undefined))], replacedTrees: plan.items.filter(action => action.item.kind === "tree").map(action => action.item.rel) };
}

function Describe(home: string, rel: string): string
{
    return `${Slash(home)}/${rel}`;
}

function PrintPlan(plan: TargetPlan, checkOnly: boolean): Counters
{
    const counters: Counters = { created: 0, updated: 0, unchanged: 0, conflicts: 0, retired: 0, changes: 0 };
    const home = plan.content.home;
    const prefix = checkOnly ? "(예정) " : "";

    for (const action of plan.items)
    {
        const path = Describe(home, action.item.rel);

        if (action.inheritedFrom !== null)
        {
            console.log(`${prefix}기록 승계: ${Describe(home, action.inheritedFrom)} → ${path} — 대소문자를 구분하지 않는 홈에서 이름의 대소문자만 바뀌어 같은 항목으로 다룬다`);
        }

        if (action.action === "create")
        {
            counters.created++;
            console.log(`${prefix}생성: ${path}`);
        }
        else if (action.action === "backup-create")
        {
            counters.created++;
            console.log(`${prefix}생성(기존 항목을 ${Describe(home, (action.backup as ItemBackup).path)}로 백업): ${path}`);
        }
        else if (action.action === "update")
        {
            counters.updated++;
            console.log(`${prefix}갱신: ${path}`);
        }
        else if (action.action === "unchanged")
        {
            counters.unchanged++;
            console.log(`변경 없음: ${path}`);
        }
        else
        {
            counters.conflicts++;
            console.log(`${prefix}충돌: ${path} — 배포 후 바뀐 파일을 보존하고 새 내용을 ${Describe(home, PendingRel(action.item.rel))}에 쓴다`);
        }
    }

    for (const retire of plan.retires)
    {
        const path = Describe(home, retire.rel);

        if (retire.action === "retire")
        {
            counters.retired++;
            console.log(`${prefix}퇴역: ${path} → ${Describe(home, RetiredRel(plan.stamp, retire.rel))}`);
        }
        else if (retire.action === "keep")
        {
            console.log(`${prefix}퇴역 보류: ${path} — 배포 후 바뀌어 남기고 관리에서 뺀다${retire.record.backup ? `(원래 항목은 ${Describe(home, retire.record.backup.path)})` : ""}`);
        }
        else
        {
            console.log(`${prefix}퇴역: ${path} — 이미 없어 기록만 지운다`);
        }
    }

    for (const action of plan.settings)
    {
        const label = `${Describe(home, action.setting.file)} ${action.setting.path.join(".")}`;

        if (action.action === "set")
        {
            counters.changes++;
            console.log(`${prefix}설정 갱신: ${label}: ${action.current.present ? JSON.stringify(action.current.value) : "(없음)"} → ${JSON.stringify(action.setting.value)}`);
        }
        else if (action.action === "unchanged")
        {
            console.log(`설정 변경 없음: ${label}`);
        }
        else
        {
            counters.conflicts++;
            console.log(`${prefix}설정 충돌: ${label} — 사용자가 바꾼 값 ${JSON.stringify(action.current.value)}을 남긴다`);
        }
    }

    for (const retire of plan.settingRetires)
    {
        const label = `${Describe(home, retire.record.file)} ${retire.record.path.join(".")}`;

        if (retire.action === "revert")
        {
            counters.changes++;
            console.log(`${prefix}설정 퇴역: ${label}: ${retire.record.originalAbsent ? "삭제" : `원래 값 ${JSON.stringify(retire.record.original)}로 복원`}`);
        }
        else
        {
            console.log(`${prefix}설정 퇴역 보류: ${label} — 사용자가 바꾼 값을 남기고 관리에서 뺀다`);
        }
    }

    for (const action of plan.entries)
    {
        const label = `${Describe(home, action.entries.file)} ${action.entries.path.join(".")}`;

        if (action.skipped)
        {
            console.log(`${prefix}항목 보류: ${label} — 가드 충돌로 hook 등록을 바꾸지 않는다`);
        }
        else if (action.add.length + action.remove.length === 0)
        {
            console.log(`항목 변경 없음: ${label}`);
        }
        else
        {
            counters.changes += action.add.length + action.remove.length;
            console.log(`${prefix}항목 갱신: ${label}: 추가 ${action.add.length}, 제거 ${action.remove.length}`);
        }
    }

    for (const retire of plan.entryRetires)
    {
        counters.changes += retire.remove.length;
        console.log(`${prefix}항목 퇴역: ${Describe(home, retire.record.file)} ${retire.record.path.join(".")}: 제거 ${retire.remove.length}`);
    }

    counters.changes += counters.created + counters.updated + counters.retired;
    return counters;
}

async function WriteTree(destination: string, tree: PlannedTree): Promise<void>
{
    await mkdir(destination, { recursive: true });

    for (const dir of tree.dirs)
    {
        await mkdir(join(destination, ...dir.split("/")), { recursive: true });
    }

    for (const [rel, bytes] of tree.files)
    {
        const path = join(destination, ...rel.split("/"));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
    }
}

async function MoveTo(source: string, destination: string): Promise<void>
{
    await mkdir(dirname(destination), { recursive: true });
    await rename(source, destination);
}

async function RemoveEmptyParents(path: string, stopAt: string): Promise<void>
{
    let current = path;

    while (IsWithin(current, stopAt) && current !== stopAt)
    {
        try
        {
            await rmdir(current);
        }
        catch
        {
            return;
        }

        current = dirname(current);
    }
}

async function StageItem(home: string, item: PlannedItem, stamp: string): Promise<string>
{
    const staged = ItemPath(home, StageRel(stamp, item.rel));

    if (item.kind === "tree")
    {
        await WriteTree(staged, item);
        return staged;
    }

    await mkdir(dirname(staged), { recursive: true });
    await writeFile(staged, item.bytes, { mode: DefaultFileMode() });
    return staged;
}

async function Publish(staged: string, destination: string, item: PlannedItem): Promise<boolean>
{
    await mkdir(dirname(destination), { recursive: true });

    if (item.kind === "tree")
    {
        if (await GetEntry(destination))
        {
            return false;
        }

        await rename(staged, destination);
        return true;
    }

    try
    {
        await link(staged, destination);
    }
    catch (error)
    {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
        {
            return false;
        }

        try
        {
            await copyFile(staged, destination, constants.COPYFILE_EXCL);
        }
        catch (copyError)
        {
            if ((copyError as NodeJS.ErrnoException).code === "EEXIST")
            {
                return false;
            }

            throw copyError;
        }
    }

    await unlink(staged);
    return true;
}

function JournalItem(action: ItemAction): ItemRecord
{
    const entry: ItemRecord = { kind: action.item.kind, hash: action.action === "update" ? action.current : null, next: action.item.hash, originalAbsent: action.backup === null };

    if (action.backup)
    {
        entry.backup = action.backup;
    }

    return entry;
}

function NoteLateConflict(counters: Counters, action: ItemAction): void
{
    counters.conflicts++;
    counters.changes--;

    if (action.action === "update")
    {
        counters.updated--;
    }
    else
    {
        counters.created--;
    }
}

async function MoveStagedToPending(home: string, rel: string, stamp: string): Promise<void>
{
    const pending = ItemPath(home, PendingRel(rel));

    if (await GetEntry(pending))
    {
        await MoveTo(pending, ItemPath(home, RetiredRel(stamp, `pending/${rel}`)));
    }

    await MoveTo(ItemPath(home, StageRel(stamp, rel)), pending);
}

async function ResolveLateConflict(home: string, record: CliRecord, action: ItemAction, stamp: string, reason: string): Promise<void>
{
    const rel = action.item.rel;

    if (await GetEntry(ItemPath(home, StageRel(stamp, rel))))
    {
        await MoveStagedToPending(home, rel, stamp);
    }

    const backup = record.items[rel]?.backup;

    if (backup && (await GetEntry(ItemPath(home, backup.path))))
    {
        record.items[rel] = { kind: action.item.kind, hash: action.previous?.hash ?? null, backup, originalAbsent: false };
    }
    else if (action.previous)
    {
        const restored: ItemRecord = { ...action.previous };
        delete restored.next;
        delete restored.swap;
        record.items[rel] = restored;
    }
    else
    {
        delete record.items[rel];
    }

    await SaveRecord(home, record);
    console.log(`충돌(적용 직전 변경): ${Describe(home, rel)} — ${reason}. 그 항목을 보존하고 새 내용을 ${Describe(home, PendingRel(rel))}에 두었다`);
}

async function SecureInstall(home: string, record: CliRecord, action: ItemAction, stamp: string): Promise<boolean>
{
    const item = action.item;
    const destination = ItemPath(home, item.rel);
    const entry = record.items[item.rel];
    const staged = await StageItem(home, item, stamp);
    const existing = await GetEntry(destination);

    if (action.action === "create" || (action.action === "backup-create" && !existing))
    {
        if (action.action === "backup-create")
        {
            delete entry.backup;
            entry.originalAbsent = true;
        }

        if (existing || !(await Publish(staged, destination, item)))
        {
            await ResolveLateConflict(home, record, action, stamp, "계획한 뒤 그 자리에 다른 항목이 생겼다");
            return false;
        }

        entry.hash = item.hash;
        delete entry.next;
        return true;
    }

    if (!existing)
    {
        await ResolveLateConflict(home, record, action, stamp, "계획한 뒤 기존 항목이 사라졌다");
        return false;
    }

    const heldRel = action.action === "backup-create" ? (action.backup as ItemBackup).path : BackupRel(stamp, item.rel);
    const held = ItemPath(home, heldRel);
    entry.swap = { held: heldRel, staged: StageRel(stamp, item.rel) };
    await SaveRecord(home, record);
    await MoveTo(destination, held);
    TestExit("held");
    const heldHash = await HashEntry(held);

    if (action.action === "backup-create")
    {
        entry.backup = { path: heldRel, hash: heldHash as string };
        entry.originalAbsent = false;
    }
    else if (heldHash === null || !AcceptedHashes(action.previous as ItemRecord).includes(heldHash))
    {
        if (!(await GetEntry(destination)))
        {
            await MoveTo(held, destination);
        }

        delete entry.swap;
        await ResolveLateConflict(home, record, action, stamp, "계획한 뒤 사용자가 바꿨다");
        return false;
    }

    if (!(await Publish(staged, destination, item)))
    {
        delete entry.swap;
        await ResolveLateConflict(home, record, action, stamp, "교체하는 사이 그 자리에 다른 항목이 생겼다");
        return false;
    }

    delete entry.swap;
    entry.hash = item.hash;
    delete entry.next;
    await SaveRecord(home, record);

    if (action.action === "update")
    {
        await rm(held, { recursive: true, force: true });
        await RemoveEmptyParents(dirname(held), StateDir(home));
    }

    return true;
}

async function SecureRetire(home: string, rel: string, record: ItemRecord, retiredRel: string): Promise<boolean>
{
    const source = ItemPath(home, rel);
    const retired = ItemPath(home, retiredRel);
    await MoveTo(source, retired);
    const moved = await HashEntry(retired);

    if (moved !== null && AcceptedHashes(record).includes(moved))
    {
        return true;
    }

    if (!(await GetEntry(source)))
    {
        await MoveTo(retired, source);
    }

    return false;
}

async function RestoreBackup(home: string, rel: string, backup: ItemBackup | undefined): Promise<string | null>
{
    if (!backup)
    {
        return null;
    }

    const destination = ItemPath(home, rel);
    const source = ItemPath(home, backup.path);

    if (await GetEntry(destination))
    {
        return `백업 복원 보류: ${Describe(home, rel)} 자리에 다른 항목이 있어 ${Describe(home, backup.path)}를 남긴다`;
    }

    if ((await HashEntry(source)) !== backup.hash)
    {
        return `백업 복원 보류: ${Describe(home, backup.path)}가 없거나 기록된 해시와 달라 되돌리지 않는다`;
    }

    await MoveTo(source, destination);
    await RemoveEmptyParents(dirname(source), StateDir(home));
    return `복원: ${Describe(home, rel)} ← ${Describe(home, backup.path)}`;
}

async function CasBatchWrite(server: CodexAppServer, edit: ConfigEdit, version: string | null): Promise<boolean>
{
    try
    {
        await server.BatchWrite([edit], version);
        return true;
    }
    catch (error)
    {
        if (ErrorText(error).includes(CONFIG_MODIFIED_TEXT))
        {
            return false;
        }

        throw error;
    }
}

async function SetSettingValue(home: string, file: string, path: string[], expected: ValueState[], value: ValueState, codex: CodexConnection | null): Promise<boolean>
{
    if (file !== CODEX_CONFIG_FILE)
    {
        const result = await CasJsonUpdate(join(home, file), root =>
        {
            if (CheckPathShape(root, path, false, file) !== null || !expected.some(state => SameState(state, ReadPath(root, path))))
            {
                return false;
            }

            if (value.present)
            {
                WritePath(root, path, value.value);
            }
            else
            {
                DeletePath(root, path);
            }

            return true;
        });
        return result.applied;
    }

    if (!codex)
    {
        throw new DeployStop("Codex 설정을 쓸 codex 실행 파일이 없다");
    }

    const server = await codex.Get(home);
    const state = await ReadCodexConfig(server, home);

    if (!expected.some(item => SameState(item, ReadPath(state.config, path))))
    {
        return false;
    }

    return await CasBatchWrite(server, { keyPath: KeyPath(path), value: value.present ? value.value : null, mergeStrategy: "replace" }, state.version);
}

function KeepSetting(record: CliRecord, action: SettingAction): void
{
    if (!action.previous)
    {
        delete record.settings[action.setting.id];
        return;
    }

    const kept: SettingRecord = { ...action.previous };
    delete kept.pending;
    record.settings[action.setting.id] = kept;
}

function MergeOwned(current: unknown[], ownedBefore: unknown[], desired: unknown[]): { next: unknown[]; owned: unknown[] }
{
    const next = [...current];
    const owned: unknown[] = [];
    const seen: unknown[] = [];

    for (const item of ownedBefore)
    {
        if (ContainsValue(seen, item))
        {
            continue;
        }

        seen.push(item);
        const index = next.findIndex(value => Bun.deepEquals(value, item));

        if (index === -1)
        {
            continue;
        }

        if (ContainsValue(desired, item))
        {
            owned.push(item);
        }
        else
        {
            next.splice(index, 1);
        }
    }

    for (const item of desired)
    {
        if (!ContainsValue(next, item))
        {
            next.push(item);
            owned.push(item);
        }
    }

    return { next, owned };
}

async function ApplyEntries(home: string, record: CliRecord, changes: EntryChange[]): Promise<Map<string, JsonUpdate>>
{
    const results = new Map<string, JsonUpdate>();

    for (const change of changes)
    {
        const kept = change.ownedBefore.filter(item => ContainsValue(change.desired, item));
        record.entries[change.id] = { file: change.file, path: change.path, owned: [...kept, ...change.add.filter(item => !ContainsValue(kept, item))], removing: change.ownedBefore.filter(item => !ContainsValue(change.desired, item)) };
    }

    if (changes.length > 0)
    {
        await SaveRecord(home, record);
    }

    for (const file of new Set(changes.map(change => change.file)))
    {
        const list = changes.filter(change => change.file === file);
        const owned = new Map<string, unknown[]>();
        const result = await CasJsonUpdate(join(home, file), root =>
        {
            for (const change of list)
            {
                if (CheckPathShape(root, change.path, true, file) !== null)
                {
                    return false;
                }

                const current = ReadPath(root, change.path);
                const merged = MergeOwned(Array.isArray(current.value) ? current.value : [], change.ownedBefore, change.desired);
                owned.set(change.id, merged.owned);

                if (merged.next.length > 0)
                {
                    WritePath(root, change.path, merged.next);
                }
                else if (current.present)
                {
                    DeletePath(root, change.path);
                }
            }

            return true;
        });

        if (result.applied)
        {
            for (const change of list)
            {
                if (change.desired.length === 0)
                {
                    delete record.entries[change.id];
                }
                else
                {
                    record.entries[change.id] = { file, path: change.path, owned: owned.get(change.id) ?? [], removing: [] };
                }
            }
        }

        results.set(file, result);
    }

    return results;
}

function ShellInvocations(line: string): ShellInvocation[]
{
    if (process.platform !== "win32")
    {
        return [{ label: "sh -c", cmd: ["sh", "-c", line], verbatim: false }];
    }

    const shells: ShellInvocation[] = [{ label: "cmd.exe /C", cmd: ["cmd.exe", "/C", `"${line}"`], verbatim: true }, { label: "powershell.exe -NoProfile -Command", cmd: ["powershell.exe", "-NoProfile", "-Command", line], verbatim: false }];
    const pwsh = Bun.which("pwsh");

    if (pwsh)
    {
        shells.push({ label: "pwsh -NoProfile -Command", cmd: [pwsh, "-NoProfile", "-Command", line], verbatim: false });
    }

    return shells;
}

async function RunHook(cmd: string[], input: string, verbatim: boolean): Promise<HookRun>
{
    const child = Bun.spawn({ cmd, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: SELF_TEST_TIMEOUT_MS, windowsVerbatimArguments: verbatim });
    child.stdin.write(input);
    child.stdin.end();
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { exitCode, stdout, stderr, timedOut: child.signalCode !== null };
}

function JudgeHook(run: HookRun, expected: "ask" | "deny" | "silent"): string | null
{
    if (run.timedOut)
    {
        return `${SELF_TEST_TIMEOUT_MS / 1000}초 안에 끝나지 않았다`;
    }

    if (run.exitCode !== 0)
    {
        return `종료 코드 ${run.exitCode}: ${(run.stderr || run.stdout).trim().slice(0, 300)}`;
    }

    if (expected === "silent")
    {
        return run.stdout.trim() === "" ? null : `무출력이어야 하는데 ${run.stdout.trim().slice(0, 300)}를 냈다`;
    }

    try
    {
        const output = JSON.parse(run.stdout) as { hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string } };
        const decision = output.hookSpecificOutput?.permissionDecision;
        return output.hookSpecificOutput?.hookEventName === "PreToolUse" && decision === expected ? null : `결정 ${expected}가 아니라 ${decision ?? "없음"}을 냈다`;
    }
    catch
    {
        return `JSON이 아닌 출력을 냈다: ${run.stdout.trim().slice(0, 300)}`;
    }
}

function BashInput(command: string): string
{
    return JSON.stringify({ session_id: "homp-selftest", transcript_path: null, cwd: tmpdir(), hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
}

async function RunSelfTest(content: TargetContent, guardHookPath: string): Promise<string[]>
{
    const cases: { label: string; cmd: string[]; verbatim: boolean; input: string; expected: "ask" | "deny" | "silent" }[] = [];
    const guardMode = content.target === "claude" ? "claude" : "codex";
    const decision = content.target === "claude" ? "ask" : "deny";
    const guardLine = (content.hookLines.get(guardMode) as string).replace(content.guardHookPath, guardHookPath);
    const samples: [string, "ask" | "deny" | "silent"][] = [...DANGER_SAMPLES.map((sample): [string, "ask" | "deny"] => [sample, decision]), [SAFE_SAMPLE, "silent"]];

    for (const shell of ShellInvocations(guardLine))
    {
        for (const [sample, expected] of samples)
        {
            cases.push({ label: `${shell.label} ${guardMode} "${sample}"`, cmd: shell.cmd, verbatim: shell.verbatim, input: BashInput(sample), expected });
        }
    }

    if (content.target === "claude")
    {
        for (const [sample, expected] of samples)
        {
            cases.push({ label: `셸 없는 실행 claude "${sample}"`, cmd: [Slash(process.execPath), guardHookPath, "claude"], verbatim: false, input: BashInput(sample), expected });
        }
    }
    else
    {
        const knowledgeInput = JSON.stringify({ session_id: `homp-selftest-${process.pid}`, hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command: KNOWLEDGE_PROBE_PATCH } });

        for (const shell of ShellInvocations((content.hookLines.get("codex-knowledge") as string).replace(content.guardHookPath, guardHookPath)))
        {
            cases.push({ label: `${shell.label} codex-knowledge 시작 확인`, cmd: shell.cmd, verbatim: shell.verbatim, input: knowledgeInput, expected: "silent" });
        }
    }

    const results = await Promise.all(cases.map(async testCase => ({ testCase, problem: JudgeHook(await RunHook(testCase.cmd, testCase.input, testCase.verbatim), testCase.expected) })));
    return results.filter(result => result.problem !== null).map(result => `${result.testCase.label}: ${result.problem}`);
}

function SamePath(left: string, right: string): boolean
{
    const normalize = (path: string) => (process.platform === "win32" ? Slash(resolve(path)).toLowerCase() : resolve(path));
    return normalize(left) === normalize(right);
}

function MatchCodexHooks(content: TargetContent, hooks: HookEntry[]): { matches: HookEntry[]; problems: string[] }
{
    const lines = [...content.hookLines.values()];
    const ours = hooks.filter(hook => typeof hook.command === "string" && lines.includes(hook.command));
    const definitions = [{ matcher: CODEX_GUARD_MATCHER, command: content.hookLines.get("codex") }, { matcher: CODEX_KNOWLEDGE_MATCHER, command: content.hookLines.get("codex-knowledge") }];
    const sourcePath = join(content.home, CODEX_HOOKS_FILE);
    const problems: string[] = [];
    const matches: HookEntry[] = [];

    if (ours.length !== definitions.length)
    {
        problems.push(`우리 hook 명령을 쓰는 항목이 ${definitions.length}개가 아니라 ${ours.length}개다`);
    }

    for (const definition of definitions)
    {
        const exact = ours.filter(hook => hook.handlerType === "command" && hook.eventName === "preToolUse" && hook.matcher === definition.matcher && hook.command === definition.command && Number(hook.timeoutSec) === HOOK_TIMEOUT_SECONDS && hook.source === "user" && !hook.isManaged && SamePath(hook.sourcePath, sourcePath));

        if (exact.length !== 1)
        {
            problems.push(`정의(${definition.matcher})와 정확히 같은 항목이 1개가 아니라 ${exact.length}개다`);
        }
        else
        {
            matches.push(exact[0]);
        }
    }

    for (const hook of ours)
    {
        if (!matches.includes(hook))
        {
            problems.push(`정의가 다른 항목: ${hook.key}(matcher ${hook.matcher}, timeout ${hook.timeoutSec}, 출처 ${hook.source} ${Slash(hook.sourcePath)})`);
        }
    }

    return { matches, problems };
}

function TrustedHash(config: Record<string, unknown>, key: string): string | null
{
    const state = ReadPath(config, ["hooks", "state", key]);
    const hash = IsPlainObject(state.value) ? state.value.trusted_hash : undefined;
    return typeof hash === "string" ? hash : null;
}

async function SetTrustedHash(server: CodexAppServer, home: string, key: string, expected: string | null, hash: string | null): Promise<boolean>
{
    const state = await ReadCodexConfig(server, home);

    if (TrustedHash(state.config, key) !== expected)
    {
        return false;
    }

    const edit: ConfigEdit = hash === null ? { keyPath: KeyPath(["hooks", "state", key, "trusted_hash"]), value: null, mergeStrategy: "replace" } : { keyPath: "hooks.state", value: { [key]: { trusted_hash: hash } }, mergeStrategy: "upsert" };
    return await CasBatchWrite(server, edit, state.version);
}

async function RevertPendingTrust(server: CodexAppServer, home: string, record: CliRecord): Promise<void>
{
    const kept: TrustRecord[] = [];

    for (const entry of record.trust)
    {
        if (entry.before === undefined)
        {
            kept.push(entry);
            continue;
        }

        const reverted = await SetTrustedHash(server, home, entry.key, entry.hash, entry.before);
        console.log(reverted ? `신뢰 되돌림: ${entry.key}` : `신뢰 되돌림 보류: ${entry.key} — 이번 실행이 쓴 값과 달라 남긴다`);

        if (reverted && entry.before !== null)
        {
            kept.push({ key: entry.key, hash: entry.before, original: entry.original, changed: entry.before !== entry.original });
        }
    }

    record.trust = kept;
    await SaveRecord(home, record);
}

async function RecoverInterrupted(home: string, record: CliRecord, codex: CodexConnection | null): Promise<void>
{
    let changed = false;

    for (const [rel, entry] of Object.entries(record.items))
    {
        if (!entry.swap)
        {
            continue;
        }

        const destination = ItemPath(home, rel);
        const held = ItemPath(home, entry.swap.held);

        if (!(await GetEntry(destination)) && (await GetEntry(held)))
        {
            await MoveTo(held, destination);
            console.log(`중단 복구: ${Describe(home, rel)}를 교체 전 항목으로 되돌렸다`);
        }

        delete entry.swap;
        changed = true;
    }

    if (record.trust.some(entry => entry.before !== undefined))
    {
        if (!codex)
        {
            throw new DeployStop("이전 실행이 신뢰 기록을 쓰다 중단됐는데 codex 실행 파일이 없어 되돌릴 수 없다");
        }

        await RevertPendingTrust(await codex.Get(home), home, record);
        changed = true;
    }

    if (changed)
    {
        await SaveRecord(home, record);
    }
}

async function ListStableHooks(server: CodexAppServer, home: string, expected: Uint8Array | null): Promise<HookEntry[] | null>
{
    const path = join(home, CODEX_HOOKS_FILE);

    if (!SameBytes(await ReadBytes(path), expected))
    {
        return null;
    }

    const listed = (await server.ListHooks(home)).flatMap(entry => entry.hooks);
    return SameBytes(await ReadBytes(path), expected) ? listed : null;
}

async function TrustCodexGuard(plan: TargetPlan, record: CliRecord, server: CodexAppServer, hooksBytes: Uint8Array | null, counters: Counters): Promise<GuardStage>
{
    const content = plan.content;
    const home = content.home;
    const listed = await ListStableHooks(server, home, hooksBytes);

    if (listed === null)
    {
        console.log("신뢰 단계 중단: hooks.json이 등록 뒤 바뀌어 신뢰 상태를 건드리지 않았다");
        return "trust-stopped";
    }

    const { matches, problems } = MatchCodexHooks(content, listed);

    if (problems.length > 0)
    {
        console.log(`신뢰 단계 중단: 신뢰 상태를 건드리지 않았다\n  ${problems.join("\n  ")}`);
        return "trust-stopped";
    }

    const config = (await ReadCodexConfig(server, home)).config;
    const kept: TrustRecord[] = [];

    for (const entry of record.trust)
    {
        if (matches.some(match => match.key === entry.key))
        {
            kept.push(entry);
            continue;
        }

        if (entry.changed && TrustedHash(config, entry.key) === entry.hash && (await SetTrustedHash(server, home, entry.key, entry.hash, entry.original)))
        {
            counters.changes++;
            console.log(`신뢰 정리: 이전 정의의 신뢰 기록 ${entry.key}를 ${entry.original === null ? "지웠다" : "원래 값으로 되돌렸다"}`);
        }
    }

    record.trust = kept;
    await SaveRecord(home, record);
    let trusted = false;

    try
    {
        let written = 0;

        for (const match of matches)
        {
            const current = TrustedHash((await ReadCodexConfig(server, home)).config, match.key);
            const existing = record.trust.find(entry => entry.key === match.key);

            if (current === match.currentHash)
            {
                if (existing)
                {
                    existing.hash = current;
                }
                else
                {
                    record.trust.push({ key: match.key, hash: current, original: current, changed: false });
                }

                continue;
            }

            const entry: TrustRecord = { key: match.key, hash: match.currentHash, original: existing ? existing.original : current, changed: true, before: current };
            record.trust = [...record.trust.filter(candidate => candidate !== existing), entry];
            await SaveRecord(home, record);

            if (!(await SetTrustedHash(server, home, match.key, current, match.currentHash)))
            {
                throw new DeployStop(`${match.key}의 신뢰 기록이 쓰기 직전에 바뀌어 신뢰 단계를 중단했다`);
            }

            written++;
            counters.changes++;
            console.log(`신뢰 등록: ${match.key}`);
        }

        if (written === 0)
        {
            console.log("신뢰 변경 없음: 우리 hook 2개의 신뢰 해시가 이미 기록돼 있다");
        }

        TestExit("trust");
        const failures = await RunSelfTest(content, content.guardHookPath);
        TestExit("selftest");

        if (failures.length > 0)
        {
            console.log(`판정 시험 실패: 이번 실행이 쓴 신뢰 기록을 되돌린다\n  ${failures.join("\n  ")}`);
            return "test-failed";
        }

        const verified = await ListStableHooks(server, home, hooksBytes);

        if (verified === null)
        {
            console.log("신뢰 확인 실패: hooks.json이 신뢰 기록 중에 바뀌어 이번 실행이 쓴 신뢰 기록을 되돌린다");
            return "trust-stopped";
        }

        const untrusted = matches.filter(match =>
        {
            const hook = verified.find(candidate => candidate.key === match.key);
            return hook?.trustStatus !== "trusted" || hook.currentHash !== record.trust.find(entry => entry.key === match.key)?.hash;
        });

        if (untrusted.length > 0)
        {
            console.log(`신뢰 확인 실패: ${untrusted.map(hook => hook.key).join(", ")}가 기록한 해시로 trusted가 아니어서 이번 실행이 쓴 신뢰 기록을 되돌린다`);
            return "trust-stopped";
        }

        trusted = true;

        for (const entry of record.trust)
        {
            delete entry.before;
        }

        await SaveRecord(home, record);
        return "trusted";
    }
    finally
    {
        if (!trusted && record.trust.some(entry => entry.before !== undefined))
        {
            await RevertPendingTrust(server, home, record);
        }
    }
}

async function CheckGuardFiles(plan: TargetPlan): Promise<string[]>
{
    const mismatched: string[] = [];

    for (const rel of plan.content.hookRels)
    {
        const planned = plan.content.items.find(item => item.rel === rel) as PlannedFile;

        if ((await HashEntry(ItemPath(plan.content.home, rel))) !== planned.hash)
        {
            mismatched.push(rel);
        }
    }

    return mismatched;
}

async function VerifyCodexSkills(content: TargetContent, server: CodexAppServer): Promise<void>
{
    const listed = (await server.ListSkills(content.home)).flatMap(entry => entry.skills);
    const missing = content.skillNames.filter(name => !listed.some(skill => skill.name === name && SamePath(skill.path, join(content.home, "skills", name, "SKILL.md"))));

    if (missing.length > 0)
    {
        console.log(`스킬 확인 경고: skills/list에 배포 경로로 나오지 않는 스킬: ${missing.join(", ")}`);
    }
    else
    {
        console.log(`스킬 확인: ${content.skillNames.length}개 스킬이 skills/list에 배포 경로로 나온다`);
    }
}

async function ActivateGuard(plan: TargetPlan, record: CliRecord, codex: CodexConnection | null, counters: Counters, entryChanges: EntryChange[]): Promise<GuardStage>
{
    const content = plan.content;
    const home = content.home;
    const hookActions = plan.items.filter(action => action.guard);

    if (plan.guardConflict.length > 0)
    {
        for (const action of hookActions)
        {
            if (action.action === "conflict")
            {
                await StageItem(home, action.item, plan.stamp);
                await MoveStagedToPending(home, action.item.rel, plan.stamp);
            }
        }

        console.log(`가드 충돌: ${plan.guardConflict.map(rel => Describe(home, rel)).join(", ")}가 배포 후 바뀌어 보존했다. 판정 시험·신뢰·hook 등록을 하지 않는다`);
        return "conflict";
    }

    for (const action of hookActions)
    {
        await StageItem(home, action.item, plan.stamp);
    }

    const stagedFailures = await RunSelfTest(content, Slash(ItemPath(home, StageRel(plan.stamp, content.hookRels[0]))));

    if (stagedFailures.length > 0)
    {
        console.log(`판정 시험 실패(활성화 전 준비본): 가드 본문을 바꾸지 않고 이전 본문을 그대로 둔다\n  ${stagedFailures.join("\n  ")}`);
        return "test-failed";
    }

    for (const action of hookActions)
    {
        if (action.action === "unchanged")
        {
            continue;
        }

        record.items[action.item.rel] = JournalItem(action);
        await SaveRecord(home, record);

        if (!(await SecureInstall(home, record, action, plan.stamp)))
        {
            NoteLateConflict(counters, action);
            return "conflict";
        }
    }

    await SaveRecord(home, record);
    const mismatched = await CheckGuardFiles(plan);

    if (mismatched.length > 0)
    {
        console.log(`가드 충돌: ${mismatched.map(rel => Describe(home, rel)).join(", ")}가 이번 배포 예정 내용과 달라 판정 시험·신뢰·hook 등록을 하지 않는다`);
        return "conflict";
    }

    const registered = await ApplyEntries(home, record, entryChanges);

    if ([...registered.values()].some(result => !result.applied))
    {
        console.log("가드 등록 중단: hook 등록 파일이 쓰는 사이에 바뀌어 등록하지 않았다. 다시 실행하라");
        return "conflict";
    }

    await SaveRecord(home, record);
    await TestPause("hooks-written");

    if (content.target === "claude")
    {
        const failures = await RunSelfTest(content, content.guardHookPath);
        TestExit("selftest");

        if (failures.length > 0)
        {
            console.log(`판정 시험 실패:\n  ${failures.join("\n  ")}`);
            return "test-failed";
        }

        return "tested";
    }

    if (!codex)
    {
        throw new DeployStop("Codex 신뢰를 기록할 codex 실행 파일이 없다");
    }

    return await TrustCodexGuard(plan, record, await codex.Get(home), registered.get(CODEX_HOOKS_FILE)?.bytes ?? (await ReadBytes(join(home, CODEX_HOOKS_FILE))), counters);
}

async function ApplyPlan(plan: TargetPlan, sources: Sources, codex: CodexConnection | null): Promise<{ counters: Counters; exitCode: number }>
{
    const content = plan.content;
    const home = content.home;
    const counters = PrintPlan(plan, false);
    const record: CliRecord = plan.record ?? NewRecord(content.target);
    record.state = "applying";
    record.repoHead = sources.repoHead;
    record.dirty = sources.dirty;

    for (const action of plan.items)
    {
        if (action.inheritedFrom !== null)
        {
            delete record.items[action.inheritedFrom];
            record.items[action.item.rel] = { ...(action.previous as ItemRecord) };
        }

        if (action.action === "unchanged")
        {
            const entry: ItemRecord = { ...(action.previous as ItemRecord), kind: action.item.kind, hash: action.item.hash };
            delete entry.next;
            record.items[action.item.rel] = entry;
        }
        else if (action.action !== "conflict" && !action.guard)
        {
            record.items[action.item.rel] = JournalItem(action);
        }
    }

    for (const action of plan.settings)
    {
        if (action.next)
        {
            record.settings[action.setting.id] = action.next;
        }
        else
        {
            KeepSetting(record, action);
        }
    }

    await SaveRecord(home, record);
    TestExit("journal");

    for (const action of plan.items)
    {
        if (action.guard || action.action === "unchanged")
        {
            continue;
        }

        if (action.action === "conflict")
        {
            await StageItem(home, action.item, plan.stamp);
            await MoveStagedToPending(home, action.item.rel, plan.stamp);
        }
        else if (!(await SecureInstall(home, record, action, plan.stamp)))
        {
            NoteLateConflict(counters, action);
        }
    }

    for (const retire of plan.retires)
    {
        if (retire.action === "retire" && !(await SecureRetire(home, retire.rel, retire.record, RetiredRel(plan.stamp, retire.rel))))
        {
            counters.retired--;
            counters.changes--;
            console.log(`퇴역 보류: ${Describe(home, retire.rel)} — 옮기는 사이에 바뀌어 제자리로 되돌리고 관리에서 뺀다`);
        }
        else if (retire.action !== "keep")
        {
            const restored = await RestoreBackup(home, retire.rel, retire.record.backup);

            if (restored)
            {
                console.log(restored);
            }
        }

        delete record.items[retire.rel];
    }

    await SaveRecord(home, record);
    TestExit("files");
    let firstSetting = true;

    for (const action of plan.settings)
    {
        if (action.action !== "set")
        {
            continue;
        }

        if (await SetSettingValue(home, action.setting.file, action.setting.path, [action.current], { present: true, value: action.setting.value }, codex))
        {
            delete record.settings[action.setting.id].pending;
        }
        else
        {
            KeepSetting(record, action);
            counters.conflicts++;
            counters.changes--;
            console.log(`설정 충돌(적용 직전 변경): ${Describe(home, action.setting.file)} ${action.setting.path.join(".")} — 계획한 뒤 바뀐 값을 남긴다`);
        }

        if (firstSetting)
        {
            firstSetting = false;
            TestExit("setting-first");
        }
    }

    for (const retire of plan.settingRetires)
    {
        if (retire.action === "revert" && !(await SetSettingValue(home, retire.record.file, retire.record.path, [retire.current], { present: !retire.record.originalAbsent, value: retire.record.original }, codex)))
        {
            counters.changes--;
            console.log(`설정 퇴역 보류: ${Describe(home, retire.record.file)} ${retire.record.path.join(".")} — 되돌리기 직전에 바뀐 값을 남기고 관리에서 뺀다`);
        }

        delete record.settings[retire.id];
    }

    const entryChanges: EntryChange[] = plan.entries.filter(action => !action.skipped).map(action => ({ id: action.entries.id, file: action.entries.file, path: action.entries.path, ownedBefore: action.ownedBefore, desired: action.entries.items, add: action.add }));
    const guardIds = new Set(plan.entries.filter(action => action.entries.guard).map(action => action.entries.id));
    const entryResults = await ApplyEntries(home, record, [...entryChanges.filter(change => !guardIds.has(change.id)), ...plan.entryRetires.map(retire => ({ id: retire.id, file: retire.record.file, path: retire.record.path, ownedBefore: [...retire.record.owned, ...retire.record.removing], desired: [], add: [] }))]);
    let entriesHeld = false;

    for (const [file, result] of entryResults)
    {
        if (!result.applied)
        {
            entriesHeld = true;
            console.log(`항목 보류: ${Describe(home, file)}가 쓰는 사이에 바뀌어 이번에는 바꾸지 않았다. 다시 실행하라`);
        }
    }

    await SaveRecord(home, record);
    TestExit("settings");
    const guard = await ActivateGuard(plan, record, codex, counters, entryChanges.filter(change => guardIds.has(change.id)));
    await rm(ItemPath(home, `${STATE_REL}/stage-${plan.stamp}`), { recursive: true, force: true });

    if (content.target === "codex" && codex)
    {
        await VerifyCodexSkills(content, await codex.Get(home));
    }

    const required: GuardStage = content.target === "claude" ? "tested" : "trusted";
    record.guard = guard;
    record.state = guard === required && !entriesHeld ? "applied" : "incomplete";
    await SaveRecord(home, record);
    TestExit("record");
    console.log(`가드 [${content.target}]: ${GUARD_STAGE_TEXT[guard]}. 보호 활성 확인은 실제 CLI 실행 경로에서 관찰한 뒤에만 기록한다`);

    if (record.state === "incomplete")
    {
        console.log(`상태: incomplete — ${guard === required ? "일부 항목 등록이 끝나지 않았다" : `가드가 이 대상의 필수 단계에 이르지 못했다(현재: ${GUARD_STAGE_TEXT[guard]})`}. 원인을 고친 뒤 다시 실행하라`);
    }

    return { counters, exitCode: record.state === "applied" ? 0 : 1 };
}

function PrintSummary(target: CliTarget, counters: Counters, checkOnly: boolean): void
{
    console.log(`요약 [${target}]${checkOnly ? "(쓰기 없음)" : ""}: 생성 ${counters.created} · 갱신 ${counters.updated} · 변경 없음 ${counters.unchanged} · 충돌 ${counters.conflicts} · 퇴역 ${counters.retired} · 변경 수 ${counters.changes}`);
}

async function ResolveTargets(option: string): Promise<CliTarget[]>
{
    if (option === "all")
    {
        return [...TARGET_NAMES];
    }

    if (option === "recorded")
    {
        const recorded: CliTarget[] = [];

        for (const target of TARGET_NAMES)
        {
            if (await IsRegistered(HomeFor(target)))
            {
                recorded.push(target);
            }
        }

        return recorded;
    }

    return [option as CliTarget];
}

async function CheckOmpSkillDirectories(targets: CliTarget[], problems: string[]): Promise<void>
{
    const listing = RunOmp(["config", "list", "--json"]);

    if (listing === null)
    {
        console.log("알림: omp 실행 파일이 없어 skills.customDirectories 점검을 건너뛴다");
        return;
    }

    const entry = (JSON.parse(listing) as Record<string, { value?: unknown }>)["skills.customDirectories"];
    const directories = Array.isArray(entry?.value) ? entry.value.filter((value): value is string => typeof value === "string") : [];

    for (const directory of directories)
    {
        const expanded = resolve(directory.startsWith("~") ? join(homedir(), directory.slice(1)) : directory);

        for (const target of targets)
        {
            const skillsRoot = join(HomeFor(target), "skills");

            if (IsWithin(expanded, skillsRoot) || IsWithin(skillsRoot, expanded))
            {
                problems.push(`사전 점검: omp skills.customDirectories의 ${directory}가 ${target} 스킬 경로 ${Slash(skillsRoot)}와 겹친다`);
            }
        }
    }
}

async function PrecheckLocks(targets: CliTarget[], problems: string[]): Promise<void>
{
    for (const target of targets)
    {
        const lock = await InspectLock(HomeFor(target));

        if (lock.state === "live")
        {
            problems.push(`사전 점검: 다른 배포가 ${Slash(HomeFor(target))}를 잠그고 있다(${DescribeLock(lock.info)})`);
        }
        else if (lock.state === "dead")
        {
            console.log(`알림: ${Slash(HomeFor(target))}에 비정상 종료된 이전 실행의 잠금이 있다(${DescribeLock(lock.info)}). 적용할 때 넘겨받는다`);
        }
    }
}

function PrintProblems(problems: string[], afterLock = false): void
{
    console.log(afterLock ? `중단: 잠금 뒤 다시 만든 계획에서 오류 ${problems.length}건. 관리 파일과 설정은 쓰지 않았다` : `중단: 사전 점검·렌더 오류 ${problems.length}건. 아무것도 쓰지 않았다`);

    for (const problem of problems)
    {
        console.log(`  ${problem}`);
    }
}

async function RunInstall(options: Options, repoRoot: string): Promise<number>
{
    const targets = await ResolveTargets(options.target as string);

    if (targets.length === 0)
    {
        console.log("기록된 대상이 없다. `bun scripts/deploy-cli.ts --target <claude|codex>`로 먼저 등록하라");
        return 1;
    }

    const problems: string[] = [];
    let okfDir = options.okfDir === null ? null : resolve(options.okfDir);

    if (okfDir === null)
    {
        const configPath = RunOmp(["config", "path"]);

        if (configPath === null)
        {
            console.log("중단: omp 실행 파일이 없어 OKF 배포본 위치를 정할 수 없다. --okf-dir로 지정하라");
            return 1;
        }

        okfDir = join(configPath.trim(), "okf");
    }

    if (!(await GetEntry(process.execPath))?.isFile())
    {
        problems.push(`사전 점검: bun 실행 파일 ${process.execPath}가 없다`);
    }

    let codexBin: string | null = null;

    if (targets.includes("codex"))
    {
        codexBin = await ResolveBinary(options.codexBin, "codex");

        if (codexBin === null)
        {
            problems.push(`사전 점검: codex 실행 파일을 찾지 못했다(${options.codexBin ?? "PATH의 codex"})`);
        }

        const override = join(HomeFor("codex"), CODEX_OVERRIDE_FILE);
        const overrideEntry = await GetEntry(override);

        if (overrideEntry && !overrideEntry.isFile())
        {
            problems.push(`충돌: ${Slash(override)}가 일반 파일이 아니라(링크·junction·폴더) Codex가 그 대상을 생성 지침 대신 읽을 수 있다. 옮긴 뒤 다시 실행하라`);
        }
        else if (overrideEntry && (await Bun.file(override).text()).replace(RUST_WHITESPACE, "") !== "")
        {
            problems.push(`충돌: ${Slash(override)}가 비어 있지 않아 Codex가 생성 지침 대신 그 파일을 쓴다. 내용을 옮기거나 비운 뒤 다시 실행하라`);
        }
    }

    await CheckOmpSkillDirectories(targets, problems);
    await PrecheckLocks(targets, problems);
    const sources = await LoadSources(repoRoot, okfDir, problems);
    const contents = targets.map(target => BuildContent(sources, target, HomeFor(target), problems));

    if (sources.repoHead === null)
    {
        console.log(`알림: ${Slash(repoRoot)}의 git HEAD를 읽지 못해 기록의 repoHead를 비운다`);
    }

    if (problems.length > 0)
    {
        PrintProblems(problems);
        return 1;
    }

    const homes = TARGET_NAMES.map(target => ({ target, home: HomeFor(target) }));
    const codex = codexBin === null ? null : new CodexConnection(codexBin);

    try
    {
        const plans: TargetPlan[] = [];

        for (const content of contents)
        {
            plans.push(await PlanTarget(content, await LoadRecord(content.home, content.target), options.check || content.target !== "codex" ? null : codex, problems));
        }

        problems.push(...(await CheckPathProtection(repoRoot, okfDir, homes, plans.map(ProtectionTarget))));

        if (problems.length > 0)
        {
            PrintProblems(problems);
            return 1;
        }

        if (options.check)
        {
            const failures: string[] = [];

            for (const plan of plans)
            {
                console.log(`== ${plan.content.target}: ${plan.content.homeDisplay} (계획만 출력, 쓰기 없음)`);
                PrintSummary(plan.content.target, PrintPlan(plan, true), true);

                if (plan.guardConflict.length > 0)
                {
                    console.log(`(예정) 가드 충돌: ${plan.guardConflict.join(", ")}`);
                    failures.push(`${plan.content.target}: 배포 후 바뀐 가드 파일이 있어 가드를 활성화하지 못한다`);
                }

                for (const blocker of plan.trustBlockers)
                {
                    console.log(`(예정) 신뢰 단계 중단: ${blocker}`);
                    failures.push(`${plan.content.target}: 신뢰 단계가 중단돼 가드 신뢰를 기록하지 못한다`);
                }
            }

            if (failures.length > 0)
            {
                console.log(`사전 점검 실패: 실제 실행은 가드를 필수 단계까지 올리지 못하고 종료 코드 1로 끝난다. 원인을 확인한 뒤 다시 실행한다\n  ${failures.join("\n  ")}`);
                return 1;
            }

            console.log("사전 점검 통과");
            return 0;
        }

        if (codexBin !== null)
        {
            console.log(`Codex CLI: ${ReadVersion(codexBin)} (${Slash(codexBin)})`);
        }

        if (targets.includes("claude"))
        {
            const claudeBin = await ResolveBinary(options.claudeBin, "claude");
            console.log(claudeBin ? `Claude Code: ${ReadVersion(claudeBin)} (${Slash(claudeBin)})` : `알림: claude 실행 파일을 찾지 못했다(${options.claudeBin ?? "PATH의 claude"}). 배포는 진행한다`);
        }

        const locked: string[] = [];

        try
        {
            for (const content of contents)
            {
                const notice = await AcquireLock(content.home);
                locked.push(content.home);

                if (notice)
                {
                    console.log(notice);
                }
            }

            TestExit("lock");
            let exitCode = 0;

            for (const content of contents)
            {
                const targetCodex = content.target === "codex" ? codex : null;
                const record = await LoadRecord(content.home, content.target);

                if (record)
                {
                    await RecoverInterrupted(content.home, record, targetCodex);
                }

                const replanErrors: string[] = [];
                const plan = await PlanTarget(content, record, targetCodex, replanErrors);
                replanErrors.push(...(await CheckPathProtection(repoRoot, okfDir, homes, [ProtectionTarget(plan)])));

                if (replanErrors.length > 0)
                {
                    PrintProblems(replanErrors, true);
                    return 1;
                }

                console.log(`== ${content.target}: ${content.homeDisplay}`);
                await TestPause("planned");
                const result = await ApplyPlan(plan, sources, targetCodex);
                PrintSummary(content.target, result.counters, false);
                exitCode = Math.max(exitCode, result.exitCode);
            }

            return exitCode;
        }
        finally
        {
            for (const home of locked)
            {
                await ReleaseLock(home);
            }
        }
    }
    finally
    {
        await codex?.Close();
    }
}

async function UninstallTarget(target: CliTarget, codex: CodexConnection | null, checkOnly: boolean): Promise<number>
{
    const home = HomeFor(target);
    const record = await LoadRecord(home, target) as CliRecord;
    const stamp = Stamp();
    const prefix = checkOnly ? "(예정) " : "";
    const readCodex = checkOnly ? null : codex;
    const manual: string[] = [];
    let changes = 0;
    console.log(`== ${target}: ${Slash(home)} 제거${checkOnly ? "(계획만 출력, 쓰기 없음)" : ""}`);

    if (!checkOnly)
    {
        await RecoverInterrupted(home, record, codex);
    }

    for (const [rel, itemRecord] of Object.entries(record.items))
    {
        if (itemRecord.hash === null && itemRecord.backup && !(await GetEntry(ItemPath(home, itemRecord.backup.path))))
        {
            console.log(`${prefix}유지: ${Describe(home, rel)} — 설치가 끝나기 전에 중단돼 원래 항목을 그대로 둔다`);
            continue;
        }

        const current = await HashEntry(ItemPath(home, rel));

        if (current !== null && !AcceptedHashes(itemRecord).includes(current))
        {
            console.log(`${prefix}보존: ${Describe(home, rel)} — 배포 후 바뀌어 남긴다${itemRecord.backup ? `(원래 항목은 ${Describe(home, itemRecord.backup.path)})` : ""}`);
            continue;
        }

        if (current !== null)
        {
            changes++;
            console.log(`${prefix}제거: ${Describe(home, rel)} → ${Describe(home, RetiredRel(stamp, rel))}`);

            if (!checkOnly && !(await SecureRetire(home, rel, itemRecord, RetiredRel(stamp, rel))))
            {
                console.log(`보존: ${Describe(home, rel)} — 옮기는 사이에 바뀌어 제자리로 되돌렸다`);
                continue;
            }
        }

        if (itemRecord.backup && checkOnly)
        {
            console.log(`${prefix}복원: ${Describe(home, rel)} ← ${Describe(home, itemRecord.backup.path)}`);
        }
        else if (itemRecord.backup)
        {
            const restored = await RestoreBackup(home, rel, itemRecord.backup);

            if (restored)
            {
                console.log(restored);
            }
        }
    }

    TestExit("uninstall-files");

    for (const settingRecord of Object.values(record.settings))
    {
        const label = `${Describe(home, settingRecord.file)} ${settingRecord.path.join(".")}`;

        if (settingRecord.file === CODEX_CONFIG_FILE && codex === null)
        {
            manual.push(`${label}: ${settingRecord.originalAbsent ? "삭제" : `원래 값 ${JSON.stringify(settingRecord.original)}로 복원`}`);
            continue;
        }

        const current = ReadPath(await ReadSettingsFile(home, settingRecord.file, readCodex), settingRecord.path);
        const accepted = AcceptedValues(settingRecord);

        if (!accepted.some(value => SameState(value, current)))
        {
            console.log(`${prefix}설정 보존: ${label} — 사용자가 바꾼 값 ${JSON.stringify(current.value)}을 남긴다`);
            continue;
        }

        changes++;
        console.log(`${prefix}설정 복원: ${label}: ${settingRecord.originalAbsent ? "삭제" : `원래 값 ${JSON.stringify(settingRecord.original)}`}`);

        if (!checkOnly && !(await SetSettingValue(home, settingRecord.file, settingRecord.path, accepted, { present: !settingRecord.originalAbsent, value: settingRecord.original }, codex)))
        {
            console.log(`설정 보존: ${label} — 복원하기 직전에 바뀐 값을 남긴다`);
        }
    }

    for (const entryRecord of Object.values(record.entries))
    {
        const currentValue = ReadPath(await ReadSettingsFile(home, entryRecord.file, null), entryRecord.path);
        const current = Array.isArray(currentValue.value) ? currentValue.value : [];
        const remove = [...entryRecord.owned, ...entryRecord.removing].filter(item => ContainsValue(current, item));
        changes += remove.length;
        console.log(`${prefix}항목 제거: ${Describe(home, entryRecord.file)} ${entryRecord.path.join(".")}: ${remove.length}개(사용자 항목은 남김)`);
    }

    let entriesHeld = false;

    if (!checkOnly)
    {
        const results = await ApplyEntries(home, record, Object.entries(record.entries).map(([id, entryRecord]) => ({ id, file: entryRecord.file, path: entryRecord.path, ownedBefore: [...entryRecord.owned, ...entryRecord.removing], desired: [], add: [] })));

        for (const [file, result] of results)
        {
            if (!result.applied)
            {
                entriesHeld = true;
                console.log(`항목 제거 보류: ${Describe(home, file)}가 쓰는 사이에 바뀌었다. 다시 실행하라`);
            }
        }
    }

    for (const trust of record.trust)
    {
        if (!trust.changed)
        {
            console.log(`${prefix}신뢰 유지: ${trust.key} — 설치 전부터 같은 값이 있던 사용자 신뢰라 남긴다`);
            continue;
        }

        if (codex === null)
        {
            manual.push(`${Describe(home, CODEX_CONFIG_FILE)} hooks.state.${trust.key}.trusted_hash ${trust.original === null ? "삭제" : `${trust.original}로 복원`}(값이 ${trust.hash}일 때만)`);
            continue;
        }

        if (TrustedHash(await ReadSettingsFile(home, CODEX_CONFIG_FILE, readCodex), trust.key) !== trust.hash)
        {
            console.log(`${prefix}신뢰 보존: ${trust.key} — 기록과 다른 값이라 남긴다`);
            continue;
        }

        changes++;
        console.log(`${prefix}신뢰 ${trust.original === null ? "제거" : "복원"}: ${trust.key}`);

        if (!checkOnly && !(await SetTrustedHash(await codex.Get(home), home, trust.key, trust.hash, trust.original)))
        {
            console.log(`신뢰 보존: ${trust.key} — 되돌리기 직전에 바뀐 값을 남긴다`);
        }
    }

    TestExit("uninstall-settings");

    if (manual.length > 0)
    {
        console.log(`수동 정리 필요(codex 실행 파일이 없어 Codex 설정을 바꾸지 못함):\n  ${manual.join("\n  ")}`);
    }

    if (entriesHeld)
    {
        console.log(`기록 유지: 등록 항목을 다 지우지 못해 ${Slash(home)}의 관리 기록을 보관하지 않고 남겼다`);
    }
    else if (!checkOnly)
    {
        for (const rel of NAMESPACE_DIRS)
        {
            await rmdir(ItemPath(home, rel)).catch(() => undefined);
        }

        console.log(`기록 보관: ${Slash(await ArchiveRecord(home, stamp))}`);
    }

    console.log(`요약 [${target}] 제거${checkOnly ? "(쓰기 없음)" : ""}: 변경 수 ${changes}${manual.length > 0 ? ` · 수동 정리 ${manual.length}` : ""}`);
    return entriesHeld ? 1 : 0;
}

async function RunUninstall(options: Options, repoRoot: string): Promise<number>
{
    const targets = await ResolveTargets(options.target as string);

    if (targets.length === 0)
    {
        console.log("기록된 대상이 없어 제거할 것이 없다");
        return 1;
    }

    const problems: string[] = [];

    for (const target of targets)
    {
        if (!(await IsRegistered(HomeFor(target))))
        {
            problems.push(`사전 점검: ${target} 홈 ${Slash(HomeFor(target))}에 관리 기록이 없다`);
        }
    }

    await PrecheckLocks(targets, problems);
    const writes = new Map<CliTarget, string[]>();

    for (const target of targets)
    {
        const record = problems.length === 0 ? await LoadRecord(HomeFor(target), target) : null;
        const items = Object.values(record?.items ?? {});
        const statePaths = items.flatMap(item => [item.backup?.path, item.swap?.held, item.swap?.staged]).filter((path): path is string => path !== undefined);
        writes.set(target, [...Object.keys(record?.items ?? {}), ...statePaths, ...Object.values(record?.settings ?? {}).map(setting => setting.file), ...Object.values(record?.entries ?? {}).map(entry => entry.file), `${STATE_REL}/managed.json`, `${STATE_REL}/lock`, `${STATE_REL}/retired`]);
    }

    problems.push(...(await CheckPathProtection(repoRoot, null, TARGET_NAMES.map(target => ({ target, home: HomeFor(target) })), targets.map(target => ({ target, home: HomeFor(target), writes: writes.get(target) ?? [], replacedTrees: (writes.get(target) ?? []).filter(rel => rel.startsWith("skills/")) })))));

    if (problems.length > 0)
    {
        PrintProblems(problems);
        return 1;
    }

    let codex: CodexConnection | null = null;

    try
    {
        if (targets.includes("codex"))
        {
            const codexBin = await ResolveBinary(options.codexBin, "codex");

            if (codexBin)
            {
                codex = new CodexConnection(codexBin);
            }
            else
            {
                console.log("알림: codex 실행 파일이 없어 Codex 설정 키와 신뢰 기록은 수동 정리 목록으로 보고한다");
            }
        }

        let exitCode = 0;

        for (const target of targets)
        {
            if (options.check)
            {
                exitCode = Math.max(exitCode, await UninstallTarget(target, target === "codex" ? codex : null, true));
                continue;
            }

            const notice = await AcquireLock(HomeFor(target));

            if (notice)
            {
                console.log(notice);
            }

            try
            {
                exitCode = Math.max(exitCode, await UninstallTarget(target, target === "codex" ? codex : null, false));
            }
            finally
            {
                await ReleaseLock(HomeFor(target));
            }
        }

        return exitCode;
    }
    finally
    {
        await codex?.Close();
    }
}

async function RunStatus(options: Options): Promise<number>
{
    const failures: string[] = [];
    let registered = 0;

    for (const target of TARGET_NAMES)
    {
        const home = HomeFor(target);

        if (!(await IsRegistered(home)))
        {
            console.log(`${target}: 등록 안 됨 (${Slash(home)})`);
            continue;
        }

        registered++;
        let record: CliRecord | null;

        try
        {
            record = await LoadRecord(home, target);
        }
        catch (error)
        {
            failures.push(`${target}: ${ErrorText(error)}`);
            console.log(`${target}: 기록 오류 — ${ErrorText(error)}`);
            continue;
        }

        const lock = await InspectLock(home);
        const current = record as CliRecord;
        console.log(`target: ${target}\n  home: ${Slash(home)}\n  repoHead: ${current.repoHead ?? "(없음)"}${current.dirty ? " (작업 트리 변경 있음)" : ""}\n  state: ${current.state}\n  guard: ${GUARD_STAGE_TEXT[current.guard] ?? current.guard}\n  updatedAt: ${current.updatedAt}\n  lock: ${lock.state === "free" ? "없음" : lock.state === "live" ? `실행 중(${DescribeLock(lock.info)})` : `비정상 종료 흔적(${DescribeLock(lock.info)})`}`);

        if (options.expectHead !== null)
        {
            if (current.state !== "applied")
            {
                failures.push(`${target}: state가 applied가 아니라 ${current.state}다`);
            }

            if ((current.repoHead ?? "").toLowerCase() !== options.expectHead.toLowerCase())
            {
                failures.push(`${target}: repoHead ${current.repoHead ?? "(없음)"}가 기대한 ${options.expectHead}와 다르다`);
            }
        }
    }

    if (options.expectHead === null)
    {
        return failures.length === 0 ? 0 : 1;
    }

    if (registered === 0)
    {
        failures.push("등록된 대상이 없다");
    }

    if (failures.length > 0)
    {
        console.log(`기대 상태 불일치:\n  ${failures.join("\n  ")}`);
        return 1;
    }

    console.log(`기대 상태 일치: 등록된 ${registered}개 대상이 모두 applied이고 repoHead가 ${options.expectHead}다`);
    return 0;
}

async function Main(): Promise<number>
{
    const options = ParseArguments(process.argv.slice(2));

    if (options === null)
    {
        console.log(USAGE);
        return 2;
    }

    if (options.status)
    {
        return await RunStatus(options);
    }

    const repoRoot = await realpath(fileURLToPath(new URL("..", import.meta.url)));
    return options.uninstall ? await RunUninstall(options, repoRoot) : await RunInstall(options, repoRoot);
}

try
{
    process.exitCode = await Main();
}
catch (error)
{
    console.log(error instanceof DeployStop ? `중단: ${error.message}` : `오류: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
}
