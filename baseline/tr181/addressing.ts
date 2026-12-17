// addressing.ts: how a TR-181 device's addresses relate to its
// interfaces, for every canonical in interfaces.yaml that names this
// script. One walk answers all of them; the run writes the one
// `mapping.output` asks for.
//
// TR-181 links interfaces through LowerLayers: an IP interface sits on
// an Ethernet link (or a PPP interface, or a VLAN on one), the link on
// a bridge's management port or on a physical interface, and a bridge's
// other ports on Ethernet interfaces and SSIDs. Which address belongs to
// a LAN port or a radio is a walk down that graph, not an instance
// number, and so is which IP interface is the WAN.
//
// The WAN is found, in this order:
//   1. the interface a default route (IPv4Forwarding with no
//      destination) leaves by, which is what the device itself uses,
//      among routes whose interface is up with an address, preferring
//      one the device reports Enabled;
//   2. an interface over a PPP session;
//   3. an interface that took its address from DHCP or IPCP and is not
//      a bridge, which is the routed uplink of a DHCP gateway;
//   4. any interface that took its address from DHCP or IPCP, which on
//      an extender is the address it holds from the gateway above it;
//   5. an interface holding a /32, the shape a PPP session hands out.
// Steps 2 to 5 look first at interfaces that are up and hold an
// address: a down LTE backup is a PPP session too.
// A vendor whose hardware decides differently overrides the entries
// with a script of its own.

const IP = "Device.IP.Interface.";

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

// Instance keys in numeric order.
function keys(t: Tree): string[] {
  const out: string[] = [];
  for (const k in t) {
    if (/^\d+$/.test(k)) out.push(k);
  }
  out.sort(function (a, b) { return Number(a) - Number(b); });
  return out;
}

// A LowerLayers value: a comma-separated list of object paths, with or
// without the trailing dot depending on the firmware.
function refs(value: string): string[] {
  const out: string[] = [];
  const parts = value.split(",");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].replace(/^\s+|\s+$/g, "").replace(/\.$/, "");
    if (p !== "") out.push(p);
  }
  return out;
}

const ifaces = tree(IP + "*");
const links = tree("Device.Ethernet.Link.*");
const vlans = tree("Device.Ethernet.VLANTermination.*");
const ppps = tree("Device.PPP.Interface.*");
const bridges = tree("Device.Bridging.Bridge.*");
const eths = tree("Device.Ethernet.Interface.*");
const ssids = tree("Device.WiFi.SSID.*");
const radios = tree("Device.WiFi.Radio.*");
const routers = tree("Device.Routing.Router.*");

// The instance tree an object path refers to, for the objects a walk
// passes through.
function lookup(path: string): Tree | null {
  const m = /^Device\.(Ethernet\.Link|Ethernet\.VLANTermination|PPP\.Interface|Ethernet\.Interface|WiFi\.SSID)\.(\d+)$/.exec(path);
  if (m === null) return null;
  const table: Tree =
    m[1] === "Ethernet.Link" ? links :
    m[1] === "Ethernet.VLANTermination" ? vlans :
    m[1] === "PPP.Interface" ? ppps :
    m[1] === "Ethernet.Interface" ? eths : ssids;
  const t = table[m[2]];
  return t !== undefined && typeof t === "object" ? t : null;
}

// The bridge an IP interface sits on, by following its lower layers
// down to a bridge port. Empty when it is not on one.
function bridgeOf(ifKey: string): string {
  const seen: { [p: string]: boolean } = {};
  let frontier = refs(str(ifaces[ifKey], "LowerLayers"));
  while (frontier.length > 0) {
    const next: string[] = [];
    for (let i = 0; i < frontier.length; i++) {
      const p = frontier[i];
      if (seen[p]) continue;
      seen[p] = true;
      const port = /^Device\.Bridging\.Bridge\.(\d+)\.Port\.\d+$/.exec(p);
      if (port !== null) return port[1];
      const t = lookup(p);
      if (t !== null) next.push.apply(next, refs(str(t, "LowerLayers")));
    }
    frontier = next;
  }
  return "";
}

// Everything an IP interface reaches below it, as object paths.
function below(ifKey: string): string[] {
  const out: string[] = [];
  const seen: { [p: string]: boolean } = {};
  let frontier = refs(str(ifaces[ifKey], "LowerLayers"));
  while (frontier.length > 0) {
    const next: string[] = [];
    for (let i = 0; i < frontier.length; i++) {
      const p = frontier[i];
      if (seen[p]) continue;
      seen[p] = true;
      out.push(p);
      const t = lookup(p);
      if (t !== null) next.push.apply(next, refs(str(t, "LowerLayers")));
    }
    frontier = next;
  }
  return out;
}

// The member interfaces of a bridge: what its non-management ports sit on.
function bridgeMembers(bridgeKey: string): string[] {
  const out: string[] = [];
  const ports = sub(sub(bridges, bridgeKey), "Port");
  const pk = keys(ports);
  for (let i = 0; i < pk.length; i++) {
    const port = sub(ports, pk[i]);
    const mgmt = str(port, "ManagementPort").toLowerCase();
    if (mgmt === "true" || mgmt === "1") continue;
    out.push.apply(out, refs(str(port, "LowerLayers")));
  }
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

function ipv4(ifKey: string): string[] {
  const out: string[] = [];
  const addrs = sub(ifaces[ifKey], "IPv4Address");
  const ak = keys(addrs);
  for (let i = 0; i < ak.length; i++) {
    const a = sub(addrs, ak[i]);
    const ip = str(a, "IPAddress");
    if (ip === "" || ip === "0.0.0.0") continue;
    const len = prefixLen(str(a, "SubnetMask"));
    const v = len >= 0 ? ip + "/" + len : ip;
    if (out.indexOf(v) < 0) out.push(v);
  }
  return out;
}

function addressingType(ifKey: string): string {
  const addrs = sub(ifaces[ifKey], "IPv4Address");
  const ak = keys(addrs);
  for (let i = 0; i < ak.length; i++) {
    const t = str(sub(addrs, ak[i]), "AddressingType");
    if (t !== "") return t;
  }
  return "";
}

function overPPP(ifKey: string): boolean {
  const b = below(ifKey);
  for (let i = 0; i < b.length; i++) {
    if (b[i].indexOf("Device.PPP.") === 0) return true;
  }
  return addressingType(ifKey) === "IPCP";
}

// Link-local and unspecified addresses say nothing about the service.
// Unique local (fc00::/7) is kept on a LAN interface, where it is the
// home's own addressing, and dropped on the WAN, where it is not the
// subscriber's internet address.
function usableV6(ip: string, allowULA: boolean): boolean {
  const lower = ip.toLowerCase();
  if (lower === "" || lower === "::" || lower === "::1") return false;
  if (/^fe[89ab]/.test(lower)) return false;
  if (!allowULA && /^f[cd]/.test(lower)) return false;
  return true;
}

// The interface's IPv6 addresses, DHCPv6-assigned first, then static,
// then autoconfigured, each once: firmware repeats an address across
// many instances as its leases renew.
function ipv6(ifKey: string, allowULA: boolean): string[] {
  const rank: { [o: string]: number } = { DHCPv6: 0, Static: 1, WellKnown: 1, AutoConfigured: 2 };
  const found: { ip: string; r: number; n: number }[] = [];
  const addrs = sub(ifaces[ifKey], "IPv6Address");
  const ak = keys(addrs);
  for (let i = 0; i < ak.length; i++) {
    const a = sub(addrs, ak[i]);
    // Some firmware reports the address with its length ("/128").
    const ip = str(a, "IPAddress").toLowerCase().replace(/\/\d+$/, "");
    if (!usableV6(ip, allowULA)) continue;
    const origin = str(a, "Origin");
    const r = rank[origin] !== undefined ? rank[origin] : 3;
    found.push({ ip: ip, r: r, n: i });
  }
  found.sort(function (a, b) { return a.r - b.r || a.n - b.n; });
  const out: string[] = [];
  for (let i = 0; i < found.length; i++) {
    if (out.indexOf(found[i].ip) < 0) out.push(found[i].ip);
  }
  return out;
}

// Prefixes on an interface, optionally only those of one origin.
function prefixes(ifKey: string, origin: string): string[] {
  const out: string[] = [];
  const pre = sub(ifaces[ifKey], "IPv6Prefix");
  const pk = keys(pre);
  for (let i = 0; i < pk.length; i++) {
    const p = sub(pre, pk[i]);
    const v = str(p, "Prefix").toLowerCase();
    if (v === "" || /^fe[89ab]/.test(v) || (origin !== "" && str(p, "Origin") !== origin)) continue;
    if (out.indexOf(v) < 0) out.push(v);
  }
  return out;
}

// The delegated prefix: the WAN's PrefixDelegation prefix, or the parent
// a LAN prefix names when the firmware keeps the delegation elsewhere.
function delegated(wanKey: string): string[] {
  const direct = wanKey === "" ? [] : prefixes(wanKey, "PrefixDelegation");
  if (direct.length > 0) return direct;
  const out: string[] = [];
  const ik = keys(ifaces);
  for (let i = 0; i < ik.length; i++) {
    const pre = sub(ifaces[ik[i]], "IPv6Prefix");
    const pk = keys(pre);
    for (let j = 0; j < pk.length; j++) {
      const parent = str(sub(pre, pk[j]), "ParentPrefix").replace(/\.$/, "");
      const m = /^Device\.IP\.Interface\.(\d+)\.IPv6Prefix\.(\d+)$/.exec(parent);
      if (m === null) continue;
      const v = str(sub(sub(ifaces[m[1]], "IPv6Prefix"), m[2]), "Prefix");
      if (v !== "" && out.indexOf(v) < 0) out.push(v);
    }
  }
  return out;
}

function isNormal(ifKey: string): boolean {
  const t = str(ifaces[ifKey], "Type");
  return t === "" || t === "Normal";
}

function findWAN(): string {
  const all = keys(ifaces);
  const live = function (k: string): boolean {
    const st = str(ifaces[k], "Status");
    return (st === "" || st === "Up") && (ipv4(k).length > 0 || ipv6(k, false).length > 0);
  };
  // 1. The default route. A gateway configures one per uplink (its
  // fibre WAN, a second VLAN, an LTE backup), so only a route whose
  // interface is live counts, and one the device reports active wins.
  let routed = "";
  const rk = keys(routers);
  for (let i = 0; i < rk.length; i++) {
    const fw = sub(sub(routers, rk[i]), "IPv4Forwarding");
    const fk = keys(fw);
    for (let j = 0; j < fk.length; j++) {
      const f = sub(fw, fk[j]);
      const dest = str(f, "DestIPAddress");
      const mask = str(f, "DestSubnetMask");
      const en = str(f, "Enable").toLowerCase();
      if ((dest !== "" && dest !== "0.0.0.0") || (mask !== "" && mask !== "0.0.0.0")) continue;
      if (en === "false" || en === "0") continue;
      const m = /^Device\.IP\.Interface\.(\d+)\.?$/.exec(str(f, "Interface"));
      if (m === null || ifaces[m[1]] === undefined || !live(m[1])) continue;
      if (str(f, "Status") === "Enabled") return m[1];
      if (routed === "") routed = m[1];
    }
  }
  if (routed !== "") return routed;
  const dynamic = function (k: string): boolean {
    const t = addressingType(k);
    return t === "DHCP" || t === "IPCP";
  };
  // 2 to 5, first among interfaces that are up and hold an address,
  // then among all of them. A gateway's LTE backup is a PPP session
  // too, and while it is down it must not outrank the live uplink.
  const tests: ((k: string) => boolean)[] = [
    function (k) { return overPPP(k); },
    function (k) { return dynamic(k) && bridgeOf(k) === ""; },
    dynamic,
    function (k) {
      const a = ipv4(k);
      for (let i = 0; i < a.length; i++) if (/\/32$/.test(a[i])) return true;
      return false;
    },
  ];
  for (let pass = 0; pass < 2; pass++) {
    for (let t = 0; t < tests.length; t++) {
      for (let i = 0; i < all.length; i++) {
        const k = all[i];
        if (isNormal(k) && (pass === 1 || live(k)) && tests[t](k)) return k;
      }
    }
  }
  return "";
}

// The IPv4 addresses of whatever IP interface carries an Ethernet
// interface or SSID: the bridge it is a port of, or the interface
// directly above it.
function addressOfMember(path: string): string[] {
  const ik = keys(ifaces);
  for (let i = 0; i < ik.length; i++) {
    const b = bridgeOf(ik[i]);
    const members = b !== "" ? bridgeMembers(b) : below(ik[i]);
    if (members.indexOf(path) >= 0) return ipv4(ik[i]);
  }
  return [];
}

const BAND_LABEL: { [band: string]: string } = { "2.4GHz": "2.4 GHz", "5GHz": "5 GHz", "6GHz": "6 GHz" };

function disabled(t: Tree | null): boolean {
  const en = str(t || {}, "Enable").toLowerCase();
  return en === "false" || en === "0";
}

// An SSID with the band of the radio under it: the same network name on
// two radios is two members.
function display(path: string): string {
  const t = lookup(path);
  if (path.indexOf("Device.WiFi.SSID.") === 0) {
    const name = str(t || {}, "SSID");
    if (name === "") return path.replace(/^Device\./, "");
    const r = refs(str(t || {}, "LowerLayers"));
    for (let i = 0; i < r.length; i++) {
      const m = /^Device\.WiFi\.Radio\.(\d+)$/.exec(r[i]);
      const band = m !== null ? BAND_LABEL[str(radios[m[1]], "OperatingFrequencyBand")] : undefined;
      if (band !== undefined) return name + " (" + band + ")";
    }
    return name;
  }
  const alias = str(t || {}, "Alias");
  const name = str(t || {}, "Name");
  return alias !== "" ? alias : name !== "" ? name : path.replace(/^Device\./, "");
}

function join(list: string[]): string {
  return list.join(", ");
}

const out = mapping.output;
const wan = findWAN();

function firstV4(k: string): { ip: string; mask: string } | null {
  const addrs = sub(ifaces[k], "IPv4Address");
  const ak = keys(addrs);
  for (let i = 0; i < ak.length; i++) {
    const a = sub(addrs, ak[i]);
    const ip = str(a, "IPAddress");
    if (ip !== "" && ip !== "0.0.0.0") return { ip: ip, mask: str(a, "SubnetMask") };
  }
  return null;
}

if (wan !== "" && (out === "canonical.interface.wan.status" || out === "canonical.interface.wan.connection_status")) {
  const st = str(ifaces[wan], "Status");
  if (st !== "") device.write(out, st);
} else if (wan !== "" && (out === "canonical.interface.wan.ip_address" || out === "canonical.interface.wan.subnet_mask")) {
  const a = firstV4(wan);
  if (a !== null) device.write(out, out === "canonical.interface.wan.ip_address" ? a.ip : a.mask);
} else if (wan !== "" && out === "canonical.interface.wan.addressing_type") {
  const t = addressingType(wan);
  if (t !== "") device.write(out, t);
} else if (wan !== "" && out === "canonical.interface.wan.uptime") {
  const lc = str(ifaces[wan], "LastChange");
  if (lc !== "") device.write(out, lc);
} else if (out === "canonical.interface.wan.mode") {
  if (wan !== "") {
    if (overPPP(wan)) device.write(out, "PPPoE");
    else {
      const t = addressingType(wan);
      if (t !== "") device.write(out, t);
    }
  }
} else if (out === "canonical.interface.wan.ipv6_address") {
  // Written empty when the WAN reported IPv6 rows and none is usable,
  // so "no global address" reads as a fact rather than as a parameter
  // the device never sent.
  if (wan !== "" && keys(sub(ifaces[wan], "IPv6Address")).length > 0) {
    device.write(out, join(ipv6(wan, false)));
  }
} else if (out === "canonical.interface.wan.ipv6_prefix") {
  const d = delegated(wan);
  if (d.length > 0) device.write(out, join(d));
} else if (out === "canonical.interface.lan.*.ip_address") {
  // Positions follow the LAN port set in interfaces.yaml: Ethernet
  // interfaces whose Upstream is false, in instance order.
  const ek = keys(eths);
  let n = 0;
  for (let i = 0; i < ek.length; i++) {
    const up = str(eths[ek[i]], "Upstream").toLowerCase();
    if (up !== "false" && up !== "0") continue;
    n++;
    const a = addressOfMember("Device.Ethernet.Interface." + ek[i]);
    if (a.length > 0) device.write("canonical.interface.lan." + n + ".ip_address", join(a));
  }
} else if (out === "canonical.wifi.radio.*.ip_address") {
  // Radio slots are bands, as in wifi-tr181: 1 is 2.4 GHz, 2 is 5 GHz,
  // 3 is 6 GHz. A radio's SSIDs can sit in different bridges (the home
  // network and a guest one), so it can have more than one address.
  const slot: { [band: string]: number } = { "2.4GHz": 1, "5GHz": 2, "6GHz": 3 };
  const byRadio: { [n: number]: string[] } = {};
  const sk = keys(ssids);
  for (let i = 0; i < sk.length; i++) {
    const r = refs(str(ssids[sk[i]], "LowerLayers"));
    for (let j = 0; j < r.length; j++) {
      const m = /^Device\.WiFi\.Radio\.(\d+)$/.exec(r[j]);
      if (m === null) continue;
      const n = slot[str(radios[m[1]], "OperatingFrequencyBand")];
      if (n === undefined) continue;
      const list = byRadio[n] || [];
      const a = addressOfMember("Device.WiFi.SSID." + sk[i]);
      for (let k = 0; k < a.length; k++) if (list.indexOf(a[k]) < 0) list.push(a[k]);
      byRadio[n] = list;
    }
  }
  for (const n in byRadio) {
    if (byRadio[n].length > 0) device.write("canonical.wifi.radio." + n + ".ip_address", join(byRadio[n]));
  }
} else if (out === "canonical.dhcp.server.pool.*.interface") {
  // The interface a pool serves, by the name the IP interfaces table
  // shows for it. Positions are the pool's own instance numbers, as
  // the other canonical.dhcp.server.pool fields are.
  const pools = tree("Device.DHCPv4.Server.Pool.*");
  const pk = keys(pools);
  for (let i = 0; i < pk.length; i++) {
    const m = /^Device\.IP\.Interface\.(\d+)\.?$/.exec(str(pools[pk[i]], "Interface"));
    if (m === null || ifaces[m[1]] === undefined) continue;
    const t = ifaces[m[1]];
    device.write("canonical.dhcp.server.pool." + pk[i] + ".interface", str(t, "Alias") || str(t, "Name") || "IP.Interface." + m[1]);
  }
} else if (out.indexOf("canonical.ip.interface.") === 0) {
  // canonical.ip.interface.{i}.<field>: one row per IP interface of
  // type Normal, in instance order.
  const field = out.split(".").pop() || "";
  const ik = keys(ifaces);
  let n = 0;
  for (let i = 0; i < ik.length; i++) {
    const k = ik[i];
    if (!isNormal(k)) continue;
    n++;
    const name = "canonical.ip.interface." + n + "." + field;
    const t = ifaces[k];
    let v = "";
    if (field === "name") v = str(t, "Alias") || str(t, "Name") || "IP.Interface." + k;
    else if (field === "status") v = str(t, "Status");
    else if (field === "role") v = k === wan ? "Uplink" : bridgeOf(k) !== "" ? "LAN" : "";
    else if (field === "ipv4_address") v = join(ipv4(k));
    else if (field === "addressing") v = overPPP(k) ? "PPPoE" : addressingType(k);
    else if (field === "ipv6_address") v = join(ipv6(k, true));
    else if (field === "ipv6_prefix") v = join(k === wan ? delegated(k) : prefixes(k, ""));
    else if (field === "members") {
      const b = bridgeOf(k);
      const m = b !== "" ? bridgeMembers(b) : below(k).filter(function (p) {
        return p.indexOf("Device.Ethernet.Interface.") === 0 || p.indexOf("Device.WiFi.SSID.") === 0;
      });
      v = join(m.filter(function (p) { return !disabled(lookup(p)); }).map(display));
    }
    device.write(name, v);
  }
}
