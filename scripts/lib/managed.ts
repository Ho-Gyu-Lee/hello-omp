import { lstat, mkdir, readdir, realpath, rename } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export const OS_METADATA_PATTERN = /^(?:\.DS_Store|desktop\.ini|Thumbs\.db|\._.*)$/i;

export class DeployStop extends Error
{
}

export async function GetEntry(path: string)
{
    try
    {
        return await lstat(path);
    }
    catch (error)
    {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
        {
            return null;
        }

        throw error;
    }
}

export function IsWithin(path: string, root: string): boolean
{
    const child = relative(root, path);
    return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
}

export async function ResolveExisting(path: string): Promise<string>
{
    return await GetEntry(path) ? await realpath(path) : path;
}

export function AssertNoOverlap(source: string, destination: string, label: string): void
{
    if (IsWithin(destination, source) || IsWithin(source, destination))
    {
        throw new DeployStop(`source and destination ${label} must not overlap`);
    }
}

export async function AssertDirectoryOrMissing(path: string, label: string)
{
    const entry = await GetEntry(path);

    if (entry && !entry.isDirectory())
    {
        throw new DeployStop(`refusing linked or non-directory ${label}: ${path}`);
    }

    return entry;
}

export async function HashFile(path: string): Promise<string>
{
    return new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
}

export async function HashTree(root: string): Promise<string>
{
    const entries: string[] = [];

    async function Visit(directory: string, prefix: string): Promise<void>
    {
        for (const name of (await readdir(directory)).sort())
        {
            if (OS_METADATA_PATTERN.test(name))
            {
                continue;
            }

            const path = join(directory, name);
            const rel = prefix === "" ? name : `${prefix}/${name}`;
            const entry = await lstat(path);

            if (entry.isDirectory())
            {
                entries.push(`${rel}/`);
                await Visit(path, rel);
            }
            else if (entry.isFile())
            {
                entries.push(`${rel} ${await HashFile(path)}`);
            }
            else
            {
                entries.push(`${rel} link`);
            }
        }
    }

    await Visit(root, "");
    return new Bun.CryptoHasher("sha256").update(entries.join("\n")).digest("hex");
}

export async function IsShippedUnderOtherName(deployed: string, deployedDir: string, recordedName: string, repoNames: string[]): Promise<boolean>
{
    const recordedKey = recordedName.normalize("NFC").toLowerCase();
    const repoName = repoNames.find(name => name.normalize("NFC").toLowerCase() === recordedKey);

    if (!repoName)
    {
        return false;
    }

    const [recorded, shipped] = await Promise.all([GetEntry(deployed), GetEntry(join(deployedDir, repoName))]);
    return recorded !== null && shipped !== null && recorded.dev === shipped.dev && recorded.ino === shipped.ino;
}

export async function MoveAside(source: string, retireRoot: string, kind: string, name: string): Promise<string>
{
    const destination = join(retireRoot, kind, name);
    await mkdir(join(retireRoot, kind), { recursive: true });
    await rename(source, destination);
    return destination;
}
