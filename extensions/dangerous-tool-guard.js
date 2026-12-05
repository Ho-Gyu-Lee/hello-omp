const DB_TOOL_RE = /(?:postgres|postgre|psql|mysql|mariadb|sqlite|duckdb|database|\bdb\b|supabase|neon|planetscale|prisma)/i;
const DB_CODE_RE = /(?:psycopg|pymysql|mysql2|sqlite3|sqlalchemy|sequelize|knex|prisma|drizzle|kysely|better-sqlite3|\bpg\b|createPool|createConnection|\.query\s*\(|\.execute\s*\(|cursor\.execute\s*\(|db\.exec\s*\()/i;
const SQL_DROP_RE = /\bDROP\s+(?:DATABASE|SCHEMA|TABLE|VIEW|INDEX|SEQUENCE|EXTENSION)\b/i;
const SQL_TRUNCATE_RE = /\bTRUNCATE\b/i;
const SQL_DELETE_RE = /\bDELETE\s+FROM\b/i;
const SQL_UPDATE_RE = /\bUPDATE\s+[\w."`\[\]-]+\s+SET\b/i;
const BROWSER_DELETE_RE = /\bmethod\s*:\s*["']DELETE["']/i;
const BROWSER_PRELUDE_RE = /\b(?:browser|tab|page)\s*\.\s*\w/;
const SHELL_RUNNER_RE = /(?:subprocess\.|child_process|execFile|spawn\s*\(|exec\s*\(|Bun\.\$|os\.system\s*\()/i;
const EVAL_DIRECT_REMOVE_RE = /(?:shutil\.rmtree\s*\(|(?:\bfs(?:\.promises)?|fsp)\s*\.\s*rm(?:dir)?(?:Sync)?\s*\(|\bos\.(?:remove|unlink|rmdir)\s*\()/i;
const EVAL_SHELL_RM_RE = /(?:rm\s+-[\w-]*r|\brm\s+)/i;
const EVAL_SH_HELPER_RE = /(?<![\w.$])sh\s*[(`]/g;
const EVAL_SH_LITERAL_RE = /(?<![\w.$])sh\s*(?:\(\s*[A-Za-z]{0,2})?(?:"""([\s\S]*?)"""|'''([\s\S]*?)'''|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g;
const PY_LANGUAGE_RE = /^py(?:thon)?$/i;
const PY_BANG_COMMAND_RE = /^[ \t]*(?:[A-Za-z_][\w.\[\]"']*[ \t]*=[ \t]*)?!(?!=)(.+)$/gm;
const PY_BASH_CELL_RE = /^[ \t]*%%bash\b[^\n]*\n([\s\S]*)$/m;
const DESTRUCTIVE_MCP_NAME_RE = /(?:^|[_-])(?:delete|drop|destroy|terminate|purge|truncate|reset|remove)(?:$|[_-])/i;
const POWERSHELL_COMMAND_FLAG_RE = /^-(?:c|com\w*)$/i;
const POWERSHELL_ENCODED_FLAG_RE = /^-e(?:c|n\w*)?$/i;
const POWERSHELL_FILE_FLAG_RE = /^-f(?:i\w*)?$/i;
const CMD_COMMAND_FLAG_RE = /^\/[ck]$/i;
const DRIVE_RE = /^[A-Za-z]:$/;
const ROBOCOPY_DELETE_FLAG_RE = /^\/(?:mir|purge)$/i;
const DOTNET_DELETE_RE = /\[(?:System\.)?IO\.(?:File|Directory)\]::Delete\s*\(/i;
const POWERSHELL_VALUE_FLAG_RE = /^-(?:ex\w*|ep|w\w*|v\w*|inp\w*|if|o\w*|of|psc\w*|con\w*|se\w*|cu\w*)$/i;
const POWERSHELL_VARIABLE_RE = /^\$[\w:]+$/;
const ASSIGNMENT_OPERATOR_RE = /^[+\-*\/]?=$/;
const WINDOWS_EXECUTABLE_EXTENSION_RE = /\.(?:exe|com)$/;
const HEREDOC_OPERATOR_RE = /(?:^|\s)<<(?!<)-?/;
const BASH_DOUBLE_QUOTE_ESCAPES = "$`\"\\\n";
const SHELL_MODE_BASH = "bash";
const SHELL_MODE_POWERSHELL = "powershell";
const POWERSHELL_INLINE_ASSIGNMENT_RE = /^(\$[\w:]+)([+\-*\/]?=)(.+)$/;

const DB_COMMANDS = new Set(["psql", "mysql", "mariadb", "sqlite3", "duckdb", "prisma", "supabase", "rails", "rake", "django-admin", "alembic", "sequelize", "knex"]);
const SHELL_WRAPPERS = new Set(["sudo", "command", "builtin", "noglob", "nohup", "time", "nice"]);
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "{", "}", "(", ")"]);
const XARGS_FLAGS_WITH_VALUE = new Set(["-I", "-i", "-n", "-d", "-P", "-L", "-s", "-E", "-a", "-e"]);
const SUDO_FLAGS_WITH_VALUE = new Set(["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from", "-T", "--command-timeout", "-R", "--chroot", "-r", "--role", "-t", "--type"]);
const TIME_FLAGS_WITH_VALUE = new Set(["-f", "--format", "-o", "--output"]);
const NICE_FLAGS_WITH_VALUE = new Set(["-n", "--adjustment"]);
const ENV_FLAGS_WITH_VALUE = new Set(["-u", "--unset", "-C", "--chdir"]);
const SHELLS = new Set(["sh", "bash", "zsh", "fish"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const CMD_SHELLS = new Set(["cmd"]);
const CMD_CONDITION_KEYWORDS = new Set(["exist", "defined", "errorlevel", "cmdextversion"]);
const WINDOWS_REMOVE_COMMANDS = new Set(["remove-item", "ri", "del", "erase", "rd", "rmdir"]);
const WINDOWS_CLEAR_COMMANDS = new Set(["clear-content", "clc"]);
const WINDOWS_DISK_COMMANDS = new Set(["format-volume", "clear-disk", "initialize-disk", "remove-partition"]);
const EXPRESSION_COMMANDS = new Set(["invoke-expression", "iex"]);
const SCRIPT_RUNTIMES = ["python", "python3", "node", "bun", "deno"];

const CONFIRMATION_TIMEOUT_MS = 25000;
const SNIPPET_MAX_LENGTH = 1000;
const SQL_UPDATE_SCAN_LENGTH = 500;

export default function DangerousToolGuard(pi)
{
    pi.setLabel?.("Dangerous tool guard");

    pi.on("tool_call", async (event, ctx) =>
    {
        const finding = FindDangerousToolCall(event);
        if (!finding)
        {
            return;
        }

        const title = "Dangerous tool call";
        const details = `${finding.reason}\n\nTool: ${event.toolName}\n${finding.snippet}`;
        const decision = await ConfirmDangerousCall(ctx, title, details);
        if (!decision.ok)
        {
            return { block: true, reason: `${finding.reason} (${decision.reason})` };
        }
    });
}

async function ConfirmDangerousCall(ctx, title, details)
{
    if (!ctx?.hasUI || typeof ctx.ui?.confirm !== "function")
    {
        return { ok: false, reason: "no UI; blocked fail-closed" };
    }

    let timeout;
    try
    {
        const confirmation = ctx.ui.confirm(title, details);
        const expiry = new Promise((resolve) =>
        {
            timeout = setTimeout(() => resolve(undefined), CONFIRMATION_TIMEOUT_MS);
        });
        const result = await Promise.race([confirmation, expiry]);
        clearTimeout(timeout);
        if (result === true)
        {
            return { ok: true };
        }

        return { ok: false, reason: result === undefined ? "confirmation timed out; blocked fail-closed" : "denied" };
    }
    catch
    {
        clearTimeout(timeout);
        return { ok: false, reason: "confirmation failed; blocked fail-closed" };
    }
}

function FindDangerousToolCall(event)
{
    const input = event.input ?? {};
    switch (event.toolName)
    {
        case "bash":
            return InspectBash(String(input.command ?? ""), SHELL_MODE_BASH);
        case "eval":
            return InspectEval(String(input.code ?? ""), String(input.language ?? ""));
        case "debug":
            return InspectDebug(input);
        default:
            if (String(event.toolName).startsWith("mcp__"))
            {
                return InspectMcp(event.toolName, input);
            }

            return undefined;
    }
}

function InspectBash(command, shellMode)
{
    if (!command.trim())
    {
        return undefined;
    }

    return shellMode === undefined ? InspectShellScriptAnyMode(command) : InspectShellScript(command, shellMode);
}

function InspectShellScriptAnyMode(script)
{
    return InspectShellScript(script, SHELL_MODE_BASH) ?? InspectShellScript(script, SHELL_MODE_POWERSHELL);
}

function InspectEval(code, language)
{
    if (!code.trim())
    {
        return undefined;
    }

    const sql = DestructiveSqlReason(code);
    if (sql && (DB_CODE_RE.test(code) || language.toLowerCase() === "sql"))
    {
        return Finding(`destructive SQL detected in eval code: ${sql}`, code);
    }

    if (EVAL_DIRECT_REMOVE_RE.test(code) || (SHELL_RUNNER_RE.test(code) && EVAL_SHELL_RM_RE.test(code)))
    {
        return Finding("destructive file removal detected in eval code", code);
    }

    const shellFinding = InspectEvalShell(code, language);
    if (shellFinding)
    {
        return shellFinding;
    }

    if (BROWSER_PRELUDE_RE.test(code) && BROWSER_DELETE_RE.test(code))
    {
        return Finding("HTTP DELETE detected in browser automation code", code);
    }

    return undefined;
}

function InspectEvalShell(code, language)
{
    const commands = [];
    let literalCalls = 0;

    for (const match of code.matchAll(EVAL_SH_LITERAL_RE))
    {
        literalCalls += 1;
        commands.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "");
    }

    if (PY_LANGUAGE_RE.test(language))
    {
        for (const match of code.matchAll(PY_BANG_COMMAND_RE))
        {
            commands.push(match[1]);
        }

        const cell = PY_BASH_CELL_RE.exec(code);
        if (cell)
        {
            commands.push(cell[1]);
        }
    }

    for (const command of commands)
    {
        const commandFinding = InspectShellScriptAnyMode(command);
        if (commandFinding)
        {
            return Finding(`${commandFinding.reason} in eval shell command`, code);
        }
    }

    const helperCalls = code.match(EVAL_SH_HELPER_RE)?.length ?? 0;
    if (helperCalls > literalCalls && EVAL_SHELL_RM_RE.test(code))
    {
        return Finding("destructive file removal detected in eval code", code);
    }

    return undefined;
}

function InspectDebug(input)
{
    const action = String(input.action ?? "");
    if (action === "write_memory")
    {
        return Finding("debug write_memory can mutate a running process", JSON.stringify(input));
    }

    if (action === "terminate")
    {
        return Finding("debug terminate can stop a running process", JSON.stringify(input));
    }

    return undefined;
}

function InspectMcp(toolName, input)
{
    const payload = SafeJson(input);
    const toolSegment = McpToolSegment(toolName);
    const sql = DestructiveSqlReason(payload);
    if (sql && (DB_TOOL_RE.test(String(toolName ?? "")) || DB_TOOL_RE.test(payload)))
    {
        return Finding(`destructive SQL detected in MCP DB tool call: ${sql}`, payload);
    }

    if (DESTRUCTIVE_MCP_NAME_RE.test(toolSegment))
    {
        return Finding("destructive MCP tool name detected", `${toolName}\n${payload}`);
    }

    return undefined;
}

function InspectShellScript(script, mode)
{
    const heredoc = mode === SHELL_MODE_BASH ? StripAndInspectHeredocs(script) : { script };
    if (heredoc.finding)
    {
        return heredoc.finding;
    }

    const nested = [];
    for (const segment of SplitShellSegments(heredoc.script, nested, mode))
    {
        const segmentFinding = InspectShellSegment(segment.text, segment.raw, mode);
        if (segmentFinding)
        {
            return segmentFinding;
        }
    }

    for (const inner of nested)
    {
        const nestedFinding = InspectShellScript(inner, mode);
        if (nestedFinding)
        {
            return nestedFinding;
        }
    }

    return undefined;
}

function StripAndInspectHeredocs(script)
{
    const lines = script.split(/\r?\n/);
    const kept = [];

    for (let i = 0; i < lines.length; i += 1)
    {
        const line = lines[i];
        const spec = ParseHeredocSpec(line);
        if (!spec)
        {
            kept.push(line);
            continue;
        }

        const body = [];
        let end = i + 1;
        for (; end < lines.length; end += 1)
        {
            if (lines[end].trim() === spec.delimiter)
            {
                break;
            }

            body.push(lines[end]);
        }

        const tokens = ShellWords(line, SHELL_MODE_BASH);
        const commandIndex = EffectiveCommandIndex(tokens);
        const command = commandIndex >= 0 ? CommandName(tokens[commandIndex]) : "";
        const args = commandIndex >= 0 ? tokens.slice(commandIndex + 1) : [];
        const bodyText = body.join("\n");
        const heredocInspection = InspectHeredocBody(command, args, line, bodyText);
        if (heredocInspection.finding)
        {
            return { script: "", finding: heredocInspection.finding };
        }

        kept.push(line);
        if (!heredocInspection.consumed)
        {
            kept.push(...body);
        }

        i = end;
    }

    return { script: kept.join("\n") };
}

function ParseHeredocSpec(line)
{
    const operator = HEREDOC_OPERATOR_RE.exec(UnquotedText(line, SHELL_MODE_BASH));
    if (!operator)
    {
        return undefined;
    }

    const delimiter = ShellWords(line.slice(operator.index + operator[0].length), SHELL_MODE_BASH)[0];
    return delimiter ? { delimiter } : undefined;
}

function InspectHeredocBody(command, args, line, bodyText)
{
    const sql = DestructiveSqlReason(bodyText);
    if (IsDbShellExecution(command, args, line))
    {
        return { consumed: true, finding: sql ? Finding(`destructive SQL detected in shell heredoc DB execution: ${sql}`, `${line}\n${bodyText}`) : undefined };
    }

    if (IsShellHeredocExecution(command, args))
    {
        return { consumed: true, finding: InspectShellScript(bodyText, SHELL_MODE_BASH) };
    }

    const evalLanguage = HeredocEvalLanguage(command, args);
    if (evalLanguage)
    {
        return { consumed: true, finding: InspectEval(bodyText, evalLanguage) };
    }

    return { consumed: false };
}

function IsShellHeredocExecution(command, args)
{
    if (SHELLS.has(command))
    {
        return true;
    }

    return args.some((arg) => SHELLS.has(CommandName(arg)));
}

function HeredocEvalLanguage(command, args)
{
    const names = [command, ...args.map((arg) => CommandName(arg))];
    if (names.some((name) => name === "python" || name === "python3"))
    {
        return "python";
    }

    if (names.some((name) => name === "node" || name === "bun" || name === "deno"))
    {
        return "js";
    }

    return undefined;
}

function InspectShellSegment(segment, raw, mode)
{
    const tokens = SplitInlineAssignment(ShellWords(segment, mode));
    if (tokens.length === 0)
    {
        return undefined;
    }

    const commandIndex = EffectiveCommandIndex(tokens);
    if (commandIndex < 0 || commandIndex >= tokens.length)
    {
        return undefined;
    }

    const command = ExecutableName(tokens[commandIndex]);
    const args = tokens.slice(commandIndex + 1);

    if (command === "eval")
    {
        return InspectShellScript(args.join(" "), mode);
    }

    if (command === "rm")
    {
        return Finding("rm command detected", segment);
    }

    if (WINDOWS_REMOVE_COMMANDS.has(command))
    {
        return Finding("PowerShell/cmd removal command detected", segment);
    }

    if (WINDOWS_CLEAR_COMMANDS.has(command))
    {
        return Finding("Clear-Content command detected", segment);
    }

    if (WINDOWS_DISK_COMMANDS.has(command))
    {
        return Finding("disk erase command detected", segment);
    }

    if (command === "format" && args.some((arg) => DRIVE_RE.test(arg)))
    {
        return Finding("drive format command detected", segment);
    }

    if (command === "robocopy" && args.some((arg) => ROBOCOPY_DELETE_FLAG_RE.test(arg)))
    {
        return Finding("robocopy /MIR or /PURGE detected", segment);
    }

    const unquoted = UnquotedText(segment, mode);
    if (DOTNET_DELETE_RE.test(unquoted))
    {
        return Finding(".NET file deletion detected", segment);
    }

    if (EXPRESSION_COMMANDS.has(command))
    {
        const expressionFinding = InspectExpressionArguments(args);
        if (expressionFinding)
        {
            return expressionFinding;
        }
    }

    if (POWERSHELLS.has(command) || CMD_SHELLS.has(command))
    {
        const shellFinding = InspectWindowsShell(command, args, segment);
        if (shellFinding)
        {
            return shellFinding;
        }
    }

    if (command === "find" && args.includes("-delete"))
    {
        return Finding("find -delete detected", segment);
    }

    if (command === "truncate")
    {
        return Finding("truncate command detected", segment);
    }

    if (command === "dd" && args.some((arg) => /^of=/.test(arg)))
    {
        return Finding("dd writing to output file detected", segment);
    }

    if (command === "rsync" && args.some((arg) => arg === "--delete" || arg.startsWith("--delete-")))
    {
        return Finding("rsync --delete detected", segment);
    }

    if (command === "git")
    {
        const gitFinding = InspectGit(args, segment);
        if (gitFinding)
        {
            return gitFinding;
        }
    }

    if (command === "docker" && IsDangerousDocker(args))
    {
        return Finding("destructive docker command detected", segment);
    }

    if (command === "kubectl" && args[0] === "delete")
    {
        return Finding("kubectl delete detected", segment);
    }

    if (command === "helm" && args[0] === "uninstall")
    {
        return Finding("helm uninstall detected", segment);
    }

    if (command === "terraform" && args[0] === "destroy")
    {
        return Finding("terraform destroy detected", segment);
    }

    if (SHELLS.has(command))
    {
        const inline = InlineShellCommand(args);
        if (inline)
        {
            return InspectShellScript(inline, SHELL_MODE_BASH);
        }
    }

    const isRunner = EXPRESSION_COMMANDS.has(command) || POWERSHELLS.has(command) || CMD_SHELLS.has(command);
    for (const body of isRunner ? [] : ScriptBlockBodies(segment, unquoted))
    {
        const blockFinding = InspectShellScript(body, mode);
        if (blockFinding)
        {
            return blockFinding;
        }
    }

    const sql = DestructiveSqlReason(raw);
    if (sql && IsDbShellExecution(command, args, raw))
    {
        return Finding(`destructive SQL detected in shell DB execution: ${sql}`, segment);
    }

    return undefined;
}

function InspectGit(args, segment)
{
    if (args[0] === "clean" && args.some((arg) => /^-[A-Za-z]*f/.test(arg)) && args.some((arg) => /^-[A-Za-z]*[dxX]/.test(arg)))
    {
        return Finding("git clean force-delete detected", segment);
    }

    if (args[0] === "reset" && args.includes("--hard"))
    {
        return Finding("git reset --hard detected", segment);
    }

    if (args[0] === "push" && args.some((arg) => arg === "--force" || arg === "-f" || arg.startsWith("--force-")))
    {
        return Finding("git push force detected", segment);
    }

    return undefined;
}

function InspectWindowsShell(command, args, segment)
{
    if (CMD_SHELLS.has(command))
    {
        const commandIndex = args.findIndex((arg) => CMD_COMMAND_FLAG_RE.test(arg));
        return commandIndex >= 0 ? InspectCmdScript(args.slice(commandIndex + 1).join(" ")) : undefined;
    }

    for (let i = 0; i < args.length; i += 1)
    {
        const arg = args[i];
        if (POWERSHELL_COMMAND_FLAG_RE.test(arg))
        {
            return InspectShellScript(args.slice(i + 1).join(" "), SHELL_MODE_POWERSHELL);
        }

        if (POWERSHELL_ENCODED_FLAG_RE.test(arg))
        {
            return Finding("encoded PowerShell command cannot be inspected", segment);
        }

        if (POWERSHELL_FILE_FLAG_RE.test(arg))
        {
            return undefined;
        }

        if (POWERSHELL_VALUE_FLAG_RE.test(arg))
        {
            i += 1;
            continue;
        }

        if (!arg.startsWith("-"))
        {
            return InspectShellScript(args.slice(i).join(" "), SHELL_MODE_POWERSHELL);
        }
    }

    return undefined;
}

function InspectExpressionArguments(args)
{
    for (const arg of args)
    {
        if (arg.startsWith("-"))
        {
            continue;
        }

        const finding = InspectShellScript(arg, SHELL_MODE_POWERSHELL);
        if (finding)
        {
            return finding;
        }
    }

    return undefined;
}

function InspectCmdScript(script)
{
    const finding = InspectShellScript(script, SHELL_MODE_POWERSHELL);
    if (finding)
    {
        return finding;
    }

    const nested = [];
    for (const segment of SplitShellSegments(script, nested, SHELL_MODE_POWERSHELL))
    {
        const conditional = CmdConditionalCommand(ShellWords(segment.text, SHELL_MODE_POWERSHELL));
        const conditionalFinding = conditional ? InspectCmdScript(conditional.join(" ")) : undefined;
        if (conditionalFinding)
        {
            return conditionalFinding;
        }
    }

    return undefined;
}

function CmdConditionalCommand(tokens)
{
    const words = tokens.map((token) => token.toLowerCase());
    if (words[0] === "for")
    {
        const doIndex = words.indexOf("do");
        return doIndex > 0 ? tokens.slice(doIndex + 1) : undefined;
    }

    if (words[0] !== "if")
    {
        return undefined;
    }

    let i = 1;
    if (words[i] === "/i")
    {
        i += 1;
    }

    if (words[i] === "not")
    {
        i += 1;
    }

    if (CMD_CONDITION_KEYWORDS.has(words[i]))
    {
        return tokens.slice(i + 2);
    }

    return words[i]?.includes("==") ? tokens.slice(i + 1) : tokens.slice(i + 3);
}

function EscapeCharacter(mode)
{
    return mode === SHELL_MODE_POWERSHELL ? "`" : "\\";
}

function UnquotedText(segment, mode)
{
    const escapeChar = EscapeCharacter(mode);
    let text = "";
    let quote = undefined;
    let escaped = false;

    for (let i = 0; i < segment.length; i += 1)
    {
        const ch = segment[i];
        if (escaped)
        {
            text += " ";
            escaped = false;
            continue;
        }

        if (quote === "'")
        {
            if (ch === "'")
            {
                quote = undefined;
            }

            text += " ";
            continue;
        }

        if (ch === escapeChar)
        {
            escaped = true;
            text += " ";
            continue;
        }

        if (quote)
        {
            if (ch === quote)
            {
                quote = undefined;
            }

            text += " ";
            continue;
        }

        if (ch === "'" || ch === '"')
        {
            quote = ch;
            text += " ";
            continue;
        }

        text += ch;
    }

    return text;
}

function ScriptBlockBodies(segment, unquoted)
{
    const bodies = [];
    let depth = 0;
    let start = 0;

    for (let i = 0; i < unquoted.length; i += 1)
    {
        if (unquoted[i] === "{")
        {
            if (depth === 0)
            {
                start = i + 1;
            }

            depth += 1;
            continue;
        }

        if (unquoted[i] === "}" && depth > 0)
        {
            depth -= 1;
            if (depth === 0)
            {
                bodies.push(segment.slice(start, i));
            }
        }
    }

    if (depth > 0)
    {
        bodies.push(segment.slice(start));
    }

    return bodies;
}

function IsDangerousDocker(args)
{
    if (args[0] === "volume" && args[1] === "rm")
    {
        return true;
    }

    if (args[0] === "system" && args[1] === "prune" && args.includes("--volumes"))
    {
        return true;
    }

    if (args[0] === "compose" && args[1] === "down" && (args.includes("-v") || args.includes("--volumes")))
    {
        return true;
    }

    return false;
}

function InlineShellCommand(args)
{
    for (let i = 0; i < args.length; i += 1)
    {
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(args[i]) && typeof args[i + 1] === "string")
        {
            return args[i + 1];
        }
    }

    return undefined;
}

function IsDbShellExecution(command, args, segment)
{
    if (DB_COMMANDS.has(command))
    {
        return true;
    }

    if (args.some((arg) => DB_COMMANDS.has(CommandName(arg))))
    {
        return true;
    }

    if (SCRIPT_RUNTIMES.includes(command) && DB_CODE_RE.test(segment))
    {
        return true;
    }

    return false;
}

function DestructiveSqlReason(text)
{
    if (SQL_DROP_RE.test(text))
    {
        return "DROP";
    }

    if (SQL_TRUNCATE_RE.test(text))
    {
        return "TRUNCATE";
    }

    if (SQL_DELETE_RE.test(text))
    {
        return "DELETE FROM";
    }

    const update = text.match(SQL_UPDATE_RE);
    if (update)
    {
        const start = update.index ?? 0;
        const tail = text.slice(start, Math.min(text.length, start + SQL_UPDATE_SCAN_LENGTH));
        const statement = tail.split(";")[0] ?? tail;
        if (!/\bWHERE\b/i.test(statement))
        {
            return "UPDATE without WHERE";
        }
    }

    return undefined;
}

function SplitShellSegments(script, nested, mode)
{
    const escapeChar = EscapeCharacter(mode);
    const segments = [];
    let current = "";
    let start = 0;
    let quote = undefined;
    let escaped = false;

    for (let i = 0; i < script.length; i += 1)
    {
        const ch = script[i];
        const next = script[i + 1];

        if (escaped)
        {
            current += ch;
            escaped = false;
            continue;
        }

        if (quote === "'")
        {
            current += ch;
            if (ch === "'")
            {
                quote = undefined;
            }

            continue;
        }

        if (ch === escapeChar)
        {
            current += ch;
            escaped = true;
            continue;
        }

        if (quote === '"')
        {
            if (ch === "$" && next === "(")
            {
                const collected = CollectBalanced(script, i + 2, mode);
                if (collected)
                {
                    nested.push(collected.value);
                    current += "$(...)";
                    i = collected.end;
                    continue;
                }
            }

            current += ch;
            if (ch === '"')
            {
                quote = undefined;
            }

            continue;
        }

        if (ch === "'" || ch === '"')
        {
            current += ch;
            quote = ch;
            continue;
        }

        if (mode === SHELL_MODE_BASH && ch === "`")
        {
            const end = FindClosingBacktick(script, i + 1);
            if (end >= 0)
            {
                nested.push(script.slice(i + 1, end));
                current += "`...`";
                i = end;
                continue;
            }
        }

        if (ch === "$" && next === "(")
        {
            const collected = CollectBalanced(script, i + 2, mode);
            if (collected)
            {
                nested.push(collected.value);
                current += "$(...)";
                i = collected.end;
                continue;
            }
        }

        if (ch === "(")
        {
            const collected = CollectBalanced(script, i + 1, mode);
            if (collected)
            {
                nested.push(collected.value);
                current += "(...)";
                i = collected.end;
                continue;
            }
        }

        if (ch === "\n" || ch === ";" || ch === "|" || (ch === "&" && script[i - 1] !== ">"))
        {
            PushSegment(segments, current, script.slice(start, i));
            current = "";
            if ((ch === "|" && next === "|") || (ch === "&" && next === "&"))
            {
                i += 1;
            }

            start = i + 1;
            continue;
        }

        current += ch;
    }

    PushSegment(segments, current, script.slice(start));
    return segments;
}

function PushSegment(segments, text, raw)
{
    const trimmed = text.trim();
    if (trimmed)
    {
        segments.push({ text: trimmed, raw: raw.trim() });
    }
}

function SplitInlineAssignment(tokens)
{
    const match = POWERSHELL_INLINE_ASSIGNMENT_RE.exec(tokens[0] ?? "");
    return match ? [match[1], match[2], match[3], ...tokens.slice(1)] : tokens;
}

function CollectBalanced(text, start, mode)
{
    const escapeChar = EscapeCharacter(mode);
    let depth = 1;
    let quote = undefined;
    let escaped = false;

    for (let i = start; i < text.length; i += 1)
    {
        const ch = text[i];
        if (escaped)
        {
            escaped = false;
            continue;
        }

        if (quote === "'")
        {
            if (ch === "'")
            {
                quote = undefined;
            }

            continue;
        }

        if (ch === escapeChar)
        {
            escaped = true;
            continue;
        }

        if (quote)
        {
            if (ch === quote)
            {
                quote = undefined;
            }

            continue;
        }

        if (ch === "'" || ch === '"' || (mode === SHELL_MODE_BASH && ch === "`"))
        {
            quote = ch;
            continue;
        }

        if (ch === "(")
        {
            depth += 1;
        }

        if (ch === ")")
        {
            depth -= 1;
        }

        if (depth === 0)
        {
            return { value: text.slice(start, i), end: i };
        }
    }

    return undefined;
}

function FindClosingBacktick(text, start)
{
    let escaped = false;
    for (let i = start; i < text.length; i += 1)
    {
        const ch = text[i];
        if (escaped)
        {
            escaped = false;
            continue;
        }

        if (ch === "\\")
        {
            escaped = true;
            continue;
        }

        if (ch === "`")
        {
            return i;
        }
    }

    return -1;
}

function ShellWords(segment, mode)
{
    const escapeChar = EscapeCharacter(mode);
    const words = [];
    let current = "";
    let quote = undefined;
    let escaped = false;

    for (let i = 0; i < segment.length; i += 1)
    {
        const ch = segment[i];
        if (escaped)
        {
            current += ch;
            escaped = false;
            continue;
        }

        if (quote === "'")
        {
            if (ch === "'")
            {
                quote = undefined;
            }
            else
            {
                current += ch;
            }

            continue;
        }

        if (ch === escapeChar)
        {
            const next = segment[i + 1];
            if (mode === SHELL_MODE_BASH && quote === '"' && (next === undefined || !BASH_DOUBLE_QUOTE_ESCAPES.includes(next)))
            {
                current += ch;
                continue;
            }

            escaped = true;
            continue;
        }

        if (quote === '"')
        {
            if (ch === '"')
            {
                quote = undefined;
            }
            else
            {
                current += ch;
            }

            continue;
        }

        if (ch === "'" || ch === '"')
        {
            quote = ch;
            continue;
        }

        if (/\s/.test(ch))
        {
            if (current)
            {
                words.push(current);
                current = "";
            }

            continue;
        }

        current += ch;
    }

    if (current)
    {
        words.push(current);
    }

    return words;
}

function EffectiveCommandIndex(tokens)
{
    let i = 0;
    while (i < tokens.length && IsAssignment(tokens[i]))
    {
        i += 1;
    }

    while (i < tokens.length)
    {
        if (IsAssignment(tokens[i]))
        {
            i += 1;
            continue;
        }

        if (POWERSHELL_VARIABLE_RE.test(tokens[i]) && ASSIGNMENT_OPERATOR_RE.test(tokens[i + 1] ?? ""))
        {
            i += 2;
            continue;
        }

        const cmd = CommandName(tokens[i]);
        if (!cmd || SHELL_KEYWORDS.has(cmd))
        {
            i += 1;
            continue;
        }

        if (SHELL_WRAPPERS.has(cmd))
        {
            i = SkipWrapperOptions(tokens, i + 1, cmd);
            continue;
        }

        if (cmd === "env")
        {
            i = SkipEnvOptions(tokens, i + 1);
            continue;
        }

        if (cmd === "xargs")
        {
            return XargsCommandIndex(tokens, i + 1);
        }

        return i;
    }

    return -1;
}

function SkipWrapperOptions(tokens, start, command)
{
    if (command === "command")
    {
        return SkipCommandOptions(tokens, start);
    }

    if (command === "sudo")
    {
        return SkipFlaggedOptions(tokens, start, SUDO_FLAGS_WITH_VALUE, false);
    }

    if (command === "time")
    {
        return SkipFlaggedOptions(tokens, start, TIME_FLAGS_WITH_VALUE, false);
    }

    if (command === "nice")
    {
        return SkipFlaggedOptions(tokens, start, NICE_FLAGS_WITH_VALUE, true);
    }

    if (tokens[start] === "--")
    {
        return start + 1;
    }

    return start;
}

function SkipFlaggedOptions(tokens, start, flagsWithValue, allowsNumericFlag)
{
    let i = start;
    while (i < tokens.length)
    {
        const token = tokens[i];
        if (token === "--")
        {
            return i + 1;
        }

        if (allowsNumericFlag && /^-\d+$/.test(token))
        {
            i += 1;
            continue;
        }

        if (!token.startsWith("-") || token === "-")
        {
            return i;
        }

        i += 1;
        if (TakesOptionValue(token, flagsWithValue))
        {
            i += 1;
        }
    }

    return i;
}

function SkipCommandOptions(tokens, start)
{
    let i = start;
    while (i < tokens.length)
    {
        const token = tokens[i];
        if (token === "--")
        {
            return i + 1;
        }

        if (token === "-p")
        {
            i += 1;
            continue;
        }

        if (token === "-v" || token === "-V")
        {
            return tokens.length;
        }

        if (token.startsWith("-") && token !== "-")
        {
            return tokens.length;
        }

        return i;
    }

    return i;
}

function TakesOptionValue(token, flagsWithValue)
{
    const flag = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (!flagsWithValue.has(flag))
    {
        return false;
    }

    if (token.includes("="))
    {
        return false;
    }

    if (/^-[A-Za-z].+/.test(token) && !token.startsWith("--"))
    {
        return false;
    }

    return true;
}

function SkipEnvOptions(tokens, start)
{
    let i = start;
    while (i < tokens.length)
    {
        const token = tokens[i];
        if (token === "--")
        {
            return i + 1;
        }

        if (IsAssignment(token))
        {
            i += 1;
            continue;
        }

        if (!token.startsWith("-") || token === "-")
        {
            return i;
        }

        i += 1;
        if (TakesOptionValue(token, ENV_FLAGS_WITH_VALUE))
        {
            i += 1;
        }
    }

    return i;
}

function XargsCommandIndex(tokens, start)
{
    for (let i = start; i < tokens.length; i += 1)
    {
        const token = tokens[i];
        if (token === "{}")
        {
            continue;
        }

        if (token.startsWith("-"))
        {
            const flag = token.length > 2 ? token.slice(0, 2) : token;
            if (XARGS_FLAGS_WITH_VALUE.has(flag) && token.length === 2)
            {
                i += 1;
            }

            continue;
        }

        return i;
    }

    return -1;
}

function IsAssignment(token)
{
    return /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(token);
}

function CommandName(token)
{
    const raw = String(token ?? "").replace(/^['"]|['"]$/g, "").trim();
    const cleaned = raw.replace(/^[({]+/, "").replace(/[)}]+$/, "") || raw;
    const parts = cleaned.split(/[\\/]/);
    return (parts[parts.length - 1] ?? cleaned).toLowerCase();
}

function ExecutableName(token)
{
    return CommandName(token).replace(WINDOWS_EXECUTABLE_EXTENSION_RE, "");
}

function Finding(reason, raw)
{
    return { reason, snippet: Snippet(raw) };
}

function Snippet(raw)
{
    const text = String(raw ?? "").replace(/\s+/g, " ").trim();
    return text.length > SNIPPET_MAX_LENGTH ? `${text.slice(0, SNIPPET_MAX_LENGTH)}...` : text;
}

function McpToolSegment(toolName)
{
    return String(toolName ?? "").replace(/^mcp__/, "");
}

function SafeJson(value)
{
    try
    {
        return JSON.stringify(value ?? {});
    }
    catch
    {
        return String(value ?? "");
    }
}
