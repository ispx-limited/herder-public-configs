// Normalizer for self_test, both families. Results is vendor-defined
// free text and is passed through verbatim: the spec deliberately does
// not say what a self test tests, so parsing it would be a per-vendor
// list this file must never become.

interface Result {
  capability: string;
  method: string;
  state: string | null;
  results: string;
}

const p = action.params;
// The root is the profile's, from its config: each profile selects one
// data model and collects one object, so it names that object here
// rather than this script working it out from the keys that came back.
const root = String((ctx.config || {})["root"] ?? "");
if (root === "") {
  throw new Error("the profile's config names no root");
}

const out: Result = {
  capability: action.capability,
  method: action.profile,
  state: p[root + "DiagnosticsState"] ?? null,
  results: (p[root + "Results"] ?? "").trim(),
};
result(out);
