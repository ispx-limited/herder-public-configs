// Normalizer for dsl_line_test, both families.
//
// The loop diagnostic returns per-subcarrier arrays (HLOG, QLN, SNR)
// that run to kilobytes. The run row keeps the scalars an operator
// triages on, and for each array its presence and length: a line whose
// QLN came back empty is a different fault from one whose QLN shows
// bridged-tap notches, and the full arrays stay readable in the raw
// parameters when that depth is needed.

interface Result {
  capability: string;
  method: string;
  state: string | null;
  attenuation_down: string;
  attenuation_up: string;
  signal_attenuation_down: string;
  signal_attenuation_up: string;
  arrays: Record<string, number>;
}

const p = action.params;
// The root is the profile's, from its config: each profile selects one
// data model and collects one object, so it names that object here
// rather than this script working it out from the keys that came back.
const root = String((ctx.config || {})["root"] ?? "");
if (root === "") {
  throw new Error("the profile's config names no root");
}
const stateLeaf = String((ctx.config || {})["stateLeaf"] ?? "DiagnosticsState");

const arrays: Record<string, number> = {};
for (const name of ["HLOGpsds", "HLOGpsus", "QLNpsds", "QLNpsus", "SNRpsds", "SNRpsus", "BITSpsds", "GAINSpsds"]) {
  const v = p[root + name];
  if (v === undefined) continue;
  arrays[name] = v === "" ? 0 : v.split(",").length;
}

const out: Result = {
  capability: action.capability,
  method: action.profile,
  state: p[root + stateLeaf] ?? null,
  attenuation_down: p[root + "LATNpbds"] ?? "",
  attenuation_up: p[root + "LATNpbus"] ?? "",
  signal_attenuation_down: p[root + "SATNds"] ?? "",
  signal_attenuation_up: p[root + "SATNus"] ?? "",
  arrays: arrays,
};
result(out);
