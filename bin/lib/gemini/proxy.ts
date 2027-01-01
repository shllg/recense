import { once } from "node:events";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { tunnel } from "./tunnel.ts";

export function destination(authority = "") {
  const allowed = /^(accounts\.google\.com|(?:[a-z0-9-]+\.)+googleapis\.com):443$/i;
  return allowed.exec(authority)?.[1]?.toLowerCase();
}

export async function proxy(path: string, dial = (host: string) => connect(443, host)) {
  const sockets = new Set<Socket>();
  const server = createServer((_request, response) => response.writeHead(403, { Connection: "close" }).end());
  function track(socket: Socket) {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  }
  server.on("connection", track);
  const forbidden = "HTTP/1.1 403 Forbidden\r\n\r\n";
  server.on("clientError", (_error, socket) => socket.writable && socket.end(forbidden));
  server.on("connect", ({ url }, client, head) => {
    const host = destination(url);
    if (!host) return client.on("error", () => client.destroy()).end(forbidden);
    const remote = dial(host);
    track(remote);
    remote.once("connect", () => client.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
    remote.write(head);
    tunnel(client, remote);
  });
  await once(server.listen(path), "listening");
  return () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
}
