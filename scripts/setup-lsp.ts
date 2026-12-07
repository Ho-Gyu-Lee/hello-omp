import type { FileSink, Subprocess } from "bun";
import { rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GetEntry, ResolveExisting } from "./lib/managed";

const USAGE = "Usage: bun scripts/setup-lsp.ts [--check | --install] [<omp-config-directory>]";
const SHARED_FILE_NAME = ".lsp.yml";
const SHARED_FILE_HEADER = "# Managed by hello-omp setup from config/lsp.json. Put local overrides in lsp.json in this directory.";
const SELECTION_FILE_NAME = "lsp-languages.json";
const PROBE_TIMEOUT_MS = 60_000;
const HEADER_SEPARATOR = "\r\n\r\n";
const IS_WINDOWS = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const APPLE_TOOL_SHIMS = ["/usr/bin/xcrun", "/usr/bin/clang", "/usr/bin/clangd", "/usr/bin/gcc", "/usr/bin/cc", "/usr/bin/python3", "/usr/bin/git"];
const CHILD_ENV_OVERRIDES: Record<string, string> = { GOTOOLCHAIN: "local", RUSTUP_AUTO_INSTALL: "0" };
const CHILD_ENV_OWNED_KEYS = [...Object.keys(CHILD_ENV_OVERRIDES), "PATH"].map(key => key.toLowerCase());
const REGISTRY_PATH_COMMAND = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path','Machine'); [Environment]::GetEnvironmentVariable('Path','User')";
const RESTART_NOTE = "not on this shell's PATH yet; restart the terminal and omp to use it";
const SHELL_ONLY_NOTE = "found only through this shell's PATH, not the registry PATH; new terminals see it only if their startup adds the same entry";
const NPM_PATH_HINT = "add the npm global bin directory (`npm prefix -g`, plus /bin outside Windows) to PATH";

type Mode = "check" | "report" | "install";

type JsonObject = Record<string, unknown>;

type Fix = { kind: "command"; command: string[]; probe: string[] } | { kind: "manual"; text: string };

type ServerProcess = Subprocess<"pipe", "pipe", "pipe">;

interface CliOptions
{
    mode: Mode;
    configDir: string | null;
}

interface ProbeEnvs
{
    current: string;
    fresh: string | null;
    cwd: string;
}

interface RunResult
{
    ok: boolean;
    stdout: string;
    output: string;
}

interface Finding
{
    label: string;
    ok: boolean;
    detail: string;
    note: string | null;
    fix: Fix | null;
}

interface Language
{
    id: string;
    pathHint: string;
    Detect: (envs: ProbeEnvs) => boolean;
    Inspect: (envs: ProbeEnvs) => Promise<Finding[]>;
}

interface Inspection
{
    language: Language;
    findings: Finding[];
}

interface InstallOutcome
{
    failedCommands: number;
    remaining: number;
}

interface MessageReader
{
    stream: ReadableStreamDefaultReader<Uint8Array>;
    buffer: Buffer;
}

const LANGUAGES: Language[] = [
    { id: "cpp", pathHint: "add the clangd bin directory to PATH", Detect: DetectCpp, Inspect: async envs => [await Evaluate("clangd", async path => Run(["clangd", "--version"], path, envs.cwd), envs, CppFix(envs))] },
    { id: "rust", pathHint: "add ~/.cargo/bin to PATH", Detect: envs => RunAny(["rustup", "--version"], envs).ok, Inspect: InspectRust },
    { id: "go", pathHint: "add the directory printed by `go env GOBIN` (or `go env GOPATH` + /bin) to PATH; if go install reported a newer Go requirement, update Go first", Detect: envs => RunAny(["go", "version"], envs).ok, Inspect: async envs => [await Evaluate("gopls", async path => Run(["gopls", "version"], path, envs.cwd), envs, { kind: "command", command: ["go", "install", "golang.org/x/tools/gopls@latest"], probe: ["go", "version"] })] },
    { id: "python", pathHint: NPM_PATH_HINT, Detect: DetectPython, Inspect: InspectPython },
    { id: "csharp", pathHint: "add ~/.dotnet/tools to PATH", Detect: DetectCsharp, Inspect: async envs => [await Evaluate("csharp-ls", async path => Run(["csharp-ls", "--version"], path, envs.cwd), envs, { kind: "command", command: ["dotnet", "tool", "install", "-g", "csharp-ls"], probe: ["dotnet", "--version"] })] },
    { id: "typescript", pathHint: NPM_PATH_HINT, Detect: DetectTypescript, Inspect: InspectTypescript },
];

const REPO_ROOT = await ResolveExisting(fileURLToPath(new URL("..", import.meta.url)));

let sHasAppleDeveloperDir: boolean | null = null;

function ErrorMessage(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

function IsErrorCode(error: unknown, code: string): boolean
{
    return error instanceof Error && "code" in error && error.code === code;
}

function IsObject(value: unknown): value is JsonObject
{
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function IsStringArray(value: unknown): boolean
{
    return Array.isArray(value) && value.every(item => typeof item === "string");
}

function IsNonEmptyStringArray(value: unknown): boolean
{
    return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === "string" && item !== "");
}

function FirstLine(text: string): string
{
    return text.split(/\r?\n/).map(line => line.trim()).find(line => line !== "") ?? "";
}

function FormatCommand(command: string[]): string
{
    return command.map(part => /\s/.test(part) ? `"${part}"` : part).join(" ");
}

function SamePath(left: string, right: string): boolean
{
    return IS_WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function ParseArguments(args: string[]): CliOptions | null
{
    let mode: Mode = "report";
    let configDir: string | null = null;

    for (const arg of args)
    {
        if (arg === "--check" || arg === "--install")
        {
            if (mode !== "report")
            {
                return null;
            }

            mode = arg === "--check" ? "check" : "install";
        }
        else if (arg === "" || arg.startsWith("-") || configDir !== null)
        {
            return null;
        }
        else
        {
            configDir = arg;
        }
    }

    return { mode, configDir };
}

async function ResolveConfigDir(argument: string | null): Promise<string>
{
    let configDir = argument;

    if (configDir === null)
    {
        const omp = Bun.which("omp");

        if (!omp)
        {
            throw new Error("omp not found on PATH; pass the omp config directory as an argument");
        }

        const result = Bun.spawnSync({ cmd: [omp, "config", "path"], stdin: "ignore", stdout: "pipe", stderr: "pipe" });

        if (result.exitCode !== 0)
        {
            throw new Error(`omp config path failed: ${FirstLine(result.stderr.toString()) || FirstLine(result.stdout.toString())}`);
        }

        configDir = result.stdout.toString().trim();

        if (configDir === "")
        {
            throw new Error("omp config path printed nothing; pass the omp config directory as an argument");
        }
    }

    const resolved = await ResolveExisting(resolve(configDir));

    if (!(await GetEntry(resolved))?.isDirectory())
    {
        throw new Error(`omp config directory not found: ${configDir}`);
    }

    if (SamePath(resolved, REPO_ROOT))
    {
        throw new Error("refusing to use the setup repo root as the omp config directory; set PI_CODING_AGENT_DIR to a separate directory");
    }

    return resolved;
}

function ValidateServer(server: unknown): string | null
{
    if (!IsObject(server))
    {
        return "must be an object";
    }

    if (typeof server.command !== "string" || server.command === "")
    {
        return "needs command (a non-empty string)";
    }

    if (!IsNonEmptyStringArray(server.fileTypes) || !IsNonEmptyStringArray(server.rootMarkers))
    {
        return "needs fileTypes and rootMarkers (non-empty arrays of non-empty strings)";
    }

    if (Object.hasOwn(server, "args") && !IsStringArray(server.args))
    {
        return "args must be an array of strings";
    }

    if (Object.hasOwn(server, "languageId") && (typeof server.languageId !== "string" || server.languageId === ""))
    {
        return "languageId must be a non-empty string";
    }

    if (Object.hasOwn(server, "disabled") && typeof server.disabled !== "boolean")
    {
        return "disabled must be true or false";
    }

    return null;
}

async function LoadSharedConfig(): Promise<JsonObject>
{
    const path = join(REPO_ROOT, "config", "lsp.json");
    let value: unknown;

    try
    {
        value = JSON.parse(await Bun.file(path).text());
    }
    catch (error)
    {
        throw new Error(`cannot read ${path}: ${ErrorMessage(error)}`);
    }

    if (!IsObject(value) || !IsObject(value.servers) || Object.keys(value).length !== 1)
    {
        throw new Error(`${path} must be an object whose only key is "servers"`);
    }

    for (const [name, server] of Object.entries(value.servers))
    {
        const problem = ValidateServer(server);

        if (problem)
        {
            throw new Error(`${path}: server ${name} ${problem}; every shared server must be a complete definition`);
        }
    }

    return value;
}

async function LoadSelection(configDir: string, warnings: string[]): Promise<Map<string, boolean>>
{
    const path = join(configDir, SELECTION_FILE_NAME);
    const selection = new Map<string, boolean>();

    if (!(await GetEntry(path)))
    {
        return selection;
    }

    let value: unknown;

    try
    {
        value = JSON.parse(await Bun.file(path).text());
    }
    catch (error)
    {
        throw new Error(`cannot read ${path}: ${ErrorMessage(error)}`);
    }

    if (!IsObject(value))
    {
        throw new Error(`${path} must be a JSON object of "<language>": true | false`);
    }

    const knownIds = LANGUAGES.map(language => language.id);

    for (const [key, enabled] of Object.entries(value))
    {
        if (typeof enabled !== "boolean")
        {
            throw new Error(`${path}: the value of ${key} must be true or false`);
        }

        if (!knownIds.includes(key))
        {
            warnings.push(`${path}: unknown language ${key} ignored (known: ${knownIds.join(", ")})`);
            continue;
        }

        selection.set(key, enabled);
    }

    return selection;
}

async function CheckSharedFile(path: string): Promise<void>
{
    const entry = await GetEntry(path);

    if (!entry)
    {
        return;
    }

    if (!entry.isFile())
    {
        throw new Error(`${path} exists but is not a regular file; move it aside and run setup again`);
    }

    const firstLine = (await Bun.file(path).text()).split(/\r?\n/, 1)[0];

    if (firstLine !== SHARED_FILE_HEADER)
    {
        throw new Error(`${path} is a user LSP config file, not one deployed by hello-omp setup; move its servers into lsp.json in the same directory, remove ${SHARED_FILE_NAME}, and run setup again`);
    }
}

async function DeploySharedFile(path: string, shared: JsonObject): Promise<boolean>
{
    const content = `${SHARED_FILE_HEADER}\n${JSON.stringify(shared, null, 4)}\n`;

    if (!(await GetEntry(path)))
    {
        try
        {
            await writeFile(path, content, { flag: "wx" });
            return true;
        }
        catch (error)
        {
            if (!IsErrorCode(error, "EEXIST"))
            {
                throw error;
            }
        }
    }

    await CheckSharedFile(path);

    if (await Bun.file(path).text() === content)
    {
        return false;
    }

    const temporary = `${path}.tmp-${process.pid}`;
    await Bun.write(temporary, content);
    await rename(temporary, path);
    return true;
}

function BuildChildEnv(path: string): Record<string, string>
{
    const env: Record<string, string> = {};

    for (const [key, value] of Object.entries(process.env))
    {
        if (value !== undefined && !CHILD_ENV_OWNED_KEYS.includes(key.toLowerCase()))
        {
            env[key] = value;
        }
    }

    Object.assign(env, CHILD_ENV_OVERRIDES);
    env.PATH = path;
    return env;
}

function HasAppleDeveloperDir(): boolean
{
    if (sHasAppleDeveloperDir === null)
    {
        const result = Bun.spawnSync({ cmd: ["/usr/bin/xcode-select", "-p"], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
        sHasAppleDeveloperDir = result.exitCode === 0;
    }

    return sHasAppleDeveloperDir;
}

function NotFound(name: string): RunResult
{
    return { ok: false, stdout: "", output: `${name} not found on PATH` };
}

function ResolveExecutable(name: string, path: string): RunResult | string
{
    const executable = Bun.which(name, { PATH: path });

    if (!executable)
    {
        return NotFound(name);
    }

    if (IS_MAC && APPLE_TOOL_SHIMS.includes(executable) && !HasAppleDeveloperDir())
    {
        return { ok: false, stdout: "", output: `${executable} needs the Xcode Command Line Tools, which are not installed` };
    }

    return executable;
}

function Run(command: string[], path: string, cwd: string): RunResult
{
    const executable = ResolveExecutable(command[0], path);

    if (typeof executable !== "string")
    {
        return executable;
    }

    try
    {
        const result = Bun.spawnSync({ cmd: [executable, ...command.slice(1)], cwd, env: BuildChildEnv(path), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" });

        if (result.exitedDueToTimeout)
        {
            return { ok: false, stdout: "", output: `${FormatCommand(command)} did not finish within ${PROBE_TIMEOUT_MS / 1000}s` };
        }

        const stdout = result.stdout.toString();
        return { ok: result.exitCode === 0, stdout, output: `${stdout}\n${result.stderr.toString()}` };
    }
    catch (error)
    {
        return { ok: false, stdout: "", output: `${executable}: ${ErrorMessage(error)}` };
    }
}

function ProbePaths(envs: ProbeEnvs): string[]
{
    return envs.fresh === null ? [envs.current] : [envs.current, envs.fresh];
}

function RunAny(command: string[], envs: ProbeEnvs): RunResult
{
    let last = NotFound(command[0]);

    for (const path of ProbePaths(envs))
    {
        last = Run(command, path, envs.cwd);

        if (last.ok)
        {
            return last;
        }
    }

    return last;
}

function FindCommand(name: string, envs: ProbeEnvs): string | null
{
    for (const path of ProbePaths(envs))
    {
        const executable = Bun.which(name, { PATH: path });

        if (executable)
        {
            return executable;
        }
    }

    return null;
}

function WriteMessage(sink: FileSink, message: JsonObject): void
{
    const body = JSON.stringify(message);
    sink.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}${HEADER_SEPARATOR}${body}`);
    sink.flush();
}

async function ReadMessage(reader: MessageReader): Promise<JsonObject | null>
{
    while (true)
    {
        const headerEnd = reader.buffer.indexOf(HEADER_SEPARATOR);

        if (headerEnd >= 0)
        {
            const match = reader.buffer.subarray(0, headerEnd).toString("utf8").match(/Content-Length:\s*(\d+)/i);

            if (!match)
            {
                return null;
            }

            const bodyStart = headerEnd + HEADER_SEPARATOR.length;
            const bodyEnd = bodyStart + Number(match[1]);

            if (reader.buffer.length >= bodyEnd)
            {
                const message: unknown = JSON.parse(reader.buffer.subarray(bodyStart, bodyEnd).toString("utf8"));
                reader.buffer = reader.buffer.subarray(bodyEnd);
                return IsObject(message) ? message : null;
            }
        }

        const chunk = await reader.stream.read();

        if (chunk.done)
        {
            return null;
        }

        reader.buffer = Buffer.concat([reader.buffer, chunk.value]);
    }
}

function ServerRequestResult(request: JsonObject): unknown
{
    if (request.method !== "workspace/configuration" || !IsObject(request.params) || !Array.isArray(request.params.items))
    {
        return null;
    }

    return request.params.items.map(() => null);
}

async function ReadResponse(reader: MessageReader, sink: FileSink, id: number): Promise<JsonObject | null>
{
    while (true)
    {
        const message = await ReadMessage(reader);

        if (message === null)
        {
            return null;
        }

        if (typeof message.method !== "string")
        {
            if (message.id === id)
            {
                return message;
            }

            continue;
        }

        if (message.id !== undefined)
        {
            WriteMessage(sink, { jsonrpc: "2.0", id: message.id, result: ServerRequestResult(message) });
        }
    }
}

async function CollectText(stream: ReadableStreamDefaultReader<Uint8Array>): Promise<string>
{
    const chunks: Uint8Array[] = [];

    while (true)
    {
        const chunk = await stream.read();

        if (chunk.done)
        {
            return Buffer.concat(chunks).toString("utf8");
        }

        chunks.push(chunk.value);
    }
}

function ReleaseStream(stream: ReadableStreamDefaultReader<Uint8Array>): void
{
    stream.cancel().catch(() => undefined);
}

function KillProcessTree(child: ServerProcess): void
{
    if (IS_WINDOWS)
    {
        Bun.spawnSync({ cmd: ["taskkill", "/PID", String(child.pid), "/T", "/F"], stdin: "ignore", stdout: "ignore", stderr: "ignore" });
        return;
    }

    child.kill("SIGKILL");
}

function DescribeServer(result: JsonObject): string
{
    const serverInfo = result.serverInfo;

    if (!IsObject(serverInfo) || typeof serverInfo.name !== "string")
    {
        return "answered initialize";
    }

    return typeof serverInfo.version === "string" ? `${serverInfo.name} ${serverInfo.version} answered initialize` : `${serverInfo.name} answered initialize`;
}

async function ProbeLanguageServer(command: string[], path: string, cwd: string): Promise<RunResult>
{
    const executable = ResolveExecutable(command[0], path);

    if (typeof executable !== "string")
    {
        return executable;
    }

    let child: ServerProcess;

    try
    {
        child = Bun.spawn({ cmd: [executable, ...command.slice(1)], cwd, env: BuildChildEnv(path), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    }
    catch (error)
    {
        return { ok: false, stdout: "", output: `${executable}: ${ErrorMessage(error)}` };
    }

    const deadline = Promise.withResolvers<null>();
    const timer = setTimeout(() => deadline.resolve(null), PROBE_TIMEOUT_MS);
    const reader: MessageReader = { stream: child.stdout.getReader(), buffer: Buffer.alloc(0) };
    const stderrReader = child.stderr.getReader();
    const stderrText = CollectText(stderrReader);

    try
    {
        WriteMessage(child.stdin, { jsonrpc: "2.0", id: 1, method: "initialize", params: { processId: process.pid, rootUri: null, capabilities: {} } });
        const initialize = await Promise.race([ReadResponse(reader, child.stdin, 1), deadline.promise]);
        const result = initialize?.result;
        let reason = `no initialize result (the server exited, answered without a result, or took longer than ${PROBE_TIMEOUT_MS / 1000}s)`;

        if (IsObject(result))
        {
            WriteMessage(child.stdin, { jsonrpc: "2.0", method: "initialized", params: {} });
            WriteMessage(child.stdin, { jsonrpc: "2.0", id: 2, method: "shutdown" });
            const shutdown = await Promise.race([ReadResponse(reader, child.stdin, 2), deadline.promise]);

            if (shutdown === null)
            {
                reason = `no shutdown response within ${PROBE_TIMEOUT_MS / 1000}s`;
            }
            else if (shutdown.result !== null)
            {
                reason = `shutdown did not succeed: ${JSON.stringify(shutdown.error ?? shutdown.result ?? "no result")}`;
            }
            else
            {
                WriteMessage(child.stdin, { jsonrpc: "2.0", method: "exit" });
                child.stdin.end();
                const exitCode = await Promise.race([child.exited, deadline.promise]);

                if (exitCode !== null)
                {
                    return { ok: true, stdout: "", output: DescribeServer(result) };
                }

                reason = `did not exit within ${PROBE_TIMEOUT_MS / 1000}s after shutdown`;
            }
        }

        KillProcessTree(child);
        ReleaseStream(reader.stream);
        ReleaseStream(stderrReader);
        return { ok: false, stdout: "", output: `${reason}\n${await stderrText}` };
    }
    catch (error)
    {
        KillProcessTree(child);
        return { ok: false, stdout: "", output: `${executable}: ${ErrorMessage(error)}` };
    }
    finally
    {
        clearTimeout(timer);
        ReleaseStream(reader.stream);
        ReleaseStream(stderrReader);
    }
}

async function Evaluate(label: string, probe: (path: string) => Promise<RunResult>, envs: ProbeEnvs, fix: Fix | null): Promise<Finding>
{
    const current = await probe(envs.current);

    if (envs.fresh === null)
    {
        return { label, ok: current.ok, detail: FirstLine(current.output), note: null, fix: current.ok ? null : fix };
    }

    const fresh = await probe(envs.fresh);

    if (current.ok)
    {
        return { label, ok: true, detail: FirstLine(current.output), note: fresh.ok ? null : SHELL_ONLY_NOTE, fix: null };
    }

    if (fresh.ok)
    {
        return { label, ok: true, detail: FirstLine(fresh.output), note: RESTART_NOTE, fix: null };
    }

    return { label, ok: false, detail: FirstLine(current.output), note: null, fix };
}

function HasVisualCpp(envs: ProbeEnvs): boolean
{
    const programFiles = process.env["ProgramFiles(x86)"];

    if (!programFiles)
    {
        return false;
    }

    const result = Run([join(programFiles, "Microsoft Visual Studio", "Installer", "vswhere.exe"), "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], envs.current, envs.cwd);
    return result.ok && result.stdout.trim() !== "";
}

function DetectCpp(envs: ProbeEnvs): boolean
{
    if (IS_MAC)
    {
        return RunAny(["xcrun", "--find", "clang"], envs).ok;
    }

    if (IS_WINDOWS && HasVisualCpp(envs))
    {
        return true;
    }

    return ["clang", "gcc", "cc"].some(compiler => RunAny([compiler, "--version"], envs).ok);
}

function CppFix(envs: ProbeEnvs): Fix
{
    if (IS_WINDOWS)
    {
        if (FindCommand("winget", envs))
        {
            return { kind: "command", command: ["winget", "install", "--id", "LLVM.clangd", "-e", "--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity"], probe: ["winget", "--version"] };
        }

        return { kind: "manual", text: "install clangd from https://github.com/clangd/clangd/releases and add its bin directory to PATH" };
    }

    if (IS_MAC)
    {
        return { kind: "manual", text: "install the Xcode Command Line Tools (xcode-select --install); they provide /usr/bin/clangd" };
    }

    return { kind: "manual", text: "install clangd with the system package manager, e.g. sudo apt install clangd, sudo dnf install clang-tools-extra or sudo pacman -S clang" };
}

function ParseToolchains(stdout: string): string[]
{
    return stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line !== "" && line !== "no installed toolchains").map(line => line.split(/\s+/)[0]);
}

async function InspectRust(envs: ProbeEnvs): Promise<Finding[]>
{
    const toolchainFindings: Finding[] = [];
    const list = RunAny(["rustup", "toolchain", "list"], envs);
    const toolchains = list.ok ? ParseToolchains(list.stdout) : [];

    if (toolchains.length === 0)
    {
        toolchainFindings.push({ label: "rustup toolchains", ok: false, detail: list.ok ? "no rustup toolchain installed" : FirstLine(list.output), note: null, fix: { kind: "manual", text: "install a toolchain, e.g. rustup default stable" } });
    }

    for (const toolchain of toolchains)
    {
        toolchainFindings.push(await Evaluate(`rust-analyzer (${toolchain})`, async path => Run(["rustup", "run", toolchain, "rust-analyzer", "--version"], path, envs.cwd), envs, { kind: "command", command: ["rustup", "component", "add", "rust-analyzer", "--toolchain", toolchain], probe: ["rustup", "--version"] }));
    }

    const direct = await Evaluate("rust-analyzer (PATH)", async path => Run(["rust-analyzer", "--version"], path, envs.cwd), envs, null);

    if (!direct.ok && toolchainFindings.every(finding => finding.ok))
    {
        direct.fix = { kind: "manual", text: `the rust-analyzer resolved from PATH (${FindCommand("rust-analyzer", envs) ?? "none"}) fails while every toolchain passes; check the PATH order or run rustup self update` };
    }

    return [direct, ...toolchainFindings];
}

function DetectPython(envs: ProbeEnvs): boolean
{
    return ["python3", "python"].some(name => RunAny([name, "--version"], envs).ok);
}

function NpmGlobalFix(packageName: string, envs: ProbeEnvs): Fix
{
    if (FindCommand("npm", envs))
    {
        return { kind: "command", command: ["npm", "install", "-g", packageName], probe: ["npm", "--version"] };
    }

    return { kind: "manual", text: `install Node.js (npm), then run npm install -g ${packageName}` };
}

async function InspectPython(envs: ProbeEnvs): Promise<Finding[]>
{
    return [await Evaluate("pyright-langserver", path => ProbeLanguageServer(["pyright-langserver", "--stdio"], path, envs.cwd), envs, NpmGlobalFix("pyright", envs))];
}

function DetectTypescript(envs: ProbeEnvs): boolean
{
    return ["node", "bun"].some(name => RunAny([name, "--version"], envs).ok);
}

async function InspectTypescript(envs: ProbeEnvs): Promise<Finding[]>
{
    const native = await Evaluate("tsc --lsp", path => ProbeLanguageServer(["tsc", "--lsp", "--stdio"], path, envs.cwd), envs, NpmGlobalFix("typescript", envs));
    const wrapper = await Evaluate("typescript-language-server", async path => Run(["typescript-language-server", "--version"], path, envs.cwd), envs, NpmGlobalFix("typescript-language-server", envs));
    return [native, wrapper];
}

function DetectCsharp(envs: ProbeEnvs): boolean
{
    return ProbePaths(envs).some(path =>
    {
        const sdks = Run(["dotnet", "--list-sdks"], path, envs.cwd);
        return sdks.ok && sdks.stdout.trim() !== "";
    });
}

function ReadProbeEnvs(cwd: string, warnings: string[]): ProbeEnvs
{
    const current = process.env.PATH ?? "";

    if (!IS_WINDOWS)
    {
        return { current, fresh: null, cwd };
    }

    const powershell = Bun.which("powershell");

    if (!powershell)
    {
        warnings.push("powershell not found; checked with this shell's PATH only");
        return { current, fresh: null, cwd };
    }

    try
    {
        const result = Bun.spawnSync({ cmd: [powershell, "-NoProfile", "-NonInteractive", "-Command", REGISTRY_PATH_COMMAND], stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" });

        if (result.exitCode !== 0)
        {
            warnings.push(`could not read PATH from the registry (${FirstLine(result.stderr.toString()) || "no output"}); checked with this shell's PATH only`);
            return { current, fresh: null, cwd };
        }

        const fresh = result.stdout.toString().split(/\r?\n/).map(part => part.trim()).filter(part => part !== "").join(";");
        return { current, fresh: fresh === current ? null : fresh, cwd };
    }
    catch (error)
    {
        warnings.push(`could not start powershell to read the registry PATH (${ErrorMessage(error)}); checked with this shell's PATH only`);
        return { current, fresh: null, cwd };
    }
}

function RunInstall(command: string[], probe: string[], envs: ProbeEnvs): number
{
    const path = ProbePaths(envs).find(candidate => Run(probe, candidate, envs.cwd).ok);

    if (path === undefined)
    {
        console.log(`    ${FormatCommand(probe)} failed on every PATH; cannot run ${command[0]}`);
        return 1;
    }

    const executable = ResolveExecutable(command[0], path);

    if (typeof executable !== "string")
    {
        console.log(`    ${FirstLine(executable.output)}`);
        return 1;
    }

    try
    {
        const result = Bun.spawnSync({ cmd: [executable, ...command.slice(1)], cwd: envs.cwd, env: BuildChildEnv(path), stdin: "inherit", stdout: "inherit", stderr: "inherit" });
        return result.exitCode ?? 1;
    }
    catch (error)
    {
        console.log(`    ${executable}: ${ErrorMessage(error)}`);
        return 1;
    }
}

function PrintFinding(languageId: string, finding: Finding): void
{
    console.log(`  ${languageId}: ${finding.label} ${finding.ok ? "ok" : "FAILED"}${finding.detail === "" ? "" : ` - ${finding.detail}`}`);

    if (finding.note)
    {
        console.log(`      note: ${finding.note}`);
    }

    if (!finding.ok && finding.fix)
    {
        console.log(`      fix: ${finding.fix.kind === "command" ? FormatCommand(finding.fix.command) : finding.fix.text}`);
    }
}

async function InspectLanguages(envs: ProbeEnvs, selection: Map<string, boolean>): Promise<Inspection[]>
{
    const inspections: Inspection[] = [];

    for (const language of LANGUAGES)
    {
        const selected = selection.get(language.id);

        if (selected === false)
        {
            console.log(`  ${language.id}: skipped (disabled in ${SELECTION_FILE_NAME})`);
            continue;
        }

        const detected = language.Detect(envs);

        if (!detected && selected !== true)
        {
            console.log(`  ${language.id}: skipped (toolchain not detected)`);
            continue;
        }

        if (!detected)
        {
            console.log(`  ${language.id}: toolchain not detected; checking because ${SELECTION_FILE_NAME} enables it`);
        }

        const findings = await language.Inspect(envs);

        for (const finding of findings)
        {
            PrintFinding(language.id, finding);
        }

        inspections.push({ language, findings });
    }

    return inspections;
}

async function InstallMissing(inspections: Inspection[], envs: ProbeEnvs, warnings: string[]): Promise<InstallOutcome>
{
    const failing = inspections.filter(inspection => inspection.findings.some(finding => !finding.ok));
    let failedCommands = 0;

    for (const inspection of failing)
    {
        for (const finding of inspection.findings)
        {
            if (finding.ok || finding.fix === null)
            {
                continue;
            }

            if (finding.fix.kind === "manual")
            {
                console.log(`  ${inspection.language.id}: manual step for ${finding.label}: ${finding.fix.text}`);
                failedCommands++;
                continue;
            }

            console.log(`  ${inspection.language.id}: installing for ${finding.label}: ${FormatCommand(finding.fix.command)}`);
            const exitCode = RunInstall(finding.fix.command, finding.fix.probe, envs);

            if (exitCode !== 0)
            {
                console.log(`  ${inspection.language.id}: install command failed with exit code ${exitCode}`);
                failedCommands++;
            }
        }
    }

    if (failing.length > 0)
    {
        console.log("  re-checking after install...");
    }

    const refreshed = ReadProbeEnvs(envs.cwd, warnings);
    let remaining = 0;

    for (const inspection of failing)
    {
        const findings = await inspection.language.Inspect(refreshed);

        for (const finding of findings)
        {
            PrintFinding(inspection.language.id, finding);
        }

        const stillFailing = findings.filter(finding => !finding.ok).length;

        if (stillFailing > 0)
        {
            console.log(`      hint: if the install succeeded, ${inspection.language.pathHint}`);
        }

        remaining += stillFailing;
    }

    return { failedCommands, remaining };
}

async function Main(): Promise<number>
{
    const options = ParseArguments(process.argv.slice(2));

    if (!options)
    {
        console.error(USAGE);
        return 2;
    }

    const configDir = await ResolveConfigDir(options.configDir);
    const warnings: string[] = [];
    const shared = await LoadSharedConfig();
    const selection = await LoadSelection(configDir, warnings);
    const sharedPath = join(configDir, SHARED_FILE_NAME);
    await CheckSharedFile(sharedPath);

    if (options.mode === "check")
    {
        for (const warning of warnings)
        {
            console.log(`  warning: ${warning}`);
        }

        console.log("  LSP inputs OK");
        return 0;
    }

    const deployed = await DeploySharedFile(sharedPath, shared);
    console.log(`  shared LSP servers ${deployed ? "deployed" : "unchanged"}: ${sharedPath}`);
    console.log("  checking global language server commands (project-local binaries are not checked)");
    const envs = ReadProbeEnvs(configDir, warnings);
    const inspections = await InspectLanguages(envs, selection);
    const findings = inspections.flatMap(inspection => inspection.findings);
    const failed = findings.filter(finding => !finding.ok).length;
    let exitCode = 0;

    if (options.mode === "install")
    {
        const outcome = await InstallMissing(inspections, envs, warnings);
        console.log(`  language servers after install: ${outcome.remaining} still failing, ${outcome.failedCommands} install step(s) failed or need manual action`);
        exitCode = outcome.remaining > 0 || outcome.failedCommands > 0 ? 1 : 0;
    }
    else
    {
        console.log(`  language servers: ${findings.length - failed} ok, ${failed} failed`);

        if (findings.some(finding => !finding.ok && finding.fix?.kind === "command"))
        {
            console.log(`  install missing servers: bun "${join(REPO_ROOT, "scripts", "setup-lsp.ts")}" --install "${configDir}"`);
        }
    }

    for (const warning of warnings)
    {
        console.log(`  warning: ${warning}`);
    }

    return exitCode;
}

try
{
    process.exitCode = await Main();
}
catch (error)
{
    console.error(`ERROR: ${ErrorMessage(error)}`);
    process.exitCode = 1;
}
