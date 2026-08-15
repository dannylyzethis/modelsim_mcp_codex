import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";

const SERVER_VERSION = "0.1.0";
const MAX_OUTPUT_CHARS = 200_000;
const MAX_TRANSCRIPT_CHARS = 200_000;
const workspaceRoot = path.resolve(process.env.MODELSIM_MCP_WORKSPACE ?? process.cwd());

const executables = {
  vlib: process.env.MODELSIM_VLIB ?? "vlib",
  vmap: process.env.MODELSIM_VMAP ?? "vmap",
  vlog: process.env.MODELSIM_VLOG ?? "vlog",
  vcom: process.env.MODELSIM_VCOM ?? "vcom",
  vsim: process.env.MODELSIM_VSIM ?? "vsim",
};

interface CommandResult {
  command: string;
  cwd: string;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

interface StepResult extends CommandResult {
  step: string;
}

const libraryNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/u);
const designUnitSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_.$]*$/u);
const runDurationSchema = z.string().regex(/^(all|\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|ms|sec))$/iu);

function resolveWorkspacePath(inputPath: string): string {
  const resolved = path.resolve(workspaceRoot, inputPath);
  const relative = path.relative(workspaceRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path must stay inside ${workspaceRoot}: ${inputPath}`);
  }
  return resolved;
}

function tclPath(inputPath: string): string {
  if (/[{}\r\n]/u.test(inputPath)) {
    throw new Error(`Path contains characters unsupported in a ModelSim Tcl command: ${inputPath}`);
  }
  return `{${inputPath.replaceAll("\\", "/")}}`;
}

function quoteForDisplay(value: string): string {
  return /[\s"]/u.test(value) ? JSON.stringify(value) : value;
}

function trimOutput(value: string, limit = MAX_OUTPUT_CHARS): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}\n... output truncated ...`;
}

async function runCommand(
  executable: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<CommandResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length <= MAX_OUTPUT_CHARS) stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length <= MAX_OUTPUT_CHARS) stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Unable to start ${executable}: ${error.message}`));
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        command: [executable, ...args].map(quoteForDisplay).join(" "),
        cwd,
        exitCode,
        timedOut,
        stdout: trimOutput(stdout),
        stderr: trimOutput(stderr),
      });
    });
  });
}

function commandText(result: CommandResult): string {
  return [
    `Command: ${result.command}`,
    `Working directory: ${result.cwd}`,
    `Exit code: ${result.exitCode ?? "none"}${result.timedOut ? " (timed out)" : ""}`,
    result.stdout ? `\nstdout:\n${result.stdout}` : "",
    result.stderr ? `\nstderr:\n${result.stderr}` : "",
  ].filter(Boolean).join("\n");
}

function commandResponse(result: CommandResult) {
  return {
    content: [{ type: "text" as const, text: commandText(result) }],
    structuredContent: result,
    isError: result.exitCode !== 0 || result.timedOut,
  };
}

function stepsResponse(results: StepResult[]) {
  const failed = results.some((result) => result.exitCode !== 0 || result.timedOut);
  return {
    content: [{
      type: "text" as const,
      text: results.map((result) => `=== ${result.step} ===\n${commandText(result)}`).join("\n\n"),
    }],
    structuredContent: { steps: results },
    isError: failed,
  };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function createServer(): McpServer {
  const server = new McpServer({ name: "modelsim-mcp-server", version: SERVER_VERSION });

  server.registerTool(
    "modelsim_version",
    {
      description: "Report the configured ModelSim/Questa version and workspace.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const result = await runCommand(executables.vsim, ["-version"], workspaceRoot, 30_000);
        return commandResponse(result);
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  server.registerTool(
    "modelsim_create_library",
    {
      description: "Create a ModelSim library and map its logical name.",
      inputSchema: z.object({
        library: libraryNameSchema.default("work"),
        directory: z.string().default("work").describe("Library directory relative to the working directory."),
        workingDirectory: z.string().default("."),
        timeoutSeconds: z.number().int().min(1).max(600).default(60),
      }),
    },
    async ({ library, directory, workingDirectory, timeoutSeconds }) => {
      try {
        const cwd = resolveWorkspacePath(workingDirectory);
        const libraryDirectory = resolveWorkspacePath(path.join(workingDirectory, directory));
        const create = await runCommand(executables.vlib, [libraryDirectory], cwd, timeoutSeconds * 1000);
        const results: StepResult[] = [{ step: "create library", ...create }];
        if (create.exitCode === 0) {
          const map = await runCommand(executables.vmap, [library, libraryDirectory], cwd, timeoutSeconds * 1000);
          results.push({ step: "map library", ...map });
        }
        return stepsResponse(results);
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  server.registerTool(
    "modelsim_compile",
    {
      description: "Compile an ordered set of Verilog, SystemVerilog, and VHDL sources into a ModelSim library.",
      inputSchema: z.object({
        sources: z.array(z.object({
          path: z.string().min(1),
          language: z.enum(["verilog", "systemverilog", "vhdl"]),
        })).min(1),
        library: libraryNameSchema.default("work"),
        libraryDirectory: z.string().default("work"),
        workingDirectory: z.string().default("."),
        includeDirectories: z.array(z.string().min(1)).default([]),
        defines: z.record(z.string(), z.string()).default({}),
        extraArguments: z.array(z.string()).max(50).default([]),
        timeoutSeconds: z.number().int().min(1).max(3600).default(600),
      }),
    },
    async ({
      sources,
      library,
      libraryDirectory,
      workingDirectory,
      includeDirectories,
      defines,
      extraArguments,
      timeoutSeconds,
    }) => {
      try {
        const cwd = resolveWorkspacePath(workingDirectory);
        const absoluteLibraryDirectory = resolveWorkspacePath(path.join(workingDirectory, libraryDirectory));
        const results: StepResult[] = [];

        try {
          await stat(absoluteLibraryDirectory);
        } catch {
          const create = await runCommand(executables.vlib, [absoluteLibraryDirectory], cwd, timeoutSeconds * 1000);
          results.push({ step: "create library", ...create });
          if (create.exitCode !== 0) return stepsResponse(results);
        }

        const map = await runCommand(executables.vmap, [library, absoluteLibraryDirectory], cwd, timeoutSeconds * 1000);
        results.push({ step: "map library", ...map });
        if (map.exitCode !== 0) return stepsResponse(results);

        for (const source of sources) {
          const sourcePath = resolveWorkspacePath(source.path);
          const compiler = source.language === "vhdl" ? executables.vcom : executables.vlog;
          const args = ["-work", library];
          if (source.language === "systemverilog") args.push("-sv");
          if (source.language !== "vhdl") {
            for (const directory of includeDirectories) {
              args.push(`+incdir+${resolveWorkspacePath(directory)}`);
            }
            for (const [name, value] of Object.entries(defines)) {
              args.push(`+define+${name}=${value}`);
            }
          }
          args.push(...extraArguments, sourcePath);
          const compile = await runCommand(compiler, args, cwd, timeoutSeconds * 1000);
          results.push({ step: `compile ${source.path}`, ...compile });
          if (compile.exitCode !== 0 || compile.timedOut) break;
        }

        return stepsResponse(results);
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  server.registerTool(
    "modelsim_run",
    {
      description: "Run a testbench in console mode, optionally logging signals to a WLF waveform database.",
      inputSchema: z.object({
        top: designUnitSchema,
        workingDirectory: z.string().default("."),
        runFor: runDurationSchema.default("all"),
        generics: z.record(z.string(), z.string()).default({}),
        libraries: z.array(z.string().min(1)).default([]),
        waveformFile: z.string().min(1).optional(),
        logAllSignals: z.boolean().default(false),
        extraArguments: z.array(z.string()).max(50).default([]),
        timeoutSeconds: z.number().int().min(1).max(7200).default(600),
      }),
    },
    async ({ top, workingDirectory, runFor, generics, libraries, waveformFile, logAllSignals, extraArguments, timeoutSeconds }) => {
      try {
        const cwd = resolveWorkspacePath(workingDirectory);
        const args = ["-c"];
        for (const library of libraries) args.push("-L", library);
        if (waveformFile) args.push("-wlf", resolveWorkspacePath(path.join(workingDirectory, waveformFile)));
        for (const [name, value] of Object.entries(generics)) args.push(`-g${name}=${value}`);
        args.push(...extraArguments, top);
        const doCommands = `${logAllSignals ? "log -r /*; " : ""}run ${runFor}; quit -f`;
        args.push("-do", doCommands);
        return commandResponse(await runCommand(executables.vsim, args, cwd, timeoutSeconds * 1000));
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  server.registerTool(
    "modelsim_run_do_file",
    {
      description: "Run an existing ModelSim .do script in console mode.",
      inputSchema: z.object({
        doFile: z.string().min(1),
        workingDirectory: z.string().default("."),
        timeoutSeconds: z.number().int().min(1).max(7200).default(600),
      }),
    },
    async ({ doFile, workingDirectory, timeoutSeconds }) => {
      try {
        const cwd = resolveWorkspacePath(workingDirectory);
        const absoluteDoFile = resolveWorkspacePath(doFile);
        const args = ["-c", "-do", `do ${tclPath(absoluteDoFile)}; quit -f`];
        return commandResponse(await runCommand(executables.vsim, args, cwd, timeoutSeconds * 1000));
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  server.registerTool(
    "modelsim_read_transcript",
    {
      description: "Read the end of a ModelSim transcript or simulation log.",
      inputSchema: z.object({
        path: z.string().default("transcript"),
        maxCharacters: z.number().int().min(100).max(MAX_TRANSCRIPT_CHARS).default(40_000),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ path: transcriptPath, maxCharacters }) => {
      try {
        const absolutePath = resolveWorkspacePath(transcriptPath);
        const contents = await readFile(absolutePath, "utf8");
        const text = contents.length > maxCharacters
          ? `... beginning omitted ...\n${contents.slice(-maxCharacters)}`
          : contents;
        return {
          content: [{ type: "text", text }],
          structuredContent: { path: absolutePath, characters: contents.length, truncated: contents.length > maxCharacters },
        };
      } catch (error) {
        return errorResponse(error);
      }
    },
  );

  return server;
}

void serveStdio(createServer);
console.error(`modelsim-mcp-server ${SERVER_VERSION} running on stdio`);
