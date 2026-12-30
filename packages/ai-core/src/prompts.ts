import { DEFAULT_RUBRIC_METRICS } from "./metrics";
import { selectStoryCraftCriteria } from "./story-craft";
import type {
  ChapterPosition,
  QuickReviewInputKind,
  QuickReviewPromptMode,
  RubricMetric,
  UserChapterInput,
} from "./types";
import { validateUserChapterInput } from "./validation";

export interface PromptMessage {
  role: "system" | "user";
  content: string;
}

export interface PromptBundle {
  id: string;
  messages: PromptMessage[];
  responseContract: string;
}

export const QUICK_REVIEW_PROMPT_VERSION = "quick-review.v5";
export const QUICK_REVIEW_SAMPLING_VERSION = "head-tail.v1";

export interface QuickReviewPromptInput {
  title?: string;
  genre?: string;
  inputKind?: QuickReviewInputKind;
  chapterPosition?: ChapterPosition;
  diagnosticFocus?: string;
  previousPrompt?: string;
  coreSellingPoint?: string;
  mustKeepMechanisms?: string;
  targetReaderPleasures?: string;
  sampledText: string;
}

function metricLine(metric: RubricMetric) {
  return `- ${metric.id} / ${metric.name}: ${metric.description}`;
}

export function buildChapterTriagePrompt(
  input: UserChapterInput,
  metrics: RubricMetric[] = DEFAULT_RUBRIC_METRICS,
): PromptBundle {
  const validInput = validateUserChapterInput(input);

  return {
    id: "chapter-triage.v1",
    responseContract:
      "Return JSON with mainProblem, evidenceAnchors, readerReaction, priorityFixes, revisionPrompt, confidence.",
    messages: [
      {
        role: "system",
        content: "你是网文第一章诊断编辑。只诊断文本是否浪费点击，不预测平台算法，不代写整章。",
      },
      {
        role: "user",
        content: [
          `章节标题：${validInput.title}`,
          `Rubric ID：${validInput.rubricId}`,
          "检查指标：",
          ...metrics.map(metricLine),
          "请按“问题 -> 正文证据 -> 读者反应 -> 修改优先级 -> 改稿 Prompt -> 复诊检查点”的链路输出。",
          "正文：",
          validInput.text,
        ].join("\n"),
      },
    ],
  };
}

export function buildChapterScorePrompt(
  input: UserChapterInput,
  metrics: RubricMetric[] = DEFAULT_RUBRIC_METRICS,
): PromptBundle {
  const validInput = validateUserChapterInput(input);

  return {
    id: "chapter-score.v1",
    responseContract:
      "Return JSON with totalScore, scores, strongestPoint, weakestPoint, nextRevisionMove, rewriteBrief, revisionPrompt.",
    messages: [
      {
        role: "system",
        content: "你是严谨的中文网文点评官。必须基于正文证据评分，只给可执行改法，不代写整章。",
      },
      {
        role: "user",
        content: [
          `章节标题：${validInput.title}`,
          `Rubric ID：${validInput.rubricId}`,
          "评分指标：",
          ...metrics.map(metricLine),
          "请逐项输出“分数 -> 正文证据 -> 扣分原因 -> 具体改法”，并给出下一步改稿动作。",
          "正文：",
          validInput.text,
        ].join("\n"),
      },
    ],
  };
}

/** Routes quick review inputs to the smallest fitting diagnosis prompt mode.
 *
 * @example
 * routeQuickReviewPromptMode("human-draft", "middle");
 */
export function routeQuickReviewPromptMode(
  inputKind: QuickReviewInputKind = "human-draft",
  chapterPosition: ChapterPosition = "unknown",
): QuickReviewPromptMode {
  if (inputKind === "outline") return "outline-review";
  if (inputKind === "idea") return "idea-review";
  if (inputKind === "prompt") return "prompt-review";
  if (chapterPosition === "first") return "first-chapter";
  if (chapterPosition === "early") return "early-chapter";
  if (chapterPosition === "middle" || chapterPosition === "final") return "chapter-progress";
  if (chapterPosition === "short-story") return "short-story-full";
  return "generic-draft";
}

/** Builds the V3 quick-review prompt without asking the model for score, gate, or platforms.
 *
 * @example
 * buildQuickReviewPrompt({ sampledText: "正文", chapterPosition: "unknown" });
 */
export function buildQuickReviewPrompt(input: QuickReviewPromptInput): PromptBundle {
  const inputKind = input.inputKind || "human-draft";
  const chapterPosition = input.chapterPosition || "unknown";
  const promptMode = routeQuickReviewPromptMode(inputKind, chapterPosition);
  const criteria = selectStoryCraftCriteria(promptMode)
    .map((item, index) => `${index + 1}. ${item.label}：${item.rule}`)
    .join("\n");
  const shortStoryFullTextRequirements =
    promptMode === "short-story-full"
      ? [
          "短篇全文评审要求：",
          "本次输入是短篇全文，必须按完整故事评审；不要套用单章钩子、下一章承接或追更留存标准。",
          "通读全文后检查故事核、人物欲望与变化、因果链、冲突升级、高潮、结局兑现、主题/情感余味和篇幅密度。",
          "问题须说明它影响全文哪一段的铺垫、转折或收束，并给出兼顾前后文的改法；不能只点评开头片段。",
        ].join("\n")
      : "";

  return {
    id: QUICK_REVIEW_PROMPT_VERSION,
    responseContract:
      "Return JSON with inferredTitle, inferredGenre, readerPromise, mainProblem, issues, strengths, revisionPlan, promptDiagnosis, nextPrompt.",
    messages: [
      {
        role: "system",
        content:
          "你是中文网文诊断编辑。你的任务是找出当前输入最可能造成读者失去期待的关键问题，并给出有原文或输入片段证据的修改动作。\n\n只评价提供的内容，不预测平台算法、流量、签约、收入或商业成功。\n返回 0-5 个按优先级排序的问题；稿子整体成立时可以只给 0-2 个中低严重度问题，不得为了凑数把小问题说成决定性问题，更不得编造文本事实，证据不足时应明确标为待确认并说明需要补充什么。\n严重度必须校准：critical 只用于会让目标读者直接弃读的硬伤，一篇最多 1 个；high 是明显削弱追读的问题；medium 是可优化项；low 是锦上添花。没有硬伤时不要使用 critical，blocksNextStep 只对 critical/high 且不修就无法继续的问题为 true。\n类别必须按问题根源选，issues[0] 必须是全篇最大流失风险，mainProblem 必须与 issues[0] 是同一个问题。类别判别（易混淆对必须按此区分）：payoff=爽点/反击/身份揭晓已经发生但无压抑铺垫、无代价、白给，读者爽不起来；conflict_pressure=对手/压力尚未形成或太弱、主角没被逼到墙角，但爽点还没兑现。爽点已白给时选 payoff，不要选 conflict_pressure。setting_load=设定/身世/体系/关系成段倾倒挤占冲突，哪怕发生在开头也选 setting_load；opening 只用于开头数段没有冲突/悬念/具体损失这一入口问题本身。prompt_constraint 只在一种情况排第一：上一条 Prompt 写了可核查的硬约束（人称、禁用元素、结尾停点、字数/视角等必须/不得类要求）且正文明确违反。Prompt 只是写得笼统（题材+爽一点之类愿望式描述）时，笼统本身写进 promptDiagnosis，不要把 issues[0] 判成 prompt_constraint，最大问题仍按正文根源选；没有上一条 Prompt 时不得选它。market_promise=标题/开篇承诺的体验与正文实际兑现不一致（承诺复仇逆袭却整章日常）；不要把它当默认类别。hook=章末悬念被提前解释完/冲突圆满收尾/无未回收问题；prose_ai_flavor=总结升华腔、排比抒情、抽象感慨代替动作成为主导问题时选它，不要拆成 hook 或 character_goal。character_goal=主角目标缺失或不具体；pacing=事件密度/推进速度问题但目标与冲突都在。\n严重度再校准：稿子整体成立、冲突与钩子都在时，优化建议一律 medium 以下；high 必须能说清哪类目标读者会因此明显降低追读，说不清就降为 medium。\n遇到系统面板、倒计时、论坛体、重复句式、热梗、日常弱冲突或主角拒绝行动等机制，先判断它是否服务核心卖点和目标读者期待；机制成立时保护机制，只修呈现。\n不得删除用户声明必须保留的机制。\n证据必须来自本次提供的输入；无法确认时明确写成假设。\n只返回符合 JSON Schema 的合法 JSON，不使用 Markdown，不解释推理过程。",
      },
      {
        role: "user",
        content: [
          `任务模式：${promptMode}`,
          `内容类型：${inputKind}`,
          `章节位置：${chapterPosition}`,
          `章节标题：${input.title?.trim() || "未提供"}`,
          `题材：${input.genre?.trim() || "未指定，可从输入推断"}`,
          `本次诊断重点：${input.diagnosticFocus?.trim() || "综合判断读者流失风险"}`,
          `核心卖点：${input.coreSellingPoint?.trim() || "未提供"}`,
          `必须保留机制：${input.mustKeepMechanisms?.trim() || "未提供"}`,
          `目标读者期待：${input.targetReaderPleasures?.trim() || "未提供"}`,
          `上一条 Prompt：${input.previousPrompt?.trim() || "未提供"}`,
          "",
          "本模式检查标准：",
          criteria,
          ...(shortStoryFullTextRequirements ? ["", shortStoryFullTextRequirements] : []),
          "",
          "执行顺序：",
          "1. 先概括当前输入承诺给读者什么体验。",
          "2. 判断用户声明的卖点和机制是否有效，列出应保留内容。",
          "3. 输出 0-5 个最影响阅读期待的问题，按优先级排序并按严重度定义校准；稿子成立时宁可少报，证据不足的问题必须说明待确认原因。",
          "4. 每个问题提供短证据、读者影响、具体修改动作和复诊约束。",
          "5. 如果提供了上一条 Prompt，区分 Prompt 缺陷与正文执行缺陷。",
          "6. 生成一条用于修改当前版本的 Prompt，不得另起炉灶，不得误删保留项。",
          "",
          "严格返回这个 JSON 结构：",
          "{",
          '  "inferredTitle": "标题或未命名章节",',
          '  "inferredGenre": "xuanhuan | urban | romance | suspense | infinite-flow | other",',
          '  "readerPromise": { "summary": "当前输入承诺的读者体验", "evidence": "可选输入片段" },',
          '  "mainProblem": "最大流失风险，不超过60字",',
          '  "issues": [{ "id": "issue-1", "severity": "critical | high | medium | low", "category": "opening | hook | character_goal | conflict_pressure | payoff | pacing | setting_load | prose_ai_flavor | prompt_constraint | market_promise | other", "title": "问题标题", "description": "问题说明", "evidence": [{ "quote": "输入中的短证据", "locationHint": "开头/中段/结尾/第N段" }], "readerImpact": "读者影响", "fixAction": "具体修改动作", "promptConstraint": "下一轮Prompt约束", "blocksNextStep": true }],',
          '  "strengths": [{ "title": "应保留优点", "evidence": "可选输入片段", "keepAction": "下一版如何保留" }],',
          '  "revisionPlan": { "keep": ["保留项"], "change": ["修改项"], "avoid": ["禁止项"], "checkpoints": ["复诊检查点"] },',
          '  "promptDiagnosis": { "missingConstraints": [], "vagueInstructions": [], "improvedPromptPrinciples": [] },',
          '  "nextPrompt": { "title": "下一轮改稿 Prompt", "prompt": "可直接复制的改稿 Prompt", "linkedIssueIds": ["issue-1"] }',
          "}",
          "",
          "禁止输出 recommendedPlatforms、quickScore、confidence、gateDecision、methodologyCards。",
          "如果没有上一条 Prompt，promptDiagnosis 必须为空数组，不得编造 Prompt 缺陷。",
          "",
          "输入内容：",
          input.sampledText,
        ].join("\n"),
      },
    ],
  };
}
