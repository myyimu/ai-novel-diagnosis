import { deleteJson, getJson, patchJson, postForm, postJson } from "@/lib/api-client";
import type {
	PremiseConsultResult,
	PremiseContractFields,
	PremiseDialogueSessionState,
	PremiseLayerAssessment,
	ReportDivergenceResult,
} from "@ai-novel-diagnosis/ai-core";
import type {
	BookAnalysisJob,
	BookAnalysisPurpose,
	BookUploadPreview,
	MethodologyCard,
	PersistedResearchLibrary,
	PremiseEngineCard,
	PremiseFindingReview,
	PremiseReviewResult,
	ProjectMethodologyCard,
	ProviderForm,
	StoryAuditProfile,
	QuickReviewInputKind,
	QuickReviewResult,
	ReportQaReportKind,
	ReportQaResult,
	ResearchComparisonResult,
	ResearchQaResult,
	RevisionSession,
	RevisionTextVersion,
	RubricResult,
	ScoreResult,
	StoryAuditFindingReview,
	WorkspaceProject,
} from "@/stores/workspace-store";

export const REFERENCE_TEXT_MAX_LENGTH = 30000;
export const CHAPTER_TEXT_MAX_LENGTH = 30000;

export interface ReferenceProfileResult {
	mode: string;
	referenceTitle: string;
	genre: string;
	category: string;
	theme: string;
	tags: string[];
	explicitKeywords: string[];
	implicitExpectations: string[];
	positioningPromise: string;
	confidence?: number;
	evidence?: string[];
	notes?: string;
}

export function parseList(value: string): string[] {
	return value
		.split(/[,，\n]/)
		.map((item) => item.trim())
		.filter(Boolean);
}

export function parseOptionalNumber(value: string): number | undefined {
	if (!value.trim()) {
		return undefined;
	}

	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function compactReferenceText(text: string, maxLength = REFERENCE_TEXT_MAX_LENGTH): string {
	const normalized = text.trim();
	if (normalized.length <= maxLength) {
		return normalized;
	}

	const marker = "\n\n……中间内容已省略，用于满足单次参考章节分析长度限制……\n\n";
	const contentBudget = Math.max(0, maxLength - marker.length);
	const headLength = Math.floor(contentBudget * 0.72);
	const tailLength = contentBudget - headLength;

	return `${normalized.slice(0, headLength)}${marker}${normalized.slice(-tailLength)}`;
}

export function compactChapterText(text: string, maxLength = CHAPTER_TEXT_MAX_LENGTH): string {
	const normalized = text.trim();
	if (normalized.length <= maxLength) {
		return normalized;
	}

	const marker = "\n\n……中间内容已省略，用于满足单次章节分析长度限制……\n\n";
	const contentBudget = Math.max(0, maxLength - marker.length);
	const headLength = Math.floor(contentBudget * 0.8);
	const tailLength = contentBudget - headLength;

	return `${normalized.slice(0, headLength)}${marker}${normalized.slice(-tailLength)}`;
}

export function testProviderConnection(provider: ProviderForm) {
	return postJson<Record<string, unknown>>("/analysis/provider/test", {
		provider,
	});
}

export function testProviderConnectionWithTimeout(provider: ProviderForm, timeoutMs?: number) {
	return postJson<Record<string, unknown>>(
		"/analysis/provider/test",
		{
			provider,
		},
		{
			timeoutMs,
		},
	);
}

export function listProviderModels(provider: ProviderForm, timeoutMs?: number) {
	return postJson<{ models: string[] }>(
		"/analysis/provider/models",
		{
			provider,
		},
		{
			timeoutMs,
		},
	);
}

export function requestReferenceProfile({
	provider,
	referenceTitle,
	platform,
	audience,
	readingMode,
	referenceText,
}: {
	provider: ProviderForm;
	referenceTitle: string;
	platform: string;
	audience: string;
	readingMode: string;
	referenceText: string;
}) {
	return postJson<ReferenceProfileResult>("/analysis/reference/profile", {
		provider,
		referenceTitle,
		platform,
		audience,
		readingMode,
		referenceText,
	});
}

export function requestRubric({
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
}: {
	provider: ProviderForm;
	referenceTitle: string;
	genre: string;
	platform: string;
	audience: string;
	readingMode: string;
	category: string;
	theme: string;
	tags: string;
	explicitKeywords: string;
	implicitExpectations: string;
	positioningPromise: string;
	recommendationSignals: string;
	competitionLevel: string;
	competitionNotes: string;
	pushStage: string;
	trafficEntry: string;
	referenceText: string;
}) {
	const compactedReferenceText = compactReferenceText(referenceText);

	return postJson<RubricResult>("/analysis/rubric", {
		provider,
		referenceTitle,
		genre,
		platform,
		audience,
		readingMode,
		category: category.trim() || "未指定",
		theme: theme.trim() || "未指定",
		tags: parseList(tags),
		explicitKeywords: parseList(explicitKeywords),
		implicitExpectations: parseList(implicitExpectations),
		positioningPromise,
		recommendationSignals: parseList(recommendationSignals),
		competitionLevel,
		competitionNotes,
		pushStage,
		trafficEntry: parseList(trafficEntry),
		referenceText: compactedReferenceText,
	});
}

export function requestScoreChapter({
	provider,
	rubric,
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
}: {
	provider: ProviderForm;
	rubric: RubricResult["rubric"];
	platform: string;
	audience: string;
	readingMode: string;
	category: string;
	theme: string;
	tags: string;
	explicitKeywords: string;
	implicitExpectations: string;
	positioningPromise: string;
	recommendationSignals: string;
	competitionLevel: string;
	competitionNotes: string;
	pushStage: string;
	trafficEntry: string;
	chapterTitle: string;
	chapterText: string;
	aiSelfTestEnabled: boolean;
	enabledAiSelfTests: string[];
	isAlgorithmPlatform: boolean;
	isShortFormReading: boolean;
	impressions: string;
	clickThroughRate: string;
	validReadRate: string;
	read30sRate: string;
	read60sRate: string;
	bottomRate: string;
	followRate: string;
	bookshelfRate: string;
	firstChapterCompletionRate: string;
	nextChapterClickRate: string;
	threeChapterRetentionRate: string;
	avgReadProgressRate: string;
	paidUnlockRate: string;
}) {
	const compactedChapterText = compactChapterText(chapterText);

	return postJson<ScoreResult>("/analysis/score", {
		provider,
		rubric,
		platform,
		audience,
		readingMode,
		category: category.trim() || "未指定",
		theme: theme.trim() || "未指定",
		tags: parseList(tags),
		explicitKeywords: parseList(explicitKeywords),
		implicitExpectations: parseList(implicitExpectations),
		positioningPromise,
		recommendationSignals: parseList(recommendationSignals),
		competitionLevel,
		competitionNotes,
		pushStage,
		trafficEntry: parseList(trafficEntry),
		chapterTitle,
		chapterText: compactedChapterText,
		aiSelfTest: {
			enabled: aiSelfTestEnabled && enabledAiSelfTests.length > 0,
			tests: enabledAiSelfTests,
		},
		performanceSnapshot: {
			impressions: parseOptionalNumber(impressions),
			clickThroughRate: parseOptionalNumber(clickThroughRate),
			validReadRate: isAlgorithmPlatform ? parseOptionalNumber(validReadRate) : undefined,
			read30sRate: parseOptionalNumber(read30sRate),
			read60sRate: parseOptionalNumber(read60sRate),
			bottomRate: parseOptionalNumber(bottomRate),
			followRate: isShortFormReading ? undefined : parseOptionalNumber(followRate),
			bookshelfRate: parseOptionalNumber(bookshelfRate),
			firstChapterCompletionRate: parseOptionalNumber(firstChapterCompletionRate),
			nextChapterClickRate: isShortFormReading
				? undefined
				: parseOptionalNumber(nextChapterClickRate),
			threeChapterRetentionRate: isShortFormReading
				? undefined
				: parseOptionalNumber(threeChapterRetentionRate),
			avgReadProgressRate: isShortFormReading
				? parseOptionalNumber(avgReadProgressRate)
				: undefined,
			paidUnlockRate: isShortFormReading ? parseOptionalNumber(paidUnlockRate) : undefined,
		},
	});
}

export function requestQuickReview({
	provider,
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
	includeMethodologyCards,
	signal,
}: {
	provider: ProviderForm;
	chapterText: string;
	chapterTitle: string;
	quickReviewGenre: string;
	quickReviewInputKind?: QuickReviewInputKind;
	quickReviewChapterPosition?: import("@/stores/workspace-store").ChapterPosition;
	quickReviewDiagnosticFocus?: string;
	quickReviewPreviousPrompt?: string;
	quickReviewCoreSellingPoint?: string;
	quickReviewMustKeepMechanisms?: string;
	quickReviewTargetReaderPleasures?: string;
	includeMethodologyCards?: boolean;
	signal?: AbortSignal;
}) {
	const compactedChapterText =
		quickReviewChapterPosition === "short-story"
			? chapterText.trim()
			: compactChapterText(chapterText);

	return postJson<QuickReviewResult>(
		"/analysis/quick-review",
		{
			provider,
			chapterText: compactedChapterText,
			title: chapterTitle || undefined,
			genre: quickReviewGenre || undefined,
			inputKind: quickReviewInputKind || undefined,
			chapterPosition: quickReviewChapterPosition || undefined,
			diagnosticFocus: quickReviewDiagnosticFocus?.trim() || undefined,
			previousPrompt: quickReviewPreviousPrompt?.trim() || undefined,
			coreSellingPoint: quickReviewCoreSellingPoint?.trim() || undefined,
			mustKeepMechanisms: quickReviewMustKeepMechanisms?.trim() || undefined,
			targetReaderPleasures: quickReviewTargetReaderPleasures?.trim() || undefined,
			includeMethodologyCards: Boolean(includeMethodologyCards),
		},
		{ signal },
	);
}

export function requestPremiseReview({
	provider,
	premiseText,
	genre,
}: {
	provider: ProviderForm;
	premiseText: string;
	genre?: string;
}) {
	return postJson<PremiseReviewResult>("/analysis/premise-review", {
		provider,
		premiseText: premiseText.trim(),
		genre: genre?.trim() || undefined,
	});
}

export interface PremiseConsultForm {
	provider: ProviderForm;
	premiseText: string;
	genre?: string;
	/** author-disagrees = 作者不服；low-evidence = 证据完整度低（非正确率）。 */
	trigger: "author-disagrees" | "low-evidence";
	/** 带项目号时真实模型会诊会记入项目病历（返回 recordId）。 */
	projectId?: string;
	original: {
		verdict: PremiseReviewResult["engineVerdict"];
		oneLineVerdict: string;
		layers: PremiseLayerAssessment[];
	};
}

export function requestPremiseConsult({
	provider,
	premiseText,
	genre,
	trigger,
	projectId,
	original,
}: PremiseConsultForm) {
	return postJson<PremiseConsultResult>("/analysis/premise-consult", {
		provider,
		premiseText: premiseText.trim(),
		genre: genre?.trim() || undefined,
		trigger,
		projectId: projectId?.trim() || undefined,
		original,
	});
}

export interface ReportDivergenceForm {
	provider: ProviderForm;
	chapterTitle: string;
	quickReviewReport: string;
	storyAuditReport: string;
	/** 带项目号时真实模型检测会记入项目病历（返回 recordId）。 */
	projectId?: string;
}

export function requestReportDivergence({
	provider,
	chapterTitle,
	quickReviewReport,
	storyAuditReport,
	projectId,
}: ReportDivergenceForm) {
	return postJson<ReportDivergenceResult>("/analysis/report-divergence", {
		provider,
		chapterTitle,
		quickReviewReport,
		storyAuditReport,
		projectId: projectId?.trim() || undefined,
	});
}

/** 服务端落库的一条分歧检测记录（含作者裁决备注）。 */
export interface ReportDivergenceRecord {
	id: string;
	projectId: string;
	chapterTitle: string;
	mode: "mock" | "model";
	divergenceCount: number;
	result: ReportDivergenceResult;
	authorNote: string | null;
	createdAt: string;
	updatedAt: string;
}

/** 作者对一次分歧检测的裁决备注：只写备注，检测结果本身不可改。 */
export function updateReportDivergenceNote(recordId: string, note: string) {
	return patchJson<ReportDivergenceRecord>(
		`/analysis/workspace/report-divergences/${encodeURIComponent(recordId)}/note`,
		{ note },
	);
}

export interface ParagraphRewriteTarget {
	id: string;
	originalText: string;
	instructions: string[];
}

export interface ParagraphRewriteResult {
	mode: "mock" | "model";
	rewrites: Array<{ id: string; revisedText: string }>;
}

export function requestParagraphRewrites({
	provider,
	chapterTitle,
	targets,
}: {
	provider: ProviderForm;
	chapterTitle: string;
	targets: ParagraphRewriteTarget[];
}) {
	return postJson<ParagraphRewriteResult>("/analysis/rewrite-paragraphs", {
		provider,
		chapterTitle,
		targets,
	});
}

export function requestMethodologyCards({
	provider,
	projectId,
	revisionSessionId,
	issues,
	revisionPlan,
	nextPrompt,
}: {
	provider: ProviderForm;
	projectId: string;
	revisionSessionId: string;
	issues: NonNullable<QuickReviewResult["issues"]>;
	revisionPlan: NonNullable<QuickReviewResult["revisionPlan"]>;
	nextPrompt: NonNullable<QuickReviewResult["nextPrompt"]>;
}) {
	return postJson<{ methodologyCards: MethodologyCard[] }>("/analysis/methodology-cards", {
		provider,
		projectId,
		revisionSessionId,
		issues: issues.slice(0, 3).map((issue) => ({
			id: issue.id,
			severity: issue.severity,
			category: issue.category,
			title: issue.title,
			description: issue.description,
			evidence: (issue.evidence || []).slice(0, 3).map((item) => ({
				quote: item.quote,
				locationHint: item.locationHint,
			})),
			readerImpact: issue.readerImpact,
			fixAction: issue.fixAction,
			promptConstraint: issue.promptConstraint,
			blocksNextStep: issue.blocksNextStep,
		})),
		revisionPlan: {
			keep: revisionPlan.keep || [],
			change: revisionPlan.change || [],
			avoid: revisionPlan.avoid || [],
			checkpoints: revisionPlan.checkpoints || [],
		},
		nextPrompt: {
			title: nextPrompt.title,
			prompt: nextPrompt.prompt,
			linkedIssueIds: nextPrompt.linkedIssueIds || [],
		},
	});
}

export interface PlatformFitResult {
	summary: string;
	assumptions: string[];
	recommendations: Array<{
		platform: string;
		fitLevel: "high" | "medium" | "low" | "unknown";
		reason: string;
		risks: string[];
		requiredContext: string[];
		nextAction: string;
	}>;
	disclaimer: string;
	dataVersion: string;
}

export function requestPlatformFit({
	provider,
	candidatePlatform,
	targetReader,
	readingMode,
	workLength,
	genre,
	coreSellingPoint,
	title,
	issues,
}: {
	provider: ProviderForm;
	candidatePlatform: string;
	targetReader: string;
	readingMode: string;
	workLength: string;
	genre: string;
	coreSellingPoint: string;
	title?: string;
	issues?: NonNullable<QuickReviewResult["issues"]>;
}) {
	return postJson<PlatformFitResult>("/analysis/platform-fit", {
		provider,
		candidatePlatform,
		targetReader,
		readingMode,
		workLength,
		genre,
		coreSellingPoint,
		title,
		issues: (issues || []).slice(0, 3).map((issue) => ({
			title: issue.title,
			readerImpact: issue.readerImpact,
			fixAction: issue.fixAction,
		})),
	});
}

export interface WorkspaceAssetsPayload {
	projects: WorkspaceProject[];
	revisionSessions: RevisionSession[];
	revisionVersions: RevisionTextVersion[];
	methodologyCards: ProjectMethodologyCard[];
	/** 阶段①发动机卡；旧版 api 缺省该字段。 */
	premiseEngineCards?: PremiseEngineCard[];
}

export function readWorkspaceAssets() {
	return getJson<WorkspaceAssetsPayload>("/analysis/workspace/assets");
}

export function upsertWorkspaceProject(project: WorkspaceProject) {
	return postJson<WorkspaceProject>("/analysis/workspace/projects", {
		project,
	});
}

export function upsertRevisionAssets({
	project,
	session,
	revisionVersions,
	methodologyCards,
}: {
	project: WorkspaceProject;
	session: RevisionSession;
	revisionVersions: RevisionTextVersion[];
	methodologyCards: ProjectMethodologyCard[];
}) {
	return postJson<WorkspaceAssetsPayload>("/analysis/workspace/revision-assets", {
		project,
		session,
		revisionVersions,
		methodologyCards,
	});
}

export function updateRevisionSessionNote({
	sessionId,
	note,
	updatedAt,
}: {
	sessionId: string;
	note: string;
	updatedAt: string;
}) {
	return patchJson<RevisionSession>(`/analysis/workspace/revision-sessions/${sessionId}/note`, {
		note,
		updatedAt,
	});
}

export interface RevisionRetestResponse {
	diagnosis: QuickReviewResult;
	session: RevisionSession;
	previousSession: RevisionSession;
	comparison: import("@ai-novel-diagnosis/ai-core").RevisionComparison | null;
	promptAttribution: import("@ai-novel-diagnosis/ai-core").PromptAttributionSummary;
	createdVersion: RevisionTextVersion | null;
}

export function requestRevisionRetest({
	sessionId,
	provider,
	toVersionText,
}: {
	sessionId: string;
	provider: ProviderForm;
	toVersionText?: string;
}) {
	return postJson<RevisionRetestResponse>(
		`/analysis/workspace/revision-sessions/${sessionId}/retest`,
		{
			provider,
			...(toVersionText?.trim() ? { toVersionText: toVersionText.trim() } : {}),
		},
	);
}

export function readStoryAuditFindingReviews(projectId: string) {
	return getJson<StoryAuditFindingReview[]>(
		`/analysis/workspace/story-audit/reviews/${encodeURIComponent(projectId)}`,
	);
}

export function upsertStoryAuditFindingReview(review: StoryAuditFindingReview) {
	return postJson<StoryAuditFindingReview>("/analysis/workspace/story-audit/reviews", review);
}

export function readPremiseEngineCard(projectId: string) {
	return getJson<{ engineCard: PremiseEngineCard | null }>(
		`/analysis/workspace/premise/engine-card/${encodeURIComponent(projectId)}`,
	);
}

export function upsertPremiseEngineCard(card: PremiseEngineCard) {
	return postJson<PremiseEngineCard>("/analysis/workspace/premise/engine-card", card);
}

export function readPremiseFindingReviews(projectId: string) {
	return getJson<PremiseFindingReview[]>(
		`/analysis/workspace/premise/reviews/${encodeURIComponent(projectId)}`,
	);
}

export function upsertPremiseFindingReview(review: PremiseFindingReview) {
	return postJson<PremiseFindingReview>("/analysis/workspace/premise/reviews", review);
}

export function uploadBookPreview({
	bookFile,
	bookText,
	bookTitle,
	bookGenre,
}: {
	bookFile: File | null;
	bookText: string;
	bookTitle: string;
	bookGenre: string;
}) {
	const formData = new FormData();
	const file =
		bookFile ??
		new File([bookText], `${bookTitle || "novel"}.txt`, {
			type: "text/plain",
		});
	formData.append("file", file);
	formData.append("title", bookTitle);
	formData.append("genre", bookGenre);

	return postForm<BookUploadPreview>("/analysis/book/uploads", formData);
}

export function createBookAnalysisJobFromUpload(
	uploadId: string,
	provider: ProviderForm,
	options?: {
		purpose?: BookAnalysisPurpose;
		profiles?: StoryAuditProfile[];
	},
) {
	return postJson<BookAnalysisJob>(`/analysis/book/uploads/${uploadId}/jobs`, {
		provider,
		...(options?.purpose ? { purpose: options.purpose } : {}),
		...(options?.profiles ? { profiles: options.profiles } : {}),
	});
}

export function resumeBookAnalysisJob(jobId: string, provider: ProviderForm) {
	return postJson<BookAnalysisJob>(`/analysis/book/jobs/${jobId}/resume`, {
		provider,
	});
}

export function readBookAnalysisJob(jobId: string, includeResult: boolean) {
	return getJson<BookAnalysisJob>(
		`/analysis/book/jobs/${jobId}?includeResult=${includeResult ? "true" : "false"}`,
	);
}

export function deleteBookAnalysisJob(jobId: string) {
	return deleteJson<{ deleted: true; jobId: string }>(`/analysis/book/jobs/${jobId}`);
}

export async function listBookHistory(limit = 10) {
	const [jobs, uploads] = await Promise.all([
		getJson<BookAnalysisJob[]>(`/analysis/book/jobs?limit=${limit}`),
		getJson<BookUploadPreview[]>(`/analysis/book/uploads?limit=${limit}`),
	]);

	return { jobs, uploads };
}

export function readResearchLibrary(limit = 50) {
	return getJson<PersistedResearchLibrary>(`/analysis/research/library?limit=${limit}`);
}

export function compareResearchBooks(jobIds: string[], focus: string) {
	return postJson<ResearchComparisonResult>("/analysis/research/compare", {
		jobIds,
		focus,
		includePromptSeed: true,
	});
}

export function askResearchLibrary({
	provider,
	question,
	jobIds,
}: {
	provider: ProviderForm;
	question: string;
	jobIds?: string[];
}) {
	return postJson<ResearchQaResult>("/analysis/research/ask", {
		provider,
		question,
		jobIds,
		answerMode: "beginner",
	});
}

/**
 * 报告问答：无状态端点——报告内容由客户端携带，回答与引用不落库。
 * 引用锚定（子串校验）在服务端完成，此处只负责发送。
 */
export function requestReportQa({
	provider,
	question,
	reportKind,
	report,
	sourceText,
}: {
	provider: ProviderForm;
	question: string;
	reportKind: ReportQaReportKind;
	report: string;
	sourceText?: string;
}) {
	return postJson<ReportQaResult>("/analysis/report-qa", {
		provider,
		question: question.trim(),
		reportKind,
		report,
		sourceText: sourceText?.trim() || undefined,
	});
}

/* —— 立项引导对话（T3）：多轮会话端点，轮次编排与锚定校验全在服务端 —— */

/** 服务端返回的对话会话记录（时间戳经 JSON 序列化为 ISO 字符串）。 */
export interface PremiseDialogueSessionPayload {
	id: string;
	projectId: string;
	createdAt: string;
	updatedAt: string;
	layers: PremiseLayerAssessment[];
	editorContract: PremiseContractFields;
	session: PremiseDialogueSessionState;
}

export interface PremiseDialogueContractForm {
	premiseSummary: string;
	coreConflict: string;
	protagonistDesire: string;
	opposingForce: string;
	irreducibilityTest: string;
	readerHookQuestion: string;
}

const PREMISE_DIALOGUE_BASE = "/analysis/workspace/premise-dialogue";

export function startPremiseDialogue({
	provider,
	projectId,
	premiseText,
	genre,
	review,
}: {
	provider: ProviderForm;
	projectId: string;
	premiseText: string;
	genre?: string;
	review: PremiseReviewResult;
}) {
	return postJson<PremiseDialogueSessionPayload>(PREMISE_DIALOGUE_BASE, {
		provider,
		projectId,
		premiseText: premiseText.trim(),
		genre: genre?.trim() || undefined,
		review,
	});
}

export function getPremiseDialogue(sessionId: string) {
	return getJson<PremiseDialogueSessionPayload>(`${PREMISE_DIALOGUE_BASE}/${sessionId}`);
}

export function answerPremiseDialogue({
	sessionId,
	provider,
	answer,
}: {
	sessionId: string;
	provider: ProviderForm;
	answer: string;
}) {
	return postJson<PremiseDialogueSessionPayload>(`${PREMISE_DIALOGUE_BASE}/${sessionId}/answer`, {
		provider,
		answer: answer.trim(),
	});
}

export function retryPremiseDialogueJudge({
	sessionId,
	provider,
}: {
	sessionId: string;
	provider: ProviderForm;
}) {
	return postJson<PremiseDialogueSessionPayload>(`${PREMISE_DIALOGUE_BASE}/${sessionId}/judge`, {
		provider,
	});
}

export function advancePremiseDialogue({
	sessionId,
	provider,
}: {
	sessionId: string;
	provider: ProviderForm;
}) {
	return postJson<PremiseDialogueSessionPayload>(`${PREMISE_DIALOGUE_BASE}/${sessionId}/next`, {
		provider,
	});
}

export function finishPremiseDialogue(sessionId: string) {
	return postJson<PremiseDialogueSessionPayload>(
		`${PREMISE_DIALOGUE_BASE}/${sessionId}/finish`,
		{},
	);
}

export function submitPremiseDialogueContract({
	sessionId,
	provider,
	contract,
	requestReview,
}: {
	sessionId: string;
	provider: ProviderForm;
	contract: PremiseDialogueContractForm;
	requestReview: boolean;
}) {
	return postJson<{
		record: PremiseDialogueSessionPayload;
		contractReviewNotice?: string;
	}>(`${PREMISE_DIALOGUE_BASE}/${sessionId}/contract`, {
		provider,
		requestReview,
		...contract,
	});
}
