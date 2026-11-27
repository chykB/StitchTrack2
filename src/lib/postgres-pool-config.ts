import { Socket } from "node:net";
import type { PoolConfig } from "pg";

// pg 8.16 calls stream.connect(port, host); top-level family options are ignored.
function createIpv4Stream(): Socket {
  const socket = new Socket();
  const connect = socket.connect.bind(socket);
  socket.connect = ((port: number, host: string) =>
    connect({
      port, host, family: 4, autoSelectFamily: false,
    })) as Socket["connect"];
  return socket;
}

export function getPostgresPoolConfig(
  config: PoolConfig,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): PoolConfig & { enableChannelBinding: boolean } {
  return {
    ...config,
    // pg negotiates SCRAM-SHA-256-PLUS when offered; this is not strict enforcement.
    enableChannelBinding: true,
    ...(environment.STITCHTRACK_DB_IPV4 === "1" ? { stream: createIpv4Stream } : {}),
  };
}
