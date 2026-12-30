import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ProviderPreset } from "@ai-novel-diagnosis/ai-core";
import { ModelUsageRepository } from "@/dao/repositories/model-usage.repository";
import { estimateChatUsage } from "@/shared/utils/estimate-tokens";
import { ProviderConfigDto } from "./dto/provider-config.dto";

export interface ProviderMessage {
  role: "system" | "user";
  content: string;
}

/** Attribution metadata persisted alongside each usage event. */
export interface ProviderUsageMeta {
  jobId?: string;
  stage?: string;
  component?: string;
  requestKind?: string;
}

export interface ProviderChatOptions {
  maxOutputTokens?: number;
  jsonSchema?: {
    name: string;
    schema: Record<string, unknown>;
  };
  /**
   * "Test mode" — shorten timeouts and skip the AI Horde polling loop so
   * /provider/test returns within ~15s even when shared-gpu queue is busy.
   * Real diagnosis paths leave this undefined.
   */
  testMode?: boolean;
  usageMeta?: ProviderUsageMeta;
}

interface OpenAICompatibleContentPart {
  type?: string;
  text?: string;
  content?: string;
  reasoning_content?: string;
  reasoning?: string;
}

interface OpenAICompatibleChatChoice {
  message?: {
    content?: string | Array<string | OpenAICompatibleContentPart> | null;
    reasoning_content?: string | null;
    reasoning?: string | null;
    refusal?: string | null;
    tool_calls?: Array<{
      function?: {
        arguments?: string | null;
      };
    }> | null;
    [key: string]: unknown;
  };
  text?: string | null;
  finish_reason?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  [key: string]: unknown;
}

interface ExtractedProviderContent {
  text: string;
  source:
    | "message_content"
    | "reasoning_content"
    | "content_with_reasoning"
    | "choice_text"
    | "tool_call_arguments"
    | "empty";
}

interface OpenAICompatibleChatResponse {
  choices?: OpenAICompatibleChatChoice[];
  model?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface OpenAICompatibleModelListResponse {
  data?: Array<{ id?: string; owned_by?: string } | string>;
  models?: Array<{ id?: string; name?: string } | string>;
}

type ProviderPresetWithId = ProviderPreset & {
  id: string;
  baseUrlOptions?: Array<{ label: string; url: string }>;
};

const providerPresets: ProviderPresetWithId[] = [
  {
    id: "shared-gpu",
    label: "免费共享算力",
    kind: "openai-compatible",
    baseUrl: "",
    model: "",
    modelOptions: [],
    jsonMode: false,
    needsApiKey: false,
  },
  {
    id: "doubao",
    label: "豆包/火山方舟",
    kind: "openai-compatible",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    baseUrlOptions: [
      {
        label: "火山方舟标准推理",
        url: "https://ark.cn-beijing.volces.com/api/v3",
      },
      {
        label: "火山方舟 Coding Plan",
        url: "https://ark.cn-beijing.volces.com/api/coding/v3",
      },
      {
        label: "火山方舟 Plan 套餐",
        url: "https://ark.cn-beijing.volces.com/api/plan/v3",
      },
    ],
    model: "doubao-seed-2-0-mini-260428",
    modelOptions: [
      "doubao-seed-2-0-mini-260428",
      "doubao-seed-2-0-lite-260428",
      "doubao-seed-2-1-turbo-260628",
      "doubao-seed-2-1-pro-260628",
      "doubao-seed-2.0-mini",
      "doubao-seed-2.0-lite",
      "doubao-seed-2.0-pro",
      "doubao-seed-2.0-code",
      "ark-code-latest",
      "doubao-seed-1-6",
    ],
    jsonMode: false,
    needsApiKey: true,
  },
  {
    id: "zhipu",
    label: "智谱",
    kind: "openai-compatible",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    baseUrlOptions: [
      {
        label: "智谱标准推理",
        url: "https://open.bigmodel.cn/api/paas/v4",
      },
      {
        label: "智谱 Coding Plan",
        url: "https://open.bigmodel.cn/api/coding/paas/v4",
      },
    ],
    model: "glm-5.2",
    modelOptions: [
      "glm-5.2",
      "glm-5-turbo",
      "glm-4.7",
      "glm-5.2-air",
      "glm-4.6",
      "glm-4.5",
      "glm-4.5-air",
      "glm-4.5-x",
      "glm-4-flash-250414",
    ],
    jsonMode: false,
    needsApiKey: true,
  },
  {
    id: "qwen",
    label: "阿里云百炼/通义千问",
    kind: "openai-compatible",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    baseUrlOptions: [
      {
        label: "百炼中国站",
        url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      },
      {
        label: "百炼国际站",
        url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      },
    ],
    model: "qwen-plus",
    modelOptions: [
      "qwen-plus",
      "qwen-plus-latest",
      "qwen3-max",
      "qwen3-max-preview",
      "qwen-max",
      "qwen-max-latest",
      "qwen-flash",
      "qwen-turbo",
      "qwen-turbo-latest",
      "qwen3.5-plus",
      "qwen3.5-flash",
      "qwen3-coder-plus",
      "qwen3-coder-flash",
      "qwq-plus",
    ],
    jsonMode: false,
    needsApiKey: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    kind: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    baseUrlOptions: [
      { label: "DeepSeek 官方 API", url: "https://api.deepseek.com/v1" },
    ],
    model: "deepseek-chat",
    modelOptions: ["deepseek-chat", "deepseek-reasoner"],
    jsonMode: false,
    needsApiKey: true,
  },
  {
    id: "custom",
    label: "自定义 / 中转服务",
    kind: "openai-compatible",
    baseUrl: "",
    baseUrlOptions: [
      { label: "new-api 中转", url: "https://new-api.rugao.me/v1" },
      { label: "OpenAI 官方", url: "https://api.openai.com/v1" },
    ],
    model: "",
    modelOptions: ["deepseek-v4-flash"],
    jsonMode: false,
    needsApiKey: true,
  },
  {
    id: "ollama",
    label: "Ollama 本地模型",
    kind: "openai-compatible",
    baseUrl: "http://localhost:11434/v1",
    baseUrlOptions: [
      { label: "本机 Ollama", url: "http://localhost:11434/v1" },
    ],
    model: "qwen2.5:7b",
    modelOptions: ["qwen2.5:7b", "qwen3:8b", "llama3.1:8b"],
    jsonMode: false,
    needsApiKey: false,
  },
  {
    id: "local",
    label: "本地 OpenAI 兼容模型",
    kind: "openai-compatible",
    baseUrl: "http://localhost:5000/api/v1",
    baseUrlOptions: [
      { label: "本机 5000", url: "http://localhost:5000/api/v1" },
      { label: "本机 8000", url: "http://localhost:8000/v1" },
      { label: "本机 Ollama", url: "http://localhost:11434/v1" },
    ],
    model: "",
    modelOptions: [],
    jsonMode: false,
    needsApiKey: false,
  },
  {
    id: "mock",
    label: "本地演示",
    kind: "mock",
    baseUrl: "",
    model: "",
    modelOptions: [],
    jsonMode: false,
    needsApiKey: false,
  },
  {
    id: "new-api",
    label: "new-api（DeepSeek 兼容）",
    kind: "openai-compatible",
    baseUrl: "https://new-api.rugao.me/v1",
    baseUrlOptions: [
      { label: "内置 new-api", url: "https://new-api.rugao.me/v1" },
    ],
    model: "deepseek-v4-flash",
    modelOptions: ["deepseek-v4-flash"],
    jsonMode: false,
    needsApiKey: true,
  },
];

const defaultSharedGpuFallback = {
  // API key comes from provider.sharedGpuAnonymousApiKey (ConfigService),
  // resolved where used — see getSharedGpuAnonymousApiKey().
  baseUrl: "https://aihorde.net/api/v2",
  label: "AI Horde 匿名共享池",
};

// Shared/public providers often queue for a while during book-scale analysis.
// Match the web proxy ceiling so the API service does not give up first.
// Deployments can still override this via PROVIDER_REQUEST_TIMEOUT_MS.
const DEFAULT_PROVIDER_TIMEOUT_MS = 600_000;
const MAX_ERROR_BODY_LENGTH = 1_000;
const DEFAULT_LENGTH_RETRY_MAX_OUTPUT_TOKENS = 8_192;

// Transient HTTP statuses worth an automatic retry: provider overload
// (429/503), upstream gateway hiccups (500/502/504). Auth/validation 4xx are
// not in this set — retrying those just burns another doomed request.
const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const DEFAULT_TRANSIENT_RETRY_MAX = 2;
const DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS = 2_000;
// Respect Retry-After when the provider sends one, but never sleep forever.
const TRANSIENT_RETRY_DELAY_CAP_MS = 60_000;

// Test-mode budgets: /provider/test must return fast so authors get clear
// feedback. The shared-gpu path skips the polling loop entirely — submission
// success is enough to validate the queue accepted our call.
const TEST_MODE_TIMEOUT_MS = 15_000;
const TEST_MODE_MAX_OUTPUT_TOKENS = 64;

// Usage-event error snippets stay short: they are for triage, not forensics.
const MAX_USAGE_ERROR_LENGTH = 500;

function sanitizeTokenCount(
  reported: number | undefined,
  fallback: number,
): number {
  return Number.isFinite(reported) && reported! >= 0
    ? Math.round(reported!)
    : fallback;
}

function toUsageErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPrivateIpAddress(address: string) {
  if (address === "::1") return true;
  if (address.startsWith("fe80:")) return true;
  if (address.startsWith("fc") || address.startsWith("fd")) return true;

  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }

  const [first, second] = parts;
  return (
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first === 0
  );
}

function isAllowedLocalProvider(provider: ProviderConfigDto, url: URL) {
  const localHosts = ["localhost", "127.0.0.1", "::1"];
  const isLocalHost = localHosts.includes(url.hostname);
  const preset = provider.preset;

  // Ollama preset is always allowed on its local default port.
  if (preset === "ollama") {
    return (
      url.protocol === "http:" &&
      isLocalHost &&
      (url.port === "" || url.port === "11434")
    );
  }

  // "local" and "custom" presets allow any local http port so users can
  // point at self-hosted OpenAI-compatible servers (vLLM, LM Studio, etc.).
  if (preset === "local" || preset === "custom") {
    return url.protocol === "http:" && isLocalHost;
  }

  return false;
}

function isLocalBaseUrl(baseUrl?: string) {
  if (!baseUrl) {
    return false;
  }
  try {
    const url = new URL(baseUrl);
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "::1"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

@Injectable()
export class ModelProviderService {
  private readonly logger = new Logger(ModelProviderService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly modelUsage: ModelUsageRepository,
  ) {}

  /** Reads provider timeout from ConfigService (not process.env directly). */
  private getConfiguredProviderTimeoutMs(): number {
    const raw = this.configService.get<number>("provider.requestTimeoutMs");
    return Number.isFinite(raw) && raw! > 0
      ? raw!
      : DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  /** Reads length retry max output tokens from ConfigService. */
  private getConfiguredLengthRetryMaxOutputTokens(): number {
    const raw = this.configService.get<number>(
      "provider.lengthRetryMaxOutputTokens",
    );
    return Number.isFinite(raw) && raw! > 0
      ? raw!
      : DEFAULT_LENGTH_RETRY_MAX_OUTPUT_TOKENS;
  }

  /** Reads transient-retry budget from ConfigService (not process.env). */
  private getConfiguredTransientRetryMax(): number {
    const raw = this.configService.get<number>("provider.transientRetryMax");
    return Number.isFinite(raw) && raw! >= 0
      ? Math.floor(raw!)
      : DEFAULT_TRANSIENT_RETRY_MAX;
  }

  /** Reads transient-retry backoff base from ConfigService (not process.env). */
  private getConfiguredTransientRetryBaseDelayMs(): number {
    const raw = this.configService.get<number>(
      "provider.transientRetryBaseDelayMs",
    );
    return Number.isFinite(raw) && raw! >= 0
      ? Math.floor(raw!)
      : DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS;
  }

  /** Reads shared GPU config from ConfigService (not process.env directly). */
  private getSharedGpuConfig() {
    return {
      baseUrl: this.configService.get<string>("provider.sharedGpu.baseUrl"),
      apiKey: this.configService.get<string>("provider.sharedGpu.apiKey"),
      model: this.configService.get<string>("provider.sharedGpu.model"),
      jsonMode: this.configService.get<boolean>(
        "provider.sharedGpu.jsonMode",
        false,
      ),
    };
  }

  /** AI Horde anonymous pool key — configurable, defaults to the documented public value. */
  private getSharedGpuAnonymousApiKey(): string {
    return (
      this.configService.get<string>("provider.sharedGpuAnonymousApiKey") ||
      "0000000000"
    );
  }

  getPresets() {
    return providerPresets.filter((item) => item.id !== "new-api");
  }

  async test(provider: ProviderConfigDto) {
    const startedAt = Date.now();
    const resolved = this.resolve(provider);
    const presetTag = provider.preset || "custom";
    const path =
      resolved.kind === "mock"
        ? "mock"
        : this.shouldUseSharedGpuFallback(provider, resolved)
          ? "shared-gpu-fallback"
          : "openai-compatible";
    this.logger.log(
      {
        action: "provider.test.start",
        preset: presetTag,
        kind: resolved.kind,
        path,
      },
      "/provider/test invoked",
    );

    try {
      if (resolved.kind === "mock") {
        const result = {
          ok: true,
          provider: "mock",
          preset: presetTag,
          message: "mock provider ready",
        };
        this.logger.log(
          {
            action: "provider.test.done",
            preset: presetTag,
            path,
            ok: true,
            durationMs: Date.now() - startedAt,
          },
          "/provider/test ok",
        );
        return result;
      }

      const result = await this.chat(
        resolved,
        [
          {
            role: "system",
            content: "你是连接测试器。只返回 JSON，不要解释。",
          },
          {
            role: "user",
            content: '请返回 {"ok":true,"message":"connected"}',
          },
        ],
        { maxOutputTokens: TEST_MODE_MAX_OUTPUT_TOKENS, testMode: true },
      );

      this.logger.log(
        {
          action: "provider.test.done",
          preset: presetTag,
          path,
          ok: true,
          durationMs: Date.now() - startedAt,
          model: resolved.model,
        },
        "/provider/test ok",
      );

      return {
        ok: true,
        provider: resolved.kind,
        preset: presetTag,
        model: resolved.model,
        raw: result,
      };
    } catch (error) {
      this.logger.warn(
        {
          action: "provider.test.failed",
          preset: presetTag,
          path,
          durationMs: Date.now() - startedAt,
          message: error instanceof Error ? error.message : String(error),
        },
        "/provider/test failed",
      );
      throw error;
    }
  }

  async chat(
    provider: ProviderConfigDto,
    messages: ProviderMessage[],
    options: ProviderChatOptions = {},
  ) {
    const resolved = this.resolve(provider);
    if (resolved.kind === "mock") {
      throw new BadRequestException(
        "Mock provider does not support chat calls.",
      );
    }

    this.assertSharedGpuConfigComplete(provider, resolved);
    if (this.shouldUseSharedGpuFallback(provider, resolved)) {
      return this.callSharedGpuFallback(provider, messages, options);
    }

    return this.callOpenAICompatible(resolved, messages, options);
  }

  async listModels(provider: ProviderConfigDto) {
    const resolved = this.resolve(provider);
    if (resolved.kind === "mock") {
      return { models: [] };
    }

    if (!resolved.baseUrl) {
      throw new BadRequestException(
        "OpenAI-compatible provider requires baseUrl before listing models.",
      );
    }

    await this.assertSafeProviderBaseUrl(resolved);

    const preset = providerPresets.find((item) => item.id === provider.preset);
    if (preset?.needsApiKey !== false && !resolved.apiKey) {
      const providerLabel = preset?.label || "OpenAI-compatible provider";
      throw new BadRequestException(
        `${providerLabel} 需要先填写你自己的 API Key，才能拉取模型列表。`,
      );
    }

    const response = await this.fetchWithTimeout(
      `${this.normalizeBaseUrl(resolved.baseUrl)}/models`,
      {
        method: "GET",
        headers: this.buildOpenAICompatibleHeaders(resolved),
      },
      TEST_MODE_TIMEOUT_MS,
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new BadRequestException(
        `Provider model list failed: ${response.status} ${errorText.slice(
          0,
          MAX_ERROR_BODY_LENGTH,
        )}`,
      );
    }

    const payload =
      (await response.json()) as OpenAICompatibleModelListResponse;
    return { models: this.extractModelIds(payload) };
  }

  resolve(provider: ProviderConfigDto): ProviderConfigDto {
    if (provider.kind === "mock") {
      return provider;
    }

    const preset = providerPresets.find((item) => item.id === provider.preset);

    if (provider.preset === "shared-gpu") {
      const sharedGpu = this.getSharedGpuConfig();
      return {
        ...provider,
        kind: "openai-compatible",
        baseUrl: sharedGpu.baseUrl ?? undefined,
        apiKey: sharedGpu.apiKey ?? undefined,
        model: sharedGpu.model ?? undefined,
        jsonMode: sharedGpu.jsonMode ?? preset?.jsonMode ?? false,
      };
    }

    return {
      ...provider,
      kind: "openai-compatible",
      baseUrl: provider.baseUrl?.trim() || preset?.baseUrl,
      model: provider.model?.trim() || preset?.model,
      jsonMode: provider.jsonMode ?? preset?.jsonMode ?? false,
    };
  }

  private async callOpenAICompatible(
    provider: ProviderConfigDto,
    messages: ProviderMessage[],
    options: ProviderChatOptions,
    hasRetriedLength = false,
  ): Promise<string> {
    if (!provider.baseUrl || !provider.model) {
      if (provider.preset === "shared-gpu") {
        throw new BadRequestException(
          "免费共享算力尚未配置：请在 API 服务环境变量中设置 SHARED_GPU_BASE_URL 和 SHARED_GPU_MODEL。",
        );
      }

      throw new BadRequestException(
        "OpenAI-compatible provider requires baseUrl and model.",
      );
    }

    await this.assertSafeProviderBaseUrl(provider);

    const preset = providerPresets.find((item) => item.id === provider.preset);
    if (preset?.needsApiKey !== false && !provider.apiKey) {
      const providerLabel = preset?.label || "OpenAI-compatible provider";
      throw new BadRequestException(
        `${providerLabel} 需要你自己的 API Key：请到 AI 设置里填写，或换回免费共享算力。`,
      );
    }

    const url = `${this.normalizeBaseUrl(provider.baseUrl)}/chat/completions`;
    const body: Record<string, unknown> = {
      model: provider.model,
      messages,
      temperature: provider.temperature ?? 0.2,
    };
    if (options.maxOutputTokens) {
      body.max_tokens = options.maxOutputTokens;
    }

    if (options.jsonSchema && this.shouldUseJsonSchema(provider)) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: options.jsonSchema.name,
          strict: true,
          schema: options.jsonSchema.schema,
        },
      };
    } else if (provider.jsonMode || options.jsonSchema) {
      body.response_format = { type: "json_object" };
    }

    const headers = this.buildOpenAICompatibleHeaders(provider);
    headers["content-type"] = "application/json";

    // Each HTTP attempt gets its own usage event, so retries (json-schema
    // fallback, length-truncation, transient 429/5xx) surface as separate
    // rows via metadata.attempt.
    const { response, transientRetryCount, finalAttemptStartedAt } =
      await this.fetchChatCompletionWithTransientRetry(
        url,
        {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        },
        options,
        {
          provider,
          messages,
          baseAttempt: hasRetriedLength ? "length-retry" : "initial",
        },
      );
    const requestStartedAt = finalAttemptStartedAt;
    const attempt =
      transientRetryCount > 0
        ? `transient-retry-${transientRetryCount}`
        : hasRetriedLength
          ? "length-retry"
          : "initial";

    if (!response.ok) {
      const errorText = await response.text();
      const retryHint =
        transientRetryCount > 0
          ? `（已自动重试 ${transientRetryCount} 次仍失败，可稍后手动重试或切换模型）`
          : "";
      const message = `Provider request failed: ${response.status} ${errorText.slice(
        0,
        MAX_ERROR_BODY_LENGTH,
      )}${retryHint}`;
      // 429/5xx already burned the transient-retry budget above, so the
      // json_schema fallback only fires when the provider actually rejected
      // the format itself (non-transient 4xx) — retrying an overloaded
      // provider without json_schema would just waste another call.
      const shouldFallBackToJsonMode =
        options.jsonSchema &&
        body.response_format &&
        (response.status === 400 || response.status === 422) &&
        /response_format|json_schema|json mode|structured output/i.test(
          errorText,
        );
      this.recordModelUsage({
        provider,
        messages,
        requestMs: Date.now() - requestStartedAt,
        success: false,
        error: message,
        usageMeta: options.usageMeta,
        attempt: shouldFallBackToJsonMode ? "json-schema-fallback" : attempt,
      });
      if (shouldFallBackToJsonMode) {
        return this.callOpenAICompatible(provider, messages, {
          ...options,
          jsonSchema: undefined,
        });
      }

      throw new BadRequestException(message);
    }

    const data = (await response.json()) as OpenAICompatibleChatResponse;
    const firstChoice = data.choices?.[0];
    const extracted = this.extractOpenAICompatibleContent(firstChoice, options);
    if (
      this.isLengthTruncated(firstChoice) &&
      this.canRetryLength(options, hasRetriedLength)
    ) {
      this.recordModelUsage({
        provider,
        messages,
        completionText: extracted.text,
        usage: data.usage,
        model: data.model,
        requestMs: Date.now() - requestStartedAt,
        success: true,
        usageMeta: options.usageMeta,
        attempt: "length-truncated",
      });
      return this.callOpenAICompatible(
        provider,
        messages,
        {
          ...options,
          maxOutputTokens: this.lengthRetryMaxOutputTokens(options),
        },
        true,
      );
    }

    if (this.isLengthTruncated(firstChoice) && !extracted.text) {
      const message = this.describeLengthTruncatedProviderContent(
        firstChoice,
        options,
      );
      this.recordModelUsage({
        provider,
        messages,
        requestMs: Date.now() - requestStartedAt,
        success: false,
        error: message,
        usageMeta: options.usageMeta,
        attempt,
      });
      throw new BadRequestException(message);
    }

    if (!extracted.text) {
      const message = this.describeMissingProviderContent(firstChoice);
      this.recordModelUsage({
        provider,
        messages,
        requestMs: Date.now() - requestStartedAt,
        success: false,
        error: message,
        usageMeta: options.usageMeta,
        attempt,
      });
      throw new BadRequestException(message);
    }

    this.recordModelUsage({
      provider,
      messages,
      completionText: extracted.text,
      usage: data.usage,
      model: data.model,
      requestMs: Date.now() - requestStartedAt,
      success: true,
      usageMeta: options.usageMeta,
      attempt,
    });
    return extracted.text;
  }

  /**
   * Fire-and-forget usage bookkeeping. A failed insert must never break the
   * user's diagnosis request, so errors are logged and swallowed here.
   */
  private recordModelUsage(input: {
    provider: ProviderConfigDto;
    messages: ProviderMessage[];
    completionText?: string;
    usage?: OpenAICompatibleChatResponse["usage"];
    model?: string;
    requestMs: number;
    success: boolean;
    error?: unknown;
    usageMeta?: ProviderUsageMeta;
    attempt: string;
  }): void {
    const estimated = estimateChatUsage(
      input.messages.map((message) => message.content).join("\n"),
      input.completionText ?? "",
    );
    const usage = input.usage;
    const promptTokens = sanitizeTokenCount(
      usage?.prompt_tokens,
      estimated.promptTokens,
    );
    const completionTokens = sanitizeTokenCount(
      usage?.completion_tokens,
      estimated.completionTokens,
    );

    void this.modelUsage
      .insertUsageEvent({
        jobId: input.usageMeta?.jobId,
        stage: input.usageMeta?.stage,
        component: input.usageMeta?.component,
        requestKind: input.usageMeta?.requestKind,
        provider: input.provider.kind || "openai-compatible",
        preset: input.provider.preset || "custom",
        model: input.model || input.provider.model || "unknown-model",
        promptTokens,
        completionTokens,
        totalTokens: sanitizeTokenCount(
          usage?.total_tokens,
          promptTokens + completionTokens,
        ),
        requestMs: Math.max(0, Math.round(input.requestMs)),
        estimated: !usage,
        success: input.success,
        error: input.success
          ? undefined
          : toUsageErrorText(input.error).slice(0, MAX_USAGE_ERROR_LENGTH),
        metadata: {
          ...input.usageMeta,
          attempt: input.attempt,
        },
      })
      .catch((error: unknown) => {
        this.logger.warn(
          {
            action: "provider.usage.insert_failed",
            preset: input.provider.preset,
            message: toUsageErrorText(error),
          },
          "Failed to persist model usage event",
        );
      });
  }

  private isLengthTruncated(choice: OpenAICompatibleChatChoice | undefined) {
    return choice?.finish_reason === "length";
  }

  private canRetryLength(
    options: ProviderChatOptions,
    hasRetriedLength: boolean,
  ) {
    if (hasRetriedLength || options.testMode) {
      return false;
    }

    return (
      this.lengthRetryMaxOutputTokens(options) > (options.maxOutputTokens ?? 0)
    );
  }

  /**
   * POST /chat/completions with automatic retry on transient failures
   * (429/5xx overload, network resets). Timeouts are NOT retried — a call
   * that already exhausted the 10-minute queue budget should surface to the
   * author instead of silently doubling the wait. Usage rows are recorded for
   * every abandoned attempt; the final response (ok or not) is handed back
   * for the caller's existing bookkeeping, so each HTTP attempt still maps to
   * exactly one usage event.
   */
  private async fetchChatCompletionWithTransientRetry(
    url: string,
    init: RequestInit,
    options: ProviderChatOptions,
    context: {
      provider: ProviderConfigDto;
      messages: ProviderMessage[];
      baseAttempt: string;
    },
  ): Promise<{
    response: Response;
    transientRetryCount: number;
    finalAttemptStartedAt: number;
  }> {
    const maxRetries = options.testMode
      ? 0
      : this.getConfiguredTransientRetryMax();
    const baseDelayMs = this.getConfiguredTransientRetryBaseDelayMs();

    for (let attemptIndex = 0; ; attemptIndex += 1) {
      const attemptStartedAt = Date.now();
      const attemptLabel =
        attemptIndex === 0
          ? context.baseAttempt
          : `transient-retry-${attemptIndex}`;

      let response: Response;
      try {
        response = await this.fetchWithTimeout(
          url,
          init,
          options.testMode ? TEST_MODE_TIMEOUT_MS : undefined,
        );
      } catch (error) {
        // Network-level failure. fetchWithTimeout converts its own timeouts
        // to BadRequestException — those are exhausted queue waits, not
        // jitter, so they surface immediately instead of retrying.
        this.recordModelUsage({
          provider: context.provider,
          messages: context.messages,
          requestMs: Date.now() - attemptStartedAt,
          success: false,
          error,
          usageMeta: options.usageMeta,
          attempt: attemptLabel,
        });
        if (
          error instanceof BadRequestException ||
          attemptIndex >= maxRetries
        ) {
          throw error;
        }
        const delayMs = Math.min(
          baseDelayMs * 2 ** attemptIndex,
          TRANSIENT_RETRY_DELAY_CAP_MS,
        );
        this.logger.warn(
          {
            action: "provider.request.transient_retry",
            kind: "network-error",
            attempt: attemptIndex + 1,
            maxRetries,
            delayMs,
            message: toUsageErrorText(error),
          },
          "Provider network error, retrying",
        );
        await this.sleep(delayMs);
        continue;
      }

      if (
        response.ok ||
        attemptIndex >= maxRetries ||
        !TRANSIENT_HTTP_STATUSES.has(response.status)
      ) {
        return {
          response,
          transientRetryCount: attemptIndex,
          finalAttemptStartedAt: attemptStartedAt,
        };
      }

      const errorText = await response.text();
      const message = `Provider request failed: ${response.status} ${errorText.slice(
        0,
        MAX_ERROR_BODY_LENGTH,
      )}`;
      this.recordModelUsage({
        provider: context.provider,
        messages: context.messages,
        requestMs: Date.now() - attemptStartedAt,
        success: false,
        error: message,
        usageMeta: options.usageMeta,
        attempt: attemptLabel,
      });
      const delayMs = this.resolveTransientRetryDelayMs(
        response,
        baseDelayMs,
        attemptIndex,
      );
      this.logger.warn(
        {
          action: "provider.request.transient_retry",
          status: response.status,
          attempt: attemptIndex + 1,
          maxRetries,
          delayMs,
        },
        "Provider transient failure, retrying",
      );
      await this.sleep(delayMs);
    }
  }

  /**
   * Backoff before the next transient retry: honor Retry-After when the
   * provider sends a usable one (clamped to at least the configured base and
   * at most the cap), otherwise exponential from the base delay.
   */
  private resolveTransientRetryDelayMs(
    response: Response,
    baseDelayMs: number,
    attemptIndex: number,
  ): number {
    const retryAfterSeconds = Number(response.headers?.get("retry-after"));
    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      return Math.min(
        Math.max(retryAfterSeconds * 1000, baseDelayMs),
        TRANSIENT_RETRY_DELAY_CAP_MS,
      );
    }

    return Math.min(
      baseDelayMs * 2 ** attemptIndex,
      TRANSIENT_RETRY_DELAY_CAP_MS,
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private buildOpenAICompatibleHeaders(provider: ProviderConfigDto) {
    const headers: Record<string, string> = {};
    if (provider.apiKey) {
      headers.authorization = `Bearer ${provider.apiKey}`;
    }

    return headers;
  }

  private extractModelIds(payload: OpenAICompatibleModelListResponse) {
    const rawModels = payload.data ?? payload.models ?? [];
    const ids = rawModels
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }

        return item.id || item.name || "";
      })
      .map((item) => item.trim())
      .filter(Boolean);

    return Array.from(new Set(ids)).sort((left, right) =>
      left.localeCompare(right),
    );
  }

  private lengthRetryMaxOutputTokens(options: ProviderChatOptions) {
    const configuredMax = this.getConfiguredLengthRetryMaxOutputTokens();
    const requested = options.maxOutputTokens ?? 0;
    return Math.min(configuredMax, Math.max(4096, requested * 4));
  }

  private extractOpenAICompatibleContent(
    choice: OpenAICompatibleChatChoice | undefined,
    options: ProviderChatOptions,
  ): ExtractedProviderContent {
    const messageContent = this.extractMessageContent(choice);
    const reasoningContent = this.extractReasoningContent(choice);

    if (
      messageContent &&
      reasoningContent &&
      !options.jsonSchema &&
      !this.looksLikeJsonContent(messageContent)
    ) {
      return {
        text: `<think>\n${reasoningContent}\n</think>\n${messageContent}`,
        source: "content_with_reasoning",
      };
    }

    if (messageContent) {
      return { text: messageContent, source: "message_content" };
    }

    if (reasoningContent) {
      return { text: reasoningContent, source: "reasoning_content" };
    }

    const toolCallArguments = this.extractToolCallArguments(choice);
    if (toolCallArguments) {
      return { text: toolCallArguments, source: "tool_call_arguments" };
    }

    if (typeof choice?.text === "string" && choice.text.trim()) {
      return { text: choice.text, source: "choice_text" };
    }

    return { text: "", source: "empty" };
  }

  private looksLikeJsonContent(content: string) {
    const trimmed = content.trimStart();
    return trimmed.startsWith("{") || trimmed.startsWith("[");
  }

  private extractMessageContent(
    choice: OpenAICompatibleChatChoice | undefined,
  ) {
    const messageContent = choice?.message?.content;
    if (typeof messageContent === "string" && messageContent.trim()) {
      return messageContent;
    }
    if (Array.isArray(messageContent)) {
      const text = messageContent
        .map((part) => {
          if (typeof part === "string") {
            return part;
          }
          if (typeof part?.text === "string") {
            return part.text;
          }
          if (typeof part?.content === "string") {
            return part.content;
          }
          if (typeof part?.reasoning_content === "string") {
            return part.reasoning_content;
          }
          if (typeof part?.reasoning === "string") {
            return part.reasoning;
          }
          return "";
        })
        .join("")
        .trim();
      if (text) {
        return text;
      }
    }
    return "";
  }

  private extractReasoningContent(
    choice: OpenAICompatibleChatChoice | undefined,
  ) {
    const candidates = [
      choice?.message?.reasoning_content,
      choice?.message?.reasoning,
      choice?.reasoning_content,
      choice?.reasoning,
    ];
    return (
      candidates
        .find((item) => typeof item === "string" && item.trim())
        ?.trim() ?? ""
    );
  }

  private extractToolCallArguments(
    choice: OpenAICompatibleChatChoice | undefined,
  ) {
    const toolCalls = choice?.message?.tool_calls;
    if (!Array.isArray(toolCalls)) {
      return "";
    }

    return toolCalls
      .map((toolCall) => toolCall.function?.arguments?.trim() || "")
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  private describeMissingProviderContent(
    choice: OpenAICompatibleChatChoice | undefined,
  ) {
    if (!choice) {
      return "Provider response did not include choices.";
    }

    const messageKeys = choice.message ? Object.keys(choice.message) : [];
    const choiceKeys = Object.keys(choice);
    const refusal =
      typeof choice.message?.refusal === "string" &&
      choice.message.refusal.trim()
        ? ` refusal=${choice.message.refusal.slice(0, 120)}`
        : "";
    const finishReason = choice.finish_reason
      ? ` finish_reason=${choice.finish_reason}`
      : "";
    return `Provider response did not include message content.${finishReason} choice_keys=${
      choiceKeys.join(",") || "none"
    } message_keys=${messageKeys.join(",") || "none"}${refusal}`;
  }

  private describeLengthTruncatedProviderContent(
    choice: OpenAICompatibleChatChoice | undefined,
    options: ProviderChatOptions,
  ) {
    const retryMax = this.lengthRetryMaxOutputTokens(options);
    const requested = options.maxOutputTokens ?? "default";
    return `模型输出被截断，Provider 没有返回完整可用正文。finish_reason=length requested_max_tokens=${requested} retry_max_tokens=${retryMax}。请换用更大输出额度/非推理模型，或缩短待分析文本后重试。${this.describeProviderShape(
      choice,
    )}`;
  }

  private describeProviderShape(
    choice: OpenAICompatibleChatChoice | undefined,
  ) {
    if (!choice) {
      return " provider_shape=missing_choice";
    }

    const messageKeys = choice.message ? Object.keys(choice.message) : [];
    const choiceKeys = Object.keys(choice);
    return ` choice_keys=${choiceKeys.join(",") || "none"} message_keys=${
      messageKeys.join(",") || "none"
    }`;
  }

  private shouldUseJsonSchema(provider: ProviderConfigDto) {
    // Local/self-hosted endpoints (Ollama, vLLM, LM Studio, custom localhost)
    // rarely support OpenAI's strict json_schema response_format, so skip it
    // and fall back to plain json_object mode.
    if (
      provider.preset === "shared-gpu" ||
      provider.preset === "ollama" ||
      provider.preset === "local" ||
      isLocalBaseUrl(provider.baseUrl)
    ) {
      return false;
    }

    const baseUrl = provider.baseUrl?.toLowerCase() || "";
    return (
      baseUrl.includes("api.openai.com") ||
      baseUrl.includes("openai.azure.com") ||
      this.configService.get<boolean>(
        "provider.enableOpenaiCompatJsonSchema",
        false,
      )
    );
  }

  private shouldUseSharedGpuFallback(
    originalProvider: ProviderConfigDto,
    resolvedProvider: ProviderConfigDto,
  ) {
    // Only a fully unconfigured shared line falls back to the public pool.
    // A half-configured line is an operator error: silently rerouting the
    // manuscript to anonymous third-party workers would break the promise
    // that the configured endpoint is where the text goes.
    return (
      originalProvider.preset === "shared-gpu" &&
      !resolvedProvider.baseUrl &&
      !resolvedProvider.model
    );
  }

  private assertSharedGpuConfigComplete(
    originalProvider: ProviderConfigDto,
    resolvedProvider: ProviderConfigDto,
  ) {
    if (originalProvider.preset !== "shared-gpu") {
      return;
    }
    const hasBaseUrl = Boolean(resolvedProvider.baseUrl);
    const hasModel = Boolean(resolvedProvider.model);
    if (hasBaseUrl === hasModel) {
      return;
    }
    const missing = hasBaseUrl ? "SHARED_GPU_MODEL" : "SHARED_GPU_BASE_URL";
    throw new BadRequestException(
      `免费共享算力配置不完整：SHARED_GPU_BASE_URL 与 SHARED_GPU_MODEL 必须同时设置，当前缺少 ${missing}。请求已停止，未转投公共模型池。`,
    );
  }

  private async callSharedGpuFallback(
    provider: ProviderConfigDto,
    messages: ProviderMessage[],
    options: ProviderChatOptions,
  ) {
    const requestStartedAt = Date.now();
    try {
      const result = await this.executeSharedGpuFallback(messages, options);
      // The anonymous Horde queue never reports token usage, so counts are
      // always heuristic estimates here (estimated=true on the row).
      this.recordModelUsage({
        provider,
        messages,
        completionText: result,
        requestMs: Date.now() - requestStartedAt,
        success: true,
        usageMeta: options.usageMeta,
        attempt: "initial",
      });
      return result;
    } catch (error) {
      this.recordModelUsage({
        provider,
        messages,
        requestMs: Date.now() - requestStartedAt,
        success: false,
        error,
        usageMeta: options.usageMeta,
        attempt: "initial",
      });
      throw error;
    }
  }

  private async executeSharedGpuFallback(
    messages: ProviderMessage[],
    options: ProviderChatOptions,
  ) {
    const prompt = this.buildSharedGpuFallbackPrompt(messages);
    // Quick review asks for ~1800 tokens of JSON; the old 512 cap truncated
    // it mid-object so the shared pool could never return parseable JSON.
    const maxLength = Math.max(
      64,
      Math.min(1024, options.maxOutputTokens ?? 256),
    );
    const maxContextLength = Math.max(1024, Math.min(8192, prompt.length * 2));

    const submitResponse = await this.fetchWithTimeout(
      `${defaultSharedGpuFallback.baseUrl}/generate/text/async`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          apikey: this.getSharedGpuAnonymousApiKey(),
          "Client-Agent": "ai-novel-diagnosis:shared-fallback",
        },
        body: JSON.stringify({
          prompt,
          params: {
            max_context_length: maxContextLength,
            max_length: maxLength,
            temperature: 0.2,
          },
          trusted_workers: false,
          validated_backends: true,
          slow_workers: true,
        }),
      },
      options.testMode ? TEST_MODE_TIMEOUT_MS : undefined,
    );

    if (!submitResponse.ok) {
      const errorText = await submitResponse.text();
      this.logger.warn(
        `Shared GPU submit failed: ${submitResponse.status} ${errorText.slice(0, 300)}`,
      );
      throw new BadRequestException(
        "免费共享算力暂时不可用，请稍后重试，或在 AI 设置里换成你自己的 API Key。",
      );
    }

    const queued = (await submitResponse.json()) as { id?: string };
    if (!queued.id) {
      throw new BadRequestException(
        "免费共享算力提交成功，但没有返回任务 ID。",
      );
    }

    if (options.testMode) {
      // Test mode validates the endpoint + credentials by confirming the
      // queue accepted our submission. We deliberately skip the polling
      // loop so /provider/test can return in ~1-2s instead of waiting
      // 6-10s for an actual generation that the user doesn't need.
      return `(test mode) shared-gpu task ${queued.id} submitted ok; real diagnosis calls will wait for the result.`;
    }

    for (let attempt = 0; attempt < 90; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const statusResponse = await this.fetchWithTimeout(
        `${defaultSharedGpuFallback.baseUrl}/generate/text/status/${queued.id}`,
        {
          headers: {
            "Client-Agent": "ai-novel-diagnosis:shared-fallback",
          },
        },
      );

      if (!statusResponse.ok) {
        const errorText = await statusResponse.text();
        this.logger.warn(
          `Shared GPU status failed: ${statusResponse.status} ${errorText.slice(0, 300)}`,
        );
        throw new BadRequestException(
          "免费共享算力查询失败，请稍后重试，或在 AI 设置里换成你自己的 API Key。",
        );
      }

      const status = (await statusResponse.json()) as {
        done?: boolean;
        faulted?: boolean;
        generations?: Array<{ text?: string; state?: string }>;
      };
      const text = status.generations?.find((item) => item.text)?.text?.trim();

      if (text) {
        return text;
      }

      if (status.faulted) {
        throw new BadRequestException("免费共享算力任务失败。");
      }

      if (status.done) {
        throw new BadRequestException(
          "免费共享算力已完成任务，但没有返回文本内容。",
        );
      }
    }

    throw new BadRequestException(
      "免费共享算力排队太久已超时，请稍后重试，或在 AI 设置里换成你自己的 API Key。",
    );
  }

  private buildSharedGpuFallbackPrompt(messages: ProviderMessage[]) {
    const joined = messages
      .map(
        (message) =>
          `${message.role === "system" ? "[System]" : "[User]"}\n${
            message.content
          }`,
      )
      .join("\n\n");
    // Small shared-pool models drift into prose unless the JSON-only rule is
    // the last thing they read.
    return `${joined}\n\n[System]\n只输出一个合法 JSON 对象，不要解释，不要 Markdown 代码块，不要在 JSON 前后添加任何文字。`;
  }

  private normalizeBaseUrl(baseUrl: string) {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    return trimmed.replace(/\/chat\/completions\/?$/i, "");
  }

  private async assertSafeProviderBaseUrl(provider: ProviderConfigDto) {
    if (!provider.baseUrl) {
      return;
    }

    let url: URL;
    try {
      url = new URL(provider.baseUrl);
    } catch {
      throw new BadRequestException("Provider baseUrl must be a valid URL.");
    }

    if (isAllowedLocalProvider(provider, url)) {
      return;
    }

    if (url.protocol !== "https:") {
      throw new BadRequestException(
        "Provider baseUrl must use https unless the Ollama preset is selected.",
      );
    }

    const host = url.hostname;
    if (["localhost", "127.0.0.1", "::1"].includes(host)) {
      throw new BadRequestException(
        "Provider baseUrl cannot point to localhost. Use the Ollama preset for local models.",
      );
    }

    const addresses = isIP(host)
      ? [{ address: host }]
      : await lookup(host, { all: true, verbatim: true });
    if (addresses.some((item) => isPrivateIpAddress(item.address))) {
      throw new BadRequestException(
        "Provider baseUrl cannot resolve to a private or link-local address.",
      );
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutOverrideMs?: number,
  ) {
    const controller = new AbortController();
    const timeoutMs =
      timeoutOverrideMs ?? this.getConfiguredProviderTimeoutMs();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        const hint =
          timeoutOverrideMs !== undefined
            ? `连接测试在 ${Math.round(
                timeoutMs / 1000,
              )} 秒内无响应：检查 baseUrl 是否能正常访问，或换一个更快的 provider。`
            : "当前模型可能在排队，可稍后重试或切换；如需更长等待时间，可调大 PROVIDER_REQUEST_TIMEOUT_MS。";
        throw new BadRequestException(hint);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
