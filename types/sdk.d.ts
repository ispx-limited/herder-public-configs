// Herder operator-script SDK reference.
//
// This file is the contract every .ts script in herder-public-configs and
// operator forks types against. Maintained alongside the runtime evaluator;
// drift is caught by the upload-time type-check. A copy ships in
// herder-public-configs as types/sdk.d.ts and must stay byte-identical.
//
// One unified surface for both subsystems:
//   - Telemetry enrichment scripts (`emit`, `topology.*`, `enrichment`,
//     `batch`, `ctx`).
//   - Provisioning scripts (`device.{get,set,fetch,...}`, `provision.*`).
//
// Optional fields (`get?`, `addTag?`, etc.) split which globals each
// subsystem exposes at runtime — calling `device.get(...)` from an
// enrichment script type-checks (it's optional) but throws at runtime.
// Per-source-type stricter declarations are a follow-up if the unified
// surface confuses operators.

declare global {
  // ───────────────────────────────────────────────────────────────────
  // Common: capped logger (both subsystems)
  // ───────────────────────────────────────────────────────────────────

  /**
   * Capture a diagnostic line. Capped at sandbox.maxLogEntries per script
   * execution (default 100); excess calls are silently dropped.
   */
  function log(level: "debug" | "info" | "warn" | "error", message: string): void;

  // ───────────────────────────────────────────────────────────────────
  // Common: device metadata
  // ───────────────────────────────────────────────────────────────────

  /** Device-scoped metadata + (provisioning-only) mutation helpers. */
  const device: DeviceGlobal;

  interface DeviceGlobal {
    /** Device UUID. */
    readonly id: string;
    /** OUI extracted from serial / MAC, e.g. "001E58". */
    readonly oui: string;
    readonly serialNumber?: string;
    readonly manufacturer?: string;
    readonly model?: string;
    readonly firmware?: string;
    readonly tags: ReadonlyArray<string>;
    /**
     * The device record's metadata as the run started: operator-assigned
     * facts (a service package, an OSS reference) and the identity keys
     * enrichment writes. Read-only; a PATCH on the device changes it.
     */
    readonly metadata: Readonly<Record<string, unknown>>;

    // ── Provisioning-only methods ─────────────────────────────────
    // These are injected into provisioning script VMs. Enrichment
    // scripts run in a VM that does NOT inject them — calling these
    // from an enrichment context throws a runtime ReferenceError. The
    // type-check declares them as required for provisioning ergonomics
    // (operator scripts shouldn't have to non-null-assert every call);
    // operators wiring enrichment scripts that reach for `device.set`
    // hit a runtime error, by design.

    /**
     * Three-tier overlay-aware lookup (raw cache → canonical resolver).
     * A search path filters instances the session already knows:
     * `get('Device.WiFi.SSID.[SSID=="guest"].Enable')` returns the
     * matched instance's leaf, and without a leaf the matched
     * instance's concrete path. Lowest instance wins; no match is null.
     *
     * A wildcard returns an object, empty when nothing matched, which
     * is truthy: check its keys, not the object. A canonical wildcard
     * keys on the captured index (`{"1": "HomeWiFi"}`), a raw one on
     * the full parameter path, the same shape `fetch` gives for the
     * same pattern.
     *
     * With `{ maxAge }`, a value this session's Inform carried (or an
     * earlier `fetch` in this evaluation) is returned from cache, and
     * anything else becomes a `fetch`: null now, the live value on the
     * replay pass. Freshness resolves per session, not per second, so
     * the number is not compared against anything yet and a larger
     * maxAge does not avoid the round trip. Not supported on wildcard
     * or search paths.
     */
    get(path: string, options?: { maxAge: number }): string | number | null | undefined;

    /**
     * `get` parsed as a number, null when the path is unknown or the
     * value is not numeric. Every parameter crosses the wire as a
     * string, so this is the read that saves a hand-rolled parseInt and
     * its null check at every numeric comparison.
     */
    getNumber(path: string, options?: { maxAge: number }): number | null;

    /**
     * `get` parsed as a boolean, null when the path is unknown or the
     * value is not one of TR-069's encodings. "0", "1", "true" and
     * "false" all answer, using the same vocabulary the converge layer
     * compares with, so a script and the diff cannot disagree about
     * what the device meant.
     */
    getBool(path: string, options?: { maxAge: number }): boolean | null;

    /**
     * Stage a desired-state SPV. Poisons the cache at `path` so subsequent
     * `device.get(path)` returns null until the CPE confirms.
     *
     * Numbers render as an operator would write them: an integral value
     * is an integer string whatever arithmetic produced it, and nothing
     * reaches the CPE in exponent notation.
     *
     * Whether to write is decided by comparing `value` with the device's
     * current value, which by default is the stored copy: it moves only
     * when something reads the device, so a change made in the CPE's own
     * GUI on a path no Inform carries goes unseen. With `{ maxAge }` the
     * path is read live first, on the same per-session terms as `get`,
     * batched with the pass's fetches into one round trip; the write is
     * sent only when the device differs. `{ maxAge: null }` opts out of
     * a `provision.defaults` that asked for it. A read the CPE faults
     * falls back to the stored copy. A credential that reads back empty
     * or masked is judged by what the device last acknowledged, so it is
     * written once, not every session.
     */
    set(path: string, value: string | number | boolean, options?: { maxAge: number | null }): void;

    /**
     * Register a path for live retrieval; returns null on first run,
     * the cached value on replay. The whole script re-runs from the top
     * once the answer arrives, so write for repetition. Fetches issued
     * in the same pass batch into ONE round trip to the CPE; a fetch
     * whose path depends on another fetch's answer costs a round trip
     * per level, which is the difference between a fast script and a
     * slow one. A path this evaluation already `set` answers with the
     * desired value, no round trip. Search paths read live: the
     * expression keys fetch as wildcards from the CPE and the filter
     * applies on replay, so
     * `fetch('Device.NAT.PortMapping.[ExternalPort==8080].InternalClient')`
     * answers from current device state.
     */
    fetch(path: string): string | number | null | undefined;

    /**
     * Declare that an instance matching the search expression must
     * exist with the given parameters, e.g.
     * `device.ensureObject('Device.WiFi.SSID.[SSID=="guest"]', { Enable: true })`.
     * The expression takes `==` terms joined by `&&`; its terms seed
     * the new instance when nothing matches, so identity is written
     * once. Matching instances get the params applied; a missing
     * instance is created (TR-069 AddObject / USP Add). The table path
     * may be device-native or a canonical object entry from the
     * device's mapping profile; match and param keys are always leaf
     * names relative to the instance.
     */
    ensureObject(searchPath: string, params?: Record<string, string | number | boolean>): void;

    /**
     * The credential the device logs into Herder's xmpp role with for
     * TR-069 Annex K connection requests, issued on first call and the
     * same on every call after. A rule writes it into the device's
     * `XMPP.Connection`. Null when the role running the script has no
     * credential store.
     */
    xmppCredential(): { username: string; password: string } | null;

    /**
     * The credential the device presents to Herder's HTTP bulk data
     * collector, issued on first call and the same on every call
     * after. A rule writes it wherever the reporter on the device
     * reads its collector from: a Bulk Data profile's `HTTP.Username`
     * and `HTTP.Password`, or the userinfo of a collector URL for an
     * agent that takes one. The password is URL safe. Null when the
     * role running the script has no credential store.
     */
    bulkDataCredential(): { username: string; password: string } | null;

    /**
     * The credential the ACS authenticates a connection request with,
     * issued on first call and the same on every call after. A rule
     * writes it into `canonical.mgmt.connection_request_username` and
     * `canonical.mgmt.connection_request_password`, and the task
     * worker reads the same row back, so nothing derives the pair
     * twice. A credential Herder adopted from another ACS is returned
     * as it stands and never replaced. Null when the role running the
     * script has no credential store.
     */
    connectionRequestCredential(): { username: string; password: string } | null;

    /**
     * Declare that every instance matching the search expression, or
     * the one concrete instance path, must not exist. Removing what is
     * already absent is a no-op. Deliberately asymmetric with
     * `ensureObject`: ensure converges on the lowest-numbered match,
     * remove deletes ALL matches, because "no such instance" is only
     * true when every one is gone.
     */
    removeObject(path: string): void;

    /**
     * Ask the CPE to reboot, after everything else this evaluation
     * stages. Service-interrupting, and the script re-runs on every
     * replay pass and again on every session, so the action is keyed on
     * its cause: `reason` names why the reboot is wanted, two causes are
     * two reboots, and one cause already carried out is not carried out
     * again for a day. Omitting it defaults to the rule name, which
     * bounds a script that forgets to a single reboot per rule per day
     * rather than one per session.
     *
     * On TR-069 the reason travels as the Reboot CommandKey, so the
     * CPE names it back in the following Inform.
     */
    reboot(options?: { reason?: string }): void;

    /**
     * Ask the device to observe a value again, for firmware that
     * honours a setting only when it changes rather than when it is
     * set. The value itself is unchanged and still declared with
     * `set`; this says the device is not acting on it.
     *
     * Writes are desired state, so `set(p, false)` then `set(p, true)`
     * in one run sends one write and the device never sees `false`.
     * That is right for configuration and wrong for the case where the
     * transition is the remediation: an NVG578LX that reports IPv6
     * enabled while IPv6 is down comes back only when the flag goes
     * off and on again.
     *
     * Takes a path or a list of them, because CPE trees do: a voice
     * line means the service, the profile and the line together, and
     * three separate calls could leave the service up with its line
     * down. The list goes down in the order given and comes back in
     * reverse.
     *
     * What "off" is comes from the mapping, not from here. A boolean
     * needs nothing; an enum declares `reapplyVia` on its mapping
     * entry, so a vendor whose line re-registers some other way
     * changes its config and not this script.
     *
     * Keyed on its cause exactly as `reboot` is, so a script that runs
     * every session does not bounce a subscriber every session.
     */
    reapply(paths: string | string[], options?: { reason?: string }): void;

    /** Factory reset, keyed on its cause exactly as `reboot` is. */
    factoryReset(options?: { reason?: string }): void;

    /**
     * Move the device to a firmware release. Names a version, never a
     * URL: which image this CPE needs is a question about this CPE, and
     * the firmware catalog answers it the same way it does for a
     * campaign, including the signed URL, the size and the checksum.
     *
     * A device already on the target release, or one no image in the
     * release applies to, is skipped rather than failed. `force` asks
     * for the transfer anyway. The cause defaults to the version, so
     * two rules asking for the same release produce one upgrade.
     */
    upgradeFirmware(
      version: string,
      options?: { reason?: string; delaySeconds?: number; force?: boolean },
    ): void;

    // ── Tag methods (both subsystems) ─────────────────────────────
    // Provisioning applies mutations after the rule run. Enrichment
    // (#714) stages them during the run and applies them only after
    // the run's telemetry rows are written; a failed script drops its
    // staged tags with its rows. hasTag is read-your-writes within a
    // run in both subsystems.

    hasTag(tag: string): boolean;
    addTag(tag: string): void;
    removeTag(tag: string): void;

    /**
     * Enrichment only. Stage an address the device reports as its
     * own, keyed by the parameter it was read from, for the devices
     * list's `address=` lookup. MAC, IPv4 and IPv6 are accepted in any
     * usual spelling and stored in one canonical form; a value that is
     * not an address, or is the zero MAC, unspecified, loopback,
     * link-local or multicast, is dropped as a guardrail error. An
     * empty value clears what the path reported before. Applied after
     * the run's rows are written; a failed script drops its staged
     * addresses. 32 per run.
     */
    addAddress(path: string, value: string): void;

    inGroup(path: string): boolean;
    listGroups(): string[];
    addToGroup(path: string): void;
    removeFromGroup(path: string): void;
  }

  // ───────────────────────────────────────────────────────────────────
  // Enrichment + provisioning: telemetry batch, per-rule operator config
  // ───────────────────────────────────────────────────────────────────

  /**
   * Telemetry batch globals — only populated for enrichment-script
   * executions. Provisioning scripts see this as undefined behaviour
   * (the global isn't injected); call sites that misuse it are caught
   * by the type-check when paired with the SDK contract.
   */
  const batch: BatchGlobal;

  interface BatchGlobal {
    /** Flat path → string-value map of every Inform parameter in this batch. */
    readonly params: Readonly<Record<string, string>>;

    /**
     * Wildcard expansion. Returns one entry per matched index, with
     * `$indexes` carrying the value of each `*` segment by name.
     *
     * Example: `batch.matches("Device.WiFi.AccessPoint.*.SSID")` yields
     * `{ $indexes: { AccessPoint: "1" }, SSID: "MyNet" }` per match.
     */
    matches(pattern: string): ReadonlyArray<MatchedEntry>;

    /**
     * Events the device reported in this message, with every argument
     * it sent. `path` is the object path followed by the event name,
     * e.g. `Device.WiFi.DataElements.DisassociationEvent.Disassociated!`.
     * Empty when the message carries none; a rule reading events lists
     * their paths in `triggerPaths`.
     */
    readonly events: ReadonlyArray<ReportedEvent>;
  }

  /** One event from `batch.events`. */
  interface ReportedEvent {
    readonly path: string;
    readonly args: Readonly<Record<string, string>>;
  }

  /** A single result from `batch.matches`. */
  interface MatchedEntry {
    /** Per-`*`-segment indexes keyed by the segment name. */
    readonly $indexes: Readonly<Record<string, string>>;
    /** Sibling fields at the matched path. */
    readonly [key: string]: string | Readonly<Record<string, string>>;
  }

  /**
   * Per-invocation context — operator-supplied per-rule config.
   * Injected for enrichment AND provisioning scripts, from one shared
   * builder, so a config read means the same thing on both surfaces.
   * One script, many rules, different parameters per rule: the rule's
   * YAML carries a free-form `config` block and the script reads it
   * here instead of being copied per cohort.
   */
  const ctx: CtxGlobal;

  interface CtxGlobal {
    /**
     * Operator-supplied per-rule parameters from the YAML's `config`
     * block. `null` when the rule omits a config block.
     */
    readonly config: Readonly<Record<string, unknown>> | null;

    /**
     * Read a config key with a default fallback. A missing key emits a
     * warning (enrichment warning / provisioning evaluation warning) so
     * typos surface in the editor preview instead of silently
     * defaulting. Cast the result to the shape the script expects:
     * `const pacing = ctx.configGet("informPacing", { base: 900, spread: 300 });`
     */
    configGet<T>(key: string, defaultValue: T): T;
  }

  // ───────────────────────────────────────────────────────────────────
  // Enrichment: emit a labeled-telemetry row
  // ───────────────────────────────────────────────────────────────────

  /**
   * Write one labeled-telemetry row. Three positional arguments:
   *   - `metric`: the row's metric name (`"wifi.client.rssi"`, etc).
   *   - `value`:  numeric for metrics, or `null` for presence rows.
   *   - `labels`: identity + property labels. Required (pass `{}` for
   *     unlabeled rows). Capped per emit by sandbox guardrails.
   *
   * The topology emit SDK below provides graph-specific helpers that
   * canonicalize MACs and stamp snapshot metadata; prefer those for
   * topology rows.
   */
  function emit(
    metric: string,
    value: number | string | null,
    labels: EmitLabels,
  ): void;

  /** Labels for `emit()`. Values may be `null` (omitted). */
  type EmitLabels = Record<string, string | number | boolean | null | undefined>;

  // ───────────────────────────────────────────────────────────────────
  // Enrichment: topology emit SDK (#490)
  // ───────────────────────────────────────────────────────────────────

  /**
   * Topology graph emit. Each call writes a labeled-telemetry row under
   * the `topology.*` namespace. The runtime stamps `snapshot_id` on
   * every emitted row so vanished entities don't ghost the API output.
   */
  const topology: TopologyGlobal;

  interface TopologyGlobal {
    /** Emit a node (gateway / extender / client). MAC fields canonicalize. */
    addNode(node: TopologyNode): void;

    /** Emit an edge between two nodes. parent/child must reference emitted nodes. */
    addEdge(edge: TopologyEdge): void;

    /**
     * Emit a numeric metric for one edge. `name` is appended to the
     * `topology.edge.` prefix (e.g. "rssi_dbm" → metric
     * "topology.edge.rssi_dbm").
     */
    addEdgeMetric(name: string, value: number, edge: { parent: string; child: string }): void;
  }

  /** A single node in the topology graph. Free-form properties allowed. */
  interface TopologyNode {
    /** Canonical MAC, lowercase colon-separated. */
    id: string;
    type: "gateway" | "extender" | "client" | "ssid" | "interface";
    /** Bind to a managed-device UUID when the node is itself a managed CPE. */
    managed_device_id?: string;

    hostname?: string;
    ipv4?: string;
    ipv6?: string;
    manufacturer?: string;
    model?: string;
    firmware?: string;
    serial?: string;
    /** Extender mesh-sync state; absent on gateway/client. */
    synced?: boolean;

    /** Vendor-extension scripts attach extra string properties here. */
    [property: string]: unknown;
  }

  /** A single edge in the topology graph. */
  interface TopologyEdge {
    /** Canonical MAC of the upstream node. */
    parent: string;
    /** Canonical MAC of the downstream node. */
    child: string;
    edge_type:
      | "wifi_2g"
      | "wifi_5g"
      | "wifi_6g"
      | "wifi_backhaul"
      | "ethernet"
      | "moca"
      | "other";
    /** BSSID the edge transits (per-radio identification). */
    bssid?: string;
  }

  // ───────────────────────────────────────────────────────────────────
  // Enrichment: experience score emit SDK (#714)
  // ───────────────────────────────────────────────────────────────────

  /**
   * Experience score emit. Each call writes one `experience.score`
   * labeled-telemetry row, value clamped to [0, 100].
   *
   * The hierarchy is two levels, expressed in labels:
   *   - `score.set("wifi", 74)` — the wifi dimension's score.
   *   - `score.set("wifi", 22, { component: "client_rssi" })` — a
   *     component score under wifi.
   *   - `score.set("overall", 41)` — the composite headline.
   *
   * Scripts own all aggregation (components → dimension → overall) with
   * weights from the rule's `config` block; read surfaces never derive
   * scores. Extra labels are bounded evidence (`worst_client_mac`,
   * `interface`, ...) — keep them low-cardinality.
   */
  const score: ScoreGlobal;

  interface ScoreGlobal {
    /**
     * Write one score row. `dimension` and `labels.component` must be
     * lowercase `[a-z0-9_]`, max 64 chars. Out-of-range values clamp
     * with an enrichment warning.
     */
    set(dimension: string, value: number, labels?: ScoreLabels): void;
  }

  /** Labels for `score.set()`. `dimension` is forbidden (it is the first argument). */
  type ScoreLabels = Record<string, string | number | boolean | null | undefined> & {
    component?: string;
  };

  // ───────────────────────────────────────────────────────────────────
  // Enrichment: warnings / control flow
  // ───────────────────────────────────────────────────────────────────

  const enrichment: EnrichmentGlobal;

  interface EnrichmentGlobal {
    /** Surface a warning to the operator preview / debug surface. */
    warn(message: string): void;
  }

  // ───────────────────────────────────────────────────────────────────
  // Provisioning: provision SDK
  // ───────────────────────────────────────────────────────────────────

  /** Provisioning-only globals — undefined for enrichment scripts. */
  const provision: ProvisionGlobal;

  interface ProvisionGlobal {
    log(message: string): void;
    warn(message: string): void;
    /** Skip the rule, clearing every desired/tag/group mutation it staged. */
    skip(reason: string): void;
    /**
     * Run a helper script from the same bundle, or a registered Go
     * extension (prefix `ext:`). A script target resolves beside the
     * calling script first and from the source root second, the same
     * order a rule's `script:` reference resolves in, so
     * `provision.run("lib/mgmt.ts", { informInterval: 900 })` finds the
     * helper sitting next to its caller.
     *
     * The helper runs against the same device context: what it sets,
     * tags or groups is staged on the caller's behalf. It returns its
     * last expression, which for the standard IIFE body is whatever the
     * function returns. Arguments arrive as `provision.args`. Both
     * directions cross as JSON, so functions and cyclic objects do not
     * survive; a value that cannot make the trip arrives as `null` and
     * the evaluation records a warning naming it.
     */
    run(target: string, ...args: unknown[]): unknown;

    /**
     * Defaults for the rest of this run of the rule's script, including
     * helpers it runs through `run`. `{ setMaxAge: 0 }` makes every
     * `device.set` without its own `maxAge` read its path live before
     * the write is judged. Off unless called; the line runs on every
     * evaluation, so it applies every time. Each fresh set can cost a
     * round trip to the CPE, which is what bounds a host's sessions.
     * Throws when called after a `device.set`, so a rule cannot judge
     * half its writes one way and half the other.
     */
    defaults(options: { setMaxAge?: number | null }): void;

    /**
     * What the caller passed to `provision.run`, empty for a rule's own
     * script. Cast each element to the shape the helper expects:
     * `const opts = provision.args[0] as { informInterval: number };`
     */
    readonly args: ReadonlyArray<unknown>;

    /**
     * One request to an operator-declared ExternalService, e.g.
     * `provision.call("oss-lookup", { path: "/subscriber/x" })`.
     * Herder makes the HTTP request from the platform, not the sandbox:
     * the URL, the credential and the timeout come from the service's
     * declaration and the deployment's environment, and the script sees
     * only the parsed response body.
     *
     * Returns the JSON body on success (a string for a non-JSON body),
     * or null with an evaluation warning on any failure: undeclared
     * service, missing credential, timeout, non-2xx, open circuit
     * breaker. Write the null check and the fallback; a dead OSS must
     * degrade the rule, not the session.
     *
     * Responses are cached per the declaration's cache block, which is
     * what makes calling at the top of a script safe: the replay loop
     * re-runs the script up to eight times per evaluation and every
     * pass after the first answers from cache.
     */
    call(
      service: string,
      options: {
        path: string;
        method?: string;
        query?: Record<string, string | number | boolean>;
        body?: unknown;
      },
    ): unknown;
    readonly rule: { readonly name: string; readonly priority: number };
    /** Operator-supplied template payloads, keyed by template name. */
    readonly templates: Readonly<Record<string, unknown>>;
  }

  // ───────────────────────────────────────────────────────────────────
  // Actions: normalizer SDK
  // ───────────────────────────────────────────────────────────────────

  /**
   * Action-normalizer-only globals — undefined for every other script
   * surface.
   *
   * A normalizer is pure: it receives the parameters the engine already
   * collected from the device and returns the capability's result shape.
   * There is deliberately no way to read or write the device from here.
   * Orchestration is declarative in the profile's steps precisely so
   * this sandbox never needs blocking I/O.
   */
  const action: ActionGlobal;

  interface ActionGlobal {
    /** The capability that was requested, e.g. "speedtest". */
    readonly capability: string;
    /** The ActionProfile that ran, i.e. which implementation this is. */
    readonly profile: string;
    /** This run's id — the ref tag profiles stitch into test URLs. */
    readonly runId: string;
    /**
     * Every parameter named by a step's `collect`, keyed by the raw path
     * the device reported (a canonical name in `collect` still comes
     * back under the device's own path). Missing values are absent
     * rather than empty, so check before converting.
     *
     * The engine's own bookkeeping lands here too, one key per step:
     * `error.<step>` (the message of a failed optional step),
     * `failure.<step>` (`fault`, `unreachable` or `error`),
     * `skipped.<step>` (`unreachable` once an earlier optional step
     * found nobody home, `no_profile` when a `run` step had no
     * implementation for this device) and `result.<step>` (a `run`
     * step's normalized result as JSON text). A capability run as a
     * step writes its keys under `<step>.<its step>`.
     */
    readonly params: Readonly<Record<string, string>>;
    /**
     * The caller's per-run inputs, validated against the profile's
     * declaration with defaults applied. The host a ping was aimed at
     * belongs in its result. Always present; an input the profile does
     * not declare is never here.
     */
    readonly inputs: Readonly<Record<string, string>>;
    /**
     * The normalized result of every capability this profile ran as a
     * step (`run: ping`), keyed by the step name, already parsed. `{}`
     * when the profile ran none. A capability running inside another
     * never sees its parent's results.
     */
    readonly results: Readonly<Record<string, unknown>>;
    /**
     * The device record's read-only facts, the same shape the `device`
     * global carries on every other script surface, without its
     * mutators. Under `action` rather than at the top level so a
     * normalizer's type-check cannot offer it `device.set`.
     */
    readonly device: ActionDevice;
    /**
     * What the platform knew about the device before this run took
     * its readings, from its own tables: last contact, presence,
     * events, faults and score over the profile's `context.window`
     * (a week by default). Every section is present; a section the
     * deployment cannot fill is empty or null, never absent.
     */
    readonly context: ActionContext;
  }

  interface ActionDevice {
    readonly id: string;
    readonly oui: string;
    readonly serialNumber: string;
    readonly manufacturer?: string;
    readonly model?: string;
    readonly firmware?: string;
    readonly tags: ReadonlyArray<string>;
    readonly metadata: Readonly<Record<string, unknown>>;
  }

  interface ActionContext {
    /** How far back events and faults were read, in seconds. */
    readonly windowSeconds: number;
    /** RFC 3339 timestamps, null when the device has never done the thing. */
    readonly contact: {
      readonly lastInform: string | null;
      readonly lastBoot: string | null;
      readonly sessionSince: string | null;
    };
    /** null when the device has never been marked silent, which reads as heard. */
    readonly presence: { readonly state: "silent" | "heard"; readonly since: string } | null;
    /**
     * Newest first, at most 50. `kind` is `silent`, `heard`, `reboot` or
     * `firmware_changed`; `detail` is the event's own body (a reboot's
     * `cause` is `requested` or `spontaneous`, a firmware change carries
     * `from` and `to`).
     */
    readonly events: ReadonlyArray<{
      readonly kind: string;
      readonly at: string;
      readonly detail: Readonly<Record<string, unknown>>;
    }>;
    /** The count in the window, and the newest ten. */
    readonly faults: {
      readonly count: number;
      readonly recent: ReadonlyArray<{
        readonly at: string;
        readonly source: string;
        readonly code: string;
        readonly message: string;
      }>;
    };
    /** null when no scoring rule has scored the device. */
    readonly score: {
      readonly score: number | null;
      readonly prev: number | null;
      readonly delta: number | null;
      readonly worstDimension: string | null;
      readonly worstScore: number | null;
      readonly dimensions: Readonly<Record<string, number>>;
      readonly scoredAt: string | null;
    } | null;
  }

  /**
   * Emit the normalized result. Call once. Returning an object from the
   * script works too, for a normalizer short enough to be one
   * expression.
   */
  function result(value: unknown): void;
}

// `export {}` is required so this file is treated as a module — without
// it, the `declare global` block is interpreted as a script and the
// declarations leak into every other file that doesn't have a clean
// scope.
export {};
