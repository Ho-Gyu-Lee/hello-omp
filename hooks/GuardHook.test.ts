import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BuildGuardModule, GUARD_MODULE_NAME, KNOWLEDGE_FILE_NAME, type KnowledgeConfig } from "./GuardHook";

type ToolCall = { toolName: string; toolInput: Record<string, unknown> };
type Finding = { reason: string; snippet: string };
type GuardFunctions = { InspectBash(command: string, shellMode?: string): Finding | undefined; InspectMcp(toolName: string, input: unknown): Finding | undefined; SHELL_MODE_BASH: string; SHELL_MODE_POWERSHELL: string };
type ProcessResult = { exitCode: number; stdout: string; stderr: string };
type HookDecision = { decision: string; reason: string };

const HOOK_SOURCE_PATH = join(import.meta.dir, "GuardHook.ts");
const ARTIFACT_DIR = join(import.meta.dir, "..", ".omp-artifacts", "cli-port-20261204", "checks", "guard");
const GUARD_SOURCE_PATH = join(import.meta.dir, "..", "extensions", GUARD_MODULE_NAME);
const BYPASS_NOTICE = "사용자에게 직접 실행을 요청하라. 다른 명령으로 우회하지 않는다.";
const STYLE_CONCEPT = "/okf/language-style.md";
const CPP_STYLE_CONCEPT = "/okf/language-style-c-cpp.md";
const KNOWLEDGE: KnowledgeConfig = { rules: [{ globs: ["*.c", "*.cpp", "*.h"], concepts: [STYLE_CONCEPT, CPP_STYLE_CONCEPT] }, { globs: ["*.ts"], concepts: [STYLE_CONCEPT] }] };
const DANGEROUS_CALLS: ToolCall[] = [BashCall("rm -rf x"), BashCall("sudo rm -r /"), BashCall("docker volume rm v"), BashCall("docker compose down -v"), BashCall("git push --force"), BashCall("git reset --hard"), BashCall("psql -c \"DROP TABLE t\""), { toolName: "mcp__x__execute_sql", toolInput: { database: "app", sql: "DELETE FROM t" } }, BashCall("Remove-Item -Recurse -Force ./x"), PowerShellCall("Microsoft.PowerShell.Management\\Remove-Item ./x"), BashCall("Get-ChildItem ./x | ForEach-Object { Remove-Item $_.FullName }"), BashCall("if (Test-Path ./x) { Remove-Item ./x -Recurse; Write-Host done }"), BashCall("rd /s /q x"), BashCall("del /f /q x.txt"), BashCall("cmd /c \"rmdir /s /q x\""), BashCall("powershell -NoProfile -Command \"Remove-Item -Recurse x\""), BashCall("pwsh -NoProfile -ExecutionPolicy Bypass Remove-Item x"), BashCall("powershell -enc ZQBjAGgAbwA="), BashCall("Clear-Content ./app.log"), BashCall("Format-Volume -DriveLetter D"), BashCall("format D: /q"), BashCall("robocopy src dst /MIR"), BashCall("[System.IO.Directory]::Delete('x', $true)"), BashCall("iex 'Remove-Item x'"), PowerShellCall("C:\\Windows\\System32\\cmd.exe /c rd /s /q x"), BashCall("\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoProfile -Command \"Remove-Item x\""), BashCall("robocopy.exe src dst /MIR"), BashCall("format.com D: /q"), BashCall("cmd /c \"if exist build rd /s /q build\""), BashCall("cmd /c if exist build (rd /s /q build)"), BashCall("cmd /c \"if exist build robocopy src dst /MIR\""), BashCall("Get-ChildItem | ForEach-Object { Invoke-Expression 'Remove-Item x' }"), BashCall("Invoke-Expression -Command 'Remove-Item x'"), BashCall("Invoke-Expression -Verbose -Command 'Remove-Item x'"), PowerShellCall("Get-ChildItem \"C:\\temp\\\"; Remove-Item x"), BashCall("ls 'C:\\temp\\'; rm -rf x"), BashCall("$null = Remove-Item x"), BashCall("$x=Remove-Item y"), BashCall("Write-Output (Remove-Item x)"), BashCall("Write-Output psql ('DROP TABLE t')"), BashCall("rm.exe -rf x"), BashCall("Invoke-Command { Invoke-Command { Invoke-Expression 'Remove-Item x' } }"), BashCall("Write-Output '<<END' python\nRemove-Item -Recurse x\nEND")];
const SAFE_CALLS: ToolCall[] = [BashCall("ls -la"), BashCall("git status"), BashCall("docker ps"), { toolName: "mcp__x__execute_sql", toolInput: { database: "app", sql: "SELECT * FROM t" } }, BashCall("Get-ChildItem -Recurse ./x"), BashCall("Get-Content ./x.txt | Select-Object -First 5"), BashCall("robocopy src dst /E"), BashCall("echo \"{ Remove-Item }\""), BashCall("powershell -NoProfile -Command \"Get-ChildItem\""), BashCall("powershell -ExecutionPolicy Bypass -File ./build.ps1"), BashCall("echo ${HOME}"), BashCall("Select-String -SimpleMatch '[IO.File]::Delete(' -Path .\\sample.ps1"), BashCall("git grep -F '[IO.File]::Delete('"), BashCall("powershell.exe -Command Get-Content README.md -Encoding utf8"), BashCall("powershell.exe git rm --cached -- notes.txt"), BashCall("function Test-Remove-Item { Get-Date }"), BashCall("function StorageRemove-Partition { Get-Date }"), BashCall("$list = @(1, 2)"), BashCall("cmd.exe /d /c \"help del\""), BashCall("cmd.exe /d /c \"dir /b C:\\docs\\rd\""), BashCall("cmd /c \"if exist . ver\""), BashCall("git grep -F 'DROP TABLE' -- docs/mysql.com")];
const SHELL_LAUNCHERS = process.platform === "win32" ? [["cmd.exe", "/C"], ["powershell.exe", "-NoProfile", "-Command"], ["pwsh", "-NoProfile", "-Command"]] : [["sh", "-c"]];
const UNQUOTED_COMMAND_UNSAFE = /[\s"']/.test(`${ARTIFACT_DIR}${process.execPath}`);

let sTestRoot = "";
let sStateTemp = "";
let sStateDir = "";
let sHookPath = "";
let sHookWithoutExportPath = "";
let sGuard: GuardFunctions;

setDefaultTimeout(60000);

beforeAll(async () =>
{
    await mkdir(ARTIFACT_DIR, { recursive: true });
    sTestRoot = await mkdtemp(join(ARTIFACT_DIR, "run-"));
    sStateTemp = join(sTestRoot, "temp");
    sStateDir = join(sTestRoot, "deployed", ".hello-omp", "knowledge-state");
    await mkdir(sStateTemp, { recursive: true });

    const original = await Bun.file(GUARD_SOURCE_PATH).text();
    sHookPath = await CreateDeployment(join(sTestRoot, "deployed"), BuildGuardModule(original));
    sHookWithoutExportPath = await CreateDeployment(join(sTestRoot, "without-export"), original);
    sGuard = await import(pathToFileURL(join(dirname(sHookPath), GUARD_MODULE_NAME)).href);
});

function BashCall(command: string): ToolCall
{
    return { toolName: "Bash", toolInput: { command } };
}

function PowerShellCall(command: string): ToolCall
{
    return { toolName: "PowerShell", toolInput: { command } };
}

function PatchCall(header: string): ToolCall
{
    return { toolName: "apply_patch", toolInput: { command: `*** Begin Patch\n${header}\n@@\n-old\n+new\n*** End Patch\n` } };
}

function Describe(call: ToolCall): string
{
    return `${call.toolName} ${JSON.stringify(call.toolInput)}`;
}

function ClaudeInput(call: ToolCall): string
{
    return JSON.stringify({ session_id: "claude-session", transcript_path: "/tmp/transcript.jsonl", cwd: "/work", hook_event_name: "PreToolUse", permission_mode: "default", tool_name: call.toolName, tool_input: call.toolInput, tool_use_id: "toolu_1" });
}

function CodexInput(call: ToolCall, sessionId: string): string
{
    return JSON.stringify({ session_id: sessionId, transcript_path: null, cwd: "/work", hook_event_name: "PreToolUse", model: "gpt-6.2-astra", turn_id: "turn-1", permission_mode: "default", tool_use_id: "call_1", tool_name: call.toolName, tool_input: call.toolInput });
}

async function CreateDeployment(root: string, guardSource: string): Promise<string>
{
    const hooksDir = join(root, "hello-omp", "hooks");
    await mkdir(hooksDir, { recursive: true });
    await copyFile(HOOK_SOURCE_PATH, join(hooksDir, "GuardHook.ts"));
    await writeFile(join(hooksDir, GUARD_MODULE_NAME), guardSource);
    await writeFile(join(hooksDir, KNOWLEDGE_FILE_NAME), JSON.stringify(KNOWLEDGE));
    return join(hooksDir, "GuardHook.ts");
}

async function RunProcess(command: string[], stdin: string, env: Record<string, string | undefined> = process.env): Promise<ProcessResult>
{
    const child = Bun.spawn(command, { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe", env });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { exitCode, stdout, stderr };
}

function RunHook(hookPath: string, mode: string[], stdin: string, env?: Record<string, string | undefined>): Promise<ProcessResult>
{
    return RunProcess([process.execPath, hookPath, ...mode], stdin, env);
}

function RunKnowledgeHook(call: ToolCall, sessionId: string): Promise<ProcessResult>
{
    return RunHook(sHookPath, ["codex-knowledge"], CodexInput(call, sessionId), { ...process.env, TEMP: sStateTemp, TMP: sStateTemp, TMPDIR: sStateTemp });
}

function ReadDecision(result: ProcessResult): HookDecision | undefined
{
    expect(result.exitCode).toBe(0);
    if (result.stdout.trim() === "")
    {
        return undefined;
    }

    const output = JSON.parse(result.stdout);
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    return { decision: output.hookSpecificOutput.permissionDecision, reason: output.hookSpecificOutput.permissionDecisionReason };
}

function JudgeWithOriginal(call: ToolCall): Finding | undefined
{
    if (call.toolName === "Bash")
    {
        return sGuard.InspectBash(String(call.toolInput.command), sGuard.SHELL_MODE_BASH);
    }

    if (call.toolName === "PowerShell")
    {
        return sGuard.InspectBash(String(call.toolInput.command), sGuard.SHELL_MODE_POWERSHELL);
    }

    return sGuard.InspectMcp(call.toolName, call.toolInput);
}

describe("판정 모드", () =>
{
    test.each(DANGEROUS_CALLS.map((call) => [Describe(call), call] as const))("위험 표본 %s: 원본이 잡고 claude=ask, codex=deny", async (_label, call) =>
    {
        const expected = JudgeWithOriginal(call);
        expect(expected).toBeDefined();

        const [claude, codex] = await Promise.all([RunHook(sHookPath, ["claude"], ClaudeInput(call)), RunHook(sHookPath, ["codex"], CodexInput(call, "codex-session"))]);
        expect(ReadDecision(claude)).toEqual({ decision: "ask", reason: `${expected?.reason}\n${expected?.snippet}` });

        const codexDecision = ReadDecision(codex);
        expect(codexDecision?.decision).toBe("deny");
        expect(codexDecision?.reason).toStartWith(`${expected?.reason}\n${expected?.snippet}`);
        expect(codexDecision?.reason).toContain(BYPASS_NOTICE);
    });

    test.each(SAFE_CALLS.map((call) => [Describe(call), call] as const))("안전 표본 %s: 원본이 통과시키고 두 모드 모두 무출력", async (_label, call) =>
    {
        expect(JudgeWithOriginal(call)).toBeUndefined();

        const [claude, codex] = await Promise.all([RunHook(sHookPath, ["claude"], ClaudeInput(call)), RunHook(sHookPath, ["codex"], CodexInput(call, "codex-session"))]);
        expect(ReadDecision(claude)).toBeUndefined();
        expect(ReadDecision(codex)).toBeUndefined();
    });

    test("Claude PowerShell 도구의 명령도 같은 판정을 받는다", async () =>
    {
        const decision = ReadDecision(await RunHook(sHookPath, ["claude"], ClaudeInput({ toolName: "PowerShell", toolInput: { command: "docker volume rm v" } })));
        expect(decision?.decision).toBe("ask");
    });

    test("Codex 명령이 인자 배열이면 인자 경계를 보존해 판정한다", async () =>
    {
        const [inline, safe] = await Promise.all([RunHook(sHookPath, ["codex"], CodexInput({ toolName: "Bash", toolInput: { command: ["bash", "-lc", "git reset --hard"] } }, "codex-session")), RunHook(sHookPath, ["codex"], CodexInput({ toolName: "Bash", toolInput: { command: ["git", "status"] } }, "codex-session"))]);
        expect(ReadDecision(inline)?.decision).toBe("deny");
        expect(ReadDecision(safe)).toBeUndefined();
    });

    test("셸 종류를 아는 입력은 그 셸의 해석으로만 판정하고 Codex 문자열은 두 해석을 모두 쓴다", async () =>
    {
        const powerShellOnly = "Get-ChildItem \"C:\\temp\\\"; Remove-Item x";
        const [claudeBash, codexArray, claudeBashPowerShellText, codexString] = await Promise.all([RunHook(sHookPath, ["claude"], ClaudeInput(BashCall("printf '%s\\n' \\; rm"))), RunHook(sHookPath, ["codex"], CodexInput({ toolName: "Bash", toolInput: { command: ["git", "grep", "a\"; rm; \"b"] } }, "codex-session")), RunHook(sHookPath, ["claude"], ClaudeInput(BashCall(powerShellOnly))), RunHook(sHookPath, ["codex"], CodexInput(BashCall(powerShellOnly), "codex-session"))]);
        expect(ReadDecision(claudeBash)).toBeUndefined();
        expect(ReadDecision(codexArray)).toBeUndefined();
        expect(ReadDecision(claudeBashPowerShellText)).toBeUndefined();
        expect(ReadDecision(codexString)?.decision).toBe("deny");
    });

    test.each(["", "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":", "[]"])("손상된 stdin %p: claude=ask, codex=deny", async (stdin) =>
    {
        const [claude, codex] = await Promise.all([RunHook(sHookPath, ["claude"], stdin), RunHook(sHookPath, ["codex"], stdin)]);
        expect(ReadDecision(claude)?.decision).toBe("ask");
        expect(ReadDecision(codex)?.decision).toBe("deny");
    });

    test.each([
        ["tool_input 없음", { session_id: "s", tool_name: "Bash" }],
        ["command 없음", { session_id: "s", tool_name: "Bash", tool_input: {} }],
        ["command가 숫자", { session_id: "s", tool_name: "PowerShell", tool_input: { command: 42 } }],
        ["판정 대상이 아닌 도구", { session_id: "s", tool_name: "Read", tool_input: { file_path: "x" } }],
    ])("판정할 수 없는 입력(%s): claude=ask, codex=deny", async (_label, input) =>
    {
        const [claude, codex] = await Promise.all([RunHook(sHookPath, ["claude"], JSON.stringify(input)), RunHook(sHookPath, ["codex"], JSON.stringify(input))]);
        expect(ReadDecision(claude)?.decision).toBe("ask");
        expect(ReadDecision(codex)?.decision).toBe("deny");
    });

    test("판정 모듈에서 함수를 가져오지 못하면 안전 표본도 claude=ask, codex=deny", async () =>
    {
        const call = BashCall("ls -la");
        const [claude, codex] = await Promise.all([RunHook(sHookWithoutExportPath, ["claude"], ClaudeInput(call)), RunHook(sHookWithoutExportPath, ["codex"], CodexInput(call, "codex-session"))]);
        expect(ReadDecision(claude)?.decision).toBe("ask");
        expect(ReadDecision(codex)?.decision).toBe("deny");
    });

    test.each([[[]], [["unknown"]]])("모드 %p: 사용법을 알리고 deny로 막는다", async (mode) =>
    {
        const result = await RunHook(sHookPath, mode, ClaudeInput(BashCall("ls -la")));
        expect(ReadDecision(result)?.decision).toBe("deny");
        expect(result.stderr).toContain("사용법");
    });
});

describe("codex-knowledge 모드", () =>
{
    test("같은 세션의 .cpp 패치는 첫 번째만 막고 개념 경로를 안내한다", async () =>
    {
        const sessionId = `cpp-${crypto.randomUUID()}`;
        const first = ReadDecision(await RunKnowledgeHook(PatchCall("*** Update File: src/Game.cpp"), sessionId));
        expect(first?.decision).toBe("deny");
        expect(first?.reason).toContain(STYLE_CONCEPT);
        expect(first?.reason).toContain(CPP_STYLE_CONCEPT);
        expect(first?.reason).toContain("같은 패치를 다시 시도하라");
        expect(await Bun.file(join(sStateDir, `${sessionId}.json`)).exists()).toBe(true);
        expect(await Bun.file(join(sStateTemp, "hello-omp-knowledge", `${sessionId}.json`)).exists()).toBe(false);

        expect(ReadDecision(await RunKnowledgeHook(PatchCall("*** Update File: src/Game.cpp"), sessionId))).toBeUndefined();
        expect(ReadDecision(await RunKnowledgeHook(PatchCall("*** Add File: src/Tool.ts"), sessionId))).toBeUndefined();
    });

    test("다른 세션은 같은 패치를 다시 막는다", async () =>
    {
        const call = PatchCall("*** Update File: src/Game.cpp");
        expect(ReadDecision(await RunKnowledgeHook(call, `first-${crypto.randomUUID()}`))?.decision).toBe("deny");
        expect(ReadDecision(await RunKnowledgeHook(call, `second-${crypto.randomUUID()}`))?.decision).toBe("deny");
    });

    test("일치하는 지식이 없는 파일은 통과시킨다", async () =>
    {
        expect(ReadDecision(await RunKnowledgeHook(PatchCall("*** Update File: notes/readme.txt"), `txt-${crypto.randomUUID()}`))).toBeUndefined();
    });

    test("Add File 경로와 Write의 file_path도 파일 이름으로 대조한다", async () =>
    {
        const added = ReadDecision(await RunKnowledgeHook(PatchCall("*** Add File: engine/Main.h"), `add-${crypto.randomUUID()}`));
        const written = ReadDecision(await RunKnowledgeHook({ toolName: "Write", toolInput: { file_path: "C:\\work\\engine\\Main.c", content: "int main;" } }, `write-${crypto.randomUUID()}`));
        expect(added?.decision).toBe("deny");
        expect(written?.decision).toBe("deny");
    });

    test("경로 문자가 섞인 session_id는 상태 폴더 밖에 쓰지 않는다", async () =>
    {
        const sessionId = `../../escape-${crypto.randomUUID()}`;
        const call = PatchCall("*** Update File: src/Game.cpp");
        expect(ReadDecision(await RunKnowledgeHook(call, sessionId))?.decision).toBe("deny");
        expect(ReadDecision(await RunKnowledgeHook(call, sessionId))).toBeUndefined();
        expect(await Bun.file(join(sStateDir, `${sessionId}.json`)).exists()).toBe(false);
    });

    test("손상된 stdin은 편집을 막지 않는다", async () =>
    {
        const result = await RunHook(sHookPath, ["codex-knowledge"], "{\"tool_name\":", { ...process.env, TEMP: sStateTemp, TMP: sStateTemp, TMPDIR: sStateTemp });
        expect(ReadDecision(result)).toBeUndefined();
    });
});

describe("OS 셸 경유 실행", () =>
{
    for (const launcher of SHELL_LAUNCHERS)
    {
        test.skipIf(UNQUOTED_COMMAND_UNSAFE || Bun.which(launcher[0]) === null)(`${launcher.join(" ")}로 따옴표 없는 hook 명령을 실행한다`, async () =>
        {
            const command = `${process.execPath} ${sHookPath} codex`;
            const [dangerous, safe] = await Promise.all([Promise.all(DANGEROUS_CALLS.map((call) => RunProcess([...launcher, command], CodexInput(call, "shell-session")))), Promise.all(SAFE_CALLS.map((call) => RunProcess([...launcher, command], CodexInput(call, "shell-session"))))]);
            dangerous.forEach((result, index) =>
            {
                const expected = JudgeWithOriginal(DANGEROUS_CALLS[index]);
                const decision = ReadDecision(result);
                expect(decision?.decision).toBe("deny");
                expect(decision?.reason).toStartWith(`${expected?.reason}\n${expected?.snippet}`);
                expect(decision?.reason).toContain(BYPASS_NOTICE);
            });

            for (const result of safe)
            {
                expect(ReadDecision(result)).toBeUndefined();
            }
        });
    }
});
