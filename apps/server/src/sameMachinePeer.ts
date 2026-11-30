// @effect-diagnostics nodeBuiltinImport:off - Reads the socket peer and this host's interface addresses synchronously at WebSocket upgrade.
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

/**
 * Only this machine's desktop bootstrap and local `t3` CLI sessions qualify. Link-paired devices,
 * CLI-issued sessions, dev tokens, T3 Connect, peer links and MCP clients never do, from any
 * address: their credentials can be carried to another machine.
 */
const SAME_MACHINE_PROOF_SUBJECTS: ReadonlySet<string> = new Set(["desktop-bootstrap", "cli"]);

/**
 * Headers a reverse proxy or tunnel adds (cloudflared for T3 Connect, Tailscale Serve, nginx).
 * Their values are never trusted; their presence alone means the socket peer is a forwarder, not
 * the client, so a loopback peer proves nothing.
 */
const FORWARDING_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "via",
  "cf-connecting-ip",
  "cf-ray",
  "cdn-loop",
  "tailscale-user-login",
] as const;

function normalizeAddress(address: string | null | undefined): string | undefined {
  const trimmed = address?.trim().toLowerCase();
  if (!trimmed) return undefined;
  const unscoped = trimmed.split("%", 1)[0] ?? trimmed;
  return unscoped.startsWith("::ffff:") && NodeNet.isIPv4(unscoped.slice(7))
    ? unscoped.slice(7)
    : unscoped;
}

const isLoopbackAddress = (address: string): boolean =>
  (NodeNet.isIPv4(address) && address.startsWith("127.")) || address === "::1";

/** Every address this host's interfaces hold right now, normalized like a socket peer address. */
export function localInterfaceAddresses(): ReadonlySet<string> {
  const addresses = new Set<string>();
  for (const entries of Object.values(NodeOS.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const address = normalizeAddress(entry.address);
      if (address !== undefined) addresses.add(address);
    }
  }
  return addresses;
}

export interface SameMachineProofPeer {
  /** The TCP peer of the WebSocket upgrade, from the socket itself. */
  readonly peerAddress: string | null | undefined;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly subject: string;
  readonly localAddresses: ReadonlySet<string>;
}

/**
 * Whether a connection may ask this server for a same-machine proof: a directly paired client
 * whose socket comes from loopback or one of this host's own addresses, with no forwarder between.
 * Anything else could be a remote server relaying a desktop's challenge to get it signed here.
 */
export function canProveSameMachineTo(peer: SameMachineProofPeer): boolean {
  if (!SAME_MACHINE_PROOF_SUBJECTS.has(peer.subject)) return false;
  if (FORWARDING_HEADERS.some((header) => peer.headers[header] !== undefined)) return false;
  const address = normalizeAddress(peer.peerAddress);
  if (address === undefined || NodeNet.isIP(address) === 0) return false;
  return isLoopbackAddress(address) || peer.localAddresses.has(address);
}
