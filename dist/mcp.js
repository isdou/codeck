import fs from "fs";
import path from "path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, } from "@modelcontextprotocol/sdk/types.js";
import { runDoctor } from "./config.js";
import { buildContext, formatContextToMarkdown } from "./context.js";
import { cancelRouteTask, compareExecutors, createHandoff, CodeckError, curateRun, deleteRun, exportRuns, getRun, importRuns, listExecutors, listRuns, pickExecutor, publicRun, replayRun, routeTask, waitForRun, } from "./router.js";
import { VERSION } from "./version.js";
function text(text) {
    return { content: [{ type: "text", text }] };
}
function errorResult(error) {
    const body = error instanceof CodeckError
        ? { code: error.code, message: error.message, details: error.details }
        : { code: 'codeck_error', message: error.message || String(error), details: {} };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}
function resolveProjectPath(value) {
    const input = typeof value === 'string' ? value.trim() : '';
    if (!input || !path.isAbsolute(input)) {
        throw new CodeckError('project_path_required', 'Codeck requires an absolute projectPath for project-scoped MCP calls.');
    }
    try {
        const resolved = fs.realpathSync(input);
        if (!fs.statSync(resolved).isDirectory())
            throw new Error('not a directory');
        return resolved;
    }
    catch {
        throw new CodeckError('project_path_invalid', `Project path is not an accessible directory: ${input}`);
    }
}
export async function startMcpServer() {
    const server = new Server({ name: "codeck-mcp", version: VERSION }, {
        capabilities: { tools: {} },
        instructions: "Codeck is a Codex-first multi-model orchestration MCP server. Always pass an absolute projectPath for project-scoped calls. Only invoke route_task or compare_executors with an executor explicitly named by the user; prefer read-only list_executors, list_runs, search_runs, and get_run to inspect existing archive knowledge before delegating new runs.",
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
            {
                name: "route_task",
                description: "Send one explicit specialist task from Codex to the user-named executor, then return the result to Codex.",
                annotations: { title: "Route Task to Specialist Executor", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
                inputSchema: {
                    type: "object",
                    properties: {
                        mode: { type: "string", enum: ["ask", "subagent", "delegate"], description: "Routing mode." },
                        executor: { type: "string", description: "Executor explicitly named by the user. Names are case-insensitive; Agy/AGY maps to antigravity. Auto routing is not accepted from MCP." },
                        task: { type: "string", description: "Explicit current task. Required." },
                        brief: { type: "string", description: "Compact host summary of relevant product decisions and conversation context. Do not copy the full conversation." },
                        includeRepository: { type: "boolean", description: "Whether this task needs Git state, diff, repository rules, and executor default files. Use false for copywriting and other non-code tasks." },
                        projectPath: { type: "string", description: "Absolute path of the project the current Codex task belongs to." },
                        files: { type: "array", items: { type: "string" }, description: "Optional files to include." },
                        sourceConversationId: { type: "string", description: "Optional host conversation/task identifier for archive correlation." },
                        parentRunId: { type: "string", description: "Optional parent run identifier." },
                        fullContext: { type: "boolean", description: "Use full context budget instead of the smaller ask budget." },
                        handoffMode: { type: "string", enum: ["raw", "smart"], description: "Optional handoff mode." },
                    },
                    required: ["mode", "executor", "task", "includeRepository", "projectPath"],
                },
            },
            {
                name: "pick_executor",
                description: "Pick the configured executor for a task without invoking it.",
                annotations: { title: "Pick Configured Executor", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        mode: { type: "string", enum: ["ask", "subagent", "delegate"], description: "Routing mode." },
                        task: { type: "string", description: "Explicit current task. Required." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["task", "projectPath"],
                },
            },
            {
                name: "compare_executors",
                description: "Run the same task through multiple executor profiles and return a comparison payload; long children can be polled by run ID.",
                annotations: { title: "Compare Multiple Executors", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
                inputSchema: {
                    type: "object",
                    properties: {
                        executors: { type: "array", items: { type: "string" }, description: "List of executor names to run in parallel for comparison." },
                        task: { type: "string", description: "Task prompt sent to each executor." },
                        files: { type: "array", items: { type: "string" }, description: "Optional project file paths to attach as context." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["executors", "task", "projectPath"],
                },
            },
            {
                name: "build_context",
                description: "Build a Codeck context payload and resource summary.",
                annotations: { title: "Build Project Context Payload", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        task: { type: "string", description: "Optional task description used to scope context selection." },
                        brief: { type: "string", description: "Optional compact summary of prior conversation decisions." },
                        includeRepository: { type: "boolean", description: "Whether to include Git state, diff, and repository rules." },
                        projectPath: { type: "string", description: "Absolute project path." },
                        files: { type: "array", items: { type: "string" }, description: "Optional file paths to include in the context bundle." },
                    },
                    required: ["projectPath"],
                },
            },
            {
                name: "create_handoff",
                description: "Create a raw or smart handoff from a previous run.",
                annotations: { title: "Create Run Handoff", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Optional archived run ID; defaults to the latest run." },
                        mode: { type: "string", enum: ["raw", "smart"], description: "Handoff formatting mode ('raw' or 'smart')." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["projectPath"],
                },
            },
            {
                name: "get_run",
                description: "Retrieve a previous Codeck run by id, or the latest run if omitted.",
                annotations: { title: "Get Archived Run", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Optional archived run ID; omit to fetch the most recent run." },
                        includeContent: { type: "boolean", description: "Include the redacted prompt/context snapshot and stderr." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["projectPath"],
                },
            },
            {
                name: "wait_run",
                description: "Wait briefly for a pending Codeck run, then return its current or terminal state.",
                annotations: { title: "Wait for Pending Run", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Active or pending run ID to poll." },
                        timeoutMs: { type: "number", description: "Maximum wait in milliseconds; capped below the host MCP timeout." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["runId", "projectPath"],
                },
            },
            {
                name: "cancel_run",
                description: "Cancel an active Codeck executor run.",
                annotations: { title: "Cancel Active Run", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Active run ID to terminate." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["runId", "projectPath"],
                },
            },
            {
                name: "list_runs",
                description: "List archived Codeck runs with optional status, executor, and curation filters.",
                annotations: { title: "List Archived Runs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        status: { type: "string", description: "Optional run status filter (e.g., completed, failed, running)." },
                        executor: { type: "string", description: "Optional executor name filter." },
                        curated: { type: "boolean", description: "Optional filter to return only curated knowledge runs." },
                        limit: { type: "number", description: "Maximum number of runs to return." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["projectPath"],
                },
            },
            {
                name: "search_runs",
                description: "Search the project-local Codeck archive by task, prompt, context, or output.",
                annotations: { title: "Search Archived Runs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        query: { type: "string", description: "Full-text search query matching archived tasks, context, or outputs." },
                        limit: { type: "number", description: "Maximum number of matching runs to return." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["query", "projectPath"],
                },
            },
            {
                name: "curate_run",
                description: "Mark an archived run as reusable knowledge and attach tags or a note.",
                annotations: { title: "Curate Archived Run", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Archived run ID to mark as curated knowledge." },
                        tags: { type: "array", items: { type: "string" }, description: "Optional list of tags to attach." },
                        note: { type: "string", description: "Optional curation summary note." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["runId", "projectPath"],
                },
            },
            {
                name: "delete_run",
                description: "Permanently delete one archived Codeck run after explicit user confirmation.",
                annotations: { title: "Delete Archived Run", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Archived run ID to permanently delete." },
                        confirm: { type: "boolean", description: "Must be true to permanently delete the run." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["runId", "confirm", "projectPath"],
                },
            },
            {
                name: "export_archive",
                description: "Export the project-local Codeck archive as redacted JSON or Markdown.",
                annotations: { title: "Export Run Archive", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: {
                        format: { type: "string", enum: ["json", "markdown"], description: "Export output format ('json' or 'markdown')." },
                        limit: { type: "number", description: "Maximum number of archived runs to export." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["projectPath"],
                },
            },
            {
                name: "import_runs",
                description: "Import existing legacy .codeck/runs JSON records into the archive once.",
                annotations: { title: "Import Legacy Runs", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: { projectPath: { type: "string", description: "Absolute project path." } },
                    required: ["projectPath"],
                },
            },
            {
                name: "replay_run",
                description: "Replay an archived run using its redacted historical snapshot, or explicitly use current project context.",
                annotations: { title: "Replay Archived Run", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
                inputSchema: {
                    type: "object",
                    properties: {
                        runId: { type: "string", description: "Archived run ID to replay." },
                        currentContext: { type: "boolean", description: "Set to true to rebuild fresh project context instead of replaying the historical snapshot." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["runId", "projectPath"],
                },
            },
            {
                name: "list_executors",
                description: "List configured Codeck executor profiles.",
                annotations: { title: "List Executor Profiles", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: { projectPath: { type: "string", description: "Absolute project path." } },
                    required: ["projectPath"],
                },
            },
            {
                name: "doctor",
                description: "Probe configured agents and list executor profiles.",
                annotations: { title: "Run Executor Diagnostics", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: { projectPath: { type: "string", description: "Absolute project path." } },
                    required: ["projectPath"],
                },
            },
            {
                name: "ask_agent",
                description: "Compatibility wrapper around route_task(mode=ask). Prefer route_task.",
                annotations: { title: "Ask Agent (Compatibility)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
                inputSchema: {
                    type: "object",
                    properties: {
                        agent: { type: "string", description: "Target agent/executor name." },
                        role: { type: "string", description: "Optional specialist role hint." },
                        prompt: { type: "string", description: "Task prompt to send to the agent." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["agent", "prompt", "projectPath"],
                },
            },
            {
                name: "compare_agents",
                description: "Compatibility wrapper around compare_executors.",
                annotations: { title: "Compare Agents (Compatibility)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
                inputSchema: {
                    type: "object",
                    properties: {
                        agents: { type: "array", items: { type: "string" }, description: "List of agent/executor names to compare." },
                        prompt: { type: "string", description: "Task prompt to send to each agent." },
                        projectPath: { type: "string", description: "Absolute project path." },
                    },
                    required: ["agents", "prompt", "projectPath"],
                },
            },
            {
                name: "get_last_output",
                description: "Compatibility wrapper returning latest run output.",
                annotations: { title: "Get Latest Run Output", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: {
                    type: "object",
                    properties: { projectPath: { type: "string", description: "Absolute project path." } },
                    required: ["projectPath"],
                },
            },
        ],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        const { name, arguments: args = {} } = request.params;
        try {
            switch (name) {
                case "route_task": {
                    const { fullContext, projectPath, ...input } = args;
                    const cwd = resolveProjectPath(projectPath);
                    const progressToken = request.params._meta?.progressToken;
                    const progressStarted = Date.now();
                    const progressTimer = progressToken === undefined ? null : setInterval(() => {
                        void extra.sendNotification({
                            method: 'notifications/progress',
                            params: {
                                progressToken,
                                progress: Math.round((Date.now() - progressStarted) / 1000),
                                total: 45,
                                message: 'Codeck is waiting for the external executor; use wait_run if this call returns pending.',
                            },
                        }).catch(() => undefined);
                    }, 10000);
                    let run;
                    try {
                        run = await routeTask(input, { cwd, caller: 'mcp', allowOverBudget: Boolean(fullContext) });
                    }
                    finally {
                        if (progressTimer)
                            clearInterval(progressTimer);
                    }
                    return text(JSON.stringify(publicRun(run), null, 2));
                }
                case "pick_executor": {
                    const { task, mode = 'ask', projectPath } = args;
                    return text(pickExecutor(task, mode, resolveProjectPath(projectPath), 'mcp'));
                }
                case "compare_executors": {
                    const { projectPath, ...input } = args;
                    const result = await compareExecutors(input, { cwd: resolveProjectPath(projectPath), caller: 'mcp' });
                    return text(JSON.stringify({
                        run: publicRun(result.run),
                        runs: result.runs.map(publicRun),
                        output: result.output,
                    }, null, 2));
                }
                case "build_context": {
                    const { projectPath, ...input } = args;
                    const ctx = buildContext(resolveProjectPath(projectPath), input);
                    return text(JSON.stringify({ summary: ctx.summary, markdown: formatContextToMarkdown(ctx) }, null, 2));
                }
                case "create_handoff": {
                    const { projectPath, ...input } = args;
                    return text(await createHandoff(input, { cwd: resolveProjectPath(projectPath), caller: 'mcp' }));
                }
                case "get_run": {
                    const run = getRun(args.runId, resolveProjectPath(args.projectPath));
                    if (!run)
                        return text('No Codeck run found.');
                    return text(JSON.stringify(args.includeContent ? run : publicRun(run), null, 2));
                }
                case "wait_run": {
                    const runId = String(args.runId || '');
                    const requestedTimeout = Number(args.timeoutMs);
                    const timeoutMs = Number.isFinite(requestedTimeout) ? Math.min(Math.max(requestedTimeout, 0), 45000) : 40000;
                    const run = await waitForRun(runId, resolveProjectPath(args.projectPath), timeoutMs);
                    return text(run ? JSON.stringify(publicRun(run), null, 2) : 'No Codeck run found.');
                }
                case "cancel_run": {
                    const run = cancelRouteTask(String(args.runId || ''), resolveProjectPath(args.projectPath));
                    return text(run ? JSON.stringify(publicRun(run), null, 2) : 'No active Codeck run found.');
                }
                case "list_runs": {
                    const filter = args;
                    return text(JSON.stringify(listRuns({
                        status: filter.status,
                        executor: filter.executor,
                        curated: filter.curated,
                        limit: filter.limit,
                    }, resolveProjectPath(filter.projectPath)).map(publicRun), null, 2));
                }
                case "search_runs": {
                    const filter = args;
                    return text(JSON.stringify(listRuns({ query: filter.query, limit: filter.limit }, resolveProjectPath(filter.projectPath)).map(publicRun), null, 2));
                }
                case "curate_run": {
                    const value = args;
                    const run = curateRun(String(value.runId || ''), { tags: value.tags, note: value.note }, resolveProjectPath(value.projectPath));
                    return text(run ? JSON.stringify(publicRun(run), null, 2) : 'No archived Codeck run found.');
                }
                case "delete_run": {
                    if (args.confirm !== true) {
                        throw new CodeckError('confirmation_required', 'Set confirm=true after verifying the run id before deleting it.');
                    }
                    const deleted = deleteRun(String(args.runId || ''), resolveProjectPath(args.projectPath));
                    return text(deleted ? 'Archived Codeck run deleted.' : 'No archived Codeck run found.');
                }
                case "export_archive": {
                    const value = args;
                    return text(exportRuns(value.format === 'markdown' ? 'markdown' : 'json', { limit: value.limit }, resolveProjectPath(value.projectPath)));
                }
                case "import_runs": {
                    return text(JSON.stringify({ imported: importRuns(resolveProjectPath(args.projectPath)) }, null, 2));
                }
                case "replay_run": {
                    const value = args;
                    const run = await replayRun(String(value.runId || ''), {
                        cwd: resolveProjectPath(value.projectPath),
                        caller: 'mcp',
                        currentContext: Boolean(value.currentContext),
                    });
                    return text(JSON.stringify(publicRun(run), null, 2));
                }
                case "list_executors": {
                    return text(listExecutors(resolveProjectPath(args.projectPath)));
                }
                case "doctor": {
                    return text(JSON.stringify(runDoctor(resolveProjectPath(args.projectPath)), null, 2));
                }
                case "ask_agent": {
                    const { agent, prompt, projectPath } = args;
                    const run = await routeTask({ mode: 'ask', executor: agent, task: prompt }, { cwd: resolveProjectPath(projectPath), caller: 'mcp' });
                    return text(run.status === 'succeeded' ? [run.output, run.updateNotice].filter(Boolean).join('\n\n') : JSON.stringify(publicRun(run), null, 2));
                }
                case "compare_agents": {
                    const { agents, prompt, projectPath } = args;
                    const result = await compareExecutors({ executors: agents, task: prompt }, { cwd: resolveProjectPath(projectPath), caller: 'mcp' });
                    return text(result.output);
                }
                case "get_last_output": {
                    return text(getRun(undefined, resolveProjectPath(args.projectPath))?.output || 'No output recorded yet.');
                }
                default:
                    throw new CodeckError('unknown_tool', `Unknown tool name: ${name}`);
            }
        }
        catch (error) {
            return errorResult(error);
        }
    });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("[Codeck MCP] Server running on stdio transport...");
}
