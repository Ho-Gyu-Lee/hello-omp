const PLACEHOLDER_OPTIONS = new Map([["--okf-dir", "__OKF_DIR__"], ["--okf-source-dir", "__OKF_SOURCE_DIR__"]]);

function ParsePlaceholders(options: string[]): Map<string, string> | null
{
    if (options.length !== PLACEHOLDER_OPTIONS.size * 2)
    {
        return null;
    }

    const placeholders = new Map<string, string>();

    for (let index = 0; index < options.length; index += 2)
    {
        const placeholder = PLACEHOLDER_OPTIONS.get(options[index]);

        if (placeholder === undefined || placeholders.has(placeholder))
        {
            return null;
        }

        placeholders.set(placeholder, options[index + 1]);
    }

    return placeholders;
}

const [source, destination, ...options] = process.argv.slice(2);
const placeholders = ParsePlaceholders(options);

if (source === undefined || destination === undefined || placeholders === null)
{
    console.error("Usage: bun scripts/FillOkfPaths.ts <source> <destination> --okf-dir <path> --okf-source-dir <path>");
    process.exit(2);
}

try
{
    let text = new TextDecoder().decode(await Bun.file(source).arrayBuffer());

    for (const [placeholder, value] of placeholders)
    {
        text = text.replaceAll(placeholder, () => value);
    }

    await Bun.write(destination, text);
}
catch (error)
{
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
