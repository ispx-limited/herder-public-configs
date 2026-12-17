// ipv6-prefix.ts: the delegated IPv6 prefix an NVG reports under its
// WAN connections (addressing.yaml). Every prefix with a value and a
// status other than Disabled, once each, in instance order.

type Tree = MappingTree;

function sub(t: Tree | string | undefined, key: string): Tree {
  if (t === undefined || typeof t === "string") return {};
  const v = t[key];
  return v !== undefined && typeof v === "object" ? v : {};
}

function keys(t: Tree): string[] {
  const out: string[] = [];
  for (const k in t) if (/^\d+$/.test(k)) out.push(k);
  out.sort(function (a, b) { return Number(a) - Number(b); });
  return out;
}

function leaf(t: Tree, key: string): string {
  const v = t[key];
  return typeof v === "string" ? v : "";
}

const wan = device.read("InternetGatewayDevice.WANDevice.*");
const found: string[] = [];
if (wan !== null && typeof wan === "object") {
  const dk = keys(wan);
  for (let a = 0; a < dk.length; a++) {
    const cds = sub(wan[dk[a]], "WANConnectionDevice");
    const ck = keys(cds);
    for (let b = 0; b < ck.length; b++) {
      const conns = sub(cds[ck[b]], "WANIPConnection");
      const k = keys(conns);
      for (let c = 0; c < k.length; c++) {
        const pre = sub(sub(conns, k[c]), "X_0000C5_IPv6Prefix");
        const pk = keys(pre);
        for (let d = 0; d < pk.length; d++) {
          const p = sub(pre, pk[d]);
          const v = leaf(p, "Prefix").toLowerCase();
          if (v === "" || /^fe[89ab]/.test(v) || leaf(p, "Status") === "Disabled") continue;
          if (found.indexOf(v) < 0) found.push(v);
        }
      }
    }
  }
}
if (found.length > 0) device.write(mapping.output, found.join(", "));
