import { join } from "node:path";
import { AssertDirectoryOrMissing, DeployStop } from "./managed";

export const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
export const RULE_PREFIX = "okf-";

export type ConceptFile = { rel: string; path: string };

export type Concept = { rel: string; name: string; displayTitle: string; description: string; globs: string[]; body: string };

export function Collapse(text: string): string
{
    return text.replace(/\s+/g, " ").trim();
}

export function ToRuleName(conceptRel: string): string
{
    const slug = conceptRel.slice(0, -".md".length).normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
    return `${RULE_PREFIX}${slug}`;
}

export function IsConcept(rel: string): boolean
{
    const name = rel.split("/").at(-1) ?? rel;
    return name.endsWith(".md") && name !== "index.md" && name !== "log.md";
}

export async function ReadConcept(rel: string, path: string, okfDisplay: string): Promise<Concept>
{
    const text = await Bun.file(path).text();
    const frontmatter = text.match(FRONTMATTER_PATTERN);
    const metadata = frontmatter ? Bun.YAML.parse(frontmatter[1]) : null;

    if (!frontmatter || metadata === null || typeof metadata !== "object" || Array.isArray(metadata) || typeof (metadata as Record<string, unknown>).description !== "string")
    {
        throw new DeployStop(`${path} has no frontmatter description to publish as a rule`);
    }

    const { title, description, apply_on_edit: applyOnEdit } = metadata as Record<string, unknown>;
    const header = `OKF 개념 \`${okfDisplay}/${rel}\`에서 생성한 규칙이다. 본문의 번들 링크 \`/x.md\`는 \`${okfDisplay}/x.md\`다.`;

    return {
        rel,
        name: ToRuleName(rel),
        displayTitle: typeof title === "string" ? Collapse(title) : rel.slice(0, -".md".length),
        description: Collapse(description as string),
        globs: Array.isArray(applyOnEdit) ? applyOnEdit.filter((glob): glob is string => typeof glob === "string") : [],
        body: `${header}\n\n${text.slice(frontmatter[0].length).trim()}`,
    };
}

export async function ListConcepts(okfDir: string): Promise<ConceptFile[]>
{
    const concepts: ConceptFile[] = [];

    if (!(await AssertDirectoryOrMissing(okfDir, "deployed OKF root")))
    {
        return concepts;
    }

    for await (const path of new Bun.Glob("**/*.md").scan({ cwd: okfDir, onlyFiles: true }))
    {
        const rel = path.replaceAll("\\", "/");

        if (IsConcept(rel))
        {
            concepts.push({ rel, path: join(okfDir, ...rel.split("/")) });
        }
    }

    return concepts;
}
