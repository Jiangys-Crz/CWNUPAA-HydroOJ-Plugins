var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __decorateClass = (decorators, target, key, kind) => {
  var result = kind > 1 ? void 0 : kind ? __getOwnPropDesc(target, key) : target;
  for (var i = decorators.length - 1, decorator; i >= 0; i--)
    if (decorator = decorators[i])
      result = (kind ? decorator(target, key, result) : decorator(result)) || result;
  if (kind && result) __defProp(target, key, result);
  return result;
};

// plugins/contest-code-check/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  Config: () => Config,
  apply: () => apply
});
module.exports = __toCommonJS(plugin_exports);
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_node_path2 = __toESM(require("node:path"));
var import_hydrooj = require("hydrooj");

// plugins/contest-code-check/lib/engine.ts
var import_promises = require("node:fs/promises");
var import_node_path = __toESM(require("node:path"));
var import_node_worker_threads = require("node:worker_threads");
function languageFor(lang) {
  const name = lang.toLowerCase();
  const language = (id, suffix) => ({ id, suffix, family: ["c", "cpp"].includes(id) ? "c-cpp" : id });
  if (/^(cpp|c\+\+|g\+\+|cc)([.\d-]|$)/.test(name)) return language("cpp", "cpp");
  if (/^c([.\d-]|$)/.test(name)) return language("c", "c");
  if (/^(python|py|pypy)([.\d-]|$)/.test(name)) return language("python3", "py");
  if (/^java([.\d-]|$)/.test(name)) return language("java", "java");
  if (/^(javascript|js|node)([.\d-]|$)/.test(name)) return language("javascript", "js");
  if (/^(typescript|ts)([.\d-]|$)/.test(name)) return language("typescript", "ts");
  if (/^(go|golang)([.\d-]|$)/.test(name)) return language("golang", "go");
  if (/^(rust|rs)([.\d-]|$)/.test(name)) return language("rust", "rs");
  if (/^(csharp|cs|c#)([.\d-]|$)/.test(name)) return language("csharp", "cs");
  if (/^(kotlin|kt)([.\d-]|$)/.test(name)) return language("kotlin", "kt");
  return null;
}
function languageLabel(family) {
  return family === "c-cpp" ? "C/C++" : family;
}
function severity(similarity) {
  return similarity >= 0.8 ? "high" : similarity >= 0.5 ? "medium" : "low";
}
function percent(similarity) {
  return (similarity >= 1 ? 100 : Math.min(99.9, Math.max(0, similarity) * 100)).toFixed(1);
}
function* comparisonBatches(ids, maxSize) {
  if (ids.length <= maxSize) {
    yield { ids, left: new Set(ids), right: null };
    return;
  }
  const size = Math.max(1, Math.floor(maxSize / 2));
  const chunks = [];
  for (let offset = 0; offset < ids.length; offset += size) chunks.push(ids.slice(offset, offset + size));
  for (let i = 0; i < chunks.length; i++) {
    for (let j = i; j < chunks.length; j++) {
      yield {
        ids: i === j ? chunks[i] : [...chunks[i], ...chunks[j]],
        left: new Set(chunks[i]),
        right: i === j ? null : new Set(chunks[j])
      };
    }
  }
}
function comparisonsForBatch(comparisons, batch) {
  if (!batch.right) return comparisons;
  return comparisons.filter((comparison) => batch.left.has(comparison.firstSubmissionId) && batch.right.has(comparison.secondSubmissionId) || batch.right.has(comparison.firstSubmissionId) && batch.left.has(comparison.secondSubmissionId));
}
function aggregateComparisons(comparisons, submissions) {
  const byId = new Map(submissions.map((s) => [s.id, s]));
  const pairs = /* @__PURE__ */ new Map();
  for (const comparison of comparisons) {
    const first = byId.get(comparison.firstSubmissionId);
    const second = byId.get(comparison.secondSubmissionId);
    if (!first || !second || first.uid === second.uid || first.pid !== second.pid) continue;
    const firstLanguage = languageFor(first.lang);
    const secondLanguage = languageFor(second.lang);
    if (!firstLanguage || !secondLanguage || firstLanguage.family !== secondLanguage.family) continue;
    const key = [first.pid, firstLanguage.family, ...[first.uid, second.uid].sort((a, b) => a - b)].join(":");
    const previous = pairs.get(key);
    const versions = (previous?.versions || 0) + 1;
    if (!previous || comparison.similarities.AVG > previous.comparison.similarities.AVG) {
      pairs.set(key, { first, second, comparison, versions });
    } else previous.versions = versions;
  }
  return [...pairs.values()].sort((a, b) => b.comparison.similarities.AVG - a.comparison.similarities.AVG);
}
var grammarNames = ["c", "cpp", "python", "java", "javascript", "typescript", "go", "rust", "c-sharp", "kotlin"];
async function checkEngine(options) {
  options.signal?.throwIfAborted();
  try {
    await Promise.all([
      options.workerPath,
      import_node_path.default.join(options.parserPath, "web-tree-sitter.wasm"),
      ...grammarNames.map((name) => import_node_path.default.join(options.parserPath, `tree-sitter-${name}.wasm`))
    ].map((file) => (0, import_promises.access)(file)));
  } catch {
    throw new Error("\u672A\u627E\u5230\u8BED\u6CD5\u67E5\u91CD\u5F15\u64CE\uFF0C\u8BF7\u5B8C\u6574\u89E3\u538B\u65B0\u7248\u63D2\u4EF6\u5305\uFF08\u5305\u542B token-worker.js \u548C engine/tokens\uFF09\u3002");
  }
}
async function analyzeGroup(submissions, options) {
  options.signal?.throwIfAborted();
  const language = languageFor(submissions[0]?.lang || "");
  if (!language) throw new Error("\u4E0D\u652F\u6301\u7684\u4EE3\u7801\u8BED\u8A00");
  if (submissions.some((s) => !/^[a-f\d]{24}$/i.test(s.id) || languageFor(s.lang)?.family !== language.family || s.pid !== submissions[0].pid)) {
    throw new Error("\u65E0\u6548\u7684\u63D0\u4EA4\u5206\u7EC4");
  }
  return new Promise((resolve, reject) => {
    const worker = new import_node_worker_threads.Worker(options.workerPath, {
      workerData: { submissions, minTokens: options.minTokens, parserPath: options.parserPath },
      resourceLimits: { maxOldGenerationSizeMb: options.heapMb }
    });
    let result;
    let failure;
    const terminate = (error) => {
      failure ||= error;
      void worker.terminate();
    };
    const timer = setTimeout(() => terminate(new Error("\u8BE5\u9898\u67E5\u91CD\u8D85\u65F6\uFF0C\u8BF7\u8C03\u6574 timeoutSeconds \u6216\u5206\u6279\u5904\u7406\u8F83\u5927\u6BD4\u8D5B\u3002")), options.timeoutSeconds * 1e3);
    const abort = () => terminate(options.signal?.reason || new Error("\u5DF2\u505C\u6B62\u67E5\u91CD"));
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    worker.on("message", (value) => {
      result = value;
    });
    worker.on("error", (error) => {
      failure ||= error;
    });
    worker.on("exit", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else if (code || !result) reject(new Error(`\u8BED\u6CD5\u67E5\u91CD\u5F15\u64CE\u672A\u5B8C\u6210\u5206\u6790\uFF08\u9000\u51FA\u7801 ${code}\uFF09\u3002`));
      else resolve(result);
    });
  });
}
function codeLines(code, matches, side) {
  return code.split(/\r?\n/).map((text, index) => ({
    number: index + 1,
    text,
    blocks: matches.flatMap((match, block) => index + 1 >= match[`startIn${side}`].line && index + 1 <= match[`endIn${side}`].line ? [block + 1] : [])
  }));
}

// plugins/contest-code-check/lib/submission-time.ts
function submissionTime(source) {
  if (source.submittedAt !== void 0 && source.submittedAt !== null) {
    const saved = source.submittedAt instanceof Date ? source.submittedAt : new Date(source.submittedAt);
    if (Number.isFinite(saved.getTime())) return saved;
  }
  if (!/^[a-f\d]{24}$/i.test(source.id)) return null;
  return new Date(parseInt(source.id.slice(0, 8), 16) * 1e3);
}
function submissionTiming(first, second) {
  const firstDate = submissionTime(first);
  const secondDate = submissionTime(second);
  if (!firstDate || !secondDate) return { firstDate, secondDate, earlier: null, differenceSeconds: null, differenceText: null };
  const difference = Math.floor(secondDate.getTime() / 1e3) - Math.floor(firstDate.getTime() / 1e3);
  const differenceSeconds = Math.abs(difference);
  let remaining = differenceSeconds;
  const parts = [];
  for (const [unit, label] of [[86400, "\u5929"], [3600, "\u5C0F\u65F6"], [60, "\u5206\u949F"], [1, "\u79D2"]]) {
    const value = Math.floor(remaining / unit);
    if (value) parts.push(`${value} ${label}`);
    remaining %= unit;
  }
  return {
    firstDate,
    secondDate,
    earlier: difference > 0 ? "first" : difference < 0 ? "second" : "same",
    differenceSeconds,
    differenceText: parts.join(" ") || "0 \u79D2"
  };
}

// plugins/contest-code-check/src/plugin.ts
var pluginRoot = (0, import_node_fs.existsSync)(import_node_path2.default.join(__dirname, "package.json")) ? __dirname : import_node_path2.default.dirname(__dirname);
var Config = import_hydrooj.Schema.object({
  parserPath: import_hydrooj.Schema.string().default(import_node_path2.default.join(pluginRoot, "engine/tokens")).description("\u8BED\u6CD5\u89E3\u6790\u5668\u76EE\u5F55"),
  heapMb: import_hydrooj.Schema.number().default(1024).min(256).max(8192).description("\u5F15\u64CE\u5185\u5B58\u4E0A\u9650\uFF08MB\uFF09"),
  timeoutSeconds: import_hydrooj.Schema.number().default(600).min(30).max(7200).description("\u6BCF\u7EC4\u67E5\u91CD\u8D85\u65F6\uFF08\u79D2\uFF09"),
  maxSubmissions: import_hydrooj.Schema.number().default(1e4).min(2).max(1e5).description("\u5355\u573A\u6BD4\u8D5B\u6700\u591A\u63D0\u4EA4\u6570\uFF0C\u8D85\u51FA\u65F6\u660E\u786E\u62A5\u9519"),
  maxGroupSize: import_hydrooj.Schema.number().default(400).min(2).max(2e3).description("\u5355\u6279\u6700\u591A\u63D0\u4EA4\u6570\uFF0C\u8F83\u5927\u9898\u76EE\u81EA\u52A8\u5206\u6279\u8986\u76D6\u5168\u90E8\u6BD4\u8F83"),
  maxCodeBytes: import_hydrooj.Schema.number().default(256 * 1024).min(1024).description("\u5355\u4EFD\u4EE3\u7801\u5927\u5C0F\u4E0A\u9650"),
  maxTotalBytes: import_hydrooj.Schema.number().default(128 * 1024 * 1024).min(1024).description("\u5355\u573A\u4EE3\u7801\u603B\u5927\u5C0F\u4E0A\u9650")
});
var CodeCheckError = (0, import_hydrooj.CreateError)("CodeCheckError", import_hydrooj.BadRequestError, "{0}");
function canManage(h, contest) {
  if (!h.user.hasPriv(import_hydrooj.PRIV.PRIV_USER_PROFILE)) return false;
  if (h.user.own(contest)) return true;
  return import_hydrooj.ContestModel.isDone(contest) && h.user.hasPerm(import_hydrooj.PERM.PERM_EDIT_CONTEST) && (h.user.hasPerm(import_hydrooj.PERM.PERM_READ_RECORD_CODE) || h.user.hasPriv(import_hydrooj.PRIV.PRIV_READ_RECORD_CODE));
}
async function readCode(record, limit) {
  if (typeof record.code === "string" && record.code.length) {
    if (Buffer.byteLength(record.code) > limit) throw new Error("\u4EE3\u7801\u8D85\u8FC7\u5927\u5C0F\u4E0A\u9650");
    return record.code;
  }
  const fileId = record.files?.code?.split("#")[0];
  if (!fileId || !/^[\w/-]+$/.test(fileId)) throw new Error("\u672A\u4FDD\u5B58\u53EF\u8BFB\u53D6\u7684\u6E90\u4EE3\u7801");
  const stream = await import_hydrooj.StorageModel.get(`submission/${fileId}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const data = Buffer.from(chunk);
    bytes += data.length;
    if (bytes > limit) {
      stream.destroy();
      throw new Error("\u4EE3\u7801\u8D85\u8FC7\u5927\u5C0F\u4E0A\u9650");
    }
    chunks.push(data);
  }
  const code = Buffer.concat(chunks).toString("utf8");
  if (!code.trim()) throw new Error("\u4EE3\u7801\u4E3A\u7A7A");
  return code;
}
async function apply(ctx, suppliedConfig = {}) {
  const config = {
    parserPath: import_node_path2.default.join(pluginRoot, "engine/tokens"),
    heapMb: 1024,
    timeoutSeconds: 600,
    maxSubmissions: 1e4,
    maxGroupSize: 400,
    maxCodeBytes: 256 * 1024,
    maxTotalBytes: 128 * 1024 * 1024,
    ...suppliedConfig
  };
  const jobs = import_hydrooj.db.collection("code-check.job");
  const pairs = import_hydrooj.db.collection("code-check.pair");
  const sources = import_hydrooj.db.collection("code-check.source");
  const locks = import_hydrooj.db.collection("code-check.lock");
  const owner = (0, import_node_crypto.randomUUID)();
  let running = false;
  let disposed = false;
  let controller = null;
  let currentJobId = null;
  const engineOptions = (minTokens = 9) => ({
    parserPath: import_node_path2.default.resolve(config.parserPath),
    workerPath: import_node_path2.default.join(pluginRoot, "token-worker.js"),
    heapMb: config.heapMb,
    timeoutSeconds: config.timeoutSeconds,
    minTokens,
    signal: controller?.signal
  });
  async function run(job) {
    await checkEngine(engineOptions(job.minTokens));
    const cursor = import_hydrooj.RecordModel.getMulti(job.domainId, {
      contest: job.contestId,
      pid: { $in: job.pids },
      _id: { $lte: job.snapshotId },
      ...job.submissionScope === "accepted" ? { status: import_hydrooj.STATUS.STATUS_ACCEPTED } : {}
    }).project({ uid: 1, pid: 1, lang: 1, code: 1, files: 1, status: 1 }).sort({ _id: 1 });
    const groups = /* @__PURE__ */ new Map();
    const warnings = [];
    let total = 0;
    let read = 0;
    let skipped = 0;
    let bytes = 0;
    const failures = /* @__PURE__ */ new Map();
    const fail = (reason) => failures.set(reason, (failures.get(reason) || 0) + 1);
    try {
      for await (const record of cursor) {
        controller?.signal.throwIfAborted();
        total++;
        if (total > config.maxSubmissions) throw new Error(`\u63D0\u4EA4\u6570\u8D85\u8FC7 ${config.maxSubmissions}\uFF0C\u4EFB\u52A1\u672A\u5B8C\u6210\uFF1B\u8BF7\u8C03\u6574 maxSubmissions \u540E\u91CD\u67E5\u3002`);
        const language = languageFor(record.lang || "");
        if (!language) {
          skipped++;
          fail(`\u4E0D\u652F\u6301\u7684\u8BED\u8A00 ${String(record.lang).slice(0, 80)}`);
          continue;
        }
        try {
          const code = await readCode(record, config.maxCodeBytes);
          bytes += Buffer.byteLength(code);
          if (bytes > config.maxTotalBytes) throw new Error("TOTAL_BYTES");
          const id = record._id.toHexString();
          const submission = { id, uid: record.uid, pid: record.pid, lang: record.lang, code };
          await sources.insertOne({
            jobId: job._id,
            domainId: job.domainId,
            contestId: job.contestId,
            ...submission,
            submittedAt: record._id.getTimestamp()
          });
          const key = `${record.pid}:${language.family}`;
          if (!groups.has(key)) groups.set(key, { pid: record.pid, lang: language.family, ids: [], uids: /* @__PURE__ */ new Set() });
          groups.get(key).ids.push(id);
          groups.get(key).uids.add(record.uid);
          read++;
        } catch (error) {
          if (error.message === "TOTAL_BYTES") throw new Error("\u4EE3\u7801\u603B\u5927\u5C0F\u8D85\u8FC7 maxTotalBytes\uFF0C\u4EFB\u52A1\u672A\u5B8C\u6210\uFF1B\u8BF7\u8C03\u6574\u4E0A\u9650\u540E\u91CD\u67E5\u3002");
          skipped++;
          fail(error.message);
        }
        if (total % 50 === 0) await jobs.updateOne({ _id: job._id, status: "running" }, { $set: { total, read, skipped, phase: `\u8BFB\u53D6\u63D0\u4EA4 ${total}` } });
      }
    } finally {
      await cursor.close();
    }
    await jobs.updateOne({ _id: job._id, status: "running" }, { $set: { total, read, skipped, groups: groups.size } });
    let completedGroups = 0;
    let resultCount = 0;
    let compared = 0;
    for (const group of groups.values()) {
      const displayLanguage = languageLabel(group.lang);
      controller?.signal.throwIfAborted();
      await jobs.updateOne({ _id: job._id, status: "running" }, { $set: { phase: `\u5206\u6790\u9898\u76EE ${group.pid} \xB7 ${displayLanguage}\uFF08${completedGroups + 1}/${groups.size}\uFF09` } });
      if (group.uids.size < 2) {
        completedGroups++;
        continue;
      }
      const analyzed = /* @__PURE__ */ new Set();
      const parseFailures = /* @__PURE__ */ new Set();
      let failedBatches = 0;
      let batchNumber = 0;
      for (const batch of comparisonBatches(group.ids, config.maxGroupSize)) {
        controller?.signal.throwIfAborted();
        batchNumber++;
        const submissions = await sources.find({ jobId: job._id, id: { $in: batch.ids } }).toArray();
        if (new Set(submissions.map((item) => item.uid)).size < 2) continue;
        await jobs.updateOne({ _id: job._id, status: "running" }, { $set: { phase: `\u5206\u6790\u9898\u76EE ${group.pid} \xB7 ${displayLanguage} \xB7 \u7B2C ${batchNumber} \u6279\uFF08\u9898\u76EE\u7EC4 ${completedGroups + 1}/${groups.size}\uFF09` } });
        try {
          const result = await analyzeGroup(submissions, engineOptions(job.minTokens));
          controller?.signal.throwIfAborted();
          const failedIds = new Set(result.failed.flatMap((item) => item.match(/[a-f\d]{24}/gi) || []));
          for (const item of result.failed) parseFailures.add(item);
          for (const item of submissions) if (!failedIds.has(item.id)) analyzed.add(item.id);
          const aggregated = aggregateComparisons(comparisonsForBatch(result.comparisons, batch), submissions);
          for (let offset = 0; offset < aggregated.length; offset += 100) {
            controller?.signal.throwIfAborted();
            const operations = aggregated.slice(offset, offset + 100).map(({ first, second, comparison, versions }) => {
              const [uidLow, uidHigh] = [first.uid, second.uid].sort((a, b) => a - b);
              const filter = { domainId: job.domainId, contestId: job.contestId, jobId: job._id, pid: group.pid, language: group.lang, uidLow, uidHigh };
              const takeNew = { $gt: [comparison.similarities.AVG, { $ifNull: ["$similarity", -1] }] };
              const selected = {
                firstId: first.id,
                secondId: second.id,
                firstUid: first.uid,
                secondUid: second.uid,
                firstSimilarity: comparison.firstSimilarity,
                secondSimilarity: comparison.secondSimilarity,
                matches: comparison.matches
              };
              const set = {
                versions: { $add: [{ $ifNull: ["$versions", 0] }, versions] },
                similarity: { $max: [{ $ifNull: ["$similarity", -1] }, comparison.similarities.AVG] }
              };
              for (const [key, value] of Object.entries(selected)) set[key] = { $cond: [takeNew, { $literal: value }, `$${key}`] };
              return { updateOne: { filter, update: [{ $set: set }], upsert: true } };
            });
            if (operations.length) await pairs.bulkWrite(operations);
          }
          await jobs.updateOne({ _id: job._id, status: "running" }, { $set: {
            compared: compared + analyzed.size,
            resultCount: await pairs.countDocuments({ jobId: job._id })
          } });
        } catch (error) {
          controller?.signal.throwIfAborted();
          ctx.logger.warn("[contest-code-check] job %s, problem %s: %s", job._id, group.pid, error.message);
          failedBatches++;
          if (failedBatches <= 3) warnings.push(`\u9898\u76EE ${group.pid} \xB7 ${displayLanguage} \xB7 \u7B2C ${batchNumber} \u6279\uFF1A${error.message}`);
        }
      }
      if (parseFailures.size) warnings.push(`\u9898\u76EE ${group.pid} \xB7 ${displayLanguage}\uFF1A${parseFailures.size} \u4EFD\u4EE3\u7801\u89E3\u6790\u5931\u8D25\u6216\u6709\u6548\u8BED\u6CD5\u5355\u5143\u4E0D\u8DB3\u3002${[...parseFailures].slice(0, 5).join("\u3001")}`);
      if (failedBatches > 3) warnings.push(`\u9898\u76EE ${group.pid} \xB7 ${displayLanguage} \u53E6\u6709 ${failedBatches - 3} \u6279\u672A\u5B8C\u6210\uFF0C\u8BF7\u67E5\u770B\u670D\u52A1\u5668\u65E5\u5FD7\u3002`);
      compared += analyzed.size;
      resultCount = await pairs.countDocuments({ jobId: job._id });
      completedGroups++;
      await jobs.updateOne({ _id: job._id, status: "running" }, { $set: { completedGroups, resultCount, compared } });
    }
    for (const [reason, count] of failures) warnings.push(`${reason}\uFF1A${count} \u4EFD\u63D0\u4EA4\u672A\u5206\u6790\u3002`);
    await jobs.updateOne({ _id: job._id, status: "running" }, { $set: {
      status: warnings.length ? "partial" : "complete",
      active: false,
      total,
      read,
      skipped,
      compared,
      completedGroups,
      resultCount,
      warnings,
      finishedAt: /* @__PURE__ */ new Date(),
      phase: "\u5206\u6790\u7ED3\u675F",
      updatedAt: /* @__PURE__ */ new Date()
    } });
  }
  async function tick() {
    if (running || disposed) return;
    running = true;
    let job = null;
    let heartbeat;
    let cancellationWatch;
    try {
      const now = /* @__PURE__ */ new Date();
      try {
        const lock = await locks.findOneAndUpdate(
          { _id: "engine", expiresAt: { $lt: now } },
          { $set: { owner, expiresAt: new Date(Date.now() + 9e4) } },
          { upsert: true, returnDocument: "after" }
        );
        if (lock?.owner !== owner) return;
      } catch (error) {
        if (error.code === 11e3) return;
        throw error;
      }
      await jobs.updateMany({ status: { $in: ["running", "cancelling"] }, updatedAt: { $lt: new Date(Date.now() - 12e4) } }, [{
        $set: {
          status: { $cond: [{ $eq: ["$status", "cancelling"] }, "cancelled", "failed"] },
          phase: { $cond: [{ $eq: ["$status", "cancelling"] }, "\u5DF2\u505C\u6B62\u67E5\u91CD", "\u670D\u52A1\u91CD\u542F\u6216\u4EFB\u52A1\u4E2D\u65AD\uFF0C\u8BF7\u91CD\u65B0\u67E5\u91CD"] },
          active: false,
          finishedAt: now
        }
      }]);
      job = await jobs.findOneAndUpdate({ status: "queued" }, {
        $set: { status: "running", startedAt: now, updatedAt: now, phase: "\u51C6\u5907\u5206\u6790" }
      }, { sort: { createdAt: 1 }, returnDocument: "after" });
      if (!job) return;
      controller = new AbortController();
      currentJobId = job._id;
      const activeController = controller;
      let checkingCancellation = false;
      cancellationWatch = setInterval(async () => {
        if (checkingCancellation || activeController.signal.aborted) return;
        checkingCancellation = true;
        try {
          const latest = await jobs.findOne({ _id: job._id }, { projection: { status: 1 } });
          if (latest?.status === "cancelling") activeController.abort(new Error("\u5DF2\u505C\u6B62\u67E5\u91CD"));
        } catch {
          activeController.abort(new Error("\u65E0\u6CD5\u786E\u8BA4\u4EFB\u52A1\u72B6\u6001\uFF0C\u5DF2\u4E2D\u65AD\u5206\u6790"));
        } finally {
          checkingCancellation = false;
        }
      }, 1e3);
      let renewing = false;
      heartbeat = setInterval(async () => {
        if (renewing) return;
        renewing = true;
        try {
          const result = await locks.updateOne({ _id: "engine", owner }, { $set: { expiresAt: new Date(Date.now() + 9e4) } });
          if (!result.matchedCount) activeController.abort();
          await jobs.updateOne({ _id: job._id, status: { $in: ["running", "cancelling"] } }, { $set: { updatedAt: /* @__PURE__ */ new Date() } });
        } catch {
          activeController.abort();
        } finally {
          renewing = false;
        }
      }, 15e3);
      await run(job);
    } catch (error) {
      ctx.logger.error("[contest-code-check] %s", error.message);
      if (job) await jobs.updateOne({ _id: job._id, status: "running" }, { $set: {
        status: "failed",
        active: false,
        phase: error.message,
        finishedAt: /* @__PURE__ */ new Date()
      } }).catch(() => {
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (cancellationWatch) clearInterval(cancellationWatch);
      try {
        if (job) {
          const [resultCount, read] = await Promise.all([
            pairs.countDocuments({ jobId: job._id }),
            sources.countDocuments({ jobId: job._id })
          ]);
          await jobs.updateOne({ _id: job._id, status: "cancelling" }, [{ $set: {
            status: "cancelled",
            active: false,
            phase: "\u5DF2\u505C\u6B62\u67E5\u91CD",
            finishedAt: /* @__PURE__ */ new Date(),
            resultCount,
            read,
            total: { $max: [{ $ifNull: ["$total", 0] }, { $add: [read, { $ifNull: ["$skipped", 0] }] }] }
          } }]);
        }
      } catch (error) {
        ctx.logger.warn("[contest-code-check] \u65E0\u6CD5\u4FDD\u5B58\u505C\u6B62\u72B6\u6001\uFF1A%s", error.message);
      } finally {
        controller = null;
        currentJobId = null;
        await locks.deleteOne({ _id: "engine", owner }).catch(() => {
        });
        running = false;
      }
    }
  }
  class ContestCodeCheckBaseHandler extends import_hydrooj.Handler {
    tdoc;
    renderTitle(name) {
      if (name.startsWith("contest_code_check")) return "\u6BD4\u8D5B\u4EE3\u7801\u67E5\u91CD";
      return super.renderTitle(name);
    }
    async prepare(domainId, tid) {
      this.tdoc = await import_hydrooj.ContestModel.get(domainId, tid);
      if (!canManage(this, this.tdoc)) {
        if (!import_hydrooj.ContestModel.isDone(this.tdoc)) throw new import_hydrooj.ContestNotEndedError(domainId, tid);
        throw new import_hydrooj.PermissionError(import_hydrooj.PERM.PERM_READ_RECORD_CODE);
      }
      this.response.addHeader("Cache-Control", "private, no-store");
    }
  }
  __decorateClass([
    (0, import_hydrooj.param)("tid", import_hydrooj.Types.ObjectId)
  ], ContestCodeCheckBaseHandler.prototype, "prepare", 1);
  class ContestCodeCheckHandler extends ContestCodeCheckBaseHandler {
    async get(domainId, tid, jobId, page = 1, level = "all", pid) {
      if (pid && !this.tdoc.pids.includes(pid)) throw new CodeCheckError("\u6240\u9009\u9898\u76EE\u4E0D\u5C5E\u4E8E\u672C\u573A\u6BD4\u8D5B");
      const job = jobId ? await jobs.findOne({ _id: jobId, domainId, contestId: tid }) : await jobs.findOne({ domainId, contestId: tid }, { sort: { createdAt: -1 } });
      if (jobId && !job) throw new import_hydrooj.NotFoundError();
      const activeJob = await jobs.findOne({ domainId, contestId: tid, active: true });
      const filter = { domainId, contestId: tid, jobId: job?._id };
      if (pid) filter.pid = pid;
      if (level === "high") filter.similarity = { $gte: 0.8 };
      if (level === "medium") filter.similarity = { $gte: 0.5, $lt: 0.8 };
      if (level === "low") filter.similarity = { $lt: 0.5 };
      const count = job ? await pairs.countDocuments(filter) : 0;
      const rows = job ? await pairs.find(filter).sort({ similarity: -1, _id: 1 }).skip((page - 1) * 50).limit(50).toArray() : [];
      const uids = [...new Set(rows.flatMap((item) => [item.firstUid, item.secondUid]))];
      this.response.template = "contest_code_check.html";
      this.response.body = {
        tdoc: this.tdoc,
        owner_udoc: await import_hydrooj.UserModel.getById(domainId, this.tdoc.owner),
        job,
        activeJob,
        rows,
        page,
        pageCount: Math.max(1, Math.ceil(count / 50)),
        count,
        level,
        pid: pid || "",
        history: await jobs.find({ domainId, contestId: tid }).sort({ createdAt: -1 }).limit(5).toArray(),
        udict: await import_hydrooj.UserModel.getList(domainId, uids),
        pdict: await import_hydrooj.ProblemModel.getList(domainId, this.tdoc.pids, true, true, import_hydrooj.ProblemModel.PROJECTION_CONTEST_LIST),
        percent,
        severity,
        languageLabel,
        codeCheckAllowed: true,
        codeCheckUrl: this.url("contest_code_check", { tid }),
        codeCheckCancelUrl: this.url("contest_code_check_cancel", { tid }),
        polling: !!activeJob
      };
    }
    async post(domainId, tid, minTokens, pid, submissionScope = "all") {
      if (minTokens < 3 || minTokens > 100) throw new CodeCheckError("\u6700\u5C0F\u5339\u914D\u8BED\u6CD5\u5355\u5143\u6570\u5FC5\u987B\u5728 3 \u5230 100 \u4E4B\u95F4");
      if (pid && !this.tdoc.pids.includes(pid)) throw new CodeCheckError("\u6240\u9009\u9898\u76EE\u4E0D\u5C5E\u4E8E\u672C\u573A\u6BD4\u8D5B");
      let job = await jobs.findOne({ domainId, contestId: tid, active: true });
      if (job) {
        this.response.redirect = this.url("contest_code_check", { tid, query: { jobId: job._id } });
        return;
      }
      await this.limitRate("contest_code_check", 60, 3);
      try {
        await checkEngine(engineOptions(minTokens));
      } catch (error) {
        throw new CodeCheckError(error.message);
      }
      const latest = await import_hydrooj.RecordModel.getMulti(domainId, { contest: tid, pid: { $in: this.tdoc.pids } }).project({ _id: 1 }).sort({ _id: -1 }).limit(1).toArray();
      try {
        job = {
          _id: new import_hydrooj.ObjectId(),
          domainId,
          contestId: tid,
          pids: pid ? [pid] : this.tdoc.pids,
          createdBy: this.user._id,
          snapshotId: latest[0]?._id || new import_hydrooj.ObjectId("000000000000000000000000"),
          createdAt: /* @__PURE__ */ new Date(),
          updatedAt: /* @__PURE__ */ new Date(),
          status: "queued",
          active: true,
          minTokens,
          submissionScope,
          engine: "Syntax tokens 1.1.1 (variables only; C/C++ family)",
          total: 0,
          read: 0,
          skipped: 0,
          compared: 0,
          resultCount: 0,
          completedGroups: 0,
          phase: "\u6392\u961F\u4E2D",
          warnings: []
        };
        await jobs.insertOne(job);
      } catch (error) {
        if (error.code !== 11e3) throw error;
        job = await jobs.findOne({ domainId, contestId: tid, active: true });
        if (!job) throw new CodeCheckError("\u5F53\u524D\u4EFB\u52A1\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u70B9\u51FB\u67E5\u91CD");
      }
      this.response.redirect = this.url("contest_code_check", { tid, query: { jobId: job._id } });
    }
  }
  __decorateClass([
    (0, import_hydrooj.param)("tid", import_hydrooj.Types.ObjectId),
    (0, import_hydrooj.param)("jobId", import_hydrooj.Types.ObjectId, true),
    (0, import_hydrooj.param)("page", import_hydrooj.Types.PositiveInt, true),
    (0, import_hydrooj.param)("level", import_hydrooj.Types.Range(["all", "high", "medium", "low"]), true),
    (0, import_hydrooj.param)("pid", import_hydrooj.Types.PositiveInt, true)
  ], ContestCodeCheckHandler.prototype, "get", 1);
  __decorateClass([
    (0, import_hydrooj.param)("tid", import_hydrooj.Types.ObjectId),
    (0, import_hydrooj.param)("minTokens", import_hydrooj.Types.Int),
    (0, import_hydrooj.param)("pid", import_hydrooj.Types.PositiveInt, true),
    (0, import_hydrooj.param)("submissionScope", import_hydrooj.Types.Range(["all", "accepted"]), true)
  ], ContestCodeCheckHandler.prototype, "post", 1);
  class ContestCodeCheckCancelHandler extends ContestCodeCheckBaseHandler {
    async post(domainId, tid, jobId) {
      const scope = { _id: jobId, domainId, contestId: tid };
      const queued = await jobs.findOneAndUpdate({ ...scope, status: "queued" }, { $set: {
        status: "cancelled",
        active: false,
        phase: "\u5DF2\u505C\u6B62\u67E5\u91CD",
        finishedAt: /* @__PURE__ */ new Date(),
        updatedAt: /* @__PURE__ */ new Date(),
        cancelledBy: this.user._id
      } }, { returnDocument: "after" });
      if (!queued) {
        const stopping = await jobs.findOneAndUpdate({ ...scope, status: { $in: ["running", "cancelling"] } }, { $set: {
          status: "cancelling",
          phase: "\u6B63\u5728\u505C\u6B62\u67E5\u91CD\u2026",
          cancelledBy: this.user._id
        } }, { returnDocument: "after" });
        if (!stopping && !await jobs.findOne(scope)) throw new import_hydrooj.NotFoundError();
        if (stopping && currentJobId?.equals(jobId)) controller?.abort(new Error("\u5DF2\u505C\u6B62\u67E5\u91CD"));
      }
      this.response.redirect = this.url("contest_code_check", { tid, query: { jobId } });
    }
  }
  __decorateClass([
    (0, import_hydrooj.param)("tid", import_hydrooj.Types.ObjectId),
    (0, import_hydrooj.param)("jobId", import_hydrooj.Types.ObjectId)
  ], ContestCodeCheckCancelHandler.prototype, "post", 1);
  class ContestCodeCheckDetailHandler extends ContestCodeCheckBaseHandler {
    async get(domainId, tid, pairId) {
      const pair = await pairs.findOne({ _id: pairId, domainId, contestId: tid });
      if (!pair) throw new import_hydrooj.NotFoundError();
      const filter = { jobId: pair.jobId, domainId, contestId: tid };
      const [first, second, job] = await Promise.all([
        sources.findOne({ ...filter, id: pair.firstId }),
        sources.findOne({ ...filter, id: pair.secondId }),
        jobs.findOne({ _id: pair.jobId, domainId, contestId: tid })
      ]);
      if (!first || !second) throw new import_hydrooj.NotFoundError();
      this.response.template = "contest_code_check_detail.html";
      this.response.body = {
        tdoc: this.tdoc,
        owner_udoc: await import_hydrooj.UserModel.getById(domainId, this.tdoc.owner),
        pair,
        first,
        second,
        job,
        percent,
        severity,
        languageLabel,
        codeCheckAllowed: true,
        timing: submissionTiming(first, second),
        udict: await import_hydrooj.UserModel.getList(domainId, [first.uid, second.uid]),
        pdict: await import_hydrooj.ProblemModel.getList(domainId, [pair.pid], true, true, import_hydrooj.ProblemModel.PROJECTION_CONTEST_LIST),
        firstLines: codeLines(first.code, pair.matches, "First"),
        secondLines: codeLines(second.code, pair.matches, "Second"),
        codeCheckUrl: this.url("contest_code_check", { tid })
      };
    }
  }
  __decorateClass([
    (0, import_hydrooj.param)("tid", import_hydrooj.Types.ObjectId),
    (0, import_hydrooj.param)("pairId", import_hydrooj.Types.ObjectId)
  ], ContestCodeCheckDetailHandler.prototype, "get", 1);
  ctx.Route("contest_code_check", "/contest/:tid/code-check", ContestCodeCheckHandler, import_hydrooj.PERM.PERM_VIEW_CONTEST);
  ctx.Route("contest_code_check_cancel", "/contest/:tid/code-check/cancel", ContestCodeCheckCancelHandler, import_hydrooj.PERM.PERM_VIEW_CONTEST);
  ctx.Route("contest_code_check_detail", "/contest/:tid/code-check/pair/:pairId", ContestCodeCheckDetailHandler, import_hydrooj.PERM.PERM_VIEW_CONTEST);
  ctx.on("handler/after", (h) => {
    const body = h.response.body;
    if (!body?.tdoc || !h.response.template) return;
    if (!["contest_manage.html", "contest_user.html", "contest_balloon.html", "contest_clarification.html"].includes(h.response.template)) return;
    body.codeCheckAllowed = canManage(h, body.tdoc);
    body.codeCheckUrl = h.url("contest_code_check", { tid: body.tdoc.docId });
  });
  await ctx.inject(["db"], async () => {
    await jobs.createIndex({ domainId: 1, contestId: 1 }, { unique: true, partialFilterExpression: { active: true }, name: "one_active_job" });
    await jobs.createIndex({ status: 1, createdAt: 1 });
    await jobs.createIndex({ domainId: 1, contestId: 1, createdAt: -1 });
    await pairs.createIndex({ domainId: 1, contestId: 1, jobId: 1, similarity: -1 });
    await pairs.createIndex({ jobId: 1, pid: 1, language: 1, uidLow: 1, uidHigh: 1 }, { unique: true });
    await sources.createIndex({ jobId: 1, id: 1 }, { unique: true });
    ctx.setInterval(() => {
      void tick();
    }, 5e3);
  });
  ctx.effect(() => () => {
    disposed = true;
    controller?.abort();
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Config,
  apply
});
