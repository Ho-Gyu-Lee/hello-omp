import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DeployStop, GetEntry, IsWithin } from "./managed";

export const STATE_DIR_NAME = ".hello-omp";
export const RECORD_NAME = "managed.json";
export const LOCK_NAME = "lock";
export const RECORD_VERSION = 2;
export const SOURCE_TREES = ["rules", "skills", "commands", "agents", "config", "hooks", "extensions", "scripts"] as const;
export const REPLACED_TREES = ["hello-omp", STATE_DIR_NAME] as const;
export const SETTINGS_FILES = ["settings.json", "config.toml"] as const;
export const ENTRY_FILES = ["settings.json", "hooks.json"] as const;

const ITEM_KEY_PATTERN = /^(?:CLAUDE\.md|AGENTS\.md|agents\/[^/]+\.(?:md|toml)|skills\/[^/]+|rules\/hello-omp\/[^/]+\.md|hello-omp\/hooks\/[^/]+|hello-omp\/agents\/(?:claude|codex)\/[^/]+\.md)$/;
const STAMP_SEGMENT = "[A-Za-z0-9._-]+";
const UNSAFE_SEGMENT_PATTERN = /[\\:\0]/;
const REPLACE_RETRY_CODES = ["EPERM", "EACCES", "EBUSY"];
const REPLACE_RETRY_FIRST_MS = 20;
const REPLACE_RETRY_MAX_DELAY_MS = 1000;
const REPLACE_RETRY_LIMIT_MS = 10000;

export type CliTarget = "claude" | "codex";

export type ItemKind = "file" | "tree";

export type ItemBackup = { path: string; hash: string };

export type ItemSwap = { held: string; staged: string };

export type ItemRecord = { kind: ItemKind; hash: string | null; next?: string; backup?: ItemBackup; swap?: ItemSwap; originalAbsent: boolean };

export type SettingRecord = { file: string; path: string[]; original: unknown; originalAbsent: boolean; from: unknown; fromAbsent: boolean; to: unknown; pending?: boolean };

export type EntryRecord = { file: string; path: string[]; owned: unknown[]; removing: unknown[] };

export type TrustRecord = { key: string; hash: string; original: string | null; changed: boolean; before?: string | null };

export type GuardStage = "none" | "conflict" | "trust-stopped" | "test-failed" | "tested" | "trusted";

export type RecordState = "applying" | "applied" | "incomplete";

export type CliRecord = {
    version: number;
    target: CliTarget;
    repoHead: string | null;
    dirty: boolean | null;
    state: RecordState;
    guard: GuardStage;
    updatedAt: string;
    items: Record<string, ItemRecord>;
    settings: Record<string, SettingRecord>;
    entries: Record<string, EntryRecord>;
    trust: TrustRecord[];
};

export type LockInfo = { pid: number; startedAt: string };

export type LockState = { state: "free" } | { state: "live"; info: LockInfo | null } | { state: "dead"; info: LockInfo | null };

export function StateDir(home: string): string
{
    return join(home, STATE_DIR_NAME);
}

export function RecordPath(home: string): string
{
    return join(StateDir(home), RECORD_NAME);
}

export function NewRecord(target: CliTarget): CliRecord
{
    return { version: RECORD_VERSION, target, repoHead: null, dirty: null, state: "applying", guard: "none", updatedAt: new Date().toISOString(), items: {}, settings: {}, entries: {}, trust: [] };
}

export async function IsRegistered(home: string): Promise<boolean>
{
    return (await GetEntry(RecordPath(home)))?.isFile() ?? false;
}

export function IsSafeRelative(path: string): boolean
{
    return path !== "" && !path.startsWith("/") && path.split("/").every(segment => segment !== "" && segment !== "." && segment !== ".." && !UNSAFE_SEGMENT_PATTERN.test(segment));
}

export function IsItemKey(rel: string): boolean
{
    return IsSafeRelative(rel) && ITEM_KEY_PATTERN.test(rel);
}

function EscapePattern(text: string): string
{
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function FoldItemKey(rel: string): string
{
    return rel.normalize("NFC").toLowerCase();
}

function IsStatePathFor(path: unknown, area: "backup" | "stage", rel: string): boolean
{
    const prefix = area === "backup" ? `${EscapePattern(STATE_DIR_NAME)}/backup/${STAMP_SEGMENT}/` : `${EscapePattern(STATE_DIR_NAME)}/stage-${STAMP_SEGMENT}/`;
    const match = typeof path === "string" && IsSafeRelative(path) ? new RegExp(`^${prefix}(.+)$`).exec(path) : null;
    return match !== null && FoldItemKey(match[1]) === FoldItemKey(rel);
}

function IsStringPath(value: unknown): boolean
{
    return Array.isArray(value) && value.length > 0 && value.every(segment => typeof segment === "string" && segment !== "");
}

function RecordProblems(record: CliRecord): string[]
{
    const problems: string[] = [];

    for (const [rel, item] of Object.entries(record.items))
    {
        if (!IsItemKey(rel) || !IsPlainObject(item) || (item.kind !== "file" && item.kind !== "tree") || (item.hash !== null && typeof item.hash !== "string"))
        {
            problems.push(`항목 ${JSON.stringify(rel)}`);
            continue;
        }

        if (item.backup !== undefined && (!IsPlainObject(item.backup) || !IsStatePathFor(item.backup.path, "backup", rel) || typeof item.backup.hash !== "string"))
        {
            problems.push(`항목 ${rel}의 백업 기록 ${JSON.stringify(item.backup)}`);
        }

        if (item.swap !== undefined && (!IsPlainObject(item.swap) || !IsStatePathFor(item.swap.held, "backup", rel) || !IsStatePathFor(item.swap.staged, "stage", rel)))
        {
            problems.push(`항목 ${rel}의 교체 저널 기록 ${JSON.stringify(item.swap)}`);
        }
    }

    for (const [id, setting] of Object.entries(record.settings))
    {
        if (!IsPlainObject(setting) || !(SETTINGS_FILES as readonly string[]).includes(setting.file) || !IsStringPath(setting.path))
        {
            problems.push(`설정 ${JSON.stringify(id)}`);
        }
    }

    for (const [id, entry] of Object.entries(record.entries))
    {
        if (!IsPlainObject(entry) || !(ENTRY_FILES as readonly string[]).includes(entry.file) || !IsStringPath(entry.path) || !Array.isArray(entry.owned) || !Array.isArray(entry.removing))
        {
            problems.push(`항목 목록 ${JSON.stringify(id)}`);
        }
    }

    for (const trust of record.trust)
    {
        if (!IsPlainObject(trust) || typeof trust.key !== "string" || typeof trust.hash !== "string" || (trust.original !== null && typeof trust.original !== "string") || typeof trust.changed !== "boolean")
        {
            problems.push(`신뢰 기록 ${JSON.stringify(trust)}`);
        }
    }

    return problems;
}

export async function LoadRecord(home: string, target: CliTarget): Promise<CliRecord | null>
{
    const path = RecordPath(home);

    if (!(await GetEntry(path)))
    {
        return null;
    }

    let record: CliRecord;

    try
    {
        record = JSON.parse(await readFile(path, "utf8")) as CliRecord;
    }
    catch (error)
    {
        throw new DeployStop(`관리 기록 ${path}를 읽지 못했다: ${error instanceof Error ? error.message : String(error)}`);
    }

    const valid = record !== null && typeof record === "object" && record.version === RECORD_VERSION && record.target === target && (record.state === "applying" || record.state === "applied" || record.state === "incomplete") && IsPlainObject(record.items) && IsPlainObject(record.settings) && IsPlainObject(record.entries) && Array.isArray(record.trust);

    if (!valid)
    {
        throw new DeployStop(`관리 기록 ${path}의 형식이 이 배포기(version ${RECORD_VERSION}, target ${target})와 맞지 않는다. 파일을 옮겨 두고 다시 실행하면 기록 없는 설치로 다룬다`);
    }

    const problems = RecordProblems(record);

    if (problems.length > 0)
    {
        throw new DeployStop(`관리 기록 ${path}에 이 홈 안의 허용 범위를 벗어난 값이 있어 쓰지 않고 중단한다: ${problems.join(", ")}`);
    }

    return record;
}

export async function SaveRecord(home: string, record: CliRecord): Promise<void>
{
    record.updatedAt = new Date().toISOString();
    await WriteFileAtomic(RecordPath(home), `${JSON.stringify(record, null, 2)}\n`);
}

export async function ArchiveRecord(home: string, stamp: string): Promise<string>
{
    const destination = join(StateDir(home), `managed.uninstalled-${stamp}.json`);
    await rename(RecordPath(home), destination);
    return destination;
}

export function DefaultFileMode(): number
{
    return 0o666 & ~process.umask();
}

export async function WriteExclusiveTemp(directory: string, name: string, content: string | Uint8Array, mode: number): Promise<string>
{
    await mkdir(directory, { recursive: true });
    const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
    const handle = await open(temporary, "wx", 0o600);

    try
    {
        await handle.writeFile(content);
    }
    finally
    {
        await handle.close();
    }

    await chmod(temporary, mode);
    return temporary;
}

export async function ReplaceFile(source: string, destination: string, unchanged: () => Promise<boolean>): Promise<boolean>
{
    let waited = 0;

    for (let delay = REPLACE_RETRY_FIRST_MS; ; delay = Math.min(delay * 2, REPLACE_RETRY_MAX_DELAY_MS))
    {
        if (!(await unchanged()))
        {
            return false;
        }

        try
        {
            await rename(source, destination);
            return true;
        }
        catch (error)
        {
            if (process.platform !== "win32" || !REPLACE_RETRY_CODES.includes((error as NodeJS.ErrnoException).code ?? "") || waited >= REPLACE_RETRY_LIMIT_MS)
            {
                throw error;
            }
        }

        await Bun.sleep(delay);
        waited += delay;
    }
}

export async function WriteFileAtomic(path: string, content: string | Uint8Array): Promise<void>
{
    const existing = await stat(path).catch(() => null);
    const temporary = await WriteExclusiveTemp(dirname(path), basename(path), content, existing ? existing.mode & 0o777 : DefaultFileMode());

    try
    {
        await ReplaceFile(temporary, path, async () => true);
    }
    catch (error)
    {
        await unlink(temporary).catch(() => undefined);
        throw error;
    }
}

export function Stamp(): string
{
    return `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
}

function IsPlainObject(value: unknown): boolean
{
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function IsProcessAlive(pid: number): boolean
{
    try
    {
        process.kill(pid, 0);
        return true;
    }
    catch (error)
    {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

function ParseLock(text: string): LockInfo | null
{
    try
    {
        const value = JSON.parse(text) as LockInfo;
        return Number.isInteger(value.pid) && value.pid > 0 ? value : null;
    }
    catch
    {
        return null;
    }
}

export async function InspectLock(home: string): Promise<LockState>
{
    const path = join(StateDir(home), LOCK_NAME);

    if (!(await GetEntry(path)))
    {
        return { state: "free" };
    }

    const info = ParseLock(await readFile(path, "utf8").catch(() => ""));

    if (info === null)
    {
        return { state: "live", info };
    }

    return IsProcessAlive(info.pid) && info.pid !== process.pid ? { state: "live", info } : { state: "dead", info };
}

export function DescribeLock(info: LockInfo | null): string
{
    return info ? `pid ${info.pid}, 시작 ${info.startedAt}` : "내용을 읽을 수 없음";
}

export async function AcquireLock(home: string): Promise<string | null>
{
    const path = join(StateDir(home), LOCK_NAME);
    await mkdir(StateDir(home), { recursive: true });
    let notice: string | null = null;

    for (let attempt = 0; attempt < 2; attempt++)
    {
        try
        {
            const handle = await open(path, "wx");

            try
            {
                await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() } satisfies LockInfo));
            }
            finally
            {
                await handle.close();
            }

            return notice;
        }
        catch (error)
        {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST")
            {
                throw error;
            }
        }

        const text = await readFile(path, "utf8").catch(() => "");
        const info = ParseLock(text);

        if (info === null || (IsProcessAlive(info.pid) && info.pid !== process.pid))
        {
            throw new DeployStop(`다른 배포가 ${home}를 잠그고 있다(${DescribeLock(info)}). 그 실행이 끝난 뒤 다시 실행하라. 실행 중인 배포가 없는데 이 메시지가 계속 나오면 ${path}를 확인하라`);
        }

        const stale = `${path}.stale-${info.pid}-${process.pid}`;
        await rename(path, stale);

        if ((await readFile(stale, "utf8").catch(() => "")) !== text)
        {
            await rename(stale, path).catch(() => undefined);
            throw new DeployStop(`${home}의 잠금을 넘겨받는 중에 다른 배포가 시작됐다. 그 실행이 끝난 뒤 다시 실행하라`);
        }

        await unlink(stale);
        notice = `이전 실행이 비정상 종료됨(${DescribeLock(info)}): ${home}의 잠금을 넘겨받았다`;
    }

    throw new DeployStop(`${home}의 잠금을 잡지 못했다`);
}

export async function ReleaseLock(home: string): Promise<void>
{
    const path = join(StateDir(home), LOCK_NAME);
    const info = ParseLock(await readFile(path, "utf8").catch(() => ""));

    if (info?.pid === process.pid)
    {
        await unlink(path);
    }
}

export async function ResolveForWrite(path: string): Promise<string>
{
    const absolute = resolve(path);
    const pending: string[] = [];
    let current = absolute;

    while (!(await GetEntry(current)))
    {
        const parent = dirname(current);

        if (parent === current)
        {
            return absolute;
        }

        pending.unshift(basename(current));
        current = parent;
    }

    return join(await realpath(current), ...pending);
}

export type ProtectedTarget = { target: CliTarget; home: string; writes: string[]; replacedTrees: string[] };

export async function CheckPathProtection(repoRoot: string, okfDir: string | null, homes: { target: CliTarget; home: string }[], targets: ProtectedTarget[]): Promise<string[]>
{
    const problems: string[] = [];
    const repo = await ResolveForWrite(repoRoot);
    const okf = okfDir === null ? null : await ResolveForWrite(okfDir);
    const sourceTrees = SOURCE_TREES.map(tree => join(repo, tree));
    const resolvedHomes = await Promise.all(homes.map(async entry => ({ ...entry, resolved: await ResolveForWrite(entry.home) })));

    for (let left = 0; left < resolvedHomes.length; left++)
    {
        for (let right = left + 1; right < resolvedHomes.length; right++)
        {
            const a = resolvedHomes[left];
            const b = resolvedHomes[right];

            if (IsWithin(a.resolved, b.resolved) || IsWithin(b.resolved, a.resolved))
            {
                problems.push(`경로 보호: ${a.target} 홈 ${a.home}와 ${b.target} 홈 ${b.home}가 같거나 한쪽이 다른 쪽 안에 있다`);
            }
        }
    }

    for (const target of targets)
    {
        for (const tree of [...REPLACED_TREES, ...target.replacedTrees])
        {
            const replaced = await ResolveForWrite(join(target.home, tree));

            if (IsWithin(repo, replaced))
            {
                problems.push(`경로 보호: 레포 ${repoRoot}가 ${target.target}의 교체 대상 ${join(target.home, tree)} 안에 있다`);
            }

            if (okf !== null && IsWithin(okf, replaced))
            {
                problems.push(`경로 보호: OKF ${okfDir}가 ${target.target}의 교체 대상 ${join(target.home, tree)} 안에 있다`);
            }
        }

        const checkedLinks = new Set<string>();
        const resolvedHome = await ResolveForWrite(target.home);

        for (const rel of target.writes)
        {
            if (!IsSafeRelative(rel))
            {
                problems.push(`경로 보호: ${target.target} 경로 ${JSON.stringify(rel)}가 홈 기준 상대경로가 아니다`);
                continue;
            }

            const destination = join(target.home, ...rel.split("/"));
            const resolved = await ResolveForWrite(destination);
            const inSource = sourceTrees.find(tree => IsWithin(resolved, tree));

            if (!IsWithin(resolved, resolvedHome))
            {
                problems.push(`경로 보호: ${destination}가 ${target.target} 홈 밖으로 풀린다`);
            }

            if (inSource)
            {
                problems.push(`경로 보호: 쓰기 대상 ${destination}가 레포 소스 트리 ${inSource} 안에 있다`);
            }

            if (okf !== null && IsWithin(resolved, okf))
            {
                problems.push(`경로 보호: 쓰기 대상 ${destination}가 OKF 폴더 ${okfDir} 안에 있다`);
            }

            const parts = rel.split("/");

            for (let depth = 1; depth <= parts.length; depth++)
            {
                const partial = join(target.home, ...parts.slice(0, depth));

                if (checkedLinks.has(partial))
                {
                    continue;
                }

                checkedLinks.add(partial);
                const entry = await GetEntry(partial);

                if (entry?.isSymbolicLink())
                {
                    problems.push(`경로 보호: ${partial}가 링크나 junction이다. 링크를 따라 홈 밖에 쓰지 않도록 중단한다`);
                }
            }
        }
    }

    return problems;
}
