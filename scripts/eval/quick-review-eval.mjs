#!/usr/bin/env node
/**
 * Quick-review evaluation harness (evidence ladder L1 + L2, see docs/evaluation.md).
 *
 * Runs the product's own quick-review prompt (packages/ai-core) against an
 * OpenAI-compatible endpoint over the golden fixtures (known-defect positives)
 * and the eval controls (no-severe-defect negatives), repeated N times, and
 * reports: JSON parse rate, Top-1 category accuracy, evidence-quote verbatim
 * rate, repeat consistency, and severity inflation on controls.
 *
 * Usage:
 *   EVAL_API_KEY=... EVAL_MODEL=deepseek-chat \
 *     node scripts/eval/quick-review-eval.mjs --repeats 3
 *   node scripts/eval/quick-review-eval.mjs --mock --repeats 2   # offline scoring check
 *
 * Env: EVAL_BASE_URL (default https://api.deepseek.com/v1), EVAL_MODEL, EVAL_API_KEY.
 * The key is read from the environment only and never written to disk.
 * Requires packages/ai-core to be built first (pnpm --filter @ai-novel-diagnosis/ai-core build).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function parseArgs(argv) {
  const args = { repeats: 3, concurrency: 1, maxTokens: 8000, temperature: 0.2, mock: false, out: null, only: null, resume: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--mock") args.mock = true;
    else if (flag === "--resume") args.resume = true;
    else if (flag === "--repeats") args.repeats = Number(argv[++i]);
    else if (flag === "--concurrency") args.concurrency = Number(argv[++i]);
    else if (flag === "--max-tokens") args.maxTokens = Number(argv[++i]);
    else if (flag === "--temperature") args.temperature = Number(argv[++i]);
    else if (flag === "--out") args.out = argv[++i];
    else if (flag === "--only") args.only = argv[++i].split(",");
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return args;
}

function loadCases(only) {
  const cases = [];
  const goldenDir = join(root, "fixtures/novel-diagnosis");
  const index = JSON.parse(readFileSync(join(goldenDir, "index.json"), "utf8"));
  for (const file of index.fixtures) {
    const fixture = JSON.parse(readFileSync(join(goldenDir, file), "utf8"));
    cases.push({
      id: fixture.id,
      kind: "positive",
      genre: fixture.genre,
      inputKind: fixture.inputKind,
      chapterTitle: fixture.chapterTitle,
      chapterText: fixture.chapterText,
      previousPrompt: fixture.previousPrompt,
      expectedTopCategory: fixture.expected.topIssueCategory,
    });
  }
  const controlDir = join(root, "fixtures/eval-controls");
  if (existsSync(controlDir)) {
    for (const file of readdirSync(controlDir).filter((name) => name.endsWith(".json")).sort()) {
      const fixture = JSON.parse(readFileSync(join(controlDir, file), "utf8"));
      cases.push({
        id: fixture.id,
        kind: "control",
        genre: fixture.genre,
        inputKind: fixture.inputKind,
        chapterTitle: fixture.chapterTitle,
        chapterText: fixture.chapterText,
        previousPrompt: fixture.previousPrompt,
        expectedTopCategory: null,
      });
    }
  }
  const chapterDir = join(root, "fixtures/eval-chapters");
  if (existsSync(chapterDir)) {
    for (const file of readdirSync(chapterDir).filter((name) => name.endsWith(".json")).sort()) {
      const fixture = JSON.parse(readFileSync(join(chapterDir, file), "utf8"));
      cases.push({
        id: fixture.id,
        kind: fixture.expected?.control ? "control" : "positive",
        genre: fixture.genre,
        inputKind: fixture.inputKind,
        chapterTitle: fixture.chapterTitle,
        chapterText: fixture.chapterText,
        previousPrompt: fixture.previousPrompt,
        expectedTopCategory: fixture.expected?.topIssueCategory ?? null,
        pairId: fixture.pairId ?? null,
      });
    }
  }
  return only ? cases.filter((item) => only.includes(item.id)) : cases;
}

function extractJson(text) {
  if (!text) return null;
  const stripped = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(stripped.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function normalizeForQuote(text) {
  return String(text || "").replace(/\s+/g, "");
}

function scoreRun(testCase, parsed) {
  const issues = Array.isArray(parsed?.issues) ? parsed.issues : [];
  const top = issues[0] || null;
  let evidenceTotal = 0;
  let evidenceVerbatim = 0;
  const haystack = normalizeForQuote(testCase.chapterText);
  for (const issue of issues) {
    for (const evidence of Array.isArray(issue?.evidence) ? issue.evidence : []) {
      evidenceTotal += 1;
      const quote = normalizeForQuote(evidence?.quote);
      if (quote.length >= 4 && haystack.includes(quote)) evidenceVerbatim += 1;
    }
  }
  return {
    issueCount: issues.length,
    topCategory: top?.category ?? null,
    topSeverity: top?.severity ?? null,
    topMatch:
      testCase.kind === "positive" ? top?.category === testCase.expectedTopCategory : null,
    criticalOrHigh: issues.filter((issue) => ["critical", "high"].includes(issue?.severity)).length,
    blocking: issues.filter((issue) => issue?.blocksNextStep === true).length,
    evidenceTotal,
    evidenceVerbatim,
    mainProblem: typeof parsed?.mainProblem === "string" ? parsed.mainProblem : null,
    issueCategories: issues.map((issue) => issue?.category ?? null),
  };
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function callModel({ baseUrl, apiKey, model, messages, maxTokens, temperature }) {
  let lastError = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const startedAt = Date.now();
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
      });
      const latencyMs = Date.now() - startedAt;
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(120_000, 10_000 * 2 ** attempt);
        console.error(`  HTTP ${response.status}, backing off ${Math.round(waitMs / 1000)}s (attempt ${attempt + 1})`);
        lastError = new Error(`HTTP ${response.status}`);
        await sleep(waitMs);
        continue;
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${JSON.stringify(payload).slice(0, 300)}`);
      }
      const choice = payload?.choices?.[0];
      return {
        content: choice?.message?.content || "",
        finishReason: choice?.finish_reason ?? null,
        usage: payload?.usage ?? null,
        latencyMs,
      };
    } catch (error) {
      lastError = error;
      if (attempt === 5) break;
      await sleep(Math.min(60_000, 5_000 * 2 ** attempt));
    }
  }
  throw lastError || new Error("model call failed");
}

function mockContent(testCase) {
  const category = testCase.expectedTopCategory || "pacing";
  return JSON.stringify({
    mainProblem: "mock 主问题",
    issues: [
      {
        id: "issue-1",
        severity: testCase.kind === "control" ? "medium" : "high",
        category,
        title: "mock 问题",
        evidence: [{ quote: testCase.chapterText.slice(0, 12), locationHint: "开头" }],
        blocksNextStep: testCase.kind !== "control",
      },
    ],
  });
}

function summarize(records) {
  const ok = records.filter((record) => record.parseOk);
  const positives = ok.filter((record) => record.kind === "positive");
  const controls = ok.filter((record) => record.kind === "control");
  const byCase = new Map();
  for (const record of ok) {
    if (!byCase.has(record.caseId)) byCase.set(record.caseId, []);
    byCase.get(record.caseId).push(record.topCategory);
  }
  const consistency = [...byCase.values()].map((categories) => {
    const counts = new Map();
    for (const category of categories) counts.set(category, (counts.get(category) || 0) + 1);
    return Math.max(...counts.values()) / categories.length;
  });
  const evidenceTotal = ok.reduce((sum, record) => sum + record.evidenceTotal, 0);
  const evidenceVerbatim = ok.reduce((sum, record) => sum + record.evidenceVerbatim, 0);
  const latencies = records.map((record) => record.latencyMs).sort((a, b) => a - b);
  const ratio = (a, b) => (b ? Number((a / b).toFixed(3)) : null);
  return {
    runs: records.length,
    parseRate: ratio(ok.length, records.length),
    top1Accuracy: ratio(positives.filter((record) => record.topMatch).length, positives.length),
    evidenceVerbatimRate: ratio(evidenceVerbatim, evidenceTotal),
    repeatConsistency: consistency.length
      ? Number((consistency.reduce((a, b) => a + b, 0) / consistency.length).toFixed(3))
      : null,
    controlCriticalOrHighPerRun: controls.length
      ? Number((controls.reduce((sum, record) => sum + record.criticalOrHigh, 0) / controls.length).toFixed(2))
      : null,
    controlBlockingPerRun: controls.length
      ? Number((controls.reduce((sum, record) => sum + record.blocking, 0) / controls.length).toFixed(2))
      : null,
    latencyP50Ms: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
    totalTokens: records.reduce((sum, record) => sum + (record.usage?.total_tokens || 0), 0),
    expectedInListRate: ratio(
      positives.filter((record) => (record.issueCategories || []).includes(record.expectedTopCategory)).length,
      positives.length,
    ),
    confusion: Object.fromEntries(
      [...new Set(positives.map((record) => record.expectedTopCategory))].sort().map((expected) => [
        expected,
        Object.fromEntries(
          [...new Set(positives.filter((r) => r.expectedTopCategory === expected).map((r) => r.topCategory))].sort().map((top) => [
            top,
            positives.filter((r) => r.expectedTopCategory === expected && r.topCategory === top).length,
          ]),
        ),
      ]),
    ),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const distEntry = join(root, "packages/ai-core/dist/index.mjs");
  if (!existsSync(distEntry)) {
    throw new Error("packages/ai-core/dist missing. Run: pnpm --filter @ai-novel-diagnosis/ai-core build");
  }
  const { buildQuickReviewPrompt, QUICK_REVIEW_PROMPT_VERSION } = await import(distEntry);
  const cases = loadCases(args.only);
  const baseUrl = process.env.EVAL_BASE_URL || "https://api.deepseek.com/v1";
  const model = process.env.EVAL_MODEL || "";
  const apiKey = process.env.EVAL_API_KEY || "";
  if (!args.mock && (!model || !apiKey)) {
    throw new Error("Set EVAL_MODEL and EVAL_API_KEY (or use --mock for an offline scoring check).");
  }

  const jobs = [];
  for (const testCase of cases) {
    for (let repeat = 1; repeat <= args.repeats; repeat += 1) jobs.push({ testCase, repeat });
  }
  console.error(
    `eval: ${cases.length} cases x ${args.repeats} repeats = ${jobs.length} runs, prompt=${QUICK_REVIEW_PROMPT_VERSION}, model=${args.mock ? "mock" : model}`,
  );

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(root, args.out || `eval-results/quick-review-${stamp}`);
  mkdirSync(outDir, { recursive: true });
  const recordsPath = join(outDir, "records.json");
  let records = [];
  if (args.resume && existsSync(recordsPath)) {
    records = JSON.parse(readFileSync(recordsPath, "utf8")).filter(
      (record) => record.parseOk,
    );
    console.error(`resume: keeping ${records.length} completed runs from ${recordsPath}`);
  }
  const doneKeys = new Set(records.map((record) => `${record.caseId}#${record.repeat}`));
  const pendingJobs = jobs.filter(
    (job) => !doneKeys.has(`${job.testCase.id}#${job.repeat}`),
  );
  jobs.length = 0;
  jobs.push(...pendingJobs);
  const persist = () => {
    const sorted = [...records].sort(
      (a, b) => a.caseId.localeCompare(b.caseId) || a.repeat - b.repeat,
    );
    writeFileSync(recordsPath, JSON.stringify(sorted, null, 2));
  };
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const { testCase, repeat } = jobs[cursor];
      cursor += 1;
      const prompt = buildQuickReviewPrompt({
        title: testCase.chapterTitle,
        genre: testCase.genre,
        inputKind: testCase.inputKind,
        chapterPosition: "first",
        previousPrompt: testCase.previousPrompt,
        sampledText: testCase.chapterText,
      });
      const startedAt = Date.now();
      try {
        const result = args.mock
          ? { content: mockContent(testCase), finishReason: "stop", usage: null, latencyMs: 0 }
          : await callModel({
              baseUrl,
              apiKey,
              model,
              messages: prompt.messages,
              maxTokens: args.maxTokens,
              temperature: args.temperature,
            });
        const parsed = extractJson(result.content);
        const record = {
          caseId: testCase.id,
          kind: testCase.kind,
          repeat,
          expectedTopCategory: testCase.expectedTopCategory,
          parseOk: Boolean(parsed),
          finishReason: result.finishReason,
          latencyMs: result.latencyMs ?? Date.now() - startedAt,
          usage: result.usage,
          ...scoreRun(testCase, parsed),
          rawContent: result.content,
        };
        records.push(record);
        persist();
        console.error(
          `  ${testCase.id} #${repeat}: parse=${record.parseOk} top=${record.topCategory} match=${record.topMatch} evidence=${record.evidenceVerbatim}/${record.evidenceTotal}`,
        );
      } catch (error) {
        records.push({
          caseId: testCase.id,
          kind: testCase.kind,
          repeat,
          expectedTopCategory: testCase.expectedTopCategory,
          parseOk: false,
          error: String(error?.message || error),
          latencyMs: Date.now() - startedAt,
          usage: null,
          issueCount: 0,
          topCategory: null,
          topSeverity: null,
          topMatch: testCase.kind === "positive" ? false : null,
          criticalOrHigh: 0,
          blocking: 0,
          evidenceTotal: 0,
          evidenceVerbatim: 0,
          mainProblem: null,
          rawContent: "",
        });
        persist();
        console.error(`  ${testCase.id} #${repeat}: ERROR ${error?.message || error}`);
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, args.concurrency) }, () => worker()),
  );

  records.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.repeat - b.repeat);
  const summary = summarize(records);
  persist();
  writeFileSync(
    join(outDir, "summary.json"),
    JSON.stringify(
      { promptVersion: QUICK_REVIEW_PROMPT_VERSION, model: args.mock ? "mock" : model, repeats: args.repeats, temperature: args.temperature, summary },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(summary, null, 2));
  console.error(`wrote ${outDir}/records.json and summary.json`);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
