import { spawn } from "node:child_process";

// Starts both server and client dev processes cross-platform (Windows, macOS, Linux)
// without installing extra dependencies like concurrently.
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function start(name, workspace) {
  const child = spawn(npmCmd, ["run", "dev", `--workspace=${workspace}`], {
    stdio: "inherit",
    shell: false,
  });

  child.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });

  return child;
}

const server = start("server", "server");
const client = start("client", "client");

function shutdown() {
  server.kill("SIGINT");
  client.kill("SIGINT");
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
