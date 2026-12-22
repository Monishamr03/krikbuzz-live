import { spawn } from "node:child_process";

const windows = process.platform === "win32";
const children = new Set();
let stopping = false;

// Use Node to run npm's JS entry point. Windows cannot directly spawn npm.cmd.
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Start both workspaces with npm run dev.");

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid) continue;
    if (windows) {
      // npm wraps the watcher and its workers. Target only this workspace tree.
      const stop = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true, stdio: "ignore",
      });
      stop.on("error", () => { process.exitCode = 1; child.kill(); });
    } else {
      const signal = name => {
        try { process.kill(-child.pid, name); }
        catch (error) { if (error.code !== "ESRCH") throw error; }
      };
      signal("SIGTERM");
      setTimeout(() => signal("SIGKILL"), 4000).unref();
    }
  }
  // Let Node wait for the children and cleanup commands to finish.
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => shutdown());
}

for (const workspace of ["server", "client"]) {
  const child = spawn(process.execPath, [npm, "run", "dev", "--workspace=" + workspace], {
    stdio: "inherit", detached: !windows, windowsHide: true,
  });
  children.add(child);
  child.on("error", error => {
    console.error(workspace, "failed to start:", error.code);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(workspace, "stopped:", signal ?? code);
      shutdown(code ?? 1);
    }
  });
}
