export const TARGETS = ["omp", "claude", "codex"] as const;

export type Target = (typeof TARGETS)[number];

export type TargetBlock = { targets: Target[] | null; text: string };

const MARKER_HINT_PATTERN = /<!--\s*\/?\s*target\b/;
const OPEN_MARKER_PATTERN = /^<!--\s*target:(.*)-->$/;
const CLOSE_MARKER_PATTERN = /^<!--\s*\/target\s*-->$/;

export function IsTarget(value: string): value is Target
{
    return (TARGETS as readonly string[]).includes(value);
}

function ReadMarker(line: string, source: string, lineNumber: number): Target[] | "close" | null
{
    if (!MARKER_HINT_PATTERN.test(line))
    {
        return null;
    }

    const trimmed = line.trim();

    if (CLOSE_MARKER_PATTERN.test(trimmed))
    {
        return "close";
    }

    const open = trimmed.match(OPEN_MARKER_PATTERN);

    if (!open)
    {
        throw new Error(`${source}:${lineNumber}: a target marker must be alone on its line, as <!-- target: <${TARGETS.join("|")}>[, ...] --> or <!-- /target -->`);
    }

    const targets: Target[] = [];

    for (const entry of open[1].split(","))
    {
        const name = entry.trim();

        if (!IsTarget(name))
        {
            throw new Error(`${source}:${lineNumber}: unknown target "${name}"; allowed: ${TARGETS.join(", ")}`);
        }

        targets.push(name);
    }

    return targets;
}

export function ParseTargetBlocks(text: string, source: string): TargetBlock[]
{
    if (!MARKER_HINT_PATTERN.test(text))
    {
        return [{ targets: null, text }];
    }

    const blocks: TargetBlock[] = [];
    let targets: Target[] | null = null;
    let blockStart = 0;
    let lineStart = 0;
    let lineNumber = 0;
    let openLine = 0;

    while (lineStart < text.length)
    {
        const newline = text.indexOf("\n", lineStart);
        const lineEnd = newline === -1 ? text.length : newline + 1;
        lineNumber++;
        const marker = ReadMarker(text.slice(lineStart, lineEnd), source, lineNumber);

        if (marker !== null && marker !== "close" && targets !== null)
        {
            throw new Error(`${source}:${lineNumber}: nested target marker; the block opened at line ${openLine} is not closed`);
        }

        if (marker === "close" && targets === null)
        {
            throw new Error(`${source}:${lineNumber}: <!-- /target --> without an open target marker`);
        }

        if (marker !== null)
        {
            blocks.push({ targets, text: text.slice(blockStart, lineStart) });
            blockStart = lineEnd;
            targets = marker === "close" ? null : marker;
            openLine = lineNumber;
        }

        lineStart = lineEnd;
    }

    if (targets !== null)
    {
        throw new Error(`${source}:${openLine}: target marker is not closed`);
    }

    blocks.push({ targets: null, text: text.slice(blockStart) });
    return blocks;
}

export function RenderTarget(text: string, target: Target, placeholders: Readonly<Record<string, string>>, source: string): string
{
    let rendered = ParseTargetBlocks(text, source).filter(block => block.targets === null || block.targets.includes(target)).map(block => block.text).join("");

    for (const [placeholder, value] of Object.entries(placeholders))
    {
        rendered = rendered.replaceAll(placeholder, () => value);
    }

    return rendered;
}
