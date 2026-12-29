import { ModelProviderService } from "./model-provider.service";
import { ConfigService } from "@nestjs/config";
import type { ModelUsageRepository } from "@/dao/repositories/model-usage.repository";

describe("ModelProviderService shared-gpu fallback", () => {
  const originalFetch = global.fetch;
  const originalSetTimeout = global.setTimeout;

  /** Creates a mock ConfigService that returns provided values for get() */
  function createMockConfigService(
    overrides: Record<string, unknown> = {},
  ): ConfigService {
    return {
      get: jest.fn((key: string) => overrides[key]),
    } as unknown as ConfigService;
  }

  /** In-memory stub so usage recording can be asserted without PGlite. */
  function createStubUsageRepository() {
    return {
      insertUsageEvent: jest.fn().mockResolvedValue({}),
    } as unknown as ModelUsageRepository;
  }

  afterEach(() => {
    global.fetch = originalFetch;
    global.setTimeout = originalSetTimeout;
    delete process.env.SHARED_GPU_BASE_URL;
    delete process.env.SHARED_GPU_MODEL;
    delete process.env.SHARED_GPU_API_KEY;
    delete process.env.SHARED_GPU_JSON_MODE;
    delete process.env.PROVIDER_REQUEST_TIMEOUT_MS;
    jest.restoreAllMocks();
  });

  it("uses the anonymous fallback when shared-gpu env is not configured", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: "job-1" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          done: true,
          faulted: false,
          generations: [{ text: '{"ok":true}' }],
        }),
      });
    global.fetch = fetchMock as never;
    jest.spyOn(global, "setTimeout").mockImplementation(((
      callback: (...args: unknown[]) => void,
    ) => {
      callback();
      return 0 as never;
    }) as unknown as typeof setTimeout);

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "shared-gpu",
        kind: "openai-compatible",
        baseUrl: "",
        apiKey: "",
        model: "",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      { maxOutputTokens: 128 },
    );

    expect(result).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledWith(
      "https://aihorde.net/api/v2/generate/text/async",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          apikey: "0000000000",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://aihorde.net/api/v2/generate/text/status/job-1",
      expect.any(Object),
    );
  });

  it("records a usage event with reported tokens on successful chat calls", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
        model: "gpt-test-2026",
        usage: {
          prompt_tokens: 120,
          completion_tokens: 30,
          total_tokens: 150,
        },
      }),
    });
    global.fetch = fetchMock as never;

    const usageRepository = createStubUsageRepository();
    const service = new ModelProviderService(
      createMockConfigService(),
      usageRepository,
    );
    await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      {
        usageMeta: {
          jobId: "job-1",
          stage: "quick-review",
          component: "analysis",
          requestKind: "diagnosis",
        },
      },
    );

    expect(usageRepository.insertUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "job-1",
        stage: "quick-review",
        component: "analysis",
        requestKind: "diagnosis",
        provider: "openai-compatible",
        preset: "custom",
        model: "gpt-test-2026",
        promptTokens: 120,
        completionTokens: 30,
        totalTokens: 150,
        estimated: false,
        success: true,
        metadata: {
          jobId: "job-1",
          stage: "quick-review",
          component: "analysis",
          requestKind: "diagnosis",
          attempt: "initial",
        },
      }),
    );
  });

  it("records a failed usage event without breaking the thrown diagnosis error", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "upstream exploded",
    });
    global.fetch = fetchMock as never;

    const usageRepository = createStubUsageRepository();
    const service = new ModelProviderService(
      // Transient retries are covered by dedicated tests below; keep this
      // one single-attempt so its assertions stay about usage bookkeeping.
      createMockConfigService({ "provider.transientRetryMax": 0 }),
      usageRepository,
    );
    await expect(
      service.chat(
        {
          preset: "custom",
          kind: "openai-compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test",
          model: "gpt-test",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
      ),
    ).rejects.toThrow("Provider request failed: 503 upstream exploded");

    expect(usageRepository.insertUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        estimated: true,
        error: "Provider request failed: 503 upstream exploded",
      }),
    );
  });

  it("retries transient 429 responses and succeeds on the next attempt", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () =>
          '{"error":{"code":"1305","message":"该模型当前访问量过大，请您稍后再试"}}',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"ok":true}' } }],
        }),
      });
    global.fetch = fetchMock as never;

    const usageRepository = createStubUsageRepository();
    const service = new ModelProviderService(
      createMockConfigService({ "provider.transientRetryBaseDelayMs": 0 }),
      usageRepository,
    );
    const result = await service.chat(
      {
        preset: "qwen",
        kind: "openai-compatible",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        apiKey: "sk-test",
        model: "qwen-plus",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
    );

    expect(result).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The abandoned 429 attempt gets its own usage row...
    expect(usageRepository.insertUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.stringContaining("429"),
        metadata: expect.objectContaining({ attempt: "initial" }),
      }),
    );
    // ...and the successful retry is labeled as the retry attempt.
    expect(usageRepository.insertUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        metadata: expect.objectContaining({ attempt: "transient-retry-1" }),
      }),
    );
  });

  it("stops after the transient retry budget and surfaces the provider error", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => "too busy",
    });
    global.fetch = fetchMock as never;

    const usageRepository = createStubUsageRepository();
    const service = new ModelProviderService(
      createMockConfigService({ "provider.transientRetryBaseDelayMs": 0 }),
      usageRepository,
    );

    await expect(
      service.chat(
        {
          preset: "qwen",
          kind: "openai-compatible",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: "sk-test",
          model: "qwen-plus",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
      ),
    ).rejects.toThrow(/已自动重试 2 次仍失败/);

    // initial + transient-retry-1 + final transient-retry-2 row.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(usageRepository.insertUsageEvent).toHaveBeenCalledTimes(3);
  });

  it("does not retry non-transient 4xx provider failures", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => "bad request",
    });
    global.fetch = fetchMock as never;

    const usageRepository = createStubUsageRepository();
    const service = new ModelProviderService(
      createMockConfigService({ "provider.transientRetryBaseDelayMs": 0 }),
      usageRepository,
    );

    await expect(
      service.chat(
        {
          preset: "qwen",
          kind: "openai-compatible",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: "sk-test",
          model: "qwen-plus",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
      ),
    ).rejects.toThrow("Provider request failed: 400 bad request");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry transient failures in test mode", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => "too busy",
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService({ "provider.transientRetryBaseDelayMs": 0 }),
      createStubUsageRepository(),
    );

    await expect(
      service.chat(
        {
          preset: "qwen",
          kind: "openai-compatible",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: "sk-test",
          model: "qwen-plus",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
        { testMode: true },
      ),
    ).rejects.toThrow("Provider request failed: 429");
    // /provider/test must stay fast — one attempt, no backoff.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("honors Retry-After when the provider sends one", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ "retry-after": "3" }),
        text: async () => "too busy",
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"ok":true}' } }],
        }),
      });
    global.fetch = fetchMock as never;
    const setTimeoutSpy = jest.spyOn(global, "setTimeout").mockImplementation(((
      callback: (...args: unknown[]) => void,
    ) => {
      callback();
      return 0 as never;
    }) as unknown as typeof setTimeout);

    const service = new ModelProviderService(
      createMockConfigService({ "provider.transientRetryBaseDelayMs": 1000 }),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "qwen",
        kind: "openai-compatible",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        apiKey: "sk-test",
        model: "qwen-plus",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
    );

    expect(result).toBe('{"ok":true}');
    // The backoff sleep waited 3s (Retry-After) rather than the 1s base.
    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 3000)).toBe(
      true,
    );
  });

  it("keeps the chat result when the usage insert itself fails", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
      }),
    });
    global.fetch = fetchMock as never;

    const usageRepository = {
      insertUsageEvent: jest.fn().mockRejectedValue(new Error("db down")),
    } as unknown as ModelUsageRepository;
    const service = new ModelProviderService(
      createMockConfigService(),
      usageRepository,
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
    );

    expect(result).toBe('{"ok":true}');
  });

  it("sends json_schema response_format for OpenAI-compatible providers that support it", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      {
        maxOutputTokens: 128,
        jsonSchema: {
          name: "ok_result",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
        },
      },
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(result).toBe('{"ok":true}');
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "ok_result",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
      },
    });
  });

  it("lists models from OpenAI-compatible providers", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ id: "qwen-plus" }, { id: "qwen-max" }, { id: "qwen-plus" }],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.listModels({
      preset: "custom",
      kind: "openai-compatible",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: "sk-test",
      model: "",
      temperature: 0.2,
      jsonMode: false,
    });

    expect(result.models).toEqual(["qwen-max", "qwen-plus"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          authorization: "Bearer sk-test",
        }),
      }),
    );
  });

  it("exposes the Zhipu preset with OpenAI-compatible defaults", () => {
    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const preset = service.getPresets().find((item) => item.id === "zhipu");
    const resolved = service.resolve({
      preset: "zhipu",
      kind: "openai-compatible",
      baseUrl: "",
      apiKey: "sk-test",
      model: "",
      temperature: 0.2,
      jsonMode: false,
    });

    expect(preset).toMatchObject({
      label: "智谱",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-5.2",
      needsApiKey: true,
    });
    expect(resolved).toMatchObject({
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-5.2",
    });
  });

  it("allows custom provider URLs that point to localhost over http", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "http://127.0.0.1:8080/v1",
        apiKey: "sk-test",
        model: "local-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "hello" }],
    );

    expect(result).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8080/v1/chat/completions",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("allows the Ollama preset to call the local default endpoint", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "ollama",
        kind: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
        model: "qwen2.5:7b",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "hello" }],
    );

    expect(result).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:11434/v1/chat/completions",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("normalizes base URL values that already contain the chat/completions suffix", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1/chat/completions",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "hello" }],
    );

    expect(result).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openai.com/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
      }),
    );
  });

  it("accepts OpenAI-compatible content parts arrays", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: [
                { type: "text", text: '{"ok":' },
                { type: "text", text: "true}" },
              ],
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "hello" }],
    );

    expect(result).toBe('{"ok":true}');
  });

  it("uses reasoning_content when OpenAI-compatible providers return empty message content", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: null,
              reasoning_content: '{"ok":true}',
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      {
        jsonSchema: {
          name: "ok_result",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
        },
      },
    );

    expect(result).toBe('{"ok":true}');
  });

  it("appends reasoning_content as think text for non-JSON responses", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: "最终回答",
              reasoning_content: "推理过程",
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "hello" }],
    );

    expect(result).toBe("<think>\n推理过程\n</think>\n最终回答");
  });

  it("keeps JSON content clean when reasoning_content is also present", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: '{"ok":true}',
              reasoning_content: "推理过程",
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      {
        jsonSchema: {
          name: "ok_result",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
        },
      },
    );

    expect(result).toBe('{"ok":true}');
  });

  it("reports provider response shape when message content is missing", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "content_filter",
            message: { refusal: "blocked" },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );

    await expect(
      service.chat(
        {
          preset: "custom",
          kind: "openai-compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test",
          model: "gpt-test",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "hello" }],
      ),
    ).rejects.toThrow(
      "Provider response did not include message content. finish_reason=content_filter",
    );
  });

  it("retries with a larger output budget when the provider returns length without content", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: "length",
              message: {
                content: null,
                reasoning_content: "still thinking",
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            { finish_reason: "stop", message: { content: '{"ok":true}' } },
          ],
        }),
      });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      { maxOutputTokens: 900 },
    );

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(result).toBe('{"ok":true}');
    expect(firstBody.max_tokens).toBe(900);
    expect(secondBody.max_tokens).toBe(4096);
  });

  it("returns partial provider text when the response is still length-limited after retry", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "length",
            message: {
              content: '{"partial":true',
              reasoning_content: "still thinking",
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );

    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: false,
      },
      [{ role: "user", content: "请返回 JSON" }],
      { maxOutputTokens: 3000 },
    );

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(result).toBe('{"partial":true');
    expect(firstBody.max_tokens).toBe(3000);
    expect(secondBody.max_tokens).toBe(8192);
  });

  it("reports a readable truncation error when a length-limited response has no text at all", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "length",
            message: {
              content: null,
              reasoning_content: "",
            },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );

    await expect(
      service.chat(
        {
          preset: "custom",
          kind: "openai-compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test",
          model: "gpt-test",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
        { maxOutputTokens: 3000 },
      ),
    ).rejects.toThrow("模型输出被截断，Provider 没有返回完整可用正文");
  });

  it("falls back when json_schema is rejected by an OpenAI-compatible provider", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => "unsupported response_format",
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"ok":true}' } }],
        }),
      });
    global.fetch = fetchMock as never;

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.chat(
      {
        preset: "custom",
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-test",
        temperature: 0.2,
        jsonMode: true,
      },
      [{ role: "user", content: "请返回 JSON" }],
      {
        maxOutputTokens: 128,
        jsonSchema: {
          name: "ok_result",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
        },
      },
    );

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(result).toBe('{"ok":true}');
    expect(firstBody.response_format.type).toBe("json_schema");
    expect(secondBody.response_format).toEqual({ type: "json_object" });
  });

  it("returns a submitted-ok sentinel in test mode without polling the queue", async () => {
    // Test mode should skip the polling loop entirely and return immediately
    // after submission succeeds.
    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "queued-task-1" }),
    });
    global.fetch = fetchMock as never;
    jest.spyOn(global, "setTimeout").mockImplementation(((
      callback: (...args: unknown[]) => void,
    ) => {
      callback();
      return 0 as never;
    }) as unknown as typeof setTimeout);

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    const result = await service.test({
      preset: "shared-gpu",
      kind: "openai-compatible",
      baseUrl: "",
      apiKey: "",
      model: "",
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: true, provider: "openai-compatible" }),
    );
    expect("raw" in result ? result.raw : "").toContain("(test mode)");
    expect("raw" in result ? result.raw : "").toContain("queued-task-1");
    // Only the submission fetch — no polling loop in test mode.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://aihorde.net/api/v2/generate/text/async",
      expect.any(Object),
    );
  });

  it("uses the short test-mode timeout for openai-compatible providers", async () => {
    // Confirm the fetch sees a tight AbortSignal whose timeout fired quickly.
    const fetchMock = jest.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => {
          const signal = init.signal as AbortSignal | undefined;
          const fail = () => {
            const err = new Error("aborted") as Error & { name: string };
            err.name = "AbortError";
            reject(err);
          };
          if (signal?.aborted) {
            fail();
            return;
          }
          signal?.addEventListener("abort", fail);
        }),
    );
    global.fetch = fetchMock as never;
    // Drive the timer immediately so the test doesn't actually wait 15s.
    jest.spyOn(global, "setTimeout").mockImplementation(((
      callback: (...args: unknown[]) => void,
    ) => {
      callback();
      return 0 as never;
    }) as unknown as typeof setTimeout);

    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    await expect(
      service.test({
        preset: "ollama",
        kind: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
        model: "test-model",
      }),
    ).rejects.toThrow(/连接测试在.*15.*秒内无响应/);
  });

  it("refuses a half-configured shared-gpu line instead of rerouting to the public pool", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    const service = new ModelProviderService(
      createMockConfigService({
        "provider.sharedGpu.baseUrl": "https://shared.example.com/v1",
      }),
      createStubUsageRepository(),
    );
    await expect(
      service.chat(
        {
          preset: "shared-gpu",
          kind: "openai-compatible",
          baseUrl: "",
          apiKey: "",
          model: "",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请诊断这一章" }],
        { maxOutputTokens: 1800 },
      ),
    ).rejects.toThrow(/SHARED_GPU_MODEL.*未转投公共模型池/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry an auth failure as a json-schema fallback", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "invalid api key",
    });
    global.fetch = fetchMock as never;
    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    await expect(
      service.chat(
        {
          preset: "custom",
          kind: "openai-compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test",
          model: "gpt-test",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "请返回 JSON" }],
        {
          jsonSchema: {
            name: "ok_result",
            schema: {
              type: "object",
              additionalProperties: false,
              properties: { ok: { type: "boolean" } },
              required: ["ok"],
            },
          },
        },
      ),
    ).rejects.toThrow(/401/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps connection tests cheap when reasoning eats the test budget", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "length",
            message: { content: null, reasoning_content: "still thinking" },
          },
        ],
      }),
    });
    global.fetch = fetchMock as never;
    const service = new ModelProviderService(
      createMockConfigService(),
      createStubUsageRepository(),
    );
    // Reasoning text still proves connectivity; the point is that no
    // length-retry second call is made to chase a bigger budget.
    await expect(
      service.chat(
        {
          preset: "custom",
          kind: "openai-compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test",
          model: "gpt-test",
          temperature: 0.2,
          jsonMode: false,
        },
        [{ role: "user", content: "ping" }],
        { maxOutputTokens: 64, testMode: true },
      ),
    ).resolves.toBe("still thinking");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
