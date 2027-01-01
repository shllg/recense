// Runs inside bubblewrap. The only route out is the host's CONNECT proxy.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { tunnel } from "./tunnel.ts";

const server = createServer((client) => {
  tunnel(client, connect("/run/proxy"));
});

await once(server.listen(0, "127.0.0.1"), "listening");
const address = server.address();
if (!address || typeof address === "string") process.exit(1);
const url = `http://127.0.0.1:${address.port}`;
const child = spawn(process.argv[2] as string, process.argv.slice(3), {
  stdio: "inherit",
  env: { ...process.env, HTTPS_PROXY: url, HTTP_PROXY: url },
});
const [code] = await once(child, "exit");
process.exit(code ?? 1);
