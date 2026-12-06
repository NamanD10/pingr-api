import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { UnrecoverableError } from "bullmq";

export class BlockedTargetError extends UnrecoverableError {
  code = "BLOCKED_TARGET";
  constructor(message = "Target resolves to a private or non-public address") {
    super(message);
    this.name = "BlockedTargetError";
  }
};

export function isBlockedTargetError(err: any): boolean {
  return (
    err instanceof BlockedTargetError ||
    err?.cause instanceof BlockedTargetError || 
    err?.code === "BLOCKED_TARGET"
  );
};

const blocked = new net.BlockList();

// IPv4
blocked.addSubnet("0.0.0.0", 8, "ipv4");        // "this" network
blocked.addSubnet("10.0.0.0", 8, "ipv4");       // private
blocked.addSubnet("100.64.0.0", 10, "ipv4");    // carrier-grade NAT
blocked.addSubnet("127.0.0.0", 8, "ipv4");      // loopback
blocked.addSubnet("169.254.0.0", 16, "ipv4");   // link-local + cloud metadata
blocked.addSubnet("172.16.0.0", 12, "ipv4");    // private
blocked.addSubnet("192.0.0.0", 24, "ipv4");     // IETF protocol assignments
blocked.addSubnet("192.0.2.0", 24, "ipv4");     // documentation
blocked.addSubnet("192.168.0.0", 16, "ipv4");   // private
blocked.addSubnet("198.18.0.0", 15, "ipv4");    // benchmarking
blocked.addSubnet("198.51.100.0", 24, "ipv4");  // documentation
blocked.addSubnet("203.0.113.0", 24, "ipv4");   // documentation
blocked.addSubnet("224.0.0.0", 4, "ipv4");      // multicast
blocked.addSubnet("240.0.0.0", 4, "ipv4");      // reserved + broadcast

// IPv6
blocked.addAddress("::", "ipv6");               // unspecified
blocked.addAddress("::1", "ipv6");              // loopback
blocked.addSubnet("::ffff:0:0", 96, "ipv6");    // IPv4-mapped (never legit from DNS)
blocked.addSubnet("64:ff9b::", 96, "ipv6");     // NAT64
blocked.addSubnet("2001:db8::", 32, "ipv6");    // documentation
blocked.addSubnet("2002::", 16, "ipv6");        // 6to4 (embeds IPv4)
blocked.addSubnet("fc00::", 7, "ipv6");         // unique local
blocked.addSubnet("fe80::", 10, "ipv6");        // link-local
blocked.addSubnet("ff00::", 8, "ipv6");         // multicast

function isBlockedIp(ip : string) : boolean  {
    const clean = ip.split("%")[0]; //to split zone id from ipv6 eg (fe80::1%eth0)
    const family = net.isIP(clean); //returns 6 if ipv6 and 4 if ipv4 
    if (family === 0) return true; 
    return blocked.check(clean, family===6 ? "ipv6" : "ipv4");
};


//String level check to be used at update and create tasks endpoint
export function isNonPublicHost(hostname : string) : boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if(
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") || 
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (net.isIP(host)) return isBlockedIp(host); 
  
  return false
};

//Runs on every connection, between DNS and socket connection
//This also prevents DNS rebinding as the address passing this test gets used so rebinding between check and connect is not possible
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as any)(err);

    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad) {
      return (callback as any)(
        new BlockedTargetError(`${hostname} resolves to a non-public address (${bad.address})`)
      );
    }

    if (options.all) return (callback as any)(null, list);
    return (callback as any)(null, list[0].address, list[0].family);
  });
};

export const safeHttpAgent = new http.Agent({lookup : guardedLookup});
export const safeHttpsAgent = new https.Agent({lookup : guardedLookup});

//This check is for ip literals as node skips DNS lookup entirely if URL is an ip literal
export 
function assertPublicTarget(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedTargetError("Invalid target URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedTargetError("Only http and https targets are allowed");
  }
  if (isNonPublicHost(url.hostname)) {
    throw new BlockedTargetError(`Target host ${url.hostname} is not allowed`);
  }
};