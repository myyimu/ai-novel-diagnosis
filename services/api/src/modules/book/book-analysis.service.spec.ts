import { BadRequestException } from "@nestjs/common";
import type {
  StoryAuditFinding,
  StoryAuditResult,
} from "@ai-novel-diagnosis/ai-core";
import { StoryAuditService } from "../story-audit/story-audit.service";
import { BookAnalysisService } from "./book-analysis.service";

function createBookService(options?: {
  modelProviders?: { chat: jest.Mock };
  persistence?: { listJobs?: jest.Mock };
  bookJobs?: {
    delete?: jest.Mock;
    get?: jest.Mock;
    readChapterMaps?: jest.Mock;
  };
  bookUploads?: {
    readNormalizedText?: jest.Mock;
    createUpload?: jest.Mock;
  };
  textPreprocessor?: { preprocess: jest.Mock };
  llmVerifier?: { forProvider: jest.Mock };
}) {
  return new BookAnalysisService(
    (options?.textPreprocessor ?? {}) as never,
    (options?.bookJobs ?? {}) as never,
    ({
      createUpload: jest.fn(async () => ({ id: "direct-upload-1" })),
      ...(options?.bookUploads ?? {}),
    }) as never,
    (options?.modelProviders ?? { chat: jest.fn() }) as never,
    (options?.persistence ?? {}) as never,
    {} as never,
    new StoryAuditService(),
    (options?.llmVerifier ?? { forProvider: jest.fn() }) as never,
  );
}

describe("BookAnalysisService", () => {
  describe("resolveStoryAuditInput", () => {
    const resolve = createBookService() as unknown as {
      resolveStoryAuditInput: (input: {
        purpose?: string;
        profiles?: string[];
      }) => { purpose: "own-draft" | "reference-study"; profiles: string[] };
    };

    it("should apply the own-draft defaults only to an own draft", () => {
      expect(resolve.resolveStoryAuditInput({ purpose: "own-draft" })).toEqual({
        purpose: "own-draft",
        profiles: ["statistics", "continuity", "structure", "character"],
      });
      expect(resolve.resolveStoryAuditInput({})).toEqual({
        purpose: "reference-study",
        profiles: [],
      });
    });

    it("should retain valid requested profiles and discard invalid values", () => {
      expect(
        resolve.resolveStoryAuditInput({
          purpose: "own-draft",
          profiles: ["statistics", "not-a-profile"],
        }),
      ).toEqual({ purpose: "own-draft", profiles: ["statistics"] });
    });
  });

  it("should reject the legacy synchronous full-book endpoint", async () => {
    const service = createBookService();

    await expect(
      service.analyzeBook({
        provider: { preset: "shared-gpu", kind: "openai-compatible" },
        title: "Long-form test",
        genre: "xuanhuan",
        text: "body",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("should return lightweight summaries when listing book jobs", async () => {
    const persistence = {
      listJobs: jest.fn(async () => [
        {
          id: "job-1",
          type: "book-map-reduce-analysis",
          status: "succeeded",
          createdAt: "2026-06-20T00:00:00.000Z",
          updatedAt: "2026-06-20T00:10:00.000Z",
          inputSummary: {
            title: "Long-form test",
            genre: "xuanhuan",
            textLength: 12000,
          },
          progress: {
            stage: "succeeded",
            current: 10,
            total: 10,
            message: "done",
          },
          preprocessing: {
            cleaning: {
              rawLength: 12000,
              cleanedLength: 11800,
              paragraphCount: 200,
              removedNoise: [],
            },
            chapters: [],
          },
          result: { huge: true },
        },
      ]),
    };
    const service = createBookService({ persistence });

    const jobs = await service.listBookAnalysisJobs(10);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).not.toHaveProperty("result");
    expect(jobs[0]).not.toHaveProperty("preprocessing");
  });

  it("should pass includeResult through when reading a single book job", async () => {
    const bookJobs = {
      get: jest.fn(async () => ({
        id: "job-1",
        type: "book-map-reduce-analysis",
        status: "running",
      })),
    };
    const service = new BookAnalysisService(
      {} as never,
      bookJobs as never,
      {
        createUpload: jest.fn(async () => ({ id: "direct-upload-1" })),
      } as never,
      { chat: jest.fn() } as never,
      {} as never,
      {} as never,
      new StoryAuditService(),
      { forProvider: jest.fn() } as never,
    );

    await service.getBookAnalysisJob("job-1", { includeResult: false });

    expect(bookJobs.get).toHaveBeenCalledWith("job-1", {
      includeResult: false,
    });
  });

  it("should delete a completed book-analysis history job", async () => {
    const bookJobs = {
      delete: jest.fn(async () => ({ deleted: true, jobId: "job-1" })),
    };
    const service = createBookService({ bookJobs });

    await expect(service.deleteBookAnalysisJob("job-1")).resolves.toEqual({
      deleted: true,
      jobId: "job-1",
    });
    expect(bookJobs.delete).toHaveBeenCalledWith("job-1");
  });

  it("should condense large chapter maps before book-level reduce", () => {
    const service = createBookService();

    const reducedMaps = (
      service as unknown as {
        prepareReducerChapterMaps: (
          chapterMaps: Array<{
            chapterId: string;
            order: number;
            title: string;
            analysisDepth: "outline" | "deep";
            focusScore?: number;
            chunkStartOffset: number;
            chunkEndOffset: number;
            splitBy: "heading" | "auto-chunk";
            summary: string;
            plotFunction: string;
            chapterGoal?: string;
            conflict?: string;
            characterSignals: string[];
            worldbuildingSignals: string[];
            relationshipSignals: string[];
            timelineEvents: string[];
            emotionalBeats?: string[];
            foreshadowingSetups?: string[];
            payoffSignals?: string[];
            sourceRiskSignals: string[];
            originalizationSeeds: string[];
            hook: string;
            evidenceSnippets: string[];
            sourceAnchors: Array<{
              anchorId: string;
              label: string;
              quote: string;
              startOffset: number;
              endOffset: number;
            }>;
          }>,
        ) => Array<{ chapterId: string; title: string }>;
      }
    ).prepareReducerChapterMaps(
      Array.from({ length: 40 }, (_, index) => ({
        chapterId: `ch-${index + 1}`,
        order: index + 1,
        title: `Chapter ${index + 1}`,
        analysisDepth: "deep",
        focusScore: 8,
        chunkStartOffset: index * 1000,
        chunkEndOffset: index * 1000 + 800,
        splitBy: "heading",
        summary: `Chapter ${index + 1} pushes a new clue forward`,
        plotFunction: "advance the main plot",
        chapterGoal: "obtain key intelligence",
        conflict: "a rival gets there first",
        characterSignals: [`character-${index % 5}`],
        worldbuildingSignals: [`setting-${index % 4}`],
        relationshipSignals: [`relationship-${index % 3}`],
        timelineEvents: [`event-${index + 1}`],
        emotionalBeats: [`emotion-${index % 2}`],
        foreshadowingSetups: [`setup-${index % 6}`],
        payoffSignals: [`payoff-${index % 4}`],
        sourceRiskSignals: [`risk-${index % 3}`],
        originalizationSeeds: [`seed-${index % 5}`],
        hook: `hook-${index + 1}`,
        evidenceSnippets: [`evidence-${index + 1}`],
        sourceAnchors: [
          {
            anchorId: `anchor-${index + 1}`,
            label: "evidence",
            quote: `evidence-${index + 1}`,
            startOffset: index * 1000,
            endOffset: index * 1000 + 4,
          },
        ],
      })),
    );

    expect(reducedMaps).toHaveLength(14);
    expect(reducedMaps[0]).toEqual(
      expect.objectContaining({
        chapterId: "chunk-001",
        title: "Chapter 1 ~ Chapter 3",
      }),
    );
  });

  it("should normalize chargraph-style character relations into stable graph data", () => {
    const service = createBookService();
    const normalize = (
      service as unknown as {
        normalizeBookAnalysisResult: (
          input: { title: string; genre: string; text: string },
          value: unknown,
        ) => {
          relationships: {
            nodes: Array<{
              id: string;
              label: string;
              names?: string[];
              mainCharacter?: boolean;
              portraitPrompt?: string;
            }>;
            edges: Array<{
              source: string;
              target: string;
              relation: string[];
              weight: number;
              positivity: number;
              evidence: string[];
            }>;
          };
          relationshipGraphQuality: {
            edgeCount: number;
            nodeCount: number;
            duplicateMergeCount: number;
            averageConfidence: number;
            evidenceCoverage: number;
            riskLevel: "good" | "needs-review" | "weak";
            isolatedNodes: Array<{ id: string; label: string; type: string }>;
            weakEvidenceEdges: Array<{
              source: string;
              target: string;
              sourceLabel?: string;
              targetLabel?: string;
              label: string;
              reason: string;
              suggestedQuery?: string;
            }>;
          };
        };
      }
    ).normalizeBookAnalysisResult.bind(service);

    const result = normalize(
      {
        title: "Graph test",
        genre: "xuanhuan",
        text: "chapter text",
      },
      {
        characters: [
          {
            id: 1,
            common_name: "阿青",
            names: ["阿青", "青少爷"],
            main_character: true,
            description: "被压迫后反击的主角。",
            portrait_prompt: "young fighter with a restrained silhouette",
          },
          {
            id: 2,
            common_name: "评审长",
            names: ["评审长"],
            main_character: false,
          },
        ],
        relationships: {
          relations: [
            {
              id1: 1,
              id2: 2,
              relation: ["压迫", "反击"],
              weight: 8,
              positivity: -0.75,
              evidence: ["评审长当众否定阿青"],
            },
            {
              id1: 2,
              id2: 1,
              relation: ["敌对"],
              weight: 6,
              positivity: -0.5,
            },
          ],
        },
      },
    );

    expect(result.relationships.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "1",
          label: "阿青",
          names: expect.arrayContaining(["青少爷"]),
          mainCharacter: true,
          portraitPrompt: "young fighter with a restrained silhouette",
        }),
      ]),
    );
    expect(result.relationships.edges).toHaveLength(1);
    expect(result.relationships.edges[0]).toEqual(
      expect.objectContaining({
        source: "1",
        target: "2",
        relation: expect.arrayContaining(["压迫", "反击", "敌对"]),
        weight: 8,
        evidence: expect.arrayContaining(["评审长当众否定阿青"]),
      }),
    );
    expect(result.relationships.edges[0].positivity).toBeLessThan(0);
    expect(result.relationshipGraphQuality).toEqual(
      expect.objectContaining({
        nodeCount: 2,
        edgeCount: 1,
        duplicateMergeCount: 1,
        evidenceCoverage: 1,
        riskLevel: "good",
      }),
    );
    expect(result.relationshipGraphQuality.isolatedNodes).toHaveLength(0);
    expect(result.relationshipGraphQuality.weakEvidenceEdges).toHaveLength(0);
  });

  it("should create review queries for weak relationship evidence", () => {
    const service = createBookService();
    const normalize = (
      service as unknown as {
        normalizeBookAnalysisResult: (
          input: { title: string; genre: string; text: string },
          value: unknown,
        ) => {
          relationshipGraphQuality: {
            riskLevel: "good" | "needs-review" | "weak";
            isolatedNodes: Array<{
              label: string;
              suggestedQuery?: string;
              reviewAction?: string;
            }>;
            weakEvidenceEdges: Array<{
              sourceLabel?: string;
              targetLabel?: string;
              label: string;
              reason: string;
              suggestedQuery?: string;
              reviewAction?: string;
            }>;
          };
        };
      }
    ).normalizeBookAnalysisResult.bind(service);

    const result = normalize(
      {
        title: "Weak graph test",
        genre: "xuanhuan",
        text: "chapter text",
      },
      {
        characters: [
          { id: "c1", common_name: "阿青" },
          { id: "c2", common_name: "神秘导师" },
          { id: "c3", common_name: "孤立商会" },
        ],
        relationships: {
          relations: [
            {
              id1: "c1",
              id2: "c2",
              relation: ["疑似指引"],
              confidence: 0.4,
            },
          ],
        },
      },
    );

    expect(result.relationshipGraphQuality.riskLevel).toBe("weak");
    expect(result.relationshipGraphQuality.weakEvidenceEdges[0]).toEqual(
      expect.objectContaining({
        sourceLabel: "阿青",
        targetLabel: "神秘导师",
        reason: expect.stringContaining("缺少文本证据"),
        suggestedQuery: expect.stringContaining("阿青 神秘导师 疑似指引"),
      }),
    );
    expect(
      result.relationshipGraphQuality.weakEvidenceEdges[0].reviewAction,
    ).toContain("补充证据");
    expect(result.relationshipGraphQuality.isolatedNodes[0]).toEqual(
      expect.objectContaining({
        label: "孤立商会",
        suggestedQuery: "孤立商会",
      }),
    );
  });

  it("should search chunk evidence index from a succeeded book job", async () => {
    const bookJobs = {
      get: jest.fn(),
    };
    const service = createBookService({ bookJobs });
    const job = {
      id: "job-search",
      type: "book-map-reduce-analysis",
      status: "succeeded",
      inputSummary: {
        title: "Whole book test",
        genre: "suspense",
        textLength: 8000,
      },
      progress: {
        stage: "succeeded",
        current: 3,
        total: 3,
        message: "done",
      },
      result: {
        mapReduce: {
          chunkEvidenceIndex: [
            {
              chapterId: "ch-1",
              order: 1,
              title: "Chapter 1 Old Case",
              summary:
                "The protagonist finds an old-case token and starts digging.",
              plotFunction: "establish the core suspense",
              hook: "the old case points at a bigger enemy",
              chunkStartOffset: 0,
              chunkEndOffset: 800,
              keywords: ["old case", "token", "investigate"],
              evidenceSnippets: ["she saw the old-case token"],
              sourceAnchors: [
                {
                  anchorId: "a-1",
                  label: "old-case token",
                  quote: "she saw the old-case token",
                  startOffset: 120,
                  endOffset: 130,
                },
              ],
            },
            {
              chapterId: "ch-2",
              order: 2,
              title: "Chapter 2 Rival",
              summary: "The rival applies open pressure.",
              plotFunction: "escalate the external conflict",
              hook: "a larger threat appears",
              chunkStartOffset: 801,
              chunkEndOffset: 1600,
              keywords: ["rival", "pressure"],
              evidenceSnippets: ["the rival pressures the room"],
              sourceAnchors: [],
            },
          ],
        },
      },
    };
    bookJobs.get.mockResolvedValue(job);

    const result = await service.searchBookAnalysisEvidence(
      "job-search",
      "token",
      5,
    );

    expect(result.mode).toBe("book-evidence-search");
    expect(result.hitCount).toBe(1);
    expect(result.hits[0]).toEqual(
      expect.objectContaining({
        chapterId: "ch-1",
        matchedKeywords: expect.arrayContaining(["token"]),
      }),
    );
  });

  it("should run the full mock book map-reduce flow and return structured results", async () => {
    const bookJobs = {
      create: jest.fn(
        async (
          _inputSummary: unknown,
          processor: (jobId: string) => Promise<unknown>,
        ) => {
          await processor("job-mock-1");
          return {
            id: "job-mock-1",
            type: "book-map-reduce-analysis",
            status: "queued",
          };
        },
      ),
      markRunning: jest.fn(),
      updateProgress: jest.fn(),
      setPreprocessing: jest.fn(),
      recordChapterMap: jest.fn(),
      updatePartialPlan: jest.fn(),
      complete: jest.fn(),
      readChapterMaps: jest.fn(async () => []),
      get: jest.fn(async () => ({
        id: "job-mock-1",
        status: "queued",
      })),
    };

    const textPreprocessor = {
      preprocess: jest.fn(() => ({
        chapters: [
          {
            id: "ch-1",
            order: 1,
            title: "第一章",
            text: "主角进入考场，发现考官是仇人。他必须在一炷香内证明自己。",
            splitBy: "heading",
            charCount: 30,
            wordCount: 30,
            startOffset: 0,
            endOffset: 30,
          },
          {
            id: "ch-2",
            order: 2,
            title: "第二章",
            text: "主角证明了自己，但更大的危机在等着他。",
            splitBy: "heading",
            charCount: 20,
            wordCount: 20,
            startOffset: 30,
            endOffset: 50,
          },
        ],
        cleaning: {
          rawLength: 50,
          cleanedLength: 50,
          removedNoise: [],
          paragraphCount: 2,
        },
      })),
    };

    const service = new BookAnalysisService(
      textPreprocessor as never,
      bookJobs as never,
      {
        createUpload: jest.fn(async () => ({ id: "direct-upload-1" })),
      } as never,
      { chat: jest.fn() } as never,
      {} as never,
      {} as never,
      new StoryAuditService(),
      { forProvider: jest.fn() } as never,
    );

    const job = await service.createBookAnalysisJob({
      provider: { kind: "mock" },
      title: "测试书",
      genre: "xuanhuan",
      text: "主角进入考场...",
      purpose: "own-draft",
    });

    expect(job.id).toBe("job-mock-1");
    expect(bookJobs.markRunning).toHaveBeenCalled();
    expect(bookJobs.complete).toHaveBeenCalled();

    const completedResult = bookJobs.complete.mock.calls[0]?.[1];
    expect(completedResult).toHaveProperty("mapReduce");
    expect(completedResult.mapReduce).toHaveProperty("chapterMaps");
    expect(completedResult.mapReduce.chapterMaps).toHaveLength(2);
    expect(completedResult.mapReduce.strategy).toContain("preprocess");
    expect(completedResult.storyAudit).toEqual(
      expect.objectContaining({
        schemaVersion: "story-audit.v1",
        auditId: "job-mock-1:story-audit.v1",
        coverage: expect.objectContaining({
          analyzedChapterIds: ["ch-1", "ch-2"],
          totalChapterCount: 2,
          isPartial: false,
        }),
      }),
    );
    expect(completedResult.storyAudit.metrics.dialogue[0]).toEqual(
      expect.objectContaining({
        scopeId: "book",
      }),
    );
  });

  it("should skip the LLM verifier for mock providers and record a zero verification summary", async () => {
    const textPreprocessor = {
      preprocess: jest.fn(() => ({
        chapters: [
          {
            id: "ch-1",
            order: 1,
            title: "第一章",
            text: "主角进入考场，发现考官是仇人。",
            splitBy: "heading",
            charCount: 16,
            wordCount: 16,
            startOffset: 0,
            endOffset: 16,
          },
        ],
        cleaning: {
          rawLength: 16,
          cleanedLength: 16,
          removedNoise: [],
          paragraphCount: 1,
        },
      })),
    };
    const bookJobs = {
      create: jest.fn(
        async (
          _summary: unknown,
          processor: (jobId: string) => Promise<unknown>,
        ) => {
          await processor("job-mock-2");
          return {
            id: "job-mock-2",
            type: "book-map-reduce-analysis",
            status: "queued",
          };
        },
      ),
      markRunning: jest.fn(),
      updateProgress: jest.fn(),
      setPreprocessing: jest.fn(),
      recordChapterMap: jest.fn(),
      updatePartialPlan: jest.fn(),
      complete: jest.fn(),
      readChapterMaps: jest.fn(async () => []),
      get: jest.fn(async () => ({ id: "job-mock-2", status: "queued" })),
    };
    const llmVerifier = { forProvider: jest.fn() };

    const service = new BookAnalysisService(
      textPreprocessor as never,
      bookJobs as never,
      {
        createUpload: jest.fn(async () => ({ id: "direct-upload-1" })),
      } as never,
      { chat: jest.fn() } as never,
      {} as never,
      {} as never,
      new StoryAuditService(),
      llmVerifier as never,
    );

    await service.createBookAnalysisJob({
      provider: { kind: "mock" },
      title: "测试书",
      genre: "xuanhuan",
      text: "主角进入考场，发现考官是仇人。",
      purpose: "own-draft",
    });

    const completedResult = bookJobs.complete.mock.calls[0]?.[1] as {
      storyAudit: {
        verification: {
          attemptedCount: number;
          skippedCount: number;
          rejectedCount: number;
          unavailableCount: number;
          verifiedCount: number;
        };
      };
    };
    expect(llmVerifier.forProvider).not.toHaveBeenCalled();
    expect(completedResult.storyAudit.verification).toEqual({
      attemptedCount: 0,
      skippedCount: 0,
      rejectedCount: 0,
      unavailableCount: 0,
      verifiedCount: 0,
    });
  });

  it("should run the LLM verifier for real providers and merge the verification summary", async () => {
    const verify = jest.fn(async () => ({
      findingId: "finding-1",
      status: "verified" as const,
      reason: "两条证据互相印证。",
      alternativeExplanations: [],
      evidenceAnchorIds: ["anchor-a", "anchor-b"],
      confidence: 0.95,
    }));
    const forProvider = jest.fn(() => ({ verify }));
    const service = createBookService({ llmVerifier: { forProvider } });
    const provider = {
      kind: "openai-compatible",
      preset: "custom",
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "test-model",
    };
    const onProgress = jest.fn();

    const result = await (
      service as unknown as {
        runStoryAuditVerification: (
          storyAudit: StoryAuditResult,
          provider: unknown,
          onProgress?: unknown,
        ) => Promise<StoryAuditResult>;
      }
    ).runStoryAuditVerification(buildAuditFixture(), provider, onProgress);

    expect(forProvider).toHaveBeenCalledWith(provider);
    expect(result.findings[0]).toEqual(
      expect.objectContaining({ status: "verified" }),
    );
    expect(result.verification).toEqual({
      attemptedCount: 1,
      skippedCount: 0,
      rejectedCount: 0,
      unavailableCount: 0,
      verifiedCount: 1,
    });
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ stage: "verify", current: 1, total: 1 }),
    );
  });

  it("should derive partial story audit from uploaded text after a failed map-reduce job", async () => {
    const chapterMaps = [
      {
        chapterId: "ch-1",
        order: 1,
        title: "第一章",
        analysisDepth: "outline",
        chunkStartOffset: 0,
        chunkEndOffset: 20,
        splitBy: "heading",
        summary: "第一章摘要",
        plotFunction: "开局",
        characterSignals: [],
        worldbuildingSignals: [],
        relationshipSignals: [],
        timelineEvents: [],
        sourceRiskSignals: [],
        originalizationSeeds: [],
        hook: "留下疑问",
        evidenceSnippets: ["她说：“继续查。”"],
        sourceAnchors: [
          {
            anchorId: "a-1",
            label: "证据",
            quote: "继续查",
            startOffset: 3,
            endOffset: 6,
          },
        ],
      },
    ];
    const bookJobs = {
      get: jest.fn(async () => ({
        id: "job-failed-1",
        type: "book-map-reduce-analysis",
        status: "failed",
        inputSummary: {
          title: "测试书",
          genre: "xuanhuan",
          textLength: 1200,
          purpose: "own-draft",
          profiles: ["statistics"],
        },
        preprocessing: {
          cleaning: {
            rawLength: 1200,
            cleanedLength: 1180,
            paragraphCount: 3,
            removedNoise: [],
          },
          chapters: [{ id: "ch-1", order: 1, title: "第一章" }],
        },
        partialResult: {
          partial: true,
          type: "book-map-reduce-partial",
          stage: "failed",
          savedAt: "2026-07-18T00:00:00.000Z",
          mapCount: 1,
          totalChapters: 3,
          artifactDir: "/tmp/job-failed-1",
          notice: "partial",
        },
        uploadId: "upload-1",
      })),
      readChapterMaps: jest.fn(async () => chapterMaps),
    };
    const bookUploads = {
      readNormalizedText: jest.fn(
        async () => "第一章\n她说：“继续查。”\n\n第二章\n他离开。",
      ),
    };
    const textPreprocessor = {
      preprocess: jest.fn(() => ({
        cleaning: {
          rawLength: 30,
          cleanedLength: 30,
          removedNoise: [],
          paragraphCount: 2,
        },
        chapters: [
          {
            id: "ch-1",
            order: 1,
            title: "第一章",
            text: "她说：“继续查。”",
            splitBy: "heading",
            charCount: 8,
            wordCount: 8,
            startOffset: 0,
            endOffset: 8,
          },
          {
            id: "ch-2",
            order: 2,
            title: "第二章",
            text: "他离开。",
            splitBy: "heading",
            charCount: 4,
            wordCount: 4,
            startOffset: 10,
            endOffset: 14,
          },
        ],
      })),
    };
    const service = createBookService({
      bookJobs,
      bookUploads,
      textPreprocessor,
    });

    const job = await service.getBookAnalysisJob("job-failed-1");
    const result = job.result as {
      storyAudit: {
        coverage: {
          isPartial: boolean;
          analyzedChapterIds: string[];
          totalChapterCount: number;
        };
        metrics: {
          dialogue: Array<{ scopeId: string; dialogueTurnCount: number }>;
        };
        findings: unknown[];
      };
    };

    expect(bookUploads.readNormalizedText).toHaveBeenCalledWith("upload-1");
    expect(result.storyAudit.coverage).toEqual(
      expect.objectContaining({
        analyzedChapterIds: ["ch-1"],
        totalChapterCount: 3,
        isPartial: true,
      }),
    );
    expect(result.storyAudit.metrics.dialogue[0]).toEqual(
      expect.objectContaining({
        scopeId: "book",
        dialogueTurnCount: 1,
      }),
    );
    expect(result.storyAudit.findings).toEqual([]);
  });

  describe("distillBookSkill", () => {
    it("aggregates multiple jobs into a distilled skill", async () => {
      const job1 = {
        id: "job-1",
        status: "succeeded",
        result: { transferableStyleCard: { styleRules: ["规则 A"] } },
        inputSummary: { title: "书 1", genre: "xuanhuan", author: "作者 A" },
      };
      const job2 = {
        id: "job-2",
        status: "succeeded",
        result: { transferableStyleCard: { styleRules: ["规则 A"] } },
        inputSummary: { title: "书 2", genre: "xuanhuan", author: "作者 A" },
      };

      const bookJobs = {
        get: jest.fn(async (jobId: string) => {
          if (jobId === "job-1") return job1;
          if (jobId === "job-2") return job2;
          throw new Error("unknown job");
        }),
      };

      const bookExports = {
        buildSkillSource: jest.fn((result, opts) => ({
          jobId: opts.jobId,
          title: opts.jobId === "job-1" ? "书 1" : "书 2",
          genre: "xuanhuan",
          generatedAt: opts.generatedAt,
          metadata: opts.metadata,
          styleCard: result.transferableStyleCard,
          styleBible: {},
          consistencyChecklist: [],
          boundary: {},
          riskNotice: {},
        })),
        distillSkill: jest.fn(() => ({
          filename: "distilled.md",
          contentType: "text/markdown",
          content: "# Distilled",
          sampleSize: 2,
          confidence: "medium",
        })),
      };

      const service = new BookAnalysisService(
        {} as never,
        bookJobs as never,
        {} as never,
        { chat: jest.fn() } as never,
        {} as never,
        bookExports as never,
        new StoryAuditService(),
        { forProvider: jest.fn() } as never,
      );

      const result = await service.distillBookSkill({
        jobIds: ["job-1", "job-2"],
        groupBy: "author",
        groupValue: "作者 A",
      });

      expect(result.sampleSize).toBe(2);
      expect(result.confidence).toBe("medium");
      expect(bookExports.buildSkillSource).toHaveBeenCalledTimes(2);
      expect(bookExports.distillSkill).toHaveBeenCalledTimes(1);

      const calls = bookExports.distillSkill.mock.calls as unknown as Array<
        [Array<{ jobId: string; metadata?: { author?: string } }>, unknown]
      >;
      const sources = calls[0]![0];
      expect(sources).toHaveLength(2);
      expect(sources[0]!.metadata!.author).toBe("作者 A");
      expect(sources[1]!.metadata!.author).toBe("作者 A");
    });

    it("throws BadRequestException when no jobIds provided", async () => {
      const service = new BookAnalysisService(
        {} as never,
        {} as never,
        {} as never,
        { chat: jest.fn() } as never,
        {} as never,
        {} as never,
        new StoryAuditService(),
        { forProvider: jest.fn() } as never,
      );

      await expect(
        service.distillBookSkill({
          jobIds: [],
          groupBy: "author",
          groupValue: "作者",
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("throws BadRequestException when any job has no result", async () => {
      const job1 = {
        id: "job-1",
        status: "succeeded",
        result: { transferableStyleCard: {} },
        inputSummary: { title: "书 1", genre: "xuanhuan" },
      };
      const job2 = {
        id: "job-2",
        status: "running",
        result: undefined,
        inputSummary: { title: "书 2", genre: "xuanhuan" },
      };

      const bookJobs = {
        get: jest.fn(async (jobId: string) => {
          if (jobId === "job-1") return job1;
          if (jobId === "job-2") return job2;
          throw new Error("unknown job");
        }),
      };

      const service = new BookAnalysisService(
        {} as never,
        bookJobs as never,
        {} as never,
        { chat: jest.fn() } as never,
        {} as never,
        {} as never,
        new StoryAuditService(),
        { forProvider: jest.fn() } as never,
      );

      await expect(
        service.distillBookSkill({
          jobIds: ["job-1", "job-2"],
          groupBy: "author",
          groupValue: "作者",
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

function buildAuditFixture(): StoryAuditResult {
  const finding: StoryAuditFinding = {
    id: "finding-1",
    category: "timeline_conflict",
    severity: "high",
    status: "candidate",
    title: "时间矛盾候选",
    claim: "两个事件互相先于对方。",
    evidence: [
      {
        anchorId: "anchor-a",
        chapterId: "ch-1",
        chapterOrder: 1,
        quote: "主角收到密信",
        startOffset: 0,
        endOffset: 6,
        source: "text",
      },
      {
        anchorId: "anchor-b",
        chapterId: "ch-2",
        chapterOrder: 2,
        quote: "主角进入密室",
        startOffset: 10,
        endOffset: 16,
        source: "text",
      },
    ],
    relatedFactIds: [],
    relatedEventIds: [],
    ruleIds: ["temporal-before-cycle"],
    alternativeExplanations: [],
    confidence: 0.76,
  };
  return {
    schemaVersion: "story-audit.v1",
    auditId: "job-1:story-audit.v1",
    projectId: "project-1",
    bookJobId: "job-1",
    generatedAt: "2026-08-17T00:00:00.000Z",
    coverage: {
      analyzedChapterIds: ["ch-1", "ch-2"],
      totalChapterCount: 2,
      isPartial: false,
      sceneExtractionRate: 1,
      evidenceValidationRate: 1,
    },
    scenes: [],
    events: [],
    facts: [],
    characterStates: [],
    findings: [finding],
    metrics: { dialogue: [] },
    views: {
      temporalGraph: {
        eventIds: [],
        relationEdges: [],
        conflictCandidateIds: [],
      },
      plotlineMatrix: [],
      setupPayoffEdges: [],
    },
  };
}
