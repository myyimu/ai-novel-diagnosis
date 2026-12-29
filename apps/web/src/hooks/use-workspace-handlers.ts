"use client";

import { toast } from "sonner";
import { usePathname, useRouter } from "next/navigation";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { type BookExportFormat, type BookExportMode } from "@/types/book-export";
import { apiUrl, type ApiEnvelope } from "@/lib/api-client";
import {
	diagnosisExampleOptions,
	findDiagnosisExampleByChapterText,
	getDiagnosisExampleOption,
} from "@/lib/diagnosis-examples";
import { providerPresets } from "@/lib/provider-presets";
import { toQuickReviewErrorMessage } from "@/lib/quick-review-errors";
import {
	askResearchLibrary as requestResearchQa,
	compactReferenceText,
	compareResearchBooks,
	createBookAnalysisJobFromUpload,
	deleteBookAnalysisJob,
	listBookHistory,
	listProviderModels,
	readBookAnalysisJob,
	readStoryAuditFindingReviews,
	readResearchLibrary,
	readWorkspaceAssets,
	requestMethodologyCards,
	requestPlatformFit,
	requestQuickReview,
	requestReferenceProfile,
	requestRevisionRetest,
	requestRubric,
	requestScoreChapter,
	resumeBookAnalysisJob,
	updateRevisionSessionNote,
	uploadBookPreview,
	upsertRevisionAssets,
	upsertWorkspaceProject,
	type ReferenceProfileResult,
	type PlatformFitResult,
	type WorkspaceAssetsPayload,
} from "@/lib/workspace-analysis-client";
import {
	buildReferenceProfileFacts,
	useReferenceProfileProgressController,
	useScoreProgressController,
} from "@/lib/workspace-progress";
import {
	buildBookWorkspaceSummary,
	buildChapterWorkspaceSummary,
	buildResearchWorkspaceSummary,
	getAdvancedWorkspaceNavItems,
	getNavItemsByWorkspace,
	getPerformanceSnapshotNote,
	getWorkspaceNavItems,
	getWorkspaceViewMeta,
} from "@/lib/workspace-view-model";
import {
	buildProjectExportJson,
	buildProjectExportMarkdown,
	createRevisionSession,
	createRevisionTextVersion,
	findPreviousRevisionTextVersion,
	findRevisionTextVersionForDraft,
	mergeProjectMethodologyCards,
	normalizeRevisionChapterTitle,
	upsertRevisionSession,
	upsertRevisionTextVersion,
} from "@/lib/workspace-iteration";
import {
	buildBookAnalysisCacheKey as createBookAnalysisCacheKey,
	buildQuickReviewCacheKey as createQuickReviewCacheKey,
	buildReferenceProfileCacheKey as createReferenceProfileCacheKey,
	buildRubricCacheKey as createRubricCacheKey,
	buildScoreCacheKey as createScoreCacheKey,
	createBookAnalysisCacheEntry,
	createQuickReviewCacheEntry,
	createRubricCacheEntry,
	createScoreCacheEntry,
	hashString,
	updateCachedBookAnalysisByJobId,
	upsertCacheEntry,
} from "@/lib/workspace-cache";
import {
	type WorkspaceView,
	getWorkspaceRouteMetaByLegacyView,
	getWorkspaceRouteMetaByPath,
	resolveWorkspaceRoute,
} from "@/lib/workspace-routes";
import {
	buildBeginnerLearningDigest,
	buildComparisonSamples,
	buildResearchGraph,
	buildResearchPromptSeed,
	buildScoreEvidenceChain,
} from "@/lib/research-library";
import {
	formatFileSize,
	basenameWithoutExtension,
	toSafeFilename,
	downloadBlob,
	downloadText,
	mergeById,
	mergeEngineCards,
	mergeMethodologyCards,
	wait,
	isTransientFetchError,
	toBookPollingNetworkMessage,
	inferReferenceProfile,
	inferPlatformStrategyFromProfile,
	buildReferenceProfileSample,
	getBookJobProgressDetail,
	LARGE_BOOK_INLINE_BYTES,
	optionLabel,
	platformOptions,
	audienceOptions,
	readingModeOptions,
	competitionLevelOptions,
	pushStageOptions,
	type InferredReferenceProfile,
} from "@/lib/workspace-utils";
import {
	type ProviderTestResultView,
	useProviderConnection,
} from "@/hooks/use-provider-connection";
import {
	type BookAnalysisResult,
	type BookAnalysisJob,
	type ProviderPresetId,
	type QuickReviewResult,
	type RevisionIssueDecision,
	type RubricResult,
	type ScoreResult,
	type WorkspaceProject,
	defaultBookText,
	defaultOwnDraftStoryAuditProfiles,
	defaultWorkspaceProject,
	defaultProvider,
	defaultReferenceText,
	useWorkspaceStore,
} from "@/stores/workspace-store";

export type LoadingState =
	| "provider"
	| "profile"
	| "rubric"
	| "score"
	| "quick"
	| "methodology"
	| "platform-fit"
	| "upload"
	| "book"
	| "history"
	| "research"
	| "compare"
	| "ask"
	| "export"
	| null;

const TEXT_FILE_DECODER_CANDIDATES = [
	"utf-8",
	"utf-16le",
	"utf-16be",
	"gb18030",
	"gbk",
	"gb2312",
] as const;

function stripTextFileBom(bytes: Uint8Array) {
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return bytes.subarray(3);
	}
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
		return bytes.subarray(2);
	}
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		return bytes.subarray(2);
	}
	return bytes;
}

function scoreDecodedText(text: string) {
	if (!text.trim()) {
		return Number.NEGATIVE_INFINITY;
	}

	let replacementCount = 0;
	let controlCount = 0;
	let readableCount = 0;
	let cjkCount = 0;

	for (const char of text) {
		if (char === "\uFFFD") {
			replacementCount += 1;
			continue;
		}

		const code = char.codePointAt(0) ?? 0;
		if (
			code === 0x0000 ||
			(code <= 0x08 && code !== 0x09) ||
			code === 0x0b ||
			code === 0x0c ||
			(code >= 0x0e && code < 0x20)
		) {
			controlCount += 1;
			continue;
		}

		if (
			(code >= 0x4e00 && code <= 0x9fff) ||
			(code >= 0x3400 && code <= 0x4dbf) ||
			/[A-Za-z0-9]/.test(char) ||
			/[\u3000-\u303f\u3040-\u30ff]/.test(char) ||
			" ,.!?;:'\"()[]{}<>-_/\n\r\t".includes(char) ||
			"，。？！；：“”‘’（）《》【】、".includes(char)
		) {
			readableCount += 1;
		}

		if (code >= 0x4e00 && code <= 0x9fff) {
			cjkCount += 1;
		}
	}

	const unknownCount = Math.max(0, text.length - readableCount - replacementCount - controlCount);
	return (
		readableCount * 4 +
		cjkCount * 3 -
		replacementCount * 200 -
		controlCount * 120 -
		unknownCount * 2
	);
}

async function readTextFileWithAutoEncoding(file: File) {
	const rawBytes = new Uint8Array(await file.arrayBuffer());
	const bytes = stripTextFileBom(rawBytes);
	const decodedCandidates: Array<{ text: string; score: number }> = [];

	for (const encoding of TEXT_FILE_DECODER_CANDIDATES) {
		try {
			const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
			decodedCandidates.push({ text, score: scoreDecodedText(text) });
		} catch {
			/* try next encoding */
		}
	}

	if (!decodedCandidates.length) {
		return new TextDecoder().decode(bytes);
	}

	decodedCandidates.sort((left, right) => right.score - left.score);
	return decodedCandidates[0]?.text ?? new TextDecoder().decode(bytes);
}

export function useWorkspaceHandlers(activeView: WorkspaceView) {
	const router = useRouter();
	const pathname = usePathname();
	const {
		provider,
		providerConfigHistory,
		setProviderConfigHistory,
		referenceTitle,
		setReferenceTitle,
		genre,
		setGenre,
		platform,
		audience,
		readingMode,
		category,
		setCategory,
		theme,
		setTheme,
		tags,
		setTags,
		explicitKeywords,
		setExplicitKeywords,
		implicitExpectations,
		setImplicitExpectations,
		positioningPromise,
		setPositioningPromise,
		recommendationSignals,
		setRecommendationSignals,
		competitionLevel,
		setCompetitionLevel,
		competitionNotes,
		setCompetitionNotes,
		pushStage,
		setPushStage,
		trafficEntry,
		setTrafficEntry,
		impressions,
		clickThroughRate,
		validReadRate,
		read30sRate,
		read60sRate,
		bottomRate,
		followRate,
		bookshelfRate,
		firstChapterCompletionRate,
		nextChapterClickRate,
		threeChapterRetentionRate,
		avgReadProgressRate,
		paidUnlockRate,
		aiSelfTestEnabled,
		enabledAiSelfTests,
		referenceText,
		setReferenceText,
		referenceFileName,
		setReferenceFileName,
		chapterTitle,
		setChapterTitle,
		chapterText,
		setChapterText,
		quickReviewGenre,
		setQuickReviewGenre,
		quickReviewInputKind,
		setQuickReviewInputKind,
		quickReviewChapterPosition,
		setQuickReviewChapterPosition,
		quickReviewDiagnosticFocus,
		setQuickReviewDiagnosticFocus,
		quickReviewPreviousPrompt,
		setQuickReviewPreviousPrompt,
		quickReviewCoreSellingPoint,
		setQuickReviewCoreSellingPoint,
		quickReviewMustKeepMechanisms,
		setQuickReviewMustKeepMechanisms,
		quickReviewStoryAuditFindingIds,
		setQuickReviewStoryAuditFindingIds,
		quickReviewTargetReaderPleasures,
		setQuickReviewTargetReaderPleasures,
		saveQuickReviewMethodology,
		setSaveQuickReviewMethodology,
		rubricResult,
		setRubricResult,
		scoreResult,
		setScoreResult,
		quickReviewResult,
		setQuickReviewResult,
		referenceProfileProgress,
		setReferenceProfileProgress,
		setScoreProgress,
		bookTitle,
		setBookTitle,
		bookGenre,
		setBookGenre,
		bookText,
		setBookText,
		bookFile,
		setBookFile,
		bookUpload,
		setBookUpload,
		bookHistory,
		setBookHistory,
		uploadHistory,
		setUploadHistory,
		bookAnalysisResult,
		setBookAnalysisResult,
		bookJob,
		setBookJob,
		persistedResearchLibrary,
		setPersistedResearchLibrary,
		selectedResearchJobIds,
		setSelectedResearchJobIds,
		comparisonFocus,
		setComparisonFocus,
		researchComparison,
		setResearchComparison,
		researchQuestion,
		setResearchQuestion,
		researchQaResult,
		setResearchQaResult,
		quickReviewCache,
		setQuickReviewCache,
		revisionSessions,
		setRevisionSessions,
		revisionVersions,
		setRevisionVersions,
		methodologyCards,
		setMethodologyCards,
		engineCards,
		setEngineCards,
		rubricCache,
		setRubricCache,
		scoreCache,
		setScoreCache,
		bookAnalysisCache,
		setBookAnalysisCache,
		projects,
		setProjects,
		activeProjectId,
		setActiveProjectId,
	} = useWorkspaceStore();
	const { providerConnection, setProviderWithHistory, testCurrentProvider } =
		useProviderConnection();

	/* ──────────── local state ──────────── */

	const [status, setStatus] = useState<string>(
		"默认使用共享站；配置自己的 API Key 后，会使用你选择的模型服务。",
	);
	const [loading, setLoading] = useState<LoadingState>(null);
	const [quickReviewElapsedSeconds, setQuickReviewElapsedSeconds] = useState(0);
	const [bookUtilityPanel, setBookUtilityPanel] = useState<"history" | "exports" | null>(null);
	const [newProjectName, setNewProjectName] = useState("");
	const [providerModelsLoading, setProviderModelsLoading] = useState(false);
	const [providerModelSearch, setProviderModelSearch] = useState("");
	const [loadedProviderModels, setLoadedProviderModels] = useState<{
		key: string;
		models: string[];
	} | null>(null);
	const [previousQuickReviewResult, setPreviousQuickReviewResult] =
		useState<QuickReviewResult | null>(null);
	const [quickReviewError, setQuickReviewError] = useState<string | null>(null);
	const [quickReviewPlatformFit, setQuickReviewPlatformFit] = useState<PlatformFitResult | null>(
		null,
	);

	/* ──────────── refs ──────────── */

	const referenceProfileCacheRef = useRef<Map<string, ReferenceProfileResult>>(new Map());
	const chapterDraftTouchedRef = useRef(false);
	const platformStrategyTouchedRef = useRef(false);
	const activeBookPollJobIdRef = useRef<string | null>(null);
	const workspaceAssetsLoadedRef = useRef(false);
	const quickReviewAbortRef = useRef<AbortController | null>(null);

	/* ──────────── progress controllers ──────────── */

	const {
		resetScoreProgress,
		initializeScoreProgress,
		revealScoreProgress,
		failCurrentScoreProgress,
	} = useScoreProgressController(setScoreProgress);
	const {
		resetReferenceProfileProgress,
		initializeReferenceProfileProgress,
		updateReferenceProfileProgress,
	} = useReferenceProfileProgressController(setReferenceProfileProgress);

	/* ──────────── derived values ──────────── */

	const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];
	const projectRevisionSessions = revisionSessions.filter(
		(session) => (session.projectId || "default-project") === activeProjectId,
	);
	const projectMethodologyCards = methodologyCards.filter(
		(card) => (card.projectId || "default-project") === activeProjectId,
	);
	const projectRevisionVersions = revisionVersions.filter(
		(version) => (version.projectId || "default-project") === activeProjectId,
	);
	const projectEngineCard =
		engineCards.find((card) => card.projectId === activeProjectId) ?? null;

	/* ──────────── timer effect ──────────── */

	useEffect(() => {
		if (loading !== "quick") {
			setQuickReviewElapsedSeconds(0);
			return;
		}

		const startedAt = Date.now();
		setQuickReviewElapsedSeconds(0);
		const timer = window.setInterval(() => {
			setQuickReviewElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		}, 1000);

		return () => window.clearInterval(timer);
	}, [loading]);

	/* ──────────── handler functions (batch 1) ──────────── */

	function openView(view: WorkspaceView) {
		const route = resolveWorkspaceRoute(view);
		if (route) {
			router.push(route);
		}
	}

	function openWorkspaceView(view: string) {
		const route = resolveWorkspaceRoute(view);
		if (route) {
			router.push(route);
		}
	}

	function openBookUtility(panel: "history" | "exports") {
		setBookUtilityPanel((current) => (current === panel ? null : panel));
	}

	function switchProject(projectId: string) {
		if (projectId === activeProjectId) {
			return;
		}

		const project = projects.find((item) => item.id === projectId);
		setActiveProjectId(projectId);
		setPreviousQuickReviewResult(null);
		setStatus(`已切换到书籍：${project?.name || "未命名书籍"}`);
	}

	function applyWorkspaceAssets(assets: WorkspaceAssetsPayload) {
		const hasAssets =
			assets.projects.length ||
			assets.revisionSessions.length ||
			assets.revisionVersions?.length ||
			0 ||
			assets.methodologyCards.length ||
			assets.premiseEngineCards?.length;
		if (!hasAssets) {
			return;
		}

		setProjects((current) => mergeById(assets.projects, current));
		setRevisionSessions((current) => mergeById(assets.revisionSessions, current));
		setRevisionVersions((current) => mergeById(assets.revisionVersions || [], current));
		setMethodologyCards((current) => mergeMethodologyCards(assets.methodologyCards, current));
		setEngineCards((current) => mergeEngineCards(assets.premiseEngineCards || [], current));
		setActiveProjectId((current) => {
			const mergedProjects = mergeById(assets.projects, projects);
			return mergedProjects.some((project) => project.id === current)
				? current
				: mergedProjects[0]?.id || defaultWorkspaceProject.id;
		});
	}

	async function loadWorkspaceAssets() {
		try {
			const assets = await readWorkspaceAssets();
			applyWorkspaceAssets(assets);
		} catch {
			// API 持久化是增强能力；离线时继续使用浏览器本地状态。
		}
	}

	function createProject() {
		const name = newProjectName.trim();
		if (!name) {
			setStatus("请先填写书籍名称。");
			return;
		}

		const now = new Date().toISOString();
		const project = {
			id: `project-${Date.now().toString(36)}`,
			name,
			createdAt: now,
			updatedAt: now,
		};
		setProjects((current) => [project, ...current]);
		setActiveProjectId(project.id);
		setNewProjectName("");
		setPreviousQuickReviewResult(null);
		setQuickReviewResult(null);
		setStatus(`已创建并切换到书籍：${project.name}`);
		void upsertWorkspaceProject(project).catch(() => {
			setStatus("书籍已在本地创建；后端暂时未同步成功。");
		});
	}

	function syncActiveBookName(name: string) {
		const trimmedName = name.trim();
		if (!trimmedName) {
			return;
		}

		const now = new Date().toISOString();
		const projectId = activeProjectId || defaultWorkspaceProject.id;
		const project: WorkspaceProject = activeProject
			? { ...activeProject, id: projectId, name: trimmedName, updatedAt: now }
			: { ...defaultWorkspaceProject, id: projectId, name: trimmedName, updatedAt: now };

		setProjects((current) => {
			const exists = current.some((item) => item.id === projectId);
			if (!exists) {
				return [project, ...current];
			}

			return current.map((item) =>
				item.id === projectId ? { ...item, name: trimmedName, updatedAt: now } : item,
			);
		});
		setActiveProjectId(projectId);
		void upsertWorkspaceProject(project).catch(() => {
			// 后端同步失败不阻塞本地书籍命名。
		});
	}

	function syncActiveProjectBookJob(job: BookAnalysisJob) {
		if (!job.result?.storyAudit) {
			return;
		}

		const now = new Date().toISOString();
		const projectId =
			activeProjectId || job.result.storyAudit.projectId || defaultWorkspaceProject.id;
		const project: WorkspaceProject = activeProject
			? {
					...activeProject,
					id: projectId,
					bookJobId: job.id,
					analysisPurpose: "story-audit",
					updatedAt: now,
				}
			: {
					...defaultWorkspaceProject,
					id: projectId,
					name:
						job.result.book.title ||
						job.inputSummary.title ||
						defaultWorkspaceProject.name,
					bookJobId: job.id,
					analysisPurpose: "story-audit",
					updatedAt: now,
				};

		setProjects((current) => {
			const exists = current.some((item) => item.id === projectId);
			if (!exists) {
				return [project, ...current];
			}

			return current.map((item) => (item.id === projectId ? project : item));
		});
		setActiveProjectId(projectId);
		void upsertWorkspaceProject(project).catch(() => {
			setStatus("整书任务已本地关联；后端项目状态暂时未同步成功。");
		});
	}

	function saveRevisionNote(sessionId: string, note: string) {
		const now = new Date().toISOString();
		setRevisionSessions((current) =>
			current.map((session) =>
				session.id === sessionId
					? {
							...session,
							revisionNote: note.trim(),
							revisionNoteUpdatedAt: now,
						}
					: session,
			),
		);
		setProjects((current) =>
			current.map((project) =>
				project.id === activeProjectId ? { ...project, updatedAt: now } : project,
			),
		);
		setStatus("修改效果备注已保存。");
		void updateRevisionSessionNote({
			sessionId,
			note: note.trim(),
			updatedAt: now,
		}).catch(() => {
			setStatus("修改效果备注已本地保存；后端暂时未同步成功。");
		});
	}

	function resolveProjectStoryAuditResult() {
		const targetJobId = activeProject?.bookJobId || bookJob?.id;
		if (bookAnalysisResult?.storyAudit && (!targetJobId || bookJob?.id === targetJobId)) {
			return bookAnalysisResult.storyAudit;
		}

		if (targetJobId) {
			const cached = bookAnalysisCache.find(
				(item) => item.job.id === targetJobId && item.result?.storyAudit,
			);
			return cached?.result?.storyAudit ?? null;
		}

		return bookAnalysisResult?.storyAudit ?? null;
	}

	async function readProjectStoryAuditFindingReviews() {
		const storyAudit = resolveProjectStoryAuditResult();
		if (!storyAudit) {
			return [];
		}

		const project = activeProject ?? defaultWorkspaceProject;
		try {
			return await readStoryAuditFindingReviews(project.id);
		} catch {
			setStatus("故事体检复核状态暂时读取失败；导出将只包含候选摘要。");
			return [];
		}
	}

	async function exportProjectMarkdown() {
		const storyAudit = resolveProjectStoryAuditResult();
		if (
			!projectRevisionSessions.length &&
			!projectMethodologyCards.length &&
			!storyAudit &&
			!projectEngineCard
		) {
			setStatus("当前书籍还没有可导出的修改效果、方法论卡、故事体检摘要或发动机卡。");
			return;
		}

		const project = activeProject ?? defaultWorkspaceProject;
		const storyAuditFindingReviews = await readProjectStoryAuditFindingReviews();
		if (!storyAudit) {
			try {
				const response = await fetch(
					apiUrl(`/analysis/workspace/projects/${encodeURIComponent(project.id)}/export`),
				);
				if (response.ok) {
					const content = await response.text();
					const disposition = response.headers.get("content-disposition") || "";
					const filenameMatch = disposition.match(/filename\*=UTF-8''([^;]+)/);
					const filename = filenameMatch
						? decodeURIComponent(filenameMatch[1])
						: `ai-novel-diagnosis-${toSafeFilename(project.name)}-${new Date()
								.toISOString()
								.slice(0, 10)}.md`;
					downloadText(
						filename,
						content,
						response.headers.get("content-type") || "text/markdown;charset=utf-8",
					);
					setStatus(`书籍资产导出完成：${filename}`);
					return;
				}
			} catch {
				// Fall back to browser-local export below.
			}
		}

		const content = buildProjectExportMarkdown({
			project,
			revisionSessions: projectRevisionSessions,
			revisionVersions: projectRevisionVersions,
			methodologyCards: projectMethodologyCards,
			storyAudit,
			storyAuditFindingReviews,
			engineCard: projectEngineCard,
		});
		const filename = `ai-novel-diagnosis-${toSafeFilename(project.name)}-${new Date()
			.toISOString()
			.slice(0, 10)}.md`;
		downloadText(filename, content, "text/markdown;charset=utf-8");
		setStatus(`书籍资产导出完成：${filename}`);
	}

	async function exportProjectJson() {
		const storyAudit = resolveProjectStoryAuditResult();
		if (
			!projectRevisionSessions.length &&
			!projectMethodologyCards.length &&
			!storyAudit &&
			!projectEngineCard
		) {
			setStatus("当前书籍还没有可导出的修改效果、方法论卡或故事体检摘要。");
			return;
		}

		const project = activeProject ?? defaultWorkspaceProject;
		const storyAuditFindingReviews = await readProjectStoryAuditFindingReviews();
		const content = buildProjectExportJson({
			project,
			revisionSessions: projectRevisionSessions,
			revisionVersions: projectRevisionVersions,
			methodologyCards: projectMethodologyCards,
			storyAudit,
			engineCard: projectEngineCard,
			storyAuditFindingReviews,
		});
		const filename = `ai-novel-diagnosis-${toSafeFilename(project.name)}-${new Date()
			.toISOString()
			.slice(0, 10)}.json`;
		downloadText(filename, content, "application/json;charset=utf-8");
		setStatus(`书籍资产 JSON 导出完成：${filename}`);
	}

	/* ──────────── nav items ──────────── */

	const navItems = getWorkspaceNavItems();
	const advancedNavItems = getAdvancedWorkspaceNavItems();
	const activeMeta = getWorkspaceViewMeta(activeView);
	const workspaceRouteMeta =
		getWorkspaceRouteMetaByPath(pathname) ?? getWorkspaceRouteMetaByLegacyView(activeView);
	const workspaceNavItems = workspaceRouteMeta
		? getNavItemsByWorkspace(workspaceRouteMeta.workspace)
		: navItems;
	const workspaceAdvancedNavItems = workspaceRouteMeta ? [] : advancedNavItems;
	const workspaceActiveView = workspaceRouteMeta?.view ?? activeView;
	const workspaceActiveMeta =
		workspaceNavItems.find((item) => item.id === workspaceActiveView) ?? activeMeta;
	const workspaceDefaultMainTab = workspaceRouteMeta?.defaultMainTab;
	const workspaceDefaultRightPanelTab = workspaceRouteMeta?.defaultRightPanelTab;

	/* ──────────── computed values ──────────── */

	const providerPayload = useMemo(
		() => ({
			preset: provider.preset,
			kind: provider.kind,
			baseUrl: provider.baseUrl,
			apiKey: provider.apiKey,
			model: provider.model,
			temperature: provider.temperature,
			jsonMode: provider.jsonMode,
		}),
		[provider],
	);
	const selectedProviderPreset = providerPresets[provider.preset];
	const providerBaseUrlOptions = selectedProviderPreset.baseUrlOptions ?? [];
	const selectedBaseUrlOption = providerBaseUrlOptions.some(
		(option) => option.url === provider.baseUrl,
	)
		? provider.baseUrl
		: "__custom__";
	const providerModelSourceKey = [
		provider.preset,
		provider.kind,
		provider.baseUrl,
		provider.apiKey ? "with-key" : "no-key",
	].join("|");
	const remoteProviderModelOptions =
		loadedProviderModels?.key === providerModelSourceKey ? loadedProviderModels.models : [];
	const providerModelOptions = Array.from(
		new Set([...remoteProviderModelOptions, ...(selectedProviderPreset.modelOptions ?? [])]),
	);
	const filteredProviderModelOptions = providerModelOptions.filter((model) =>
		model.toLowerCase().includes(providerModelSearch.trim().toLowerCase()),
	);
	const selectedModelOption = providerModelOptions.includes(provider.model)
		? provider.model
		: "__custom__";
	const isBackendFreeProvider = provider.preset === "shared-gpu";
	const isShortPaidReading = readingMode === "short-paid";
	const isShortFormReading = isShortPaidReading || platform === "wechat-short";
	const isLongSerialization = readingMode === "long-serialization";
	const isAlgorithmPlatform =
		platform === "fanqie" || platform === "qimao" || platform === "wechat-short";
	const performanceSnapshotNote = getPerformanceSnapshotNote({
		isShortFormReading,
		isLongSerialization,
	});
	const providerLabel =
		provider.kind === "mock" ? "本地演示" : providerPresets[provider.preset].label;
	const providerTestResult: ProviderTestResultView | null =
		providerConnection.status === "success" || providerConnection.status === "error"
			? {
					status: providerConnection.status,
					providerName: providerConnection.providerName || providerLabel,
					modelName:
						providerConnection.modelName ||
						(provider.kind === "mock" ? "本地演示" : provider.model || "未指定模型"),
					durationMs: providerConnection.durationMs,
					checkedAt: providerConnection.checkedAt || new Date().toISOString(),
					message: providerConnection.message,
				}
			: null;
	const referenceProfileApplied = referenceProfileProgress.some(
		(item) => item.id === "apply" && item.status === "completed",
	);
	const platformLabel = optionLabel(platformOptions, platform);
	const audienceLabel = optionLabel(audienceOptions, audience);
	const readingModeLabel = optionLabel(readingModeOptions, readingMode);
	const { chapterProjectSteps, chapterCompletion, nextChapterAction } =
		buildChapterWorkspaceSummary({
			platformLabel,
			audienceLabel,
			readingModeLabel,
			referenceText,
			referenceFileName,
			chapterText,
			quickReviewResult,
			referenceProfileApplied,
			category,
			theme,
			rubricResult,
			scoreResult,
			performanceValues: [
				impressions,
				clickThroughRate,
				validReadRate,
				read30sRate,
				read60sRate,
				bottomRate,
				followRate,
				bookshelfRate,
				firstChapterCompletionRate,
				nextChapterClickRate,
				threeChapterRetentionRate,
				avgReadProgressRate,
				paidUnlockRate,
			],
			performanceSnapshotNote,
		});
	const { bookStatusText, bookCompletion } = buildBookWorkspaceSummary({
		bookJob,
		bookUpload,
	});
	const bookProgressDetail = getBookJobProgressDetail(bookJob);
	const quickReviewCacheHit = quickReviewCache.find(
		(item) => item.key === buildQuickReviewCacheKey(),
	);
	const rubricCacheHit = rubricCache.find((item) => item.key === buildRubricCacheKey());
	const scoreCacheHit = scoreCache.find((item) => item.key === buildScoreCacheKey());
	const bookAnalysisCacheHit = bookAnalysisCache.find(
		(item) => item.key === buildBookAnalysisCacheKey(),
	);
	const researchGraph = buildResearchGraph(bookAnalysisResult);
	const scoreEvidenceChain = buildScoreEvidenceChain(scoreResult);
	const comparisonSamples = buildComparisonSamples(bookAnalysisResult, bookHistory);
	const researchPromptSeed = buildResearchPromptSeed(
		researchGraph,
		scoreEvidenceChain,
		comparisonSamples,
	);
	const beginnerLearningDigest = buildBeginnerLearningDigest(bookAnalysisResult);
	const graphNodeCount = researchGraph.nodes.length;
	const graphEdgeCount = researchGraph.edges.length;
	const bookFileTooLargeForInlinePreview = Boolean(
		bookFile && bookFile.size > LARGE_BOOK_INLINE_BYTES && !bookText.trim(),
	);
	const foreshadowingCount = researchGraph.nodes.filter(
		(item) => item.type === "foreshadowing",
	).length;
	const evidenceScoreCount = scoreEvidenceChain.items.filter((item) => item.evidence).length;
	const comparableBookCount = comparisonSamples.samples.length;
	const { researchSourceCount, researchReadiness, researchSources } =
		buildResearchWorkspaceSummary({
			referenceText,
			chapterText,
			chapterTitle,
			referenceFileName,
			bookUpload,
			bookAnalysisResult,
			scoreResult,
			graphNodeCount,
			graphEdgeCount,
			evidenceScoreCount,
			comparableBookCount,
		});

	/* ──────────── effects ──────────── */

	useEffect(() => {
		if (workspaceAssetsLoadedRef.current) {
			return;
		}

		workspaceAssetsLoadedRef.current = true;
		void loadWorkspaceAssets();
	}, []);

	useEffect(() => {
		if (activeView === "library" && !persistedResearchLibrary) {
			void loadResearchLibrary();
		}
	}, [activeView, persistedResearchLibrary]);

	useEffect(() => {
		if (bookHistory.length || uploadHistory.length) {
			return;
		}

		void loadHistory({ silent: true });
	}, [bookHistory.length, uploadHistory.length]);

	useEffect(() => {
		if (!bookJob?.id) {
			return;
		}

		if (bookJob.status === "queued" || bookJob.status === "running") {
			void followBookJob(bookJob.id, {
				background: true,
				silent: true,
				maxAttempts: 600,
			});
			return;
		}

		if (
			(bookJob.status === "succeeded" ||
				(bookJob.status === "failed" && Boolean(bookJob.partialResult))) &&
			!bookAnalysisResult
		) {
			void openHistoryJob(bookJob.id, { silent: true, preserveLoading: true });
		}
	}, [bookAnalysisResult, bookJob?.id, bookJob?.status]);

	/* ──────────── cache key builders ──────────── */

	function buildQuickReviewCacheKey() {
		return createQuickReviewCacheKey({
			provider,
			quickReviewGenre,
			quickReviewInputKind,
			quickReviewChapterPosition,
			quickReviewDiagnosticFocus,
			quickReviewPreviousPrompt,
			quickReviewCoreSellingPoint,
			quickReviewMustKeepMechanisms,
			quickReviewTargetReaderPleasures,
			includeMethodologyCards: false,
			chapterTitle,
			chapterText,
		});
	}

	function buildRubricCacheKey() {
		return createRubricCacheKey({
			provider,
			referenceTitle,
			genre,
			platform,
			audience,
			readingMode,
			category,
			theme,
			tags,
			explicitKeywords,
			implicitExpectations,
			positioningPromise,
			recommendationSignals,
			competitionLevel,
			competitionNotes,
			pushStage,
			trafficEntry,
			referenceText,
		});
	}

	function buildScoreCacheKey() {
		return createScoreCacheKey({
			provider,
			rubricResult,
			platform,
			audience,
			readingMode,
			category,
			theme,
			tags,
			explicitKeywords,
			implicitExpectations,
			positioningPromise,
			recommendationSignals,
			competitionLevel,
			competitionNotes,
			pushStage,
			trafficEntry,
			chapterTitle,
			chapterText,
			aiSelfTestEnabled,
			enabledAiSelfTests,
			performanceValues: [
				impressions,
				clickThroughRate,
				validReadRate,
				read30sRate,
				read60sRate,
				bottomRate,
				followRate,
				bookshelfRate,
				firstChapterCompletionRate,
				nextChapterClickRate,
				threeChapterRetentionRate,
				avgReadProgressRate,
				paidUnlockRate,
			],
		});
	}

	function buildBookAnalysisCacheKey() {
		return createBookAnalysisCacheKey({
			provider,
			bookGenre,
			bookTitle,
			bookText,
			bookFile,
			purpose: "own-draft",
			profiles: defaultOwnDraftStoryAuditProfiles,
		});
	}

	/* ──────────── cache remember functions ──────────── */

	function rememberQuickReview(key: string, result: QuickReviewResult) {
		const entry = createQuickReviewCacheEntry({
			key,
			chapterTitle,
			quickReviewGenre,
			result,
		});
		setQuickReviewCache((current) => upsertCacheEntry(current, entry));
	}

	function rememberQuickReviewIteration(result: QuickReviewResult) {
		const now = new Date().toISOString();
		const storyAuditFindingIds = Array.from(
			new Set(quickReviewStoryAuditFindingIds.map((id) => id.trim()).filter(Boolean)),
		).slice(0, 10);
		const project: WorkspaceProject = activeProject
			? { ...activeProject, updatedAt: now }
			: { ...defaultWorkspaceProject, updatedAt: now };
		const mergedCards = {
			cards: methodologyCards,
			cardIds: [],
		};
		const existingVersion = findRevisionTextVersionForDraft({
			versions: projectRevisionVersions,
			projectId: activeProjectId,
			chapterTitle,
			chapterText,
		});
		const previousVersion = findPreviousRevisionTextVersion({
			versions: projectRevisionVersions,
			projectId: activeProjectId,
			chapterTitle,
			chapterText,
		});
		const version =
			existingVersion ??
			createRevisionTextVersion({
				projectId: activeProjectId,
				chapterTitle,
				chapterText,
				previousVersion,
				existingVersions: projectRevisionVersions,
				now,
			});
		const session = createRevisionSession({
			projectId: activeProjectId,
			chapterTitle,
			chapterText,
			result,
			methodologyCardIds: mergedCards.cardIds,
			storyAuditFindingIds,
			fromVersionId: version.previousVersionId,
			toVersionId: version.id,
			textChanged: !existingVersion,
			now,
		});
		const versionWithSession = existingVersion
			? existingVersion
			: { ...version, sourceSessionId: session.id };
		const completedRetestSession = existingVersion
			? projectRevisionSessions.find(
					(session) =>
						session.toVersionId === version.id && session.retestStatus === "pending",
				)
			: undefined;
		const retestSession = completedRetestSession
			? { ...completedRetestSession, retestStatus: "completed" as const }
			: undefined;

		setRevisionSessions((current) => {
			const withCurrent = upsertRevisionSession(current, session);
			return retestSession ? upsertRevisionSession(withCurrent, retestSession) : withCurrent;
		});
		if (!existingVersion) {
			setRevisionVersions((current) =>
				upsertRevisionTextVersion(current, versionWithSession),
			);
		}
		setProjects((current) =>
			current.map((project) =>
				project.id === activeProjectId ? { ...project, updatedAt: now } : project,
			),
		);
		void upsertRevisionAssets({
			project,
			session,
			revisionVersions: existingVersion ? [] : [versionWithSession],
			methodologyCards: [],
		})
			.then(async (assets) => {
				const syncedAssets = retestSession
					? await upsertRevisionAssets({
							project,
							session: retestSession,
							revisionVersions: [],
							methodologyCards: [],
						})
					: assets;
				applyWorkspaceAssets(syncedAssets);
				if (storyAuditFindingIds.length) {
					setQuickReviewStoryAuditFindingIds([]);
				}
			})
			.catch(() => {
				setStatus("复诊记录已本地保存；后端暂时未同步成功。");
			});
	}

	function saveQuickReviewIssueDecisions(
		result: QuickReviewResult,
		issueDecisions: RevisionIssueDecision[],
	) {
		const now = new Date().toISOString();
		const projectId = activeProjectId || defaultWorkspaceProject.id;
		const project: WorkspaceProject = activeProject
			? { ...activeProject, id: projectId, updatedAt: now }
			: { ...defaultWorkspaceProject, id: projectId, updatedAt: now };
		const latestSession =
			projectRevisionSessions.find(
				(session) =>
					session.textHash === hashString(chapterText.trim()) &&
					session.mainProblem === result.mainProblem,
			) ?? undefined;
		const session = latestSession
			? { ...latestSession, issueDecisions, retestStatus: "not_requested" as const }
			: createRevisionSession({
					projectId,
					chapterTitle,
					chapterText,
					result,
					methodologyCardIds: [],
					issueDecisions,
					now,
				});

		setRevisionSessions((current) => upsertRevisionSession(current, session));
		setProjects((current) => current.map((item) => (item.id === projectId ? project : item)));
		void upsertRevisionAssets({
			project,
			session,
			revisionVersions: [],
			methodologyCards: [],
		}).catch(() => {
			setStatus("作者判断已本地保存；后端暂时未同步成功。");
		});
	}

	function saveRevisedChapterText(
		revisedText: string,
		result: QuickReviewResult,
		issueDecisions: RevisionIssueDecision[] = [],
	) {
		const nextText = revisedText.trim();
		if (!nextText || nextText === chapterText.trim()) {
			return false;
		}
		const now = new Date().toISOString();
		const projectId = activeProjectId || defaultWorkspaceProject.id;
		const project: WorkspaceProject = activeProject
			? { ...activeProject, id: projectId, updatedAt: now }
			: { ...defaultWorkspaceProject, id: projectId, updatedAt: now };
		const currentVersion =
			findRevisionTextVersionForDraft({
				versions: projectRevisionVersions,
				projectId,
				chapterTitle,
				chapterText,
			}) ??
			createRevisionTextVersion({
				projectId,
				chapterTitle,
				chapterText,
				existingVersions: projectRevisionVersions,
				now,
			});
		const nextVersion = createRevisionTextVersion({
			projectId,
			chapterTitle,
			chapterText: nextText,
			previousVersion: currentVersion,
			existingVersions: [currentVersion, ...projectRevisionVersions],
			now,
		});
		const session = createRevisionSession({
			projectId,
			chapterTitle,
			chapterText: nextText,
			result,
			methodologyCardIds: [],
			fromVersionId: currentVersion.id,
			toVersionId: nextVersion.id,
			textChanged: true,
			issueDecisions,
			retestStatus: "pending",
			now,
		});
		const versionWithSession = { ...nextVersion, sourceSessionId: session.id };

		setChapterText(nextText);
		setRevisionSessions((current) => upsertRevisionSession(current, session));
		setRevisionVersions((current) => {
			const withCurrent = current.some((version) => version.id === currentVersion.id)
				? current
				: upsertRevisionTextVersion(current, currentVersion);
			return upsertRevisionTextVersion(withCurrent, versionWithSession);
		});
		setProjects((current) => current.map((item) => (item.id === projectId ? project : item)));
		void upsertRevisionAssets({
			project,
			session,
			revisionVersions: [currentVersion, versionWithSession],
			methodologyCards: [],
		}).catch(() => {
			setStatus("新版本已本地保存；后端暂时未同步成功。");
		});
		setStatus("正文已保存为新版本，待复诊确认问题变化。");
		return true;
	}

	async function runRevisionRetest(sessionId?: string): Promise<boolean> {
		const target =
			projectRevisionSessions.find((session) => session.id === sessionId) ??
			projectRevisionSessions.find(
				(session) =>
					session.retestStatus === "pending" &&
					normalizeRevisionChapterTitle(session.chapterTitle) ===
						normalizeRevisionChapterTitle(chapterTitle),
			);
		if (!target || target.retestStatus !== "pending") {
			setStatus("没有待复诊的会话，请先保存修订后的正文。");
			toast.error("没有待复诊的会话");
			return false;
		}
		const draftText = chapterText.trim();
		setLoading("quick");
		try {
			const response = await requestRevisionRetest({
				sessionId: target.id,
				provider: providerPayload,
				...(draftText.length >= 50 ? { toVersionText: draftText } : {}),
			});
			setRevisionSessions((current) => upsertRevisionSession(current, response.session));
			const createdVersion = response.createdVersion;
			if (createdVersion) {
				setRevisionVersions((current) =>
					upsertRevisionTextVersion(current, createdVersion),
				);
			}
			const delta = response.comparison?.scoreDelta;
			const current = useWorkspaceStore.getState();
			if (
				current.activeProjectId === activeProjectId &&
				current.chapterText === chapterText &&
				current.chapterTitle === chapterTitle
			) {
				setQuickReviewResult(response.diagnosis);
				setQuickReviewPlatformFit(null);
				setQuickReviewError(null);
			}
			const scoreText =
				response.session.quickScore === null
					? "未出分"
					: `${response.session.quickScore}/10`;
			const deltaText =
				delta === undefined
					? ""
					: `（较上一轮 ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}）`;
			setStatus(`复诊完成：${scoreText}${deltaText}`);
			toast.success("复诊完成", { description: `本次诊断 ${scoreText}${deltaText}` });
			return true;
		} catch (error) {
			const message = error instanceof Error ? error.message : "请求失败";
			setStatus(`复诊失败：${message}。会话仍保持待复诊，可重试。`);
			toast.error("复诊失败", { description: message });
			return false;
		} finally {
			setLoading(null);
		}
	}

	function openQuickReviewChapter() {
		const projectId = encodeURIComponent(activeProjectId || defaultWorkspaceProject.id);
		const chapterSeed = [
			activeProjectId || defaultWorkspaceProject.id,
			chapterTitle.trim() || "第一章",
			chapterText.trim(),
		].join("|");
		const chapterId = encodeURIComponent(`chapter-${hashString(chapterSeed)}`);
		router.push(`/project/current?id=${projectId}&chapter=${chapterId}`);
	}

	function rememberRubric(key: string, result: RubricResult) {
		const entry = createRubricCacheEntry({
			key,
			referenceTitle,
			result,
		});
		setRubricCache((current) => upsertCacheEntry(current, entry));
	}

	function rememberScore(key: string, result: ScoreResult) {
		const entry = createScoreCacheEntry({
			key,
			chapterTitle,
			result,
		});
		setScoreCache((current) => upsertCacheEntry(current, entry));
	}

	function rememberBookAnalysis(
		key: string,
		job: BookAnalysisJob,
		result: BookAnalysisResult | null,
	) {
		const entry = createBookAnalysisCacheEntry({
			key,
			bookTitle,
			job,
			result,
		});
		setBookAnalysisCache((current) => upsertCacheEntry(current, entry));
	}

	function updateBookAnalysisCacheByJobId(jobId: string, job: BookAnalysisJob) {
		setBookAnalysisCache((current) => updateCachedBookAnalysisByJobId(current, jobId, job));
	}

	/* ──────────── handler functions (batch 2) ──────────── */

	async function testProvider() {
		setLoading("provider");
		setStatus("正在测试模型服务...");
		try {
			const result = await testCurrentProvider();
			if (result.status === "success") {
				setStatus(
					`模型服务可用：${result.providerName} · ${result.modelName}（${result.durationMs}ms）`,
				);
				return;
			}
			setStatus(`模型测试失败：${result.message}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : "模型测试失败，请稍后重试。";
			setStatus(`模型测试失败：${message}`);
		} finally {
			setLoading(null);
		}
	}

	function applyProviderPreset(presetId: ProviderPresetId) {
		const preset = providerPresets[presetId];
		setProviderModelSearch("");
		setLoadedProviderModels(null);
		setProviderWithHistory((current) => ({
			...current,
			preset: presetId,
			kind: preset.kind,
			baseUrl: preset.baseUrl,
			model: preset.model,
			jsonMode: preset.jsonMode,
			apiKey: preset.needsApiKey ? current.apiKey : "",
		}));
	}

	async function loadProviderModelOptions() {
		if (provider.kind === "mock") {
			setStatus("本地演示不需要拉取模型列表。");
			return;
		}

		if (!provider.baseUrl.trim()) {
			setStatus("请先选择或填写 Base URL，再拉取模型列表。");
			return;
		}

		if (selectedProviderPreset.needsApiKey && !provider.apiKey.trim()) {
			setStatus("该模型服务需要先填写 API Key，才能拉取模型列表。");
			return;
		}

		setProviderModelsLoading(true);
		setStatus("正在从模型服务拉取模型列表...");
		const requestKey = providerModelSourceKey;
		try {
			const result = await listProviderModels(providerPayload, 20000);
			setLoadedProviderModels({
				key: requestKey,
				models: result.models,
			});
			if (!provider.model && result.models[0]) {
				setProviderWithHistory((current) => ({
					...current,
					model: result.models[0] ?? current.model,
				}));
			}
			setStatus(
				result.models.length
					? `已拉取 ${result.models.length} 个模型，可搜索后选择。`
					: "模型服务没有返回模型列表；仍可手动填写 Model。",
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : "拉取模型列表失败。";
			setStatus(`拉取模型列表失败：${message}`);
		} finally {
			setProviderModelsLoading(false);
		}
	}

	function resetProviderSettings() {
		setProviderWithHistory(defaultProvider);
		setStatus("已恢复默认 AI 设置，并保存到本机浏览器。");
	}

	function applyProviderConfigHistory(historyId: string) {
		const historyItem = providerConfigHistory.find((item) => item.id === historyId);
		if (!historyItem) {
			setStatus("未找到对应的 AI 设置历史。");
			return;
		}

		setProviderWithHistory(historyItem.provider);
		setStatus(`已启用历史配置：${historyItem.title}`);
	}

	function deleteProviderConfigHistory(historyId: string) {
		setProviderConfigHistory((current) => current.filter((item) => item.id !== historyId));
		setStatus("已删除该条 AI 设置记录。");
	}

	function clearProviderConfigHistory() {
		setProviderConfigHistory([]);
		setStatus("已清空 AI 设置历史。");
	}

	function useExampleChapter(exampleId?: string) {
		const example = getDiagnosisExampleOption(exampleId);
		setChapterTitle(example.chapterTitle);
		setChapterText(example.chapterText);
		setQuickReviewGenre(example.genre);
		setQuickReviewInputKind(example.inputKind);
		setQuickReviewChapterPosition("unknown");
		setQuickReviewDiagnosticFocus("为什么没人追读");
		setQuickReviewPreviousPrompt(example.previousPrompt);
		setQuickReviewCoreSellingPoint("");
		setQuickReviewMustKeepMechanisms("");
		setQuickReviewTargetReaderPleasures("");
		setPreviousQuickReviewResult(null);
		setQuickReviewResult(null);
		setScoreResult(null);
		setStatus(`已填入示例章节：${example.label}。示例只用于演示，你可以直接替换成自己的正文。`);
	}

	function useExampleReference() {
		setReferenceTitle("第一章 少年被逐");
		setReferenceText(defaultReferenceText);
		setReferenceFileName("");
		setRubricResult(null);
		setScoreResult(null);
		setReferenceProfileProgress([]);
		setStatus("已填入示例参考章节。示例只用于演示，市场定位仍需 AI 识别或手动校正。");
	}

	function useExampleBook() {
		setBookTitle("示例长篇小说");
		syncActiveBookName("示例长篇小说");
		setBookText(defaultBookText);
		setBookUpload(null);
		setBookAnalysisResult(null);
		setBookJob(null);
		setStatus("已填入示例整本正文。示例只用于演示，请在正式导入前替换为自己的 TXT。");
	}

	function applyInferredPlatformStrategy(
		profile: InferredReferenceProfile | ReferenceProfileResult,
		force = false,
	) {
		if (platformStrategyTouchedRef.current && !force) {
			return;
		}

		const inferredStrategy = inferPlatformStrategyFromProfile(profile, platform, readingMode);
		setRecommendationSignals(inferredStrategy.recommendationSignals);
		setCompetitionLevel(inferredStrategy.competitionLevel);
		setCompetitionNotes(inferredStrategy.competitionNotes);
		setPushStage(inferredStrategy.pushStage);
		setTrafficEntry(inferredStrategy.trafficEntry);
	}

	function applyLocalReferenceInference(text: string, filename?: string) {
		const inferred = inferReferenceProfile(text, filename ?? referenceTitle);
		setReferenceTitle(inferred.title);
		if (!chapterDraftTouchedRef.current) {
			setChapterTitle(inferred.title);
			setChapterText(text);
		}
		setGenre(inferred.genre);
		setCategory(inferred.category);
		setTheme(inferred.theme);
		setTags(inferred.tags);
		setExplicitKeywords(inferred.explicitKeywords);
		setImplicitExpectations(inferred.implicitExpectations);
		setPositioningPromise(inferred.positioningPromise);
		applyInferredPlatformStrategy(inferred, true);
		setRubricResult(null);
		setScoreResult(null);
		resetScoreProgress();
		setStatus("本地演示结果已写入；切换到可用模型服务后可用 AI 重新识别。");
		return inferred;
	}

	function applyReferenceProfileResult(result: ReferenceProfileResult) {
		setReferenceTitle(result.referenceTitle || referenceTitle);
		if (!chapterDraftTouchedRef.current && result.referenceTitle) {
			setChapterTitle(result.referenceTitle);
		}
		setGenre(result.genre || "other");
		setCategory(result.category);
		setTheme(result.theme);
		setTags(result.tags.join("，"));
		setExplicitKeywords(result.explicitKeywords.join("，"));
		setImplicitExpectations(result.implicitExpectations.join("，"));
		setPositioningPromise(result.positioningPromise);
		applyInferredPlatformStrategy(result, true);
		setRubricResult(null);
		setScoreResult(null);
		resetScoreProgress();
		const confidence =
			typeof result.confidence === "number"
				? `，置信度 ${Math.round(result.confidence * 100)}%`
				: "";
		const suffix = result.notes ? `。${result.notes}` : "";
		setStatus(`AI 已识别市场定位${confidence}；你可以校正后生成评分标准${suffix}`);
	}

	async function inferReferenceProfileFromModel(text = referenceText, filename?: string) {
		if (!text.trim()) {
			setStatus("请先导入或粘贴成熟章节。");
			return;
		}

		initializeReferenceProfileProgress();
		if (provider.kind === "mock") {
			const inferred = applyLocalReferenceInference(text, filename);
			updateReferenceProfileProgress("sample", {
				status: "completed",
				detail: "本地演示不会请求在线模型。",
			});
			updateReferenceProfileProgress("model", {
				status: "completed",
				detail: "已生成演示用市场定位结果。",
				facts: buildReferenceProfileFacts(inferred),
			});
			updateReferenceProfileProgress("apply", {
				status: "completed",
				detail: "已写入演示结果；切换到可用模型服务后可重新识别。",
				facts: buildReferenceProfileFacts(inferred),
			});
			return;
		}

		const sampledText = buildReferenceProfileSample(text);
		updateReferenceProfileProgress("sample", {
			status: "completed",
			detail:
				sampledText.length === text.trim().length
					? `已使用全文识别，共 ${sampledText.length} 字。`
					: `已抽取 ${sampledText.length} 字样本，保留开头和结尾以加快识别。`,
		});
		const cacheKey = createReferenceProfileCacheKey({
			provider,
			platform,
			audience,
			readingMode,
			referenceTitle: filename ? basenameWithoutExtension(filename) : referenceTitle,
			sampledText,
		});
		const cached = referenceProfileCacheRef.current.get(cacheKey);
		if (cached) {
			updateReferenceProfileProgress("model", {
				status: "completed",
				detail: "命中缓存，未重复请求模型。",
				facts: buildReferenceProfileFacts(cached),
			});
			applyReferenceProfileResult(cached);
			updateReferenceProfileProgress("apply", {
				status: "completed",
				detail: "已把缓存识别结果写入市场定位字段。",
				facts: buildReferenceProfileFacts(cached),
			});
			setStatus("已使用缓存的 AI 识别结果；你可以校正后生成评分标准。");
			return;
		}

		setLoading("profile");
		setStatus("正在用 AI 识别市场定位...");
		updateReferenceProfileProgress("model", {
			status: "checking",
			detail: "正在请求模型识别参考章节的市场定位。",
		});
		try {
			const result = await requestReferenceProfile({
				provider: providerPayload,
				referenceTitle: filename ? basenameWithoutExtension(filename) : referenceTitle,
				platform,
				audience,
				readingMode,
				referenceText: sampledText,
			});
			referenceProfileCacheRef.current.set(cacheKey, result);
			updateReferenceProfileProgress("model", {
				status: "completed",
				detail: result.notes || "模型已返回结构化市场定位。",
				facts: buildReferenceProfileFacts(result),
			});
			applyReferenceProfileResult(result);
			updateReferenceProfileProgress("apply", {
				status: "completed",
				detail: "已把 AI 识别结果写入下面字段，仍可手动校正。",
				facts: buildReferenceProfileFacts(result),
			});
		} catch (error) {
			updateReferenceProfileProgress("model", {
				status: "failed",
				detail: (error as Error).message,
			});
			updateReferenceProfileProgress("apply", {
				status: "failed",
				detail: "AI 识别失败，未写入市场定位字段；请切换可用模型重试，或手动填写下面字段。",
			});
			setStatus(
				`${(error as Error).message}；AI 识别失败，未自动改写市场定位字段。请切换可用模型重试，或手动填写后生成评分标准。`,
			);
		} finally {
			setLoading(null);
		}
	}

	async function importReferenceFile(event: ChangeEvent<HTMLInputElement>) {
		const input = event.currentTarget;
		const file = input.files?.[0];
		if (!file) {
			return;
		}

		try {
			const text = await readTextFileWithAutoEncoding(file);
			platformStrategyTouchedRef.current = false;
			setReferenceText(text);
			setReferenceFileName(file.name);
			await inferReferenceProfileFromModel(text, file.name);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			input.value = "";
		}
	}

	async function buildRubric(force = false) {
		if (referenceText.trim().length < 80) {
			setStatus("请先提供至少 80 字参考正文。");
			return;
		}
		const cacheKey = buildRubricCacheKey();
		if (!force) {
			const cached = rubricCache.find((item) => item.key === cacheKey);
			if (cached) {
				setRubricResult(cached.result);
				setScoreResult(null);
				resetScoreProgress();
				setStatus("已使用缓存的评分标准；如需让 AI 重新分析，请点“重新分析”。");
				return;
			}
		}

		setLoading("rubric");
		setScoreResult(null);
		resetScoreProgress();
		const rubricReferenceText = compactReferenceText(referenceText);
		setStatus(
			rubricReferenceText.length === referenceText.trim().length
				? "正在分析参考章节并生成评分标准..."
				: `参考章节超过单次分析长度，已抽取 ${rubricReferenceText.length} 字的开头和结尾生成评分标准...`,
		);
		try {
			const result = await requestRubric({
				provider: providerPayload,
				referenceTitle: referenceTitle.trim() || "参考样本",
				genre,
				platform,
				audience,
				readingMode,
				category,
				theme,
				tags,
				explicitKeywords,
				implicitExpectations,
				positioningPromise,
				recommendationSignals,
				competitionLevel,
				competitionNotes,
				pushStage,
				trafficEntry,
				referenceText: rubricReferenceText,
			});
			const current = useWorkspaceStore.getState();
			if (
				current.activeProjectId !== activeProjectId ||
				current.referenceText !== referenceText ||
				current.referenceTitle !== referenceTitle
			)
				return;
			setRubricResult(result);
			rememberRubric(cacheKey, result);
			setStatus(`评分标准已生成：${result.rubric.metrics.length} 个指标`);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function scoreChapter(force = false) {
		if (chapterText.trim().length < 80 || chapterText.trim().length > 30000) {
			setStatus("待评分正文需为 80–30000 字，请先编辑正文。");
			return;
		}
		if (!rubricResult) {
			setStatus("请先生成评分标准。");
			return;
		}

		const cacheKey = buildScoreCacheKey();
		if (!force) {
			const cached = scoreCache.find((item) => item.key === cacheKey);
			if (cached) {
				setScoreResult(cached.result);
				revealScoreProgress(cached.result);
				setStatus("已使用缓存的章节评分结果；如需让 AI 重新评分，请点“重新分析”。");
				return;
			}
		}

		setLoading("score");
		setScoreResult(null);
		initializeScoreProgress(rubricResult.rubric.metrics);
		setStatus("正在按评分标准质检你的章节...");
		try {
			const result = await requestScoreChapter({
				provider: providerPayload,
				rubric: rubricResult.rubric,
				platform,
				audience,
				readingMode,
				category,
				theme,
				tags,
				explicitKeywords,
				implicitExpectations,
				positioningPromise,
				recommendationSignals,
				competitionLevel,
				competitionNotes,
				pushStage,
				trafficEntry,
				chapterTitle: chapterTitle.trim() || "未命名章节",
				chapterText,
				aiSelfTestEnabled,
				enabledAiSelfTests,
				isAlgorithmPlatform,
				isShortFormReading,
				impressions,
				clickThroughRate,
				validReadRate,
				read30sRate,
				read60sRate,
				bottomRate,
				followRate,
				bookshelfRate,
				firstChapterCompletionRate,
				nextChapterClickRate,
				threeChapterRetentionRate,
				avgReadProgressRate,
				paidUnlockRate,
			});
			const current = useWorkspaceStore.getState();
			if (
				current.activeProjectId !== activeProjectId ||
				current.chapterText !== chapterText ||
				current.rubricResult !== rubricResult
			)
				return;
			setScoreResult(result);
			rememberScore(cacheKey, result);
			revealScoreProgress(result);
			setStatus(
				result.totalScore == null
					? "演示模式完成：暂不评分"
					: `评分完成：${result.totalScore}/10`,
			);
		} catch (error) {
			failCurrentScoreProgress();
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function runQuickExperience(force = false) {
		if (chapterText.trim().length < 50) {
			setStatus("请先粘贴至少 50 字章节正文，再运行快速诊断。");
			return;
		}

		const cacheKey = buildQuickReviewCacheKey();
		if (!force) {
			const cached = quickReviewCache.find((item) => item.key === cacheKey);
			if (cached) {
				if (quickReviewResult) {
					setPreviousQuickReviewResult(quickReviewResult);
				}
				setQuickReviewResult(cached.result);
				setQuickReviewPlatformFit(null);
				setQuickReviewError(null);
				setStatus("已使用缓存的问题分析；缓存结果不会保存为新的正文版本或复诊记录。");
				openQuickReviewChapter();
				return;
			}
		}

		const matchedExample =
			provider.kind === "mock" ? findDiagnosisExampleByChapterText(chapterText) : undefined;
		if (matchedExample?.result) {
			const result = matchedExample.result;
			if (quickReviewResult) {
				setPreviousQuickReviewResult(quickReviewResult);
			}
			setQuickReviewResult(result);
			setQuickReviewPlatformFit(null);
			setQuickReviewError(null);
			rememberQuickReview(cacheKey, result);
			rememberQuickReviewIteration(result);
			setStatus(`已载入示例诊断报告：${matchedExample.label}。`);
			openQuickReviewChapter();
			return;
		}

		const abortController = new AbortController();
		quickReviewAbortRef.current = abortController;
		setLoading("quick");
		if (quickReviewResult) {
			setPreviousQuickReviewResult(quickReviewResult);
		}
		setQuickReviewResult(null);
		setQuickReviewPlatformFit(null);
		setQuickReviewError(null);
		setStatus("正在读取章节...");
		const queueStatusTimer = window.setTimeout(() => {
			setStatus(
				provider.preset === "shared-gpu"
					? "共享站可能正在排队，请继续等待..."
					: "正在等待你配置的模型返回结果...",
			);
		}, 10_000);
		try {
			setStatus("正在生成问题分析...");
			const result = await requestQuickReview({
				provider: providerPayload,
				chapterText,
				chapterTitle,
				quickReviewGenre,
				quickReviewInputKind,
				quickReviewChapterPosition,
				quickReviewDiagnosticFocus,
				quickReviewPreviousPrompt,
				quickReviewCoreSellingPoint,
				quickReviewMustKeepMechanisms,
				quickReviewTargetReaderPleasures,
				includeMethodologyCards: false,
				signal: abortController.signal,
			});
			const current = useWorkspaceStore.getState();
			rememberQuickReview(cacheKey, result);
			if (
				current.activeProjectId !== activeProjectId ||
				current.chapterText !== chapterText ||
				current.chapterTitle !== chapterTitle
			) {
				setStatus("诊断已完成，但当前稿件已切换。结果已缓存，返回原稿后可重新打开。");
				return;
			}
			setQuickReviewResult(result);
			setQuickReviewPlatformFit(null);
			rememberQuickReviewIteration(result);
			setStatus(
				typeof result.quickScore === "number"
					? `问题分析完成：${result.quickScore}/10`
					: "问题分析完成：信息不足，暂不评分。",
			);
			openQuickReviewChapter();
		} catch (error) {
			if (abortController.signal.aborted) {
				setStatus("已取消诊断，正文还在，可以改完再试。");
				setQuickReviewError(null);
				return;
			}
			const message = toQuickReviewErrorMessage(error);
			setStatus(message);
			setQuickReviewError(message);
			toast.error("诊断失败", { description: message });
		} finally {
			window.clearTimeout(queueStatusTimer);
			setLoading(null);
		}
	}

	function cancelQuickReview() {
		quickReviewAbortRef.current?.abort();
	}

	async function analyzeQuickReviewPlatformFit() {
		if (!quickReviewResult) {
			setStatus("请先完成一次快速诊断，再分析平台适配。");
			return;
		}

		const resolvedGenre = quickReviewGenre || quickReviewResult.genre || genre;
		const coreSellingPoint =
			quickReviewCoreSellingPoint.trim() ||
			quickReviewResult.positioning?.trim() ||
			quickReviewResult.mainProblem?.trim();
		if (!resolvedGenre || !coreSellingPoint) {
			setStatus("平台适配需要题材和核心卖点，请先补充后再分析。");
			return;
		}

		setLoading("platform-fit");
		setStatus("正在分析平台适配假设...");
		try {
			const result = await requestPlatformFit({
				provider: providerPayload,
				candidatePlatform: platform || "help-me-choose",
				targetReader: audienceLabel,
				readingMode: readingModeLabel,
				workLength: bookText.trim()
					? `整本或样本约 ${bookText.trim().length} 字`
					: `当前诊断片段 ${chapterText.trim().length} 字，篇幅计划待补充`,
				genre: resolvedGenre,
				coreSellingPoint,
				title: chapterTitle || quickReviewResult.title,
				issues: quickReviewResult.issues,
			});
			setQuickReviewPlatformFit(result);
			setStatus("平台适配假设已生成。");
		} catch (error) {
			const message = error instanceof Error ? error.message : "平台适配分析失败。";
			setStatus(message);
			toast.error("平台适配分析失败", { description: message });
		} finally {
			setLoading(null);
		}
	}

	async function generateQuickReviewMethodology() {
		if (!quickReviewResult) {
			setStatus("请先完成一次快速诊断，再沉淀方法论卡。");
			return;
		}

		const issues = Array.isArray(quickReviewResult.issues)
			? quickReviewResult.issues.filter((issue) => issue?.title).slice(0, 3)
			: [];
		if (!issues.length || !quickReviewResult.revisionPlan || !quickReviewResult.nextPrompt) {
			setStatus("当前诊断缺少结构化问题、改稿计划或下一轮 Prompt，暂不能沉淀方法论卡。");
			return;
		}

		const latestSession =
			projectRevisionSessions.find(
				(session) =>
					session.textHash === hashString(chapterText.trim()) &&
					session.mainProblem === quickReviewResult.mainProblem,
			) ?? projectRevisionSessions[0];

		setLoading("methodology");
		setStatus("正在把本次诊断沉淀为方法论卡...");
		try {
			const response = await requestMethodologyCards({
				provider: providerPayload,
				projectId: activeProjectId || defaultWorkspaceProject.id,
				revisionSessionId: latestSession?.id || "revision-unsaved",
				issues,
				revisionPlan: quickReviewResult.revisionPlan,
				nextPrompt: quickReviewResult.nextPrompt,
			});
			if (!response.methodologyCards.length) {
				setStatus("模型没有返回可沉淀的方法论卡，本次诊断仍已保留。");
				return;
			}

			const now = new Date().toISOString();
			const project: WorkspaceProject = activeProject
				? { ...activeProject, updatedAt: now }
				: { ...defaultWorkspaceProject, updatedAt: now };
			const resultWithCards: QuickReviewResult = {
				...quickReviewResult,
				methodologyCards: response.methodologyCards,
			};
			const mergedCards = mergeProjectMethodologyCards({
				projectId: activeProjectId,
				currentCards: methodologyCards,
				resultCards: response.methodologyCards,
				result: resultWithCards,
				chapterTitle,
				now,
			});
			const storyAuditFindingIds = Array.from(
				new Set(quickReviewStoryAuditFindingIds.map((id) => id.trim()).filter(Boolean)),
			).slice(0, 10);
			const session =
				latestSession ??
				createRevisionSession({
					projectId: activeProjectId,
					chapterTitle,
					chapterText,
					result: quickReviewResult,
					methodologyCardIds: [],
					storyAuditFindingIds,
					now,
				});
			const updatedSession = {
				...session,
				methodologyCardIds: Array.from(
					new Set([...(session.methodologyCardIds || []), ...mergedCards.cardIds]),
				),
				storyAuditFindingIds: Array.from(
					new Set([...(session.storyAuditFindingIds || []), ...storyAuditFindingIds]),
				),
			};

			setMethodologyCards(mergedCards.cards);
			setRevisionSessions((current) => upsertRevisionSession(current, updatedSession));
			setProjects((current) =>
				current.map((item) =>
					item.id === activeProjectId ? { ...item, updatedAt: now } : item,
				),
			);
			void upsertRevisionAssets({
				project,
				session: updatedSession,
				revisionVersions: [],
				methodologyCards: mergedCards.cards.filter(
					(card) => (card.projectId || defaultWorkspaceProject.id) === activeProjectId,
				),
			})
				.then((assets) => {
					applyWorkspaceAssets(assets);
					if (storyAuditFindingIds.length) {
						setQuickReviewStoryAuditFindingIds([]);
					}
				})
				.catch(() => {
					setStatus("方法论卡已本地保存；后端暂时未同步成功。");
				});
			setStatus(`已沉淀 ${mergedCards.cardIds.length} 张方法论卡。`);
		} catch (error) {
			const message = error instanceof Error ? error.message : "方法论卡生成失败。";
			setStatus(message);
			toast.error("方法论卡生成失败", { description: message });
		} finally {
			setLoading(null);
		}
	}

	async function analyzeBook(force = false) {
		const cacheKey = buildBookAnalysisCacheKey();
		if (!force) {
			const cached = bookAnalysisCache.find((item) => item.key === cacheKey);
			if (cached) {
				setBookJob(cached.job);
				if (cached.result) {
					setBookAnalysisResult(cached.result);
				}
				setStatus(
					cached.job.status === "succeeded"
						? "已使用缓存的整本分析结果；如需让 AI 重新分析，请点“重新分析”。"
						: "已恢复这本书的历史任务，继续同步最新状态。",
				);
				if (cached.job.status === "queued" || cached.job.status === "running") {
					await followBookJob(cached.job.id, {
						background: true,
						silent: true,
						maxAttempts: 600,
					});
				}
				return;
			}
		}

		setLoading("book");
		setBookAnalysisResult(null);
		setBookJob(null);
		setStatus("正在准备上传文本并创建整本异步分析任务...");
		try {
			const upload =
				bookFile || bookText.trim() ? await uploadBookForPreview(false) : bookUpload;
			if (!upload) {
				return;
			}
			const createdUploadJob = await createBookAnalysisJobFromUpload(
				upload.id,
				providerPayload,
				{
					purpose: "own-draft",
					profiles: defaultOwnDraftStoryAuditProfiles,
				},
			);
			setBookJob(createdUploadJob);
			rememberBookAnalysis(cacheKey, createdUploadJob, null);
			setStatus(`任务已创建：${createdUploadJob.id}`);

			await followBookJob(createdUploadJob.id);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function resumeBookAnalysis() {
		if (!bookJob?.id) {
			setStatus("请先打开一个可继续的整本任务。");
			return;
		}

		const targetJobId = bookJob.id;
		setLoading("book");
		setBookAnalysisResult(null);
		setStatus("正在从已完成章节继续整本分析...");
		const cacheKey = buildBookAnalysisCacheKey();
		try {
			const resumedJob = await resumeBookAnalysisJob(targetJobId, providerPayload);
			setBookJob(resumedJob);
			rememberBookAnalysis(cacheKey, resumedJob, null);
			await followBookJob(resumedJob.id);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const notFoundMessage = `Book analysis job not found: ${targetJobId}`;
			if (message.includes(notFoundMessage) && bookJob.uploadId) {
				setStatus("上次任务记录已失效，尝试基于同一上传文件重新创建任务...");
				try {
					const recreatedJob = await createBookAnalysisJobFromUpload(
						bookJob.uploadId,
						providerPayload,
						{
							purpose: bookJob.inputSummary.purpose ?? "own-draft",
							profiles:
								bookJob.inputSummary.profiles ?? defaultOwnDraftStoryAuditProfiles,
						},
					);
					setBookJob(recreatedJob);
					rememberBookAnalysis(cacheKey, recreatedJob, null);
					setStatus(`任务已重建：${recreatedJob.id}`);
					await followBookJob(recreatedJob.id);
					return;
				} catch (recreateError) {
					setStatus(
						recreateError instanceof Error
							? recreateError.message
							: "重建任务失败，请稍后重试。",
					);
					return;
				}
			}

			setStatus(message);
		} finally {
			setLoading(null);
		}
	}

	async function followBookJob(
		jobId: string,
		options?: {
			background?: boolean;
			silent?: boolean;
			maxAttempts?: number;
		},
	) {
		if (activeBookPollJobIdRef.current === jobId) {
			return null;
		}

		activeBookPollJobIdRef.current = jobId;
		let latestSnapshot: BookAnalysisJob | null = null;
		let transientFetchFailures = 0;
		const maxTransientFetchFailures = options?.background ? 60 : 12;

		const readJobSnapshot = async (includeResult: boolean) => {
			try {
				const snapshot = await readBookAnalysisJob(jobId, includeResult);
				transientFetchFailures = 0;
				return snapshot;
			} catch (error) {
				if (!isTransientFetchError(error)) {
					throw error;
				}

				transientFetchFailures += 1;
				if (!options?.silent) {
					setStatus(
						transientFetchFailures === 1
							? "本地 API 连接暂时中断，正在自动重连..."
							: `本地 API 连接仍未恢复，正在第 ${transientFetchFailures} 次重试...`,
					);
				}

				if (transientFetchFailures >= maxTransientFetchFailures) {
					throw new Error(
						`${toBookPollingNetworkMessage(error)}。任务已保留，API 恢复后可从历史任务继续打开。`,
					);
				}

				return null;
			}
		};

		try {
			for (let attempt = 0; attempt < (options?.maxAttempts ?? 120); attempt += 1) {
				if (activeBookPollJobIdRef.current !== jobId) {
					// 用户已打断跟随（dismissRunningBookJob）：任务在服务端继续，这里静默停止轮询。
					return null;
				}
				await wait(1000);
				const latestJob = await readJobSnapshot(false);
				if (!latestJob) {
					continue;
				}
				latestSnapshot = latestJob;
				setBookJob(latestJob);
				updateBookAnalysisCacheByJobId(jobId, latestJob);
				if (!options?.silent) {
					setStatus(latestJob.progress.message);
				}

				if (latestJob.status === "succeeded") {
					const completedJob = await readJobSnapshot(true);
					if (!completedJob) {
						continue;
					}
					setBookJob(completedJob);
					if (completedJob.result) {
						latestJob.result = completedJob.result;
						setBookAnalysisResult(completedJob.result);
						updateBookAnalysisCacheByJobId(jobId, completedJob);
						syncActiveProjectBookJob(completedJob);
						if (!options?.silent) {
							setStatus(
								`整本分析完成：${latestJob.result.characters.length} 张角色卡，已分析 ${latestJob.result.mapReduce?.mapCount ?? 0} 个章节片段`,
							);
						}
					}
					return latestJob;
				}

				if (latestJob.status === "failed") {
					const failedJob = await readJobSnapshot(true);
					if (!failedJob) {
						continue;
					}
					setBookJob(failedJob);
					if (failedJob.result) {
						setBookAnalysisResult(failedJob.result);
						updateBookAnalysisCacheByJobId(jobId, failedJob);
						if (!options?.silent) {
							setStatus(
								failedJob.error
									? `${failedJob.error}（整本分析失败，以下为已保留的部分结果）`
									: "整本分析失败，但已保留部分结果，可在下方查看已生成内容。",
							);
						}
						return failedJob;
					}
					throw new Error(latestJob.error || "整本分析失败，且没有可保留的部分结果。");
				}
			}

			if (latestSnapshot && !options?.silent) {
				setStatus("整本分析仍在后台运行，刷新页面后也会自动恢复任务状态。");
			}
			return latestSnapshot;
		} finally {
			if (activeBookPollJobIdRef.current === jobId) {
				activeBookPollJobIdRef.current = null;
			}
		}
	}

	/**
	 * 打断跟随（P2-T2 过程可见性）：停止轮询并收起运行中的任务卡。
	 * 诚实边界——本地 API 没有取消端点，任务会在服务端继续跑完；
	 * 完成后可从历史任务重新打开，也可以现在就带新参数重新发起。
	 */
	function dismissRunningBookJob() {
		if (!bookJob?.id) {
			return;
		}
		if (bookJob.status !== "queued" && bookJob.status !== "running") {
			return;
		}

		activeBookPollJobIdRef.current = null;
		setBookJob(null);
		setStatus("已停止跟随这次整本分析（任务仍在后台继续），完成后可从历史任务重新打开。");
	}

	async function uploadBookForPreview(manageLoading = true) {
		const sourceText = bookText;
		const sourceFile = bookFile;
		const hasBookFile = Boolean(bookFile);
		const hasBookText = Boolean(bookText.trim());
		if (!hasBookFile && !hasBookText) {
			setStatus("请先上传 TXT 文件，或在文本框粘贴整本正文。");
			return null;
		}
		if (bookFile && bookFile.size === 0) {
			setStatus("这个 TXT 文件是空的，请换一个有正文内容的文件。");
			return null;
		}
		if (manageLoading) {
			setLoading("upload");
		}
		setBookAnalysisResult(null);
		setBookJob(null);
		setStatus("正在上传 TXT 并生成章节预览...");
		try {
			const upload = await uploadBookPreview({
				bookFile,
				bookText,
				bookTitle,
				bookGenre,
			});
			const current = useWorkspaceStore.getState();
			if (
				current.activeProjectId !== activeProjectId ||
				current.bookText !== sourceText ||
				current.bookFile !== sourceFile ||
				current.bookTitle !== bookTitle
			)
				return null;
			setBookUpload(upload);
			syncActiveBookName(upload.title);
			setStatus(`章节预览完成：${upload.chapterCount} 个章节片段`);
			return upload;
		} catch (error) {
			setStatus((error as Error).message);
			throw error;
		} finally {
			if (manageLoading) {
				setLoading(null);
			}
		}
	}

	async function loadHistory(options?: { silent?: boolean }) {
		if (!options?.silent) {
			setLoading("history");
			setStatus("正在加载历史任务...");
		}
		try {
			const { jobs, uploads } = await listBookHistory(10);
			setBookHistory(jobs);
			setUploadHistory(uploads);
			const current = useWorkspaceStore.getState();
			const currentUpload = current.bookUpload?.id
				? uploads.find((upload) => upload.id === current.bookUpload?.id)
				: undefined;

			if (currentUpload) {
				setBookUpload(currentUpload);
			} else if (current.bookUpload?.id) {
				setBookUpload(null);
			}
			if (!options?.silent) {
				setStatus(`历史已加载：${jobs.length} 个任务，${uploads.length} 个上传`);
			}
		} catch (error) {
			if (!options?.silent) {
				setStatus((error as Error).message);
			}
		} finally {
			if (!options?.silent) {
				setLoading(null);
			}
		}
	}

	async function deleteHistoryJob(jobId: string) {
		const target = bookHistory.find((job) => job.id === jobId);
		const title = target?.inputSummary.title || jobId;
		if (!window.confirm(`删除历史任务「${title}」？删除后不能从历史记录恢复。`)) {
			return;
		}

		setLoading("history");
		setStatus("正在删除历史任务...");
		try {
			await deleteBookAnalysisJob(jobId);
			setBookHistory((current) => current.filter((job) => job.id !== jobId));
			setBookAnalysisCache((current) => current.filter((entry) => entry.job.id !== jobId));
			setSelectedResearchJobIds((current) =>
				current.filter((selectedJobId) => selectedJobId !== jobId),
			);
			if (bookJob?.id === jobId) {
				setBookJob(null);
				setBookAnalysisResult(null);
				setResearchComparison(null);
				setResearchQaResult(null);
			}
			setStatus(`已删除历史任务：${title}`);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function loadResearchLibrary() {
		setResearchComparison(null);
		setResearchQaResult(null);
		setLoading("research");
		setStatus("正在读取本地研究库资产...");
		try {
			const result = await readResearchLibrary(50);
			setPersistedResearchLibrary(result);
			setSelectedResearchJobIds((current) => {
				const availableIds = new Set(
					result.comparisonSamples.map((sample) => sample.jobId),
				);
				const kept = current.filter((jobId) => availableIds.has(jobId));
				if (kept.length) {
					return kept;
				}

				return result.comparisonSamples.slice(0, 3).map((sample) => sample.jobId);
			});
			setStatus(
				`研究库已更新：${result.sourceSummary.completedBooks} 本完成样本，${result.graphAssets.length} 组图谱资产`,
			);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	function toggleResearchSample(jobId: string) {
		if (loading) return;
		if (!selectedResearchJobIds.includes(jobId) && selectedResearchJobIds.length >= 8) {
			setStatus("最多选择 8 本样本进行对比。");
			return;
		}
		setResearchComparison(null);
		setResearchQaResult(null);
		setSelectedResearchJobIds((current) =>
			current.includes(jobId)
				? current.filter((item) => item !== jobId)
				: [...current, jobId],
		);
	}

	async function runResearchComparison() {
		if (selectedResearchJobIds.length < 2) {
			setStatus("横向对比至少需要选择 2 本已完成样本。");
			return;
		}

		setLoading("compare");
		setStatus("正在对选中样本做多书横向对比...");
		try {
			const result = await compareResearchBooks(selectedResearchJobIds, comparisonFocus);
			setResearchComparison(result);
			setStatus(`已完成 ${result.sampleCount} 本样本横向对比。`);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function askResearchLibrary() {
		if (!researchQuestion.trim()) {
			setStatus("请先输入要问研究库的问题。");
			return;
		}

		setLoading("ask");
		setStatus("正在基于已分析资料回答问题...");
		try {
			const result = await requestResearchQa({
				provider: providerPayload,
				question: researchQuestion,
				jobIds: selectedResearchJobIds.length ? selectedResearchJobIds : undefined,
			});
			setResearchQaResult(result);
			setStatus(`资料问答完成：引用 ${result.citations.length} 条资料证据。`);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function openHistoryJob(
		jobId: string,
		options?: { silent?: boolean; preserveLoading?: boolean },
	) {
		if (!options?.preserveLoading) {
			setLoading("history");
		}
		if (!options?.silent) {
			setStatus("正在打开历史结果...");
		}
		try {
			const job = await readBookAnalysisJob(jobId, true);
			if (options?.silent && useWorkspaceStore.getState().bookJob?.id !== jobId) return;
			setBookJob(job);
			if (!options?.silent)
				syncActiveBookName(job.result?.book.title || job.inputSummary.title);
			if (job.result) {
				setBookAnalysisResult(job.result);
				if (!options?.silent) syncActiveProjectBookJob(job);
			}
			if (bookText.trim() || bookFile) {
				rememberBookAnalysis(buildBookAnalysisCacheKey(), job, job.result ?? null);
			}
			if (!options?.silent) {
				setStatus(`已打开任务：${job.status}`);
			}
		} catch (error) {
			if (!options?.silent) {
				setStatus((error as Error).message);
			}
		} finally {
			if (!options?.preserveLoading) {
				setLoading(null);
			}
		}
	}

	async function exportBookResult(format: BookExportFormat, mode: BookExportMode) {
		if (!bookJob?.id || !bookAnalysisResult) {
			setStatus("请先完成分析后再导出结果。");
			return;
		}

		setLoading("export");
		setStatus(mode === "originalized" ? "正在生成原创化导出文件..." : "正在生成导出文件...");
		try {
			const response = await fetch(
				apiUrl(`/analysis/book/jobs/${bookJob.id}/export?format=${format}&mode=${mode}`),
			);
			if (!response.ok) {
				const payload = (await response.json()) as ApiEnvelope<unknown>;
				throw new Error(payload.message || `Export failed: ${response.status}`);
			}
			const blob = await response.blob();
			const disposition = response.headers.get("content-disposition") || "";
			const filenameMatch = disposition.match(/filename\*=UTF-8''([^;]+)/);
			const filename = filenameMatch
				? decodeURIComponent(filenameMatch[1])
				: `book-analysis-${format}.txt`;
			downloadBlob(filename, blob);
			setStatus(`导出完成：${filename}`);
		} catch (error) {
			setStatus((error as Error).message);
		} finally {
			setLoading(null);
		}
	}

	async function readBookFile(file: File | undefined) {
		if (!file) {
			return;
		}

		const title = file.name.replace(/\.[^.]+$/, "");
		setBookTitle(title);
		syncActiveBookName(title);
		setBookUpload(null);
		setBookAnalysisResult(null);
		setBookJob(null);

		if (file.size > LARGE_BOOK_INLINE_BYTES) {
			setBookText("");
			setBookFile(file);
			setStatus(
				`已选择大文件 ${file.name}（${formatFileSize(file.size)}）。为避免浏览器卡顿，不再展开全文，后续会直接上传并分析章节。`,
			);
			return;
		}

		const text = await readTextFileWithAutoEncoding(file);
		setBookText(text);
		setBookFile(file);
	}

	/* ──────────── inline handler wrappers ──────────── */

	function handleChapterTextChange(value: string) {
		chapterDraftTouchedRef.current = true;
		setChapterText(value);
	}

	function loadChapterExperimentDraft(value: string, goal: string, preserve: string) {
		handleChapterTextChange(value);
		setQuickReviewResult(null);
		setQuickReviewPlatformFit(null);
		setQuickReviewError(null);
		setQuickReviewDiagnosticFocus(goal.slice(0, 200));
		setQuickReviewPreviousPrompt("");
		setQuickReviewCoreSellingPoint(goal);
		setQuickReviewMustKeepMechanisms(preserve);
		setStatus("对照版本已载入草稿，请重新诊断。原稿与所有候选版本保留在章节对照中。");
	}

	function handleBookTitleChange(value: string) {
		setBookTitle(value);
		if (value.trim()) {
			syncActiveBookName(value);
		}
	}

	function handleReferenceTextChange(value: string) {
		setReferenceText(value);
		setRubricResult(null);
		setScoreResult(null);
		resetReferenceProfileProgress();
		resetScoreProgress();
	}

	function handlePlatformStrategyChange(patch: {
		recommendationSignals?: string;
		trafficEntry?: string;
		competitionLevel?: string;
		pushStage?: string;
		competitionNotes?: string;
	}) {
		platformStrategyTouchedRef.current = true;
		if (patch.recommendationSignals !== undefined) {
			setRecommendationSignals(patch.recommendationSignals);
		}
		if (patch.trafficEntry !== undefined) {
			setTrafficEntry(patch.trafficEntry);
		}
		if (patch.competitionLevel !== undefined) {
			setCompetitionLevel(patch.competitionLevel);
		}
		if (patch.pushStage !== undefined) {
			setPushStage(patch.pushStage);
		}
		if (patch.competitionNotes !== undefined) {
			setCompetitionNotes(patch.competitionNotes);
		}
	}

	function handleChapterDraftChange(patch: { chapterTitle?: string; chapterText?: string }) {
		chapterDraftTouchedRef.current = true;
		if (patch.chapterTitle !== undefined) {
			setChapterTitle(patch.chapterTitle);
		}
		if (patch.chapterText !== undefined) {
			setChapterText(patch.chapterText);
		}
	}

	function handleCopyText(text: string, message: string) {
		void navigator.clipboard.writeText(text);
		setStatus(message);
	}

	/* ──────────── return ──────────── */

	return {
		/* navigation / UI */
		activeView,
		activeMeta,
		navItems,
		advancedNavItems,
		workspaceActiveView,
		workspaceActiveMeta,
		workspaceNavItems,
		workspaceAdvancedNavItems,
		workspaceDefaultMainTab,
		workspaceDefaultRightPanelTab,
		status,
		loading,
		openWorkspaceView,

		/* project */
		projects,
		activeProjectId,
		activeProject,
		projectRevisionSessions,
		projectRevisionVersions,
		projectMethodologyCards,
		projectEngineCard,
		setEngineCards,
		projectStoryAuditResult: resolveProjectStoryAuditResult(),
		newProjectName,
		setNewProjectName,

		/* provider */
		provider,
		setProvider: setProviderWithHistory,
		providerConfigHistory,
		applyProviderConfigHistory,
		deleteProviderConfigHistory,
		clearProviderConfigHistory,
		providerPayload,
		selectedProviderPreset,
		providerBaseUrlOptions,
		selectedBaseUrlOption,
		providerModelOptions,
		filteredProviderModelOptions,
		providerModelSearch,
		setProviderModelSearch,
		providerModelsLoading,
		providerConnection,
		providerTestResult,
		selectedModelOption,
		isBackendFreeProvider,
		providerLabel,

		/* reference / profile */
		referenceTitle,
		setReferenceTitle,
		referenceText,
		setReferenceText,
		referenceFileName,
		genre,
		setGenre,
		category,
		setCategory,
		theme,
		setTheme,
		tags,
		setTags,
		explicitKeywords,
		setExplicitKeywords,
		implicitExpectations,
		setImplicitExpectations,
		positioningPromise,
		setPositioningPromise,
		referenceProfileProgress,
		referenceProfileApplied,

		/* platform */
		platform,
		audience,
		readingMode,
		platformLabel,
		audienceLabel,
		readingModeLabel,
		recommendationSignals,
		setRecommendationSignals,
		competitionLevel,
		setCompetitionLevel,
		competitionNotes,
		setCompetitionNotes,
		pushStage,
		setPushStage,
		trafficEntry,
		setTrafficEntry,
		isShortPaidReading,
		isShortFormReading,
		isLongSerialization,
		isAlgorithmPlatform,
		performanceSnapshotNote,

		/* chapter */
		chapterTitle,
		setChapterTitle,
		chapterText,
		chapterProjectSteps,
		chapterCompletion,
		nextChapterAction,

		/* quick review */
		quickReviewGenre,
		setQuickReviewGenre,
		quickReviewInputKind,
		setQuickReviewInputKind,
		quickReviewChapterPosition,
		setQuickReviewChapterPosition,
		quickReviewDiagnosticFocus,
		setQuickReviewDiagnosticFocus,
		quickReviewPreviousPrompt,
		setQuickReviewPreviousPrompt,
		quickReviewCoreSellingPoint,
		setQuickReviewCoreSellingPoint,
		quickReviewMustKeepMechanisms,
		setQuickReviewMustKeepMechanisms,
		quickReviewStoryAuditFindingIds,
		setQuickReviewStoryAuditFindingIds,
		quickReviewTargetReaderPleasures,
		setQuickReviewTargetReaderPleasures,
		saveQuickReviewMethodology,
		setSaveQuickReviewMethodology,
		quickReviewResult,
		previousQuickReviewResult,
		quickReviewElapsedSeconds,
		quickReviewError,
		quickReviewPlatformFit,
		quickReviewCacheHit,

		/* rubric / score */
		rubricResult,
		rubricCacheHit,
		scoreResult,
		scoreCacheHit,
		scoreEvidenceChain,

		/* book */
		bookTitle,
		setBookTitle: handleBookTitleChange,
		bookGenre,
		setBookGenre,
		bookText,
		setBookText,
		bookFile,
		setBookFile,
		bookUpload,
		bookJob,
		bookAnalysisResult,
		bookStatusText,
		bookCompletion,
		bookProgressDetail,
		bookAnalysisCacheHit,
		bookFileTooLargeForInlinePreview,
		bookHistory,
		uploadHistory,
		bookUtilityPanel,
		setBookUtilityPanel,

		/* research */
		researchGraph,
		graphNodeCount,
		graphEdgeCount,
		foreshadowingCount,
		evidenceScoreCount,
		comparableBookCount,
		comparisonSamples,
		researchPromptSeed,
		researchSourceCount,
		researchReadiness,
		researchSources,
		persistedResearchLibrary,
		selectedResearchJobIds,
		comparisonFocus,
		setComparisonFocus: (value: string) => {
			setComparisonFocus(value);
			setResearchComparison(null);
		},
		researchQuestion,
		setResearchQuestion: (value: string) => {
			setResearchQuestion(value);
			setResearchQaResult(null);
		},
		researchComparison,
		researchQaResult,
		beginnerLearningDigest,

		/* handlers */
		openView,
		openBookUtility,
		switchProject,
		createProject,
		saveRevisionNote,
		exportProjectMarkdown,
		exportProjectJson,
		testProvider,
		loadProviderModelOptions,
		applyProviderPreset,
		resetProviderSettings,
		useExampleChapter,
		useExampleReference,
		useExampleBook,
		runQuickExperience,
		cancelQuickReview,
		analyzeQuickReviewPlatformFit,
		generateQuickReviewMethodology,
		buildRubric,
		scoreChapter,
		analyzeBook,
		resumeBookAnalysis,
		dismissRunningBookJob,
		uploadBookForPreview,
		loadHistory,
		deleteHistoryJob,
		loadResearchLibrary,
		toggleResearchSample,
		runResearchComparison,
		askResearchLibrary,
		openHistoryJob,
		exportBookResult,
		readBookFile,
		importReferenceFile,
		inferReferenceProfileFromModel,
		handleChapterTextChange,
		loadChapterExperimentDraft,
		saveRevisedChapterText,
		runRevisionRetest,
		saveQuickReviewIssueDecisions,
		handleReferenceTextChange,
		handlePlatformStrategyChange,
		handleChapterDraftChange,
		handleCopyText,

		/* option lists (for rendering) */
		competitionLevelOptions,
		pushStageOptions,
		platformOptions,
		audienceOptions,
		readingModeOptions,
		optionLabel,
		formatFileSize,
		diagnosisExampleOptions,
	};
}
