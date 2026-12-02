import type { IncomingHttpHeaders } from "node:http";
import net from "node:net";
import os from "node:os";

export interface LanAddress {
  address: string;
  name: string;
  recommended: boolean;
}

const VIRTUAL =
  /virtual|vmware|vbox|virtualbox|hyper-v|vethernet|wsl|docker|tailscale|zerotier|vpn|tap|tun|loopback|bluetooth|npcap|hamachi|radmin|wireguard|openvpn|nord|proton|utun|bridge/i;

function isPrivate(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Ordered so the first entry is the most likely address for tablets on the same Wi-Fi/hotspot. */
export function listLanAddresses(): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue;
      out.push({ address: info.address, name, recommended: isPrivate(info.address) && !VIRTUAL.test(name) });
    }
  }
  const rank = (a: LanAddress) => (a.recommended ? 0 : isPrivate(a.address) ? 1 : 2) * 10 + (/wi-?fi|wlan|무선/i.test(a.name) ? 0 : 1);
  return out.sort((x, y) => rank(x) - rank(y));
}

export function isLoopback(ip: string | undefined): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

const HOST_HEADER = /^(?:[a-z0-9_][a-z0-9._-]{0,253}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/i;

/** The Host header is text chosen by the client: only a plain host name or address, with an optional port, may be echoed into headers or links. */
export function safeHost(value: string | undefined): string | null {
  return value !== undefined && HOST_HEADER.test(value) ? value : null;
}

export type ClientScope = "local" | "lan" | "remote";

export interface ClientInfo {
  /** Best-known address of the real client, for audit and device lists. */
  ip: string | null;
  /** Rate-limit key; IPv6 clients are grouped by /64 because one subscriber owns the whole prefix. */
  key: string;
  /** local = a browser on this machine, lan = direct from the network, remote = relayed by a tunnel or reverse proxy. */
  scope: ClientScope;
  https: boolean;
  /** The relay reported that the visitor used plain HTTP. */
  needsHttps: boolean;
}

const RELAY_HEADERS = ["cf-connecting-ip", "cf-ray", "cf-visitor", "cdn-loop", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "forwarded"];

const firstValue = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

function rateKey(ip: string): string {
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.replace(/%.*$/, "").split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "").toLowerCase()).join(":")}::/64`;
}

/**
 * A tunnel or reverse proxy on this machine connects from loopback, so the socket address alone cannot prove a request is local.
 * Any relay header, or a loopback request addressed to a host name that is not this machine, demotes the request to "remote";
 * the headers themselves are believed only when the relay runs on this machine.
 */
export function describeClient(peer: string | undefined, headers: IncomingHttpHeaders, peerIsThisMachine: boolean, hostIsThisMachine = true): ClientInfo {
  const address = peer?.replace(/^::ffff:/, "") ?? null;
  const relayed = RELAY_HEADERS.some((h) => headers[h] !== undefined) || (peerIsThisMachine && !hostIsThisMachine);
  if (!relayed) {
    const scope: ClientScope = peerIsThisMachine ? "local" : "lan";
    return { ip: address, key: `${scope}:${rateKey(address ?? "unknown")}`, scope, https: false, needsHttps: false };
  }
  let ip = address;
  let proto: string | undefined;
  if (peerIsThisMachine) {
    // Cloudflare overwrites CF-Connecting-IP; for other proxies only the last X-Forwarded-For entry was written by the proxy itself.
    const candidate = (
      firstValue(headers["cf-connecting-ip"]) ?? firstValue(headers["x-forwarded-for"])?.split(",").pop()?.trim() ?? firstValue(headers["x-real-ip"])
    )?.replace(/^::ffff:/i, "");
    if (candidate && net.isIP(candidate)) ip = candidate;
    proto =
      firstValue(headers["x-forwarded-proto"])?.split(",")[0].trim().toLowerCase() ?? /"scheme"\s*:\s*"(https?)"/i.exec(firstValue(headers["cf-visitor"]) ?? "")?.[1].toLowerCase();
  }
  return { ip, key: `remote:${rateKey(ip ?? "unknown")}`, scope: "remote", https: proto === "https", needsHttps: proto === "http" };
}
