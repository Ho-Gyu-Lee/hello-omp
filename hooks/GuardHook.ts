import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const GUARD_MODULE_NAME = "dangerous-tool-guard.js";
export const KNOWLEDGE_FILE_NAME = "knowledge.json";

const GUARD_EXPORT_LINE = "export { InspectBash, InspectMcp, SHELL_MODE_BASH, SHELL_MODE_POWERSHELL };";
const BYPASS_NOTICE = "사용자에게 직접 실행을 요청하라. 다른 명령으로 우회하지 않는다.";
const USAGE = "사용법: bun GuardHook.ts <claude|codex|codex-knowledge> (stdin: hook 입력 JSON)\n";
const KNOWLEDGE_STATE_DIR = join(import.meta.dir, "..", "..", ".hello-omp", "knowledge-state");
const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PATCH_TARGET_PATTERN = /^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm;
const SAFE_SHELL_WORD_PATTERN = /^[A-Za-z0-9_@%+=:,./-]+$/;

export type KnowledgeConfig = { rules: { globs: string[]; concepts: string[] }[] };

type Finding = { reason: string; snippet: string };
type GuardModule = { InspectBash(command: string, shellMode?: string): Finding | undefined; InspectMcp(toolName: string, input: unknown): Finding | undefined; SHELL_MODE_BASH: string; SHELL_MODE_POWERSHELL: string };
type GuardMode = "claude" | "codex";
type Decision = "ask" | "deny";
type HookInput = { toolName: string; toolInput: unknown; sessionId: unknown };
type KnowledgeState = { announced: string[] };

export function BuildGuardModule(source: string): string
{
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const body = source.endsWith("\n") ? source : `${source}${newline}`;
    return `${body}${GUARD_EXPORT_LINE}${newline}`;
}

async function Main(): Promise<void>
{
    const mode = process.argv[2];
    if (mode === "claude" || mode === "codex")
    {
        await RunGuard(mode);
        return;
    }

    if (mode === "codex-knowledge")
    {
        await RunKnowledge();
        return;
    }

    await RunUnknownMode(mode);
}

async function RunGuard(mode: GuardMode): Promise<void>
{
    const decision: Decision = mode === "claude" ? "ask" : "deny";
    let found: Finding | undefined;
    try
    {
        const input = ParseHookInput(await Bun.stdin.text());
        found = FindDanger(await LoadGuardModule(), input, mode);
    }
    catch (error)
    {
        WriteDecision(decision, GuardErrorReason(mode, error));
        return;
    }

    if (found)
    {
        WriteDecision(decision, DangerReason(mode, found));
    }
}

async function RunKnowledge(): Promise<void>
{
    try
    {
        const input = ParseHookInput(await Bun.stdin.text());
        const sessionId = input.sessionId;
        if (typeof sessionId !== "string" || sessionId === "")
        {
            throw new Error("hook 입력에 session_id가 없다");
        }

        const concepts = MatchConcepts(await LoadKnowledge(), EditTargetNames(input.toolInput));
        if (concepts.length === 0)
        {
            return;
        }

        const statePath = KnowledgeStatePath(sessionId);
        const state = await ReadKnowledgeState(statePath);
        const pending = concepts.filter((concept) => !state.announced.includes(concept));
        if (pending.length === 0)
        {
            return;
        }

        await WriteKnowledgeState(statePath, { announced: [...state.announced, ...pending] });
        WriteDecision("deny", `편집 대상에 적용되는 hello-omp 지식이 있다. 먼저 ${pending.join(", ")}를 읽은 뒤 같은 패치를 다시 시도하라.`);
    }
    catch (error)
    {
        process.stderr.write(`hello-omp 편집 지식 hook 오류: ${ErrorMessage(error)}\n`);
    }
}

async function RunUnknownMode(mode: string | undefined): Promise<void>
{
    process.stderr.write(USAGE);
    await Bun.stdin.text().catch(() => "");
    WriteDecision("deny", `hello-omp 가드가 알 수 없는 모드(${mode ?? "없음"})로 실행돼 판정하지 못했다. hook 설정 오류를 사용자에게 알리고 ${BYPASS_NOTICE}`);
}

function ParseHookInput(text: string): HookInput
{
    const value: unknown = JSON.parse(text);
    const toolName = ReadField(value, "tool_name");
    if (typeof toolName !== "string")
    {
        throw new Error("hook 입력이 tool_name을 가진 JSON 객체가 아니다");
    }

    return { toolName, toolInput: ReadField(value, "tool_input"), sessionId: ReadField(value, "session_id") };
}

function ReadField(value: unknown, key: string): unknown
{
    if (typeof value !== "object" || value === null)
    {
        return undefined;
    }

    return Reflect.get(value, key);
}

async function LoadGuardModule(): Promise<GuardModule>
{
    const guard: unknown = await import(pathToFileURL(join(import.meta.dir, GUARD_MODULE_NAME)).href);
    const inspectBash = ReadField(guard, "InspectBash");
    const inspectMcp = ReadField(guard, "InspectMcp");
    const shellModeBash = ReadField(guard, "SHELL_MODE_BASH");
    const shellModePowerShell = ReadField(guard, "SHELL_MODE_POWERSHELL");
    if (typeof inspectBash !== "function" || typeof inspectMcp !== "function" || typeof shellModeBash !== "string" || typeof shellModePowerShell !== "string")
    {
        throw new Error(`${GUARD_MODULE_NAME}에 ${GUARD_EXPORT_LINE}의 export가 없다`);
    }

    const guardModule = { InspectBash: inspectBash, InspectMcp: inspectMcp, SHELL_MODE_BASH: shellModeBash, SHELL_MODE_POWERSHELL: shellModePowerShell } as GuardModule;
    return guardModule;
}

function FindDanger(guard: GuardModule, input: HookInput, mode: GuardMode): Finding | undefined
{
    if (input.toolName === "Bash" || input.toolName === "PowerShell")
    {
        const command = ReadField(input.toolInput, "command");
        return guard.InspectBash(ShellCommandText(command), ShellMode(guard, mode, input.toolName, command));
    }

    if (input.toolName.startsWith("mcp__"))
    {
        return guard.InspectMcp(input.toolName, input.toolInput ?? {});
    }

    throw new Error(`판정할 수 없는 도구 ${input.toolName}이 판정 hook에 들어왔다`);
}

function ShellMode(guard: GuardModule, mode: GuardMode, toolName: string, command: unknown): string | undefined
{
    if (toolName === "PowerShell")
    {
        return guard.SHELL_MODE_POWERSHELL;
    }

    if (mode === "claude" || Array.isArray(command))
    {
        return guard.SHELL_MODE_BASH;
    }

    return undefined;
}

function ShellCommandText(command: unknown): string
{
    if (typeof command === "string")
    {
        return command;
    }

    if (Array.isArray(command) && command.every((word) => typeof word === "string"))
    {
        return command.map(QuoteShellWord).join(" ");
    }

    throw new Error("tool_input.command가 없거나 문자열·문자열 배열이 아니다");
}

function QuoteShellWord(word: string): string
{
    if (SAFE_SHELL_WORD_PATTERN.test(word))
    {
        return word;
    }

    return `"${word.replace(/["\\$`]/g, "\\$&")}"`;
}

function DangerReason(mode: GuardMode, found: Finding): string
{
    const reason = `${found.reason}\n${found.snippet}`;
    return mode === "claude" ? reason : `${reason}\n${BYPASS_NOTICE}`;
}

function GuardErrorReason(mode: GuardMode, error: unknown): string
{
    const reason = `hello-omp 가드 오류로 위험 여부를 판정하지 못했다: ${ErrorMessage(error)}`;
    return mode === "claude" ? reason : `${reason}\n이 오류를 사용자에게 알리고 ${BYPASS_NOTICE}`;
}

function WriteDecision(decision: Decision, reason: string): void
{
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
}

async function LoadKnowledge(): Promise<KnowledgeConfig>
{
    return (await Bun.file(join(import.meta.dir, KNOWLEDGE_FILE_NAME)).json()) as KnowledgeConfig;
}

function EditTargetNames(toolInput: unknown): string[]
{
    const command = ReadField(toolInput, "command");
    const filePath = ReadField(toolInput, "file_path");
    const paths: string[] = [];
    if (typeof command === "string")
    {
        for (const match of command.matchAll(PATCH_TARGET_PATTERN))
        {
            paths.push(match[1]);
        }
    }

    if (typeof filePath === "string")
    {
        paths.push(filePath);
    }

    return paths.map((path) => path.trim().split(/[\\/]/).pop() ?? "");
}

function MatchConcepts(config: KnowledgeConfig, fileNames: string[]): string[]
{
    const concepts = new Set<string>();
    for (const rule of config.rules)
    {
        const globs = rule.globs.map((glob) => new Bun.Glob(glob));
        if (!fileNames.some((name) => globs.some((glob) => glob.match(name))))
        {
            continue;
        }

        for (const concept of rule.concepts)
        {
            concepts.add(concept);
        }
    }

    return [...concepts];
}

function KnowledgeStatePath(sessionId: string): string
{
    const name = SAFE_SESSION_ID_PATTERN.test(sessionId) ? sessionId : new Bun.CryptoHasher("sha256").update(sessionId).digest("hex");
    return join(KNOWLEDGE_STATE_DIR, `${name}.json`);
}

async function ReadKnowledgeState(path: string): Promise<KnowledgeState>
{
    const file = Bun.file(path);
    if (!(await file.exists()))
    {
        return { announced: [] };
    }

    return (await file.json()) as KnowledgeState;
}

async function WriteKnowledgeState(path: string, state: KnowledgeState): Promise<void>
{
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporaryPath = join(dirname(path), `.${randomUUID()}.tmp`);
    const handle = await open(temporaryPath, "wx", 0o600);
    try
    {
        await handle.writeFile(JSON.stringify(state));
    }
    finally
    {
        await handle.close();
    }

    try
    {
        await rename(temporaryPath, path);
    }
    catch (error)
    {
        await unlink(temporaryPath).catch(() => undefined);
        throw error;
    }
}

function ErrorMessage(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

if (import.meta.main)
{
    await Main();
}
