import type { Subprocess } from "bun";
import { DeployStop } from "./managed";

export type ConfigEdit = { keyPath: string; value: unknown; mergeStrategy: "replace" | "upsert" };

export type ConfigLayer = { name: { type: string; file?: string; profile?: string | null }; version: string; config: unknown; disabledReason: string | null };

export type ConfigReadResult = { config: Record<string, unknown>; layers: ConfigLayer[] | null };

export type HookEntry = { key: string; eventName: string; matcher: string | null; timeoutSec: number; sourcePath: string; source: string; isManaged: boolean; currentHash: string; trustStatus: string; handlerType: string; command?: string; enabled: boolean };

export type HooksListEntry = { cwd: string; hooks: HookEntry[]; warnings: string[]; errors: { path: string; message: string }[] };

export type SkillEntry = { name: string; description: string; path: string; scope: string; enabled: boolean };

export type SkillsListEntry = { cwd: string; skills: SkillEntry[]; errors: { path: string; message: string }[] };

type PendingRequest = { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: Timer };

const CLIENT_NAME = "hello-omp-deploy-cli";
const STDERR_TAIL_LINES = 20;
const CLOSE_WAIT_MS = 5000;

export class CodexAppServerError extends DeployStop
{
}

export class CodexAppServer
{
    #mProcess: Subprocess<"pipe", "pipe", "pipe">;
    #mPending = new Map<number, PendingRequest>();
    #mNextId = 1;
    #mStderr: string[] = [];
    #mExited: Promise<number>;
    #mTimeoutMs: number;
    #mClosed = false;

    private constructor(process: Subprocess<"pipe", "pipe", "pipe">, timeoutMs: number)
    {
        this.#mProcess = process;
        this.#mTimeoutMs = timeoutMs;
        this.#mExited = process.exited;
        void this.#ReadStdout();
        void this.#ReadStderr();
        void this.#mExited.then((exitCode) => this.#FailAll(new CodexAppServerError(`codex app-server가 종료됐다(종료 코드 ${exitCode})${this.#StderrTail()}`)));
    }

    static async Start(codexPath: string, timeoutMs: number): Promise<CodexAppServer>
    {
        const process = Bun.spawn({ cmd: [codexPath, "app-server"], stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...Bun.env } });
        const server = new CodexAppServer(process, timeoutMs);

        try
        {
            await server.Request("initialize", { clientInfo: { name: CLIENT_NAME, title: null, version: "1" }, capabilities: { experimentalApi: false, requestAttestation: false } });
            server.#Send({ method: "initialized" });
        }
        catch (error)
        {
            await server.Close();
            throw error;
        }

        return server;
    }

    async Request<T>(method: string, params: unknown): Promise<T>
    {
        if (this.#mClosed)
        {
            throw new CodexAppServerError(`codex app-server가 이미 닫혀 ${method} 요청을 보낼 수 없다`);
        }

        const id = this.#mNextId++;
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        const timer = setTimeout(() =>
        {
            this.#mPending.delete(id);
            reject(new CodexAppServerError(`codex app-server가 ${method} 요청에 ${this.#mTimeoutMs / 1000}초 동안 응답하지 않았다${this.#StderrTail()}`));
        }, this.#mTimeoutMs);
        this.#mPending.set(id, { method, resolve, reject, timer });
        this.#Send({ id, method, params });
        return (await promise) as T;
    }

    async ReadConfig(cwd: string): Promise<ConfigReadResult>
    {
        return await this.Request<ConfigReadResult>("config/read", { includeLayers: true, cwd });
    }

    async BatchWrite(edits: ConfigEdit[], expectedVersion: string | null): Promise<{ status: string; version: string; filePath: string }>
    {
        return await this.Request("config/batchWrite", { edits, filePath: null, expectedVersion, reloadUserConfig: true });
    }

    async ListHooks(cwd: string): Promise<HooksListEntry[]>
    {
        return (await this.Request<{ data: HooksListEntry[] }>("hooks/list", { cwds: [cwd] })).data;
    }

    async ListSkills(cwd: string): Promise<SkillsListEntry[]>
    {
        return (await this.Request<{ data: SkillsListEntry[] }>("skills/list", { cwds: [cwd], forceReload: true })).data;
    }

    async Close(): Promise<void>
    {
        if (this.#mClosed)
        {
            return;
        }

        this.#mClosed = true;

        try
        {
            this.#mProcess.stdin.end();
        }
        catch
        {
        }

        const exited = await Promise.race([this.#mExited.then(() => true), Bun.sleep(CLOSE_WAIT_MS).then(() => false)]);

        if (!exited)
        {
            this.#mProcess.kill();
            await this.#mExited;
        }
    }

    #Send(message: unknown): void
    {
        this.#mProcess.stdin.write(`${JSON.stringify(message)}\n`);
        this.#mProcess.stdin.flush();
    }

    async #ReadStdout(): Promise<void>
    {
        const decoder = new TextDecoder();
        let buffer = "";

        for await (const chunk of this.#mProcess.stdout)
        {
            buffer += decoder.decode(chunk, { stream: true });
            let newline = buffer.indexOf("\n");

            while (newline !== -1)
            {
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);

                if (line !== "")
                {
                    this.#HandleLine(line);
                }

                newline = buffer.indexOf("\n");
            }
        }
    }

    async #ReadStderr(): Promise<void>
    {
        const decoder = new TextDecoder();

        for await (const chunk of this.#mProcess.stderr)
        {
            this.#mStderr.push(...decoder.decode(chunk, { stream: true }).split(/\r?\n/).filter(line => line !== ""));

            if (this.#mStderr.length > STDERR_TAIL_LINES)
            {
                this.#mStderr.splice(0, this.#mStderr.length - STDERR_TAIL_LINES);
            }
        }
    }

    #HandleLine(line: string): void
    {
        let message: { id?: number | string; method?: string; result?: unknown; error?: { code?: number; message?: string } };

        try
        {
            message = JSON.parse(line);
        }
        catch
        {
            this.#mStderr.push(`(stdout) ${line}`);
            return;
        }

        if (message.method !== undefined && message.id !== undefined)
        {
            this.#Send({ id: message.id, error: { code: -32601, message: `${CLIENT_NAME} does not handle ${message.method}` } });
            return;
        }

        if (message.method !== undefined || typeof message.id !== "number")
        {
            return;
        }

        const pending = this.#mPending.get(message.id);

        if (!pending)
        {
            return;
        }

        this.#mPending.delete(message.id);
        clearTimeout(pending.timer);

        if (message.error)
        {
            pending.reject(new CodexAppServerError(`codex app-server ${pending.method} 오류: ${message.error.message ?? JSON.stringify(message.error)}`));
            return;
        }

        pending.resolve(message.result);
    }

    #FailAll(error: Error): void
    {
        for (const [id, pending] of this.#mPending)
        {
            clearTimeout(pending.timer);
            this.#mPending.delete(id);
            pending.reject(error);
        }
    }

    #StderrTail(): string
    {
        return this.#mStderr.length === 0 ? "" : `\n${this.#mStderr.join("\n")}`;
    }
}
