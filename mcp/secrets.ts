import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./engine.fs.js";

// The keystore password in the operating system's own store (task_203), chosen by the user instead of
// a 0600 file or no password at all. No native modules — the bundle has none — so each platform's own
// tool is called, with the secret on stdin/stdout and never in argv (argv is visible in `ps`):
//
//   macOS    Keychain via `security` (the login keychain: available while the user is logged in)
//   Linux    libsecret via `secret-tool` (a desktop session with an unlocked keyring; a headless
//            box has neither — use a 0600 password file there)
//   Windows  a file encrypted with DPAPI for the current user, through Windows PowerShell 5.1, which
//            every Windows has. A scheduled task must run as that user while logged on — a task set to
//            "run whether logged on or not" without a stored password gets no DPAPI key.
//
// stack-advisor 2026-10-25: Credential Manager rejected (reading a secret needs P/Invoke), keytar
// rejected (native).

export const SERVICE = "envelop-mcp-lp";
const TIMEOUT = 15_000;

export type SecretBackend = "macos-keychain" | "libsecret" | "windows-dpapi";

export function backendFor(platform: NodeJS.Platform = process.platform): SecretBackend | undefined {
  if (platform === "darwin") return "macos-keychain";
  if (platform === "win32") return "windows-dpapi";
  if (platform === "linux") return "libsecret";
  return undefined;
}

type Exec = (cmd: string, args: string[], input?: string) => string;
const exec: Exec = (cmd, args, input) =>
  execFileSync(cmd, args, { input, encoding: "utf8", timeout: TIMEOUT, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

const PS = ["-NoProfile", "-NonInteractive", "-Command"];

/** Read the password stored for `account` (the keystore's file name). Undefined when none is stored. */
export function readSecret(account: string, opts: { dir: string; platform?: NodeJS.Platform; run?: Exec }): string | undefined {
  const run = opts.run ?? exec;
  const backend = backendFor(opts.platform);
  try {
    switch (backend) {
      case "macos-keychain":
        return run("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]).replace(/\r?\n$/, "");
      case "libsecret":
        return run("secret-tool", ["lookup", "service", SERVICE, "account", account]).replace(/\r?\n$/, "") || undefined;
      case "windows-dpapi": {
        const file = join(opts.dir, `${account}.dpapi`);
        if (!existsSync(file)) return undefined;
        const script =
          "$s = [Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; " +
          "[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))";
        return run("powershell.exe", [...PS, script], readFileSync(file, "utf8")).replace(/\r?\n$/, "");
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Store `password` for `account`. Throws with the platform's reason when the store refuses. */
export function writeSecret(account: string, password: string, opts: { dir: string; platform?: NodeJS.Platform; run?: Exec }) {
  const run = opts.run ?? exec;
  switch (backendFor(opts.platform)) {
    case "macos-keychain":
      // `-w` last with no value makes `security` prompt for it — on stdin here, twice (it confirms).
      run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", account, "-w"], `${password}\n${password}\n`);
      return;
    case "libsecret":
      run("secret-tool", ["store", "--label", `${SERVICE} keystore ${account}`, "service", SERVICE, "account", account], password);
      return;
    case "windows-dpapi": {
      const script = "[Console]::In.ReadToEnd() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString";
      const blob = run("powershell.exe", [...PS, script], password).trim();
      writeFileAtomic(join(opts.dir, `${account}.dpapi`), blob);
      return;
    }
    default:
      throw new Error(`No OS secret store on ${opts.platform ?? process.platform}; use a 0600 password file.`);
  }
}
