import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Small filesystem helpers for the engine's state directory (task_200). Two processes read and write
// these files — the MCP server and the `run` executor — so every whole-file write is write-then-rename:
// a reader sees the old file or the new one, never half of either.

/**
 * Where the engine keeps its state: budget, journal, tick samples, the lock. Per user, outside any
 * repo or package directory (an npx cache is wiped; a package directory is not ours to write).
 *   ENVELOP_MCP_LP_STATE → that;  Windows → %LOCALAPPDATA%\envelop-mcp-lp;
 *   macOS → ~/Library/Application Support/envelop-mcp-lp;  else $XDG_STATE_HOME or ~/.local/state.
 */
export function defaultStateDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.ENVELOP_MCP_LP_STATE) return env.ENVELOP_MCP_LP_STATE;
  if (platform === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "envelop-mcp-lp");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "envelop-mcp-lp");
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "envelop-mcp-lp");
}

/** Synchronous sleep — only for the short Windows rename retry below. */
function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Replace `path` with `text` atomically. On Windows a rename over a file that something holds open
 * without FILE_SHARE_DELETE (an antivirus scan, an editor, some `tail`s) fails EPERM/EBUSY for a moment;
 * that is retried for up to ~3 s, as write-file-atomic does. Elsewhere rename over a file is atomic.
 */
export function writeFileAtomic(path: string, text: string, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  const fd = openSync(tmp, "w", mode);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let i = 0; ; i++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 30 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
      pause(100);
    }
  }
}

export function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * Lines of a JSONL file, parsed. A line that does not parse — the torn tail of a write a crash cut
 * short — is skipped rather than failing the whole read.
 */
export function readJsonl<T>(path: string): T[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* torn line */
    }
  }
  return out;
}
