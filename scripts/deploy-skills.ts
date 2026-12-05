import { cp, lstat, mkdir, mkdtemp, readdir, realpath, rename, rmdir } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AssertDirectoryOrMissing, AssertNoOverlap, GetEntry, OS_METADATA_PATTERN, ResolveExisting } from "./lib/managed";
import { RenderTarget } from "./lib/render";

type SkillTree = { listing: string; rendered: Map<string, Uint8Array> };

async function ReadTree(root: string, source: boolean): Promise<SkillTree>
{
    const entries: [string, string, string][] = [];
    const rendered = new Map<string, Uint8Array>();

    async function Visit(directory: string): Promise<void>
    {
        for (const name of (await readdir(directory)).sort())
        {
            if (OS_METADATA_PATTERN.test(name))
            {
                continue;
            }

            const path = join(directory, name);
            const entry = await lstat(path);
            const key = relative(root, path);

            if (entry.isDirectory())
            {
                entries.push([key, "directory", ""]);
                await Visit(path);
            }
            else if (entry.isFile())
            {
                let content = await Bun.file(path).bytes();

                if (source && name.endsWith(".md"))
                {
                    const output = Buffer.from(RenderTarget(new TextDecoder().decode(content), "omp", {}, path));

                    if (!output.equals(content))
                    {
                        rendered.set(key, output);
                        content = output;
                    }
                }

                const hash = new Bun.CryptoHasher("sha256").update(content).digest("hex");
                entries.push([key, "file", hash]);
            }
            else
            {
                if (source)
                {
                    throw new Error(`unsupported source entry (links are not followed): ${path}`);
                }

                entries.push([key, "other", ""]);
            }
        }
    }

    await Visit(root);
    return { listing: JSON.stringify(entries), rendered };
}

const checkOnly = process.argv[2] === "--check";
const configArgument = process.argv[checkOnly ? 3 : 2];

if (!configArgument)
{
    console.error("Usage: bun scripts/deploy-skills.ts [--check] <omp-config-directory>");
    process.exit(2);
}

try
{
    const configDir = await realpath(resolve(configArgument));
    const sourceRoot = await realpath(fileURLToPath(new URL("../skills", import.meta.url)));
    const okfSource = await realpath(fileURLToPath(new URL("../okf", import.meta.url)));
    AssertNoOverlap(okfSource, await ResolveExisting(join(configDir, "okf")), "OKF directories");

    const skillsRoot = join(configDir, "skills");
    AssertNoOverlap(sourceRoot, skillsRoot, "skills directories");
    await AssertDirectoryOrMissing(skillsRoot, "skills root");

    if (!checkOnly)
    {
        await mkdir(skillsRoot, { recursive: true });
    }

    for (const name of (await readdir(sourceRoot)).sort())
    {
        if (OS_METADATA_PATTERN.test(name))
        {
            continue;
        }

        const source = join(sourceRoot, name);
        const sourceEntry = await lstat(source);

        if (!sourceEntry.isDirectory() || !(await GetEntry(join(source, "SKILL.md")))?.isFile())
        {
            throw new Error(`expected a real skill directory with SKILL.md: ${source}`);
        }

        const destination = join(skillsRoot, name);
        const destinationEntry = await AssertDirectoryOrMissing(destination, "skill");

        if (checkOnly)
        {
            continue;
        }

        const sourceTree = await ReadTree(source, true);

        if (destinationEntry && sourceTree.listing === (await ReadTree(destination, false)).listing)
        {
            console.log(`  unchanged skill: ${name}`);
            continue;
        }

        const stageRoot = await mkdtemp(join(configDir, ".skill-stage-"));
        const staged = join(stageRoot, name);
        let backup: string | undefined;

        try
        {
            await cp(source, staged, { recursive: true, force: false, errorOnExist: true, filter: path => !OS_METADATA_PATTERN.test(basename(path)) });

            for (const [key, content] of sourceTree.rendered)
            {
                await Bun.write(join(staged, key), content);
            }

            if (destinationEntry)
            {
                const backupRoot = await mkdtemp(join(configDir, ".skill-backup-"));
                const previous = join(backupRoot, name);
                await rename(destination, previous);
                backup = previous;
                console.log(`  preserved previous skill: ${backup}`);
            }

            await rename(staged, destination);
        }
        catch (error)
        {
            let previousState = backup ? `previous skill retained at ${backup}` : "previous skill was not moved";

            try
            {
                if (backup && !(await GetEntry(destination)))
                {
                    await rename(backup, destination);
                    previousState = `previous skill restored at ${destination}`;
                }
            }
            catch (restoreError)
            {
                throw new AggregateError([error, restoreError], `skill deployment and restoration failed; staging retained at ${stageRoot}; previous skill backup: ${backup}; active path: ${destination}`);
            }

            throw new Error(`skill deployment failed; staging retained at ${stageRoot}; ${previousState}`, { cause: error });
        }

        await rmdir(stageRoot);
        console.log(`  deployed skill: ${name}`);
    }
}
catch (error)
{
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    console.error(error);
    process.exit(1);
}
