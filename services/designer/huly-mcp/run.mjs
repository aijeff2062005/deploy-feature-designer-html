import { spawn } from "node:child_process";

const processes = [
  spawn(process.execPath, ["node_modules/@bgx4k3p/huly-mcp-server/src/server.mjs"], { stdio: "inherit" }),
  spawn(process.execPath, ["token-verifier.mjs"], { stdio: "inherit" }),
];

function stop(signal) {
  for (const child of processes) child.kill(signal);
}

process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
for (const child of processes) {
  child.on("exit", (code) => {
    if (code && code !== 0) process.exitCode = code;
    stop("SIGTERM");
  });
}
