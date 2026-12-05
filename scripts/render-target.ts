import { IsTarget, RenderTarget, TARGETS, type Target } from "./lib/render";

type RenderRequest = { target: Target; source: string; destination: string; placeholders: Record<string, string> };

const PLACEHOLDER_OPTIONS = new Map([["--okf-dir", "__OKF_DIR__"], ["--okf-source-dir", "__OKF_SOURCE_DIR__"]]);

function ParseArguments(argumentsList: string[]): RenderRequest | null
{
    const [target, source, destination, ...options] = argumentsList;

    if (target === undefined || !IsTarget(target) || source === undefined || destination === undefined || options.length % 2 !== 0)
    {
        return null;
    }

    const placeholders: Record<string, string> = {};

    for (let index = 0; index < options.length; index += 2)
    {
        const placeholder = PLACEHOLDER_OPTIONS.get(options[index]);

        if (placeholder === undefined)
        {
            return null;
        }

        placeholders[placeholder] = options[index + 1];
    }

    return { target, source, destination, placeholders };
}

const request = ParseArguments(process.argv.slice(2));

if (!request)
{
    console.error(`Usage: bun scripts/render-target.ts <${TARGETS.join("|")}> <source> <destination> [--okf-dir <path>] [--okf-source-dir <path>]`);
    process.exit(2);
}

try
{
    const text = new TextDecoder().decode(await Bun.file(request.source).arrayBuffer());
    await Bun.write(request.destination, RenderTarget(text, request.target, request.placeholders, request.source));
}
catch (error)
{
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
