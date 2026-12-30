"use strict";
(() => {
  // src/modules/core/compute-policy.ts
  var COMPUTE_POLICY_VERSION = 1;
  var COST_HEURISTIC_VERSION = "carp-cost-v1";
  var DECISION_VERSION = 1;
  var RECEIPT_VERSION = 1;
  var DEFAULT_COMPUTE_POLICY = Object.freeze({
    version: COMPUTE_POLICY_VERSION,
    enabled: false,
    mode: "server-preferred",
    allowRemux: true,
    allowServerQueue: true,
    automaticUpload: false
  });
  var MODES = ["client-preferred", "adaptive", "server-preferred"];
  function resolveComputePolicy(raw) {
    if (raw === void 0 || raw === null)
      return { settings: DEFAULT_COMPUTE_POLICY, source: "default", warnings: [] };
    if (typeof raw !== "object" || Array.isArray(raw))
      return {
        settings: DEFAULT_COMPUTE_POLICY,
        source: "default",
        warnings: ["compute_policy_not_an_object"]
      };
    const record = raw;
    const warnings = [];
    if (record.version !== void 0 && record.version !== COMPUTE_POLICY_VERSION) {
      warnings.push("compute_policy_version_unsupported");
      return { settings: DEFAULT_COMPUTE_POLICY, source: "default", warnings };
    }
    const mode = typeof record.mode === "string" && MODES.includes(record.mode) ? record.mode : DEFAULT_COMPUTE_POLICY.mode;
    if (record.mode !== void 0 && mode !== record.mode)
      warnings.push("compute_policy_mode_invalid");
    if (record.automaticUpload === true) warnings.push("compute_policy_automatic_upload_refused");
    return {
      settings: {
        version: COMPUTE_POLICY_VERSION,
        enabled: record.enabled === true,
        mode,
        allowRemux: record.allowRemux !== false,
        allowServerQueue: record.allowServerQueue !== false,
        automaticUpload: false
      },
      source: "provided",
      warnings
    };
  }
  function canonicalStringify(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
    if (value && typeof value === "object") {
      return `{${Object.entries(value).filter(([, v]) => v !== void 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
  }
  var SHA256_K = [
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ];
  function sha256Hex(input) {
    const bytes = [];
    for (let i = 0; i < input.length; i++) {
      let code = input.charCodeAt(i);
      if (code < 128) bytes.push(code);
      else if (code < 2048) bytes.push(192 | code >> 6, 128 | code & 63);
      else if (code >= 55296 && code <= 56319 && i + 1 < input.length) {
        const next = input.charCodeAt(++i);
        code = 65536 + ((code - 55296) * 1024 + (next - 56320));
        bytes.push(
          240 | code >> 18,
          128 | code >> 12 & 63,
          128 | code >> 6 & 63,
          128 | code & 63
        );
      } else bytes.push(224 | code >> 12, 128 | code >> 6 & 63, 128 | code & 63);
    }
    const bitLength = bytes.length * 8;
    bytes.push(128);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push(0, 0, 0, 0);
    bytes.push(
      bitLength >>> 24 & 255,
      bitLength >>> 16 & 255,
      bitLength >>> 8 & 255,
      bitLength & 255
    );
    let h0 = 1779033703, h1 = 3144134277, h2 = 1013904242, h3 = 2773480762;
    let h4 = 1359893119, h5 = 2600822924, h6 = 528734635, h7 = 1541459225;
    const w = new Array(64);
    const rotr = (x, n) => x >>> n | x << 32 - n;
    for (let block = 0; block < bytes.length; block += 64) {
      for (let t = 0; t < 16; t++) {
        const i = block + t * 4;
        w[t] = (bytes[i] << 24 | bytes[i + 1] << 16 | bytes[i + 2] << 8 | bytes[i + 3]) >>> 0;
      }
      for (let t = 16; t < 64; t++) {
        const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ w[t - 15] >>> 3;
        const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ w[t - 2] >>> 10;
        w[t] = w[t - 16] + s0 + w[t - 7] + s1 >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let t = 0; t < 64; t++) {
        const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = e & f ^ ~e & g;
        const temp1 = h + s1 + ch + SHA256_K[t] + w[t] >>> 0;
        const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = a & b ^ a & c ^ b & c;
        const temp2 = s0 + maj >>> 0;
        h = g;
        g = f;
        f = e;
        e = d + temp1 >>> 0;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2 >>> 0;
      }
      h0 = h0 + a >>> 0;
      h1 = h1 + b >>> 0;
      h2 = h2 + c >>> 0;
      h3 = h3 + d >>> 0;
      h4 = h4 + e >>> 0;
      h5 = h5 + f >>> 0;
      h6 = h6 + g >>> 0;
      h7 = h7 + h >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, "0")).join("");
  }
  function computeWorkFingerprint(spec2) {
    return sha256Hex(
      canonicalStringify({
        specVersion: spec2.specVersion,
        siteId: spec2.siteId,
        sourceDigest: spec2.source.digest,
        recipeId: spec2.recipe.id,
        recipeVersion: spec2.recipe.version,
        normalizedRecipe: spec2.recipe.normalized,
        outputProfile: spec2.recipe.outputProfile,
        engineVersion: spec2.engineVersion ?? null
      })
    );
  }
  function estimateCost(spec2) {
    const { source, budgetHints } = spec2;
    const pixels = source.width !== void 0 && source.height !== void 0 ? source.width * source.height : null;
    const frames = source.frames ?? (source.durationSeconds !== void 0 ? Math.round(source.durationSeconds * 30) : null);
    const framesAreAssumed = source.frames === void 0 && frames !== null;
    const estimatedCpuMs = pixels !== null && frames !== null ? Math.round(pixels / 1e3 * frames * 1.5) : null;
    const known = source.bytes !== void 0 && pixels !== null && frames !== null && !framesAreAssumed;
    return {
      heuristicVersion: COST_HEURISTIC_VERSION,
      bytes: source.bytes ?? null,
      durationSeconds: source.durationSeconds ?? null,
      frames,
      pixels,
      channels: source.channels ?? null,
      storageBytes: source.bytes ?? null,
      tempBytes: source.bytes !== void 0 ? source.bytes * 2 : null,
      estimatedCpuMs,
      estimatedRamBytes: pixels !== null ? pixels * 4 * 2 : null,
      confidence: known ? "heuristic" : "unknown",
      bounded: (source.bytes !== void 0 || budgetHints?.capBytes !== void 0) && (source.durationSeconds !== void 0 || budgetHints?.capDurationSeconds !== void 0),
      upperBoundBytes: budgetHints?.capBytes ?? source.bytes ?? null,
      upperBoundDurationSeconds: budgetHints?.capDurationSeconds ?? source.durationSeconds ?? null
    };
  }
  function makeReceipt(spec2, decision, verification = { status: "not-applicable", provenance: null }, failure = null) {
    return {
      receiptVersion: RECEIPT_VERSION,
      fingerprint: decision.fingerprint,
      siteId: spec2.siteId,
      operation: spec2.operation,
      executor: decision.executor,
      outcome: decision.outcome,
      reasonCodes: decision.reasonCodes,
      attemptId: decision.attemptId,
      fencingToken: decision.fencingToken,
      verification,
      failure,
      cost: decision.cost
    };
  }
  function selectExecution(spec2, policy, context) {
    const fingerprint = computeWorkFingerprint(spec2);
    const cost = estimateCost(spec2);
    const reasons = [];
    const base = {
      decisionVersion: DECISION_VERSION,
      fingerprint,
      cost,
      recipeId: spec2.recipe.id,
      recipeVersion: spec2.recipe.version,
      outputProfile: spec2.recipe.outputProfile,
      normalizedRecipe: spec2.recipe.normalized,
      attemptId: spec2.attempt.attemptId,
      fencingToken: spec2.attempt.fencingToken ?? null
    };
    const decide = (executor, outcome, alternatives2, legacy, explanation) => ({
      ...base,
      executor,
      outcome,
      reasonCodes: [...reasons],
      alternatives: alternatives2,
      legacy,
      explanation
    });
    if (spec2.cancelled) {
      reasons.push("cancelled");
      return decide("none", "rejected", [], false, "Work was cancelled before selection.");
    }
    if (spec2.siteId !== context.siteId) {
      reasons.push("site_mismatch");
      return decide("none", "rejected", [], false, "WorkSpec site does not match the decision site.");
    }
    const serverOnly = spec2.serverOnly === true || spec2.requiresAlwaysOn === true;
    if (serverOnly) reasons.push("server_only_work");
    const serverAvailable = policy.settings.allowServerQueue && context.serverEnabled && context.serverWorker?.present === true && context.serverWorker.healthy && context.serverWorker.admitted && !context.offline;
    const serverAlternatives = serverAvailable ? ["server-queued"] : [];
    const artifact = context.existingArtifact;
    if (artifact && !spec2.force) {
      if (artifact.present && artifact.verified && artifact.fresh && artifact.outputValid && artifact.siteId === spec2.siteId && artifact.fingerprint === fingerprint) {
        reasons.push("existing_verified_artifact");
        return decide(
          "existing-artifact",
          "selected",
          [],
          false,
          "A verified matching artifact already exists."
        );
      }
      if (artifact.present && artifact.siteId !== spec2.siteId) reasons.push("artifact_site_mismatch");
      else if (artifact.present && !artifact.fresh) reasons.push("stale_artifact");
      else if (artifact.present && artifact.fingerprint !== fingerprint)
        reasons.push("source_or_profile_mismatch");
      else if (artifact.present && !artifact.outputValid) reasons.push("artifact_output_invalid");
      else if (artifact.present && !artifact.verified) reasons.push("artifact_unverified");
    }
    if (spec2.force) reasons.push("forced_fresh_execution");
    if (!policy.settings.enabled || !context.optedIn) {
      reasons.push(policy.settings.enabled ? "not_opted_in" : "policy_disabled");
      if (context.serverEnabled && !context.offline && context.serverWorker?.present) {
        return decide(
          "server-queued",
          "selected",
          [],
          true,
          "Compute policy is off for this installation; using the pre-CARP server path."
        );
      }
      reasons.push("no_server_worker");
      return decide(
        "none",
        "deferred",
        [],
        true,
        "Compute policy is off and no server worker is available; work is deferred on the pre-CARP path."
      );
    }
    const clientEligible = () => {
      if (serverOnly) return { ok: false, why: "server_only_never_client" };
      if (!context.client?.present) return { ok: false, why: "no_client_present" };
      if (!context.client.hasSource) return { ok: false, why: "client_lacks_source" };
      if (!context.client.authorized) return { ok: false, why: "client_not_authorized" };
      if (!context.client.verifiedCompatible) {
        return {
          ok: false,
          why: context.client.capabilityHint ? "client_capability_unverified_hint_only" : "client_unsupported"
        };
      }
      return { ok: true };
    };
    const remuxEligible = () => policy.settings.allowRemux && context.remux?.eligible === true && !spec2.force;
    if (spec2.explicitTarget) {
      if (spec2.explicitTarget === "reuse") {
        reasons.push("explicit_target_restricted");
        return decide(
          "none",
          "deferred",
          ["remux", "client", ...serverAlternatives],
          false,
          "Reuse was requested but no verified matching artifact exists."
        );
      }
      if (spec2.explicitTarget === "remux") {
        if (remuxEligible() && serverAvailable) {
          reasons.push("explicit_target_remux", "remux_eligible");
          return decide("remux", "selected", [], false, "Explicit remux target is eligible.");
        }
        reasons.push("explicit_target_restricted");
        return decide(
          "none",
          "deferred",
          [...serverAlternatives, "client"],
          false,
          "Explicit remux target is not eligible or no admitted server worker is available."
        );
      }
      if (spec2.explicitTarget === "client") {
        const check2 = clientEligible();
        if (check2.ok) {
          reasons.push("explicit_target_client");
          return decide(
            "client",
            "selected",
            [],
            false,
            "Explicit client target is present, authorized and verified compatible."
          );
        }
        reasons.push("explicit_target_restricted", check2.why);
        return decide(
          "none",
          "deferred",
          serverAlternatives,
          false,
          "Explicit client target is restricted; no silent reroute was made."
        );
      }
      if (spec2.source.localOnly && context.uploadConsent !== true) {
        reasons.push("upload_not_authorized");
        return decide(
          "none",
          "deferred",
          ["client"],
          false,
          "Server target for a local-only source requires explicit upload consent, which was not given."
        );
      }
      if (serverAvailable) {
        reasons.push("explicit_target_server");
        return decide("server-queued", "selected", [], false, "Explicit server target selected.");
      }
      reasons.push("no_server_worker");
      return decide(
        "none",
        "deferred",
        ["client"],
        false,
        "Explicit server target is unavailable (worker missing, unhealthy, not admitted, disabled or offline)."
      );
    }
    if (remuxEligible()) {
      if (serverAvailable) {
        reasons.push("remux_eligible");
        return decide(
          "remux",
          "selected",
          [],
          false,
          "Source is strictly eligible for streamcopy/remux."
        );
      }
      reasons.push("remux_eligible_no_server_worker");
    } else if (context.remux?.eligible && spec2.force) {
    } else if (policy.settings.allowRemux && context.remux && !context.remux.eligible) {
      reasons.push("remux_ineligible");
    }
    const modeAllowsClient = policy.settings.mode === "client-preferred" || policy.settings.mode === "adaptive";
    if (modeAllowsClient) {
      const check2 = clientEligible();
      if (check2.ok) {
        reasons.push("client_preferred_and_capable");
        return decide(
          "client",
          "selected",
          serverAlternatives,
          false,
          "A present, authorized, verified-compatible client is preferred under the active policy mode."
        );
      }
      reasons.push(check2.why);
    } else {
      reasons.push("mode_server_preferred");
    }
    if (spec2.source.localOnly && context.uploadConsent !== true) {
      reasons.push("upload_not_authorized");
      return decide(
        "none",
        "deferred",
        ["client"],
        false,
        "Source is local-only and no upload consent was given; server execution would require an upload."
      );
    }
    if (serverAvailable) {
      reasons.push("server_worker_admitted");
      return decide(
        "server-queued",
        "selected",
        [],
        false,
        "A healthy, admitted server worker is available."
      );
    }
    if (!context.serverEnabled || !policy.settings.allowServerQueue) reasons.push("server_disabled");
    else if (context.offline) reasons.push("offline");
    else if (!context.serverWorker?.present) reasons.push("no_server_worker");
    else if (!context.serverWorker.healthy) reasons.push("server_worker_unhealthy");
    else if (!context.serverWorker.admitted) reasons.push("server_worker_not_admitted");
    const alternatives = [];
    if (context.client?.present && !serverOnly) alternatives.push("client");
    if (!context.offline) alternatives.push("server-queued");
    reasons.push("deferred_no_executor");
    return decide(
      "none",
      "deferred",
      alternatives,
      false,
      "No executor is currently available; work is deferred with alternatives."
    );
  }

  // src/modules/creator-studio/carp/browser-execution.ts
  var failureReceipt = (spec2, decision, code, reason) => makeReceipt(spec2, decision, { status: "unverified", provenance: "client" }, { code, reason });
  async function runBrowserWork(args) {
    const { spec: spec2, policy, context, journal, executor, now: now2 } = args;
    const fingerprint = computeWorkFingerprint(spec2);
    const decision = selectExecution(spec2, policy, context);
    await journal.appendSpec(spec2, fingerprint, now2());
    await journal.appendDecision(decision, now2());
    if (decision.executor !== "client" || decision.outcome !== "selected") {
      const receipt = makeReceipt(spec2, decision);
      await journal.appendReceipt(receipt, now2());
      return { decision, receipt };
    }
    try {
      const clientResult = await executor.execute(spec2, decision, async (note, data) => {
        await journal.appendProgress(fingerprint, decision.attemptId, note, now2(), data);
      });
      const receipt = makeReceipt(spec2, decision, {
        status: "unverified",
        provenance: "client"
      });
      await journal.appendProgress(
        fingerprint,
        decision.attemptId,
        "client-execution-complete",
        now2(),
        {
          outputDigest: clientResult.outputDigest,
          bytes: clientResult.bytes,
          ...clientResult.measurements ?? {}
        }
      );
      await journal.appendReceipt(receipt, now2());
      return { decision, receipt, clientResult };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const receipt = failureReceipt(spec2, decision, "client_execution_failed", reason);
      await journal.appendReceipt(receipt, now2());
      return { decision, receipt };
    }
  }

  // src/modules/creator-studio/carp/execution-worker.ts
  var WorkerClientExecutor = class {
    constructor(createWorker) {
      this.createWorker = createWorker;
    }
    createWorker;
    async execute(spec2, _decision, onProgress) {
      const normalized = spec2.recipe.normalized;
      const config = {
        codec: typeof normalized.codec === "string" ? normalized.codec : "avc1.640028",
        width: spec2.source.width ?? 1280,
        height: spec2.source.height ?? 720,
        framerate: 30,
        bitrate: typeof normalized.bitrate === "number" ? normalized.bitrate : 25e5,
        avc: { format: "avc" }
      };
      const frames = spec2.source.frames ?? 90;
      await onProgress("client-execution-started", { frames });
      const worker = this.createWorker();
      try {
        const message = await new Promise((resolve, reject) => {
          worker.onmessage = (event) => {
            const data = event.data;
            if (data.type === "encoded") resolve(event.data);
            else reject(new Error(data.error ?? `worker message: ${data.type}`));
          };
          worker.onerror = (event) => reject(new Error(event.message ?? "worker error"));
          worker.postMessage({ type: "run", config, frames });
        });
        if (message.wasCancelled) throw new Error("client execution cancelled");
        if (message.errors > 0) throw new Error(`encoder reported ${message.errors} error(s)`);
        return {
          outputDigest: message.outputDigest,
          bytes: message.totalBytes,
          measurements: {
            wallMs: message.wallMs,
            chunkCount: message.chunkCount,
            queueHighWater: message.queueHighWater,
            framesClosed: message.framesClosed
          }
        };
      } finally {
        worker.terminate();
      }
    }
  };

  // src/modules/creator-studio/carp/probe.ts
  var supportedOrFalse = async (check2) => {
    if (!check2) return false;
    try {
      return (await check2).supported === true;
    } catch {
      return false;
    }
  };
  async function probeCapabilities(configs, surface = globalThis) {
    const nav = surface.navigator;
    const supported = {};
    if (configs.videoEncode) {
      supported.videoEncode = await supportedOrFalse(
        surface.VideoEncoder?.isConfigSupported(configs.videoEncode)
      );
    }
    if (configs.videoDecode) {
      supported.videoDecode = await supportedOrFalse(
        surface.VideoDecoder?.isConfigSupported(configs.videoDecode)
      );
    }
    if (configs.audioEncode) {
      supported.audioEncode = await supportedOrFalse(
        surface.AudioEncoder?.isConfigSupported(configs.audioEncode)
      );
    }
    const probed = Object.values(supported);
    return {
      capabilityHint: probed.length > 0 && probed.every(Boolean),
      environment: {
        secureContext: surface.isSecureContext === true,
        hasVideoEncoder: typeof surface.VideoEncoder !== "undefined",
        hasVideoDecoder: typeof surface.VideoDecoder !== "undefined",
        hasAudioEncoder: typeof surface.AudioEncoder !== "undefined",
        hasWorker: typeof surface.Worker !== "undefined",
        hasOPFS: typeof nav?.storage?.getDirectory === "function",
        hardwareConcurrency: nav?.hardwareConcurrency ?? null
      },
      supported
    };
  }

  // src/modules/creator-studio/carp/work-journal.ts
  var parseEntries = (lines) => {
    const entries = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && (parsed.kind === "spec" || parsed.kind === "decision" || parsed.kind === "progress" || parsed.kind === "receipt") && typeof parsed.seq === "number") {
          entries.push(parsed);
        }
      } catch {
      }
    }
    return entries.sort((a, b) => a.seq - b.seq);
  };
  var reconstructJournalState = (entries) => {
    const specs = /* @__PURE__ */ new Map();
    const decisions = /* @__PURE__ */ new Map();
    const receipts = [];
    const receipted = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      if (entry.kind === "spec") specs.set(entry.fingerprint, entry.spec);
      if (entry.kind === "decision") decisions.set(entry.fingerprint, entry.decision);
      if (entry.kind === "receipt") {
        receipts.push(entry.receipt);
        receipted.add(entry.fingerprint);
      }
    }
    const pending = [];
    for (const [fingerprint, spec2] of specs) {
      const decision = decisions.get(fingerprint);
      if (decision && !receipted.has(fingerprint)) pending.push({ spec: spec2, decision });
    }
    return {
      entries,
      receipts,
      pending,
      lastSeq: entries.length ? entries[entries.length - 1].seq : 0
    };
  };
  var WorkJournal = class _WorkJournal {
    constructor(storage, nextSeq) {
      this.storage = storage;
      this.nextSeq = nextSeq;
    }
    storage;
    nextSeq;
    /** Open a journal over existing storage, replaying what is there. */
    static async open(storage) {
      const state = reconstructJournalState(parseEntries(await storage.readLines()));
      return { journal: new _WorkJournal(storage, state.lastSeq + 1), state };
    }
    async append(entry) {
      const full = { ...entry, seq: this.nextSeq };
      this.nextSeq += 1;
      await this.storage.appendLine(JSON.stringify(full));
      return full;
    }
    appendSpec(spec2, fingerprint, at) {
      return this.append({
        kind: "spec",
        at,
        fingerprint,
        attemptId: spec2.attempt.attemptId,
        spec: spec2
      });
    }
    appendDecision(decision, at) {
      return this.append({
        kind: "decision",
        at,
        fingerprint: decision.fingerprint,
        attemptId: decision.attemptId,
        decision
      });
    }
    appendProgress(fingerprint, attemptId, note, at, data) {
      return this.append({ kind: "progress", at, fingerprint, attemptId, note, data });
    }
    /**
     * Journal a receipt. Client-side code must never record a receipt
     * as `verified`: verification is a server act (CARP-01 ADR §6.1/§6.6).
     * A `verified` receipt passed here is downgraded to `unverified`
     * with its provenance preserved, so the journal can never be used
     * to launder a client result into a verified one.
     */
    appendReceipt(receipt, at) {
      const safe = receipt.verification.status === "verified" ? {
        ...receipt,
        verification: {
          status: "unverified",
          provenance: receipt.verification.provenance ?? "client"
        }
      } : receipt;
      return this.append({
        kind: "receipt",
        at,
        fingerprint: safe.fingerprint,
        attemptId: safe.attemptId,
        receipt: safe
      });
    }
    /** Re-read the whole journal and reconstruct current state. */
    async state() {
      return reconstructJournalState(parseEntries(await this.storage.readLines()));
    }
  };

  // src/modules/creator-studio/carp/work-journal-opfs.ts
  var JOURNAL_DIRECTORY = "carp-work-journal";
  var JOURNAL_FILE = "journal.ndjson";
  var journalFile = async (create) => {
    const storage = navigator.storage;
    const root = await storage.getDirectory();
    const directory = await root.getDirectoryHandle(JOURNAL_DIRECTORY, { create });
    return directory.getFileHandle(JOURNAL_FILE, { create });
  };
  var OpfsWorkJournalStorage = class {
    async appendLine(line) {
      const handle = await journalFile(true);
      const file = await handle.getFile();
      const writable = await handle.createWritable({ keepExistingData: true });
      await writable.seek(file.size);
      await writable.write(`${line}
`);
      await writable.close();
    }
    async readLines() {
      try {
        const handle = await journalFile(false);
        const file = await handle.getFile();
        const text = await file.text();
        return text.split("\n");
      } catch {
        return [];
      }
    }
  };

  // tests/carp/proofs/carp05b/proof-main.ts
  var result = {
    pass: "tests/carp/proofs/carp05b",
    environment: {},
    probe: null,
    run: {},
    resume: {},
    checks: {},
    failures: [],
    done: false
  };
  window.__CARP05B__ = result;
  var check = (name, ok, detail) => {
    result.checks[name] = ok;
    if (!ok) result.failures.push(detail ?? name);
  };
  var AVC = {
    codec: "avc1.640028",
    width: 1280,
    height: 720,
    framerate: 30,
    bitrate: 25e5,
    avc: { format: "avc" }
  };
  var spec = (attemptId, digest) => ({
    specVersion: 1,
    operation: "creator-studio.export",
    siteId: "site-proof",
    projectId: "project-proof",
    source: {
      digest,
      bytes: 48e5,
      durationSeconds: 3,
      width: 1280,
      height: 720,
      frames: 90,
      channels: 2
    },
    recipe: {
      id: "web-video-v1",
      version: 2,
      normalized: { codec: "avc1.640028", bitrate: 25e5, quality: 23 },
      outputProfile: "web-baseline"
    },
    engineVersion: "carp-client-1",
    attempt: { attemptId, fencingToken: `fence-${attemptId}` }
  });
  var now = () => (/* @__PURE__ */ new Date()).toISOString();
  async function main() {
    result.environment = {
      userAgent: navigator.userAgent,
      secureContext: window.isSecureContext
    };
    const probe = await probeCapabilities({ videoEncode: AVC });
    result.probe = probe;
    check("probe-video-encode-supported", probe.supported.videoEncode === true);
    const policy = resolveComputePolicy({ version: 1, enabled: true, mode: "client-preferred" });
    const context = {
      siteId: "site-proof",
      deploymentProfile: "Standard",
      optedIn: true,
      client: {
        present: true,
        hasSource: true,
        capabilityHint: probe.capabilityHint,
        // Harness-supplied stand-ins for the server-side facts, labelled
        // in the receipt output. The contract still makes the decision.
        verifiedCompatible: probe.supported.videoEncode === true,
        authorized: true
      },
      serverWorker: { present: false, healthy: false, admitted: false },
      serverEnabled: true,
      offline: false
    };
    const storage = new OpfsWorkJournalStorage();
    const { journal } = await WorkJournal.open(storage);
    const executor = new WorkerClientExecutor(() => new Worker("./proof-worker.js"));
    const workSpec = spec("attempt-proof-1", "sha256:" + "a".repeat(64));
    const outcome = await runBrowserWork({
      spec: workSpec,
      policy,
      context,
      journal,
      executor,
      now
    });
    result.run = {
      executor: outcome.decision.executor,
      outcome: outcome.decision.outcome,
      reasonCodes: outcome.decision.reasonCodes,
      clientResult: outcome.clientResult ?? null,
      receiptVerification: outcome.receipt.verification,
      receiptFailure: outcome.receipt.failure
    };
    check("decision-selected-client", outcome.decision.executor === "client");
    check("client-execution-produced-output", !!outcome.clientResult);
    check("receipt-journaled-unverified", outcome.receipt.verification.status === "unverified");
    const afterRun = await journal.state();
    check("journal-has-one-receipt", afterRun.receipts.length === 1);
    check("journal-no-pending-after-run", afterRun.pending.length === 0);
    const orphan = spec("attempt-proof-2", "sha256:" + "b".repeat(64));
    const orphanFingerprint = computeWorkFingerprint(orphan);
    const orphanDecision = selectExecution(orphan, policy, context);
    await journal.appendSpec(orphan, orphanFingerprint, now());
    await journal.appendDecision(orphanDecision, now());
    const reopened = await WorkJournal.open(storage);
    result.resume = {
      pendingCount: reopened.state.pending.length,
      pendingFingerprint: reopened.state.pending[0]?.decision.fingerprint ?? null,
      expectedFingerprint: orphanFingerprint,
      totalEntries: reopened.state.entries.length
    };
    check(
      "resume-reconstructs-pending-from-opfs",
      reopened.state.pending.length === 1 && reopened.state.pending[0].decision.fingerprint === orphanFingerprint
    );
  }
  main().catch((error) => {
    result.failures.push(error instanceof Error ? error.message : String(error));
  }).finally(() => {
    result.done = true;
    const out = document.querySelector("#out");
    if (out) out.textContent = JSON.stringify(result, null, 2);
  });
})();
