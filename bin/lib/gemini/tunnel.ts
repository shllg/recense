import type { Duplex } from "node:stream";

export function tunnel(client: Duplex, remote: Duplex) {
  const abort = () => {
    client.destroy();
    remote.destroy();
  };
  // Each pipe ends its destination after pending writes drain. A FIN in one
  // direction still leaves the other direction open for the reply.
  for (const side of [client, remote]) {
    side.allowHalfOpen = true;
    side.on("error", abort);
  }
  client.pipe(remote).pipe(client);
}
