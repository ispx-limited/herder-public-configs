// addressing.ts: how a TR-098 gateway's addresses relate to its
// interfaces, for every canonical in interfaces.yaml that names this
// script. One walk answers all of them; the run writes the one
// `mapping.output` asks for.
//
// TR-098 shapes this differently from TR-181. A LANDevice is the
// bridge: its Ethernet ports and WLANs share the addresses of its
// LANHostConfigManagement.IPInterface, so a LAN port's or a radio's
// address is its LANDevice's. The WAN is a WANIPConnection or a
// WANPPPConnection, and the one carrying the service is the one that is
// connected with an address: a firmware keeps stale and duplicate
// instances (an NVG578LX carries its IPv4 service on WANIPConnection.2
// and its IPv6 address on .500).
//
// TR-098 has no standard IPv6 WAN object or delegated prefix. A
// connection whose ExternalIPAddress is an IPv6 address is read as the
// WAN's IPv6 address; a firmware that keeps IPv6 under its own vendor
// parameters maps them in a vendor table.

const WAN = "InternetGatewayDevice.WANDevice.*";
const LAN = "InternetGatewayDevice.LANDevice.1.";

type Tree = MappingTree;

function tree(path: string): Tree {
  const v = device.read(path);
  return v !== null && typeof v === "object" ? v : {};
}

function str(t: Tree | string | undefined, key: string): string {
  if (t === undefined || typeof t === "string") return "";
  const v = t[key];
  return typeof v === "string" ? v : "";
}

function sub(t: Tree | string | undefined, key: string): Tree {
  if (t === undefined || typeof t === "string") return {};
  const v = t[key];
  return v !== undefined && typeof v === "object" ? v : {};
}

function keys(t: Tree): string[] {
  const out: string[] = [];
  for (const k in t) {
    if (/^\d+$/.test(k)) out.push(k);
  }
  out.sort(function (a, b) { return Number(a) - Number(b); });
  return out;
}

function prefixLen(mask: string): number {
  const parts = mask.split(".");
  if (parts.length !== 4) return -1;
  let n = 0;
  for (let i = 0; i < 4; i++) {
    let b = Number(parts[i]);
    if (!(b >= 0 && b <= 255)) return -1;
    while (b & 0x80) { n++; b = (b << 1) & 0xff; }
  }
  return n;
}

function cidr(ip: string, mask: string): string {
  const len = prefixLen(mask);
  return len >= 0 ? ip + "/" + len : ip;
}

function isV6(ip: string): boolean {
  return ip.indexOf(":") >= 0;
}

function globalV6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return isV6(lower) && !/^fe[89ab]/.test(lower) && !/^f[cd]/.test(lower) && lower !== "::";
}

function connected(c: Tree): boolean {
  return str(c, "ConnectionStatus").toLowerCase() === "connected";
}

interface Conn {
  path: string;
  ppp: boolean;
  t: Tree;
}

// Every WAN connection, IP and PPP, in instance order.
function connections(): Conn[] {
  const out: Conn[] = [];
  const wan = tree(WAN);
  const dk = keys(wan);
  for (let a = 0; a < dk.length; a++) {
    const cds = sub(wan[dk[a]], "WANConnectionDevice");
    const ck = keys(cds);
    for (let b = 0; b < ck.length; b++) {
      const families = ["WANPPPConnection", "WANIPConnection"];
      for (let f = 0; f < families.length; f++) {
        const conns = sub(cds[ck[b]], families[f]);
        const k = keys(conns);
        for (let c = 0; c < k.length; c++) {
          out.push({
            path: "WANDevice." + dk[a] + ".WANConnectionDevice." + ck[b] + "." + families[f] + "." + k[c],
            ppp: families[f] === "WANPPPConnection",
            t: sub(conns, k[c]),
          });
        }
      }
    }
  }
  return out;
}

// The IPv4 service: connected, routed, with an IPv4 address. A PPP
// session wins over an IP connection, as it does on the wire.
function service(conns: Conn[]): Conn | null {
  let fallback: Conn | null = null;
  for (let i = 0; i < conns.length; i++) {
    const c = conns[i];
    const ip = str(c.t, "ExternalIPAddress");
    if (ip === "" || isV6(ip) || ip === "0.0.0.0") continue;
    if (str(c.t, "ConnectionType").indexOf("Bridged") >= 0) continue;
    if (!connected(c.t)) {
      if (fallback === null) fallback = c;
      continue;
    }
    if (c.ppp) return c;
    if (fallback === null || !connected(fallback.t)) fallback = c;
  }
  return fallback;
}

function wanIPv6(conns: Conn[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < conns.length; i++) {
    const ip = str(conns[i].t, "ExternalIPAddress").toLowerCase();
    if (globalV6(ip) && out.indexOf(ip) < 0) out.push(ip);
  }
  return out;
}

// The LAN's addresses, from LANHostConfigManagement.IPInterface.
function lanAddresses(): string[] {
  const out: string[] = [];
  const ifs = sub(tree(LAN + "LANHostConfigManagement.*"), "IPInterface");
  const k = keys(ifs);
  for (let i = 0; i < k.length; i++) {
    const t = sub(ifs, k[i]);
    const en = str(t, "Enable").toLowerCase();
    if (en === "false" || en === "0") continue;
    const ip = str(t, "IPInterfaceIPAddress");
    if (ip === "" || ip === "0.0.0.0") continue;
    const v = cidr(ip, str(t, "IPInterfaceSubnetMask"));
    if (out.indexOf(v) < 0) out.push(v);
  }
  return out;
}

function join(list: string[]): string {
  return list.join(", ");
}

const out = mapping.output;
const conns = connections();
const svc = service(conns);

// The service connection's own fields, under the names the canonicals
// use. Nothing is written for a field the firmware does not report.
const FIELD: { [canonical: string]: string } = {
  "canonical.interface.wan.ip_address": "ExternalIPAddress",
  "canonical.interface.wan.uptime": "Uptime",
  "canonical.interface.wan.connection_status": "ConnectionStatus",
  "canonical.interface.wan.addressing_type": "AddressingType",
  "canonical.interface.wan.subnet_mask": "SubnetMask",
  "canonical.interface.wan.default_gateway": "DefaultGateway",
  "canonical.interface.wan.dns_servers": "DNSServers",
  "canonical.interface.wan.mac": "MACAddress",
};

if (FIELD[out] !== undefined) {
  const v = svc !== null ? str(svc.t, FIELD[out]) : "";
  if (v !== "") device.write(out, v);
} else if (out === "canonical.interface.wan.mode") {
  if (svc !== null) {
    if (svc.ppp) device.write(out, "PPPoE");
    else if (str(svc.t, "AddressingType") !== "") device.write(out, str(svc.t, "AddressingType"));
  }
} else if (out === "canonical.interface.wan.ipv6_address") {
  if (conns.length > 0) device.write(out, join(wanIPv6(conns)));
} else if (out === "canonical.interface.lan.*.ip_address") {
  // The LAN port set in interfaces.yaml is LANDevice.1's
  // LANEthernetInterfaceConfig instances, by instance number.
  const a = lanAddresses();
  const ports = keys(tree(LAN + "LANEthernetInterfaceConfig.*"));
  if (a.length > 0) {
    for (let i = 0; i < ports.length; i++) {
      device.write("canonical.interface.lan." + ports[i] + ".ip_address", join(a));
    }
  }
} else if (out === "canonical.wifi.radio.*.ip_address") {
  // Every WLAN of LANDevice.1 is in its bridge, so both radio slots
  // take its addresses when the device has WLANs at all.
  const a = lanAddresses();
  if (a.length > 0 && keys(tree(LAN + "WLANConfiguration.*")).length > 0) {
    device.write("canonical.wifi.radio.1.ip_address", join(a));
    device.write("canonical.wifi.radio.2.ip_address", join(a));
  }
} else if (out.indexOf("canonical.ip.interface.") === 0) {
  // canonical.ip.interface.{i}.<field>: the LAN first, then each WAN
  // connection holding an address.
  const field = out.split(".").pop() || "";
  const rows: { [f: string]: string }[] = [];
  const lan = lanAddresses();
  if (lan.length > 0) {
    const wlans = tree(LAN + "WLANConfiguration.*");
    const members: string[] = [];
    const ports = keys(tree(LAN + "LANEthernetInterfaceConfig.*"));
    for (let i = 0; i < ports.length; i++) members.push("LAN " + ports[i]);
    const wk = keys(wlans);
    for (let i = 0; i < wk.length; i++) {
      const ssid = str(wlans[wk[i]], "SSID");
      if (ssid !== "") members.push("SSID " + ssid);
    }
    rows.push({ name: "LANDevice.1", role: "LAN", status: "", addressing: "Static", ipv4_address: join(lan), ipv6_address: "", ipv6_prefix: "", members: join(members) });
  }
  for (let i = 0; i < conns.length; i++) {
    const c = conns[i];
    const ip = str(c.t, "ExternalIPAddress");
    if (ip === "") continue;
    rows.push({
      name: str(c.t, "Name") || c.path,
      role: svc !== null && c.path === svc.path ? "Uplink" : "",
      status: str(c.t, "ConnectionStatus"),
      addressing: c.ppp ? "PPPoE" : str(c.t, "AddressingType"),
      ipv4_address: isV6(ip) ? "" : cidr(ip, str(c.t, "SubnetMask")),
      ipv6_address: isV6(ip) ? ip.toLowerCase() : "",
      ipv6_prefix: "",
      members: "",
    });
  }
  for (let i = 0; i < rows.length; i++) {
    device.write("canonical.ip.interface." + (i + 1) + "." + field, rows[i][field] || "");
  }
}
