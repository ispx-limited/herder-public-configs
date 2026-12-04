// Normalizer for the traceroute capability, both data model families.
//
// Hops keep their order by instance number, not by arrival order of
// the collected keys: {i} is the hop's TTL and a route listed out of
// order is a different route.

interface Hop {
  hop: number;
  host: string;
  address: string;
  rtt_ms: number[];
  error_code: number | null;
}

interface Result {
  capability: string;
  method: string;
  state: string | null;
  host: string;
  protocol: string | null;
  response_time_ms: number | null;
  destination_rtt_ms: number | null;
  largest_step_ms: number | null;
  silent_hops: number;
  hops: Hop[];
}

const p = action.params;

const CONFIGS: Array<{ root: string; hopPrefix: string }> = [
  { root: "Device.IP.Diagnostics.TraceRoute.", hopPrefix: "RouteHops." },
  { root: "InternetGatewayDevice.TraceRouteDiagnostics.", hopPrefix: "RouteHops." },
];
let cfg = CONFIGS[0];
for (const c of CONFIGS) {
  let found = false;
  for (const key of Object.keys(p)) {
    if (key.indexOf(c.root) === 0) {
      found = true;
      break;
    }
  }
  if (found) {
    cfg = c;
    break;
  }
}

// TR-098 prefixes the hop leaves with "Hop"; TR-181 does not. Both are
// read so the one file serves both families.
function hopLeaf(index: number, leaf: string): string | undefined {
  const base = cfg.root + cfg.hopPrefix + index + ".";
  return p[base + leaf] ?? p[base + "Hop" + leaf];
}

function num(v: string | undefined): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const hops: Hop[] = [];
for (let i = 1; i <= 64; i++) {
  const host = hopLeaf(i, "Host");
  if (host === undefined && hopLeaf(i, "HostAddress") === undefined) continue;
  const rttRaw = hopLeaf(i, "RTTimes") ?? "";
  const rtt: number[] = [];
  for (const part of rttRaw.split(",")) {
    const n = Number(part.trim());
    if (part.trim() !== "" && Number.isFinite(n)) rtt.push(n);
  }
  hops.push({
    hop: i,
    host: host ?? "",
    address: hopLeaf(i, "HostAddress") ?? "",
    rtt_ms: rtt,
    error_code: num(hopLeaf(i, "ErrorCode")),
  });
}

// Where the delay is added. A hop's delay is the mean of its probes,
// and its step is what it adds to the last hop that answered; a hop
// that answers faster than the one before it adds nothing.
let silent = 0;
let largestStep: number | null = null;
let previous = 0;
for (const h of hops) {
  if (h.rtt_ms.length === 0) {
    silent++;
    continue;
  }
  let sum = 0;
  for (const v of h.rtt_ms) sum += v;
  const mean = sum / h.rtt_ms.length;
  const step = Math.max(0, mean - previous);
  if (largestStep === null || step > largestStep) largestStep = step;
  previous = mean;
}

// The delay to the far end is the last hop's, and only when the trace
// got there. ResponseTime is not that figure on every device: TR-098
// calls it the response time of the test, and an ARRIS NVG578LX
// reports the time the whole test ran, fifteen seconds for a route
// whose last hop answers in eight milliseconds when one hop on the way
// times out three tries.
const state = p[cfg.root + "DiagnosticsState"] ?? null;
const reached = state === "Complete" && hops.length > 0 && hops[hops.length - 1].rtt_ms.length > 0;

const out: Result = {
  capability: action.capability,
  method: action.profile,
  state: p[cfg.root + "DiagnosticsState"] ?? null,
  host: action.inputs["host"] ?? "",
  protocol: p[cfg.root + "ProtocolVersion"] ?? action.inputs["protocol"] ?? null,
  response_time_ms: num(p[cfg.root + "ResponseTime"]),
  destination_rtt_ms: reached ? Math.round(previous * 10) / 10 : null,
  largest_step_ms: largestStep === null ? null : Math.round(largestStep * 10) / 10,
  silent_hops: silent,
  hops: hops,
};

result(out);
