"use client";

import { useMemo, useState } from "react";
import type { ClipboardEvent, ReactNode } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { downloadExperimentFile } from "@/lib/chapter-experiments";
import { hashString } from "@/lib/workspace-cache";
import { toast } from "sonner";
import {
	RedesignTopButton,
	RedesignWorkspaceShell,
} from "@/components/workspace/RedesignWorkspaceShell";
import type { DiagnosisExampleOption } from "@/lib/diagnosis-examples";
import { ReportQaPanel } from "@/components/workspace/report-qa/ReportQaPanel";
import { ReportDivergencePanel } from "@/components/workspace/quick/ReportDivergencePanel";
import { buildQuickReviewQaReport } from "@/lib/report-qa-text";
import type { PlatformFitResult } from "@/lib/workspace-analysis-client";
import {
	looksLikeMarkdownText,
	markdownToPlainText,
	replaceTextSelection,
} from "@/lib/pasted-text";
import type {
	ChapterPosition,
	ProviderForm,
	QuickReviewResult,
	WorkspaceProject,
} from "@/stores/workspace-store";
import { CheckCircle2, Clipboard, Loader2, ShieldCheck, TriangleAlert } from "lucide-react";

type QuickIssue = NonNullable<QuickReviewResult["issues"]>[number];

interface QuickDiagnosisHandlers {
	provider: ProviderForm;
	providerLabel: string;
	isBackendFreeProvider: boolean;
	loading: import("@/hooks/use-workspace-handlers").LoadingState;
	quickReviewElapsedSeconds: number;
	quickReviewResult: QuickReviewResult | null;
	quickReviewError: string | null;
	quickReviewPlatformFit: PlatformFitResult | null;
	previousQuickReviewResult: QuickReviewResult | null;
	quickReviewGenre: string;
	quickReviewInputKind: import("@/stores/workspace-store").QuickReviewInputKind;
	quickReviewChapterPosition: ChapterPosition;
	quickReviewDiagnosticFocus: string;
	quickReviewPreviousPrompt: string;
	quickReviewCoreSellingPoint: string;
	quickReviewMustKeepMechanisms: string;
	quickReviewTargetReaderPleasures: string;
	chapterText: string;
	chapterTitle: string;
	activeProject?: WorkspaceProject;
	/** 报告会诊（T4-②）：当前项目绑定书籍的故事体检结果，有才渲染会诊面板。 */
	projectStoryAuditResult?: import("@/stores/workspace-store").StoryAuditResult | null;
	projectRevisionSessions: import("@/stores/workspace-store").RevisionSession[];
	projectMethodologyCards: import("@/stores/workspace-store").ProjectMethodologyCard[];
	bookTitle: string;
	setBookTitle: (value: string) => void;
	bookGenre: string;
	bookText: string;
	bookFile: File | null;
	bookUpload: import("@/stores/workspace-store").BookUploadPreview | null;
	quickReviewCacheHit?: unknown;
	handleChapterTextChange: (value: string) => void;
	setQuickReviewGenre: (value: string) => void;
	setQuickReviewInputKind: (
		value: import("@/stores/workspace-store").QuickReviewInputKind,
	) => void;
	setQuickReviewChapterPosition: (value: ChapterPosition) => void;
	setQuickReviewDiagnosticFocus: (value: string) => void;
	setQuickReviewPreviousPrompt: (value: string) => void;
	setQuickReviewCoreSellingPoint: (value: string) => void;
	setQuickReviewMustKeepMechanisms: (value: string) => void;
	setQuickReviewTargetReaderPleasures: (value: string) => void;
	setChapterTitle: (value: string) => void;
	runQuickExperience: () => void;
	cancelQuickReview?: () => void;
	analyzeQuickReviewPlatformFit: () => void;
	generateQuickReviewMethodology: () => void;
	useExampleChapter: (exampleId: string) => void;
	openView: (view: "provider" | "chapter" | "book") => void;
	diagnosisExampleOptions: DiagnosisExampleOption[];
}

interface QuickDiagnosisComposeProps {
	handlers: QuickDiagnosisHandlers;
}

const focusOptions = [
	"为什么没人追读",
	"开头是否抓人",
	"节奏是否拖沓",
	"AI 味是否明显",
	"改稿优先级",
];

export function QuickDiagnosisCompose({ handlers }: QuickDiagnosisComposeProps) {
	const router = useRouter();
	const [bookTitleFocused, setBookTitleFocused] = useState(false);

	const isLoading = handlers.loading === "quick";
	const hasQuickResult = Boolean(handlers.quickReviewResult);
	const issues = useMemo(
		() =>
			Array.isArray(handlers.quickReviewResult?.issues)
				? handlers.quickReviewResult.issues.filter((issue): issue is QuickIssue =>
						Boolean(issue && issue.title),
					)
				: [],
		[handlers.quickReviewResult],
	);
	const fixes = useMemo(
		() =>
			Array.isArray(handlers.quickReviewResult?.actionableFixes)
				? handlers.quickReviewResult.actionableFixes.filter(Boolean)
				: [],
		[handlers.quickReviewResult],
	);
	const focusValue = handlers.quickReviewDiagnosticFocus.trim() || focusOptions[0];
	const activeFocus = focusOptions.includes(focusValue) ? focusValue : "";
	const customFocus = activeFocus ? "" : focusValue;
	const fallbackBookName = handlers.activeProject?.name.trim() || "默认书籍";
	const bookName = bookTitleFocused ? handlers.bookTitle : handlers.bookTitle || fallbackBookName;
	const charCount = handlers.chapterText.trim().length;
	const isShortStoryReview = handlers.quickReviewChapterPosition === "short-story";
	const quickScore =
		typeof handlers.quickReviewResult?.quickScore === "number"
			? handlers.quickReviewResult.quickScore.toFixed(1)
			: "信息不足";
	const confidence =
		typeof handlers.quickReviewResult?.confidence === "number"
			? `${Math.round(handlers.quickReviewResult.confidence * 100)}%`
			: "未提供";
	const rewritePrompt = buildRewritePrompt(handlers.quickReviewResult);

	const chooseFocus = (focus: string) => {
		handlers.setQuickReviewDiagnosticFocus(focus);
	};

	const setCustom = (value: string) => {
		handlers.setQuickReviewDiagnosticFocus(value || activeFocus || focusOptions[0]);
	};

	const handleBookTitleFocus = () => {
		setBookTitleFocused(true);
		if (!handlers.bookTitle.trim()) {
			handlers.setBookTitle(fallbackBookName);
		}
	};

	const handleBookTitleBlur = () => {
		setBookTitleFocused(false);
		if (!handlers.bookTitle.trim()) {
			handlers.setBookTitle("默认书籍");
		}
	};

	const loadFirstExample = () => {
		const first = handlers.diagnosisExampleOptions[0];
		if (first) {
			handlers.useExampleChapter(first.id);
		}
	};

	const handleChapterTextPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const pastedText = event.clipboardData.getData("text");
		if (!looksLikeMarkdownText(pastedText)) {
			return;
		}

		const shouldConvert = window.confirm(
			"检测到你粘贴的内容像 Markdown，是否自动转换为纯正文？",
		);
		if (!shouldConvert) {
			return;
		}

		event.preventDefault();
		const target = event.currentTarget;
		const convertedText = markdownToPlainText(pastedText);
		const nextText = replaceTextSelection(
			handlers.chapterText,
			convertedText,
			target.selectionStart,
			target.selectionEnd,
		);
		handlers.handleChapterTextChange(nextText);
	};

	return (
		<RedesignWorkspaceShell
			active="quick"
			providerLabel={handlers.providerLabel}
			crumb={
				<>
					诊断工作区 / <b className="text-[#1f2329]">快速诊断</b>
				</>
			}
			topActions={
				<>
					<RedesignTopButton variant="ghost" onClick={() => router.push("/help")}>
						查看使用说明
					</RedesignTopButton>
					<RedesignTopButton onClick={() => router.push("/project/current")}>
						书籍列表
					</RedesignTopButton>
				</>
			}
		>
			<div className="mx-auto w-[min(1380px,calc(100%_-_48px))] py-[34px] pb-[70px] max-[780px]:w-[calc(100%_-_24px)] max-[780px]:py-[22px]">
				<section className="mb-[22px] flex items-end justify-between gap-6 max-[780px]:block">
					<div>
						<h1 className="mb-1.5 text-[28px] font-bold leading-tight tracking-normal">
							快速诊断
						</h1>
						<p className="m-0 max-w-[740px] text-sm leading-6 text-[#69707d]">
							聚焦一个问题：这篇开头为什么留不住读者，下一版应该先改哪里。
						</p>
					</div>
					<div className="flex gap-1 rounded-xl border border-[#e6e8eb] bg-white p-1 shadow-[0_4px_18px_rgba(22,27,34,.06)] max-[780px]:mt-4 max-[780px]:overflow-x-auto">
						{["输入稿件", "查看诊断", "复制修改指令"].map((label, index) => (
							<div
								key={label}
								className={`flex min-h-[34px] items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-xs ${
									index === (hasQuickResult ? 1 : 0)
										? "bg-[#fff2ec] font-bold text-[#c94413]"
										: "text-[#69707d]"
								}`}
							>
								<span
									className={`grid size-5 place-items-center rounded-full text-[11px] ${
										index === (hasQuickResult ? 1 : 0)
											? "bg-[#ff5a1f] text-white"
											: "bg-[#eef0f3]"
									}`}
								>
									{index + 1}
								</span>
								{label}
							</div>
						))}
					</div>
				</section>

				<section className="mb-4 flex items-center justify-between gap-3.5 rounded-[11px] border border-[#e6e8eb] bg-white px-[15px] py-[13px] shadow-[0_4px_18px_rgba(22,27,34,.06)] max-[780px]:items-stretch max-[780px]:flex-col">
					<div className="flex min-w-0 items-center gap-2.5">
						<div className="grid h-8 w-[34px] shrink-0 place-items-center rounded-[9px] bg-[#fff2ec] font-extrabold text-[#ff5a1f]">
							▰
						</div>
						<div>
							<strong className="block text-xs">
								{hasQuickResult
									? "当前分析已接入书籍工作区"
									: "诊断完成后会接入当前书籍工作区"}
							</strong>
							<span className="mt-0.5 block text-[10px] text-[#69707d]">
								若当前书籍已存在，会更新章节诊断和改稿资产；不会重复创建一本书。
							</span>
						</div>
					</div>
					<RedesignTopButton onClick={() => handlers.openView("book")}>
						改为导入整本书籍
					</RedesignTopButton>
				</section>

				<section className="grid items-start gap-5 [grid-template-columns:minmax(0,1.55fr)_minmax(330px,.75fr)] max-[1100px]:grid-cols-1">
					<div className="rounded-[14px] border border-[#e6e8eb] bg-white shadow-[0_4px_18px_rgba(22,27,34,.06)]">
						<header className="flex items-start justify-between gap-4 border-b border-[#e6e8eb] px-5 py-[18px] pb-3.5">
							<div>
								<h2 className="m-0 text-base font-bold leading-snug">
									输入待诊断内容
								</h2>
								<p className="mt-1 text-xs text-[#69707d]">
									只需要正文即可；平台、修改指令 等信息可以稍后补充。
								</p>
							</div>
							<RedesignTopButton onClick={loadFirstExample}>
								填充示例
							</RedesignTopButton>
						</header>

						<div className="p-5">
							<div className="grid grid-cols-2 gap-3.5 max-[780px]:grid-cols-1">
								<label className="col-span-2 grid gap-[7px] max-[780px]:col-auto">
									<span className="text-xs font-bold text-[#4d535d]">
										书籍名称
									</span>
									<input
										value={bookName}
										onFocus={handleBookTitleFocus}
										onBlur={handleBookTitleBlur}
										onChange={(event) =>
											handlers.setBookTitle(event.target.value)
										}
										className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
									/>
									<small className="text-[#69707d]">
										修改后会同步到“我的书籍”的当前书籍名。
									</small>
								</label>

								<div className="col-span-2 grid gap-[7px] max-[780px]:col-auto">
									<div className="text-xs font-bold text-[#4d535d]">
										本次最关心的问题{" "}
										<small className="font-normal text-[#69707d]">
											（可选择预设，也可直接输入）
										</small>
									</div>
									<div className="flex flex-wrap gap-2">
										{focusOptions.map((focus) => (
											<button
												key={focus}
												type="button"
												onClick={() => chooseFocus(focus)}
												className={`rounded-full border px-2.5 py-1.5 text-xs ${
													!customFocus && activeFocus === focus
														? "border-[#ffd1bd] bg-[#fff2ec] font-bold text-[#c94413]"
														: "border-[#e6e8eb] bg-white text-[#59606b]"
												}`}
											>
												{focus}
											</button>
										))}
									</div>
									<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 max-[620px]:grid-cols-1">
										<div className="relative">
											<input
												value={customFocus}
												onChange={(event) =>
													setCustom(event.target.value.slice(0, 100))
												}
												placeholder="例如：重点检查男女主关系推进是否自然"
												className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 pr-[62px] text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											/>
											<span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-[#69707d]">
												{customFocus.length}/100
											</span>
										</div>
										<Button
											type="button"
											variant="outline"
											onClick={() => setCustom("")}
											className="rounded-[9px] border-[#d8dbe0]"
										>
											清空自定义
										</Button>
									</div>
									<span className="text-[10px] text-[#69707d]">
										自定义内容优先于预设标签；重新点击预设标签会清空自定义输入。
									</span>
									<div
										className={`rounded-lg border px-2.5 py-2 text-[11px] ${
											customFocus
												? "border-[#d4e0f7] bg-[#eef4ff] text-[#2f5eaa]"
												: "border-[#e6e8eb] bg-[#f8f9fa] text-[#59616c]"
										}`}
									>
										当前诊断重点：{focusValue}
									</div>
								</div>

								<label className="col-span-2 grid gap-[7px] max-[780px]:col-auto">
									<span className="text-xs font-bold text-[#4d535d]">正文</span>
									<div className="relative">
										<textarea
											value={handlers.chapterText}
											onChange={(event) =>
												handlers.handleChapterTextChange(event.target.value)
											}
											onPaste={handleChapterTextPaste}
											placeholder={
												isShortStoryReview
													? "粘贴短篇全文。系统会按完整故事评审，不按单章钩子标准。"
													: "粘贴第一章或待诊断片段。建议 1500-6000 字。"
											}
											className="min-h-80 w-full resize-y rounded-[10px] border border-[#d8dbe0] bg-white px-3.5 py-[13px] text-sm leading-7 outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
										/>
										<span className="absolute bottom-2.5 right-3 rounded-full bg-white/95 px-2 py-0.5 text-[11px] text-[#69707d]">
											{charCount} 字
											{charCount < 50
												? `，还差 ${50 - charCount} 字可诊断`
												: charCount < 1500
													? "，已可诊断，1500 字以上更准"
													: ""}
										</span>
									</div>
								</label>
							</div>
							{!isShortStoryReview && charCount > 6000 ? (
								<p className="m-0 mt-3 text-xs leading-5 text-[#955208]">
									正文超过 6000
									字：诊断只采样开头和结尾，中段不会完整检查。想查中段，请单独粘贴那一章。
								</p>
							) : null}

							<details className="mt-4 border-t border-[#e6e8eb] pt-3.5">
								<summary className="cursor-pointer text-[13px] font-bold text-[#555c67]">
									补充信息（可选）：内容类型、题材、章节标题等，不填也能诊断
								</summary>
								<div className="mt-3.5 grid gap-3">
									<div className="grid grid-cols-2 gap-3.5 max-[780px]:grid-cols-1">
										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												内容类型
											</span>
											<select
												value={handlers.quickReviewInputKind}
												onChange={(event) =>
													handlers.setQuickReviewInputKind(
														event.target
															.value as import("@/stores/workspace-store").QuickReviewInputKind,
													)
												}
												className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											>
												<option value="human-draft">人工写作稿</option>
												<option value="ai-draft">AI 生成初稿</option>
												<option value="outline">故事大纲</option>
												<option value="idea">创意 / 脑洞</option>
											</select>
										</label>

										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												章节位置
											</span>
											<select
												value={handlers.quickReviewChapterPosition}
												onChange={(event) =>
													handlers.setQuickReviewChapterPosition(
														event.target.value as ChapterPosition,
													)
												}
												className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											>
												<option value="unknown">暂不确定</option>
												<option value="first">第一章</option>
												<option value="early">前期章节</option>
												<option value="middle">中段章节</option>
												<option value="final">收束章节</option>
												<option value="short-story">短篇全文</option>
											</select>
										</label>

										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												题材
											</span>
											<select
												value={handlers.quickReviewGenre}
												onChange={(event) =>
													handlers.setQuickReviewGenre(event.target.value)
												}
												className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											>
												<option value="">暂不指定</option>
												<option value="xuanhuan">玄幻</option>
												<option value="urban">都市</option>
												<option value="romance">言情</option>
												<option value="suspense">悬疑</option>
												<option value="infinite-flow">无限流</option>
												<option value="other">其他</option>
											</select>
										</label>

										<label className="col-span-2 grid gap-[7px] max-[780px]:col-auto">
											<span className="text-xs font-bold text-[#4d535d]">
												章节标题{" "}
												<small className="font-normal text-[#69707d]">
													（可选）
												</small>
											</span>
											<input
												value={handlers.chapterTitle}
												onChange={(event) =>
													handlers.setChapterTitle(event.target.value)
												}
												placeholder="不填则按诊断结果自动命名章节"
												className="min-h-[42px] w-full rounded-[10px] border border-[#d8dbe0] bg-white px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											/>
										</label>
									</div>
									<label className="grid gap-[7px]">
										<span className="text-xs font-bold text-[#4d535d]">
											上一条生成 修改指令
										</span>
										<textarea
											value={handlers.quickReviewPreviousPrompt}
											onChange={(event) =>
												handlers.setQuickReviewPreviousPrompt(
													event.target.value,
												)
											}
											placeholder="稿件由 AI 生成时，可粘贴上一条 修改指令，帮助判断是正文执行问题还是 修改指令 约束问题。"
											className="min-h-[110px] w-full resize-y rounded-[10px] border border-[#d8dbe0] bg-white px-3.5 py-[13px] text-sm leading-7 outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
										/>
									</label>
									<div className="grid grid-cols-3 gap-3.5 max-[980px]:grid-cols-1">
										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												核心卖点
											</span>
											<input
												value={handlers.quickReviewCoreSellingPoint}
												onChange={(event) =>
													handlers.setQuickReviewCoreSellingPoint(
														event.target.value,
													)
												}
												placeholder="例如：拒绝权力的反差爽感"
												className="min-h-[42px] rounded-[10px] border border-[#d8dbe0] px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											/>
										</label>
										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												必须保留机制
											</span>
											<input
												value={handlers.quickReviewMustKeepMechanisms}
												onChange={(event) =>
													handlers.setQuickReviewMustKeepMechanisms(
														event.target.value,
													)
												}
												placeholder="例如：倒计时、论坛体、主角拒绝"
												className="min-h-[42px] rounded-[10px] border border-[#d8dbe0] px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											/>
										</label>
										<label className="grid gap-[7px]">
											<span className="text-xs font-bold text-[#4d535d]">
												目标读者爽点
											</span>
											<input
												value={handlers.quickReviewTargetReaderPleasures}
												onChange={(event) =>
													handlers.setQuickReviewTargetReaderPleasures(
														event.target.value,
													)
												}
												placeholder="例如：误判主角、反差爽感、强钩子"
												className="min-h-[42px] rounded-[10px] border border-[#d8dbe0] px-3 text-sm outline-none focus:border-[#ff8b5f] focus:ring-4 focus:ring-[#ff5a1f]/10"
											/>
										</label>
									</div>
								</div>
							</details>

							{handlers.provider.preset === "mock" ? (
								<p className="m-0 pt-4 text-xs leading-5 text-[#955208]">
									当前是演示模式：结果是示例数据，不会真的分析你的稿子。想看真实诊断，请到
									AI 设置切换为免费共享算力或自己的模型 Key。
								</p>
							) : null}
							{handlers.provider.preset === "shared-gpu" ? (
								<p className="m-0 pt-4 text-xs leading-5 text-[#955208]">
									当前用免费共享算力：正文会发到公共共享池诊断，可能要排队几分钟；未发表的稿子如果介意，请到
									AI 设置换成自己的模型 Key。
								</p>
							) : null}
							<div className="flex items-center justify-between gap-3.5 pt-[18px] max-[780px]:flex-col max-[780px]:items-stretch">
								<div className="flex items-center gap-2 text-xs text-[#69707d]">
									<ShieldCheck className="size-4" />
									生成后接入“书籍 &gt;
									章节”；草稿保存在当前浏览器，修改记录同步至本应用后端。
								</div>
								<Button
									onClick={handlers.runQuickExperience}
									disabled={isLoading || charCount < 50}
									className="min-h-11 min-w-[168px] rounded-[9px] bg-[#ff5a1f] font-bold text-white shadow-[0_6px_16px_rgba(255,90,31,.18)] hover:bg-[#e84b13]"
								>
									{isLoading ? (
										<Loader2 className="mr-2 size-4 animate-spin" />
									) : null}
									开始诊断
								</Button>
							</div>
						</div>
					</div>

					<aside className="sticky top-[84px] grid gap-3.5 max-[1100px]:static">
						<div className="rounded-[14px] border border-[#e6e8eb] bg-white shadow-[0_4px_18px_rgba(22,27,34,.06)]">
							<header className="border-b border-[#e6e8eb] px-5 py-[18px] pb-3.5">
								<h2 className="m-0 text-base font-bold leading-snug">你将得到</h2>
								<p className="mt-1 text-xs text-[#69707d]">
									报告先给结论，再展开证据。
								</p>
							</header>
							<div className="p-5">
								<div className="grid gap-3">
									{[
										[
											"1",
											"最大流失点",
											"只突出最需要先处理的问题，避免一次给十几条泛泛意见。",
										],
										["2", "正文证据", "每个关键判断都对应原文摘录和读者反应。"],
										["3", "三步修改方案", "按优先级给出立即可执行的修改动作。"],
										[
											"4",
											"下一轮 修改指令",
											"直接复制给写作模型，并附带复诊检查点。",
										],
									].map(([num, title, description]) => (
										<div key={num} className="flex items-start gap-[11px]">
											<div className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-[#eef4ff] text-xs font-extrabold text-[#2f6feb]">
												{num}
											</div>
											<div>
												<strong className="mb-0.5 block text-[13px]">
													{title}
												</strong>
												<span className="block text-xs text-[#69707d]">
													{description}
												</span>
											</div>
										</div>
									))}
								</div>
								<div className="mt-4 grid grid-cols-3 gap-2">
									{[
										["预计耗时", "30-60 秒"],
										[
											"建议字数",
											isShortStoryReview ? "全文 ≤ 3万字" : "1.5k-6k",
										],
										["诊断模式", "证据优先"],
									].map(([label, value]) => (
										<div
											key={label}
											className="rounded-[10px] border border-[#e6e8eb] bg-[#fafafa] p-2.5"
										>
											<span className="block text-[11px] text-[#69707d]">
												{label}
											</span>
											<strong className="mt-0.5 block text-[13px]">
												{value}
											</strong>
										</div>
									))}
								</div>
							</div>
						</div>
						<div className="rounded-[11px] border border-[#f5d9a8] bg-[#fff7e6] px-3.5 py-[13px] text-xs text-[#7f4a0c]">
							诊断结果用于发现文本风险和改稿优先级，不等同于平台流量预测或专业编辑定稿意见。
						</div>
					</aside>
				</section>

				{handlers.quickReviewError && !handlers.quickReviewResult ? (
					<section className="mt-[22px] rounded-[14px] border border-[#f5d9a8] bg-[#fff7e6] p-4 text-[#7f4a0c]">
						<div className="flex items-start gap-3">
							<TriangleAlert className="mt-0.5 size-5 shrink-0" />
							<div>
								<strong>诊断未完成</strong>
								<p className="mt-1 text-sm leading-6">
									{handlers.quickReviewError}
								</p>
							</div>
						</div>
					</section>
				) : null}

				{handlers.quickReviewResult ? (
					<>
						<ResultSection
							result={handlers.quickReviewResult}
							issues={issues}
							fixes={fixes}
							quickScore={quickScore}
							confidence={confidence}
							focusValue={focusValue}
							rewritePrompt={rewritePrompt}
							revisionCount={handlers.projectRevisionSessions.length}
							methodologyCount={handlers.projectMethodologyCards.length}
							platformFit={handlers.quickReviewPlatformFit}
							isAnalyzingPlatformFit={handlers.loading === "platform-fit"}
							onAnalyzePlatformFit={handlers.analyzeQuickReviewPlatformFit}
							isGeneratingMethodology={handlers.loading === "methodology"}
							onGenerateMethodology={handlers.generateQuickReviewMethodology}
							onOpenChapter={() => {
								const projectId = handlers.activeProject?.id || "default-project";
								const chapterId = `chapter-${hashString([projectId, handlers.chapterTitle.trim() || "第一章", handlers.chapterText.trim()].join("|"))}`;
								router.push(
									`/project/current?id=${encodeURIComponent(projectId)}&chapter=${encodeURIComponent(chapterId)}`,
								);
							}}
						/>
						{handlers.projectStoryAuditResult ? (
							<ReportDivergencePanel
								provider={handlers.provider}
								projectId={handlers.activeProject?.id}
								quickReviewResult={handlers.quickReviewResult}
								storyAudit={handlers.projectStoryAuditResult}
							/>
						) : null}
						<section className="mt-[22px]">
							<ReportQaPanel
								provider={handlers.provider}
								reportKind="quick-review"
								report={buildQuickReviewQaReport(handlers.quickReviewResult)}
								sourceText={handlers.chapterText}
							/>
						</section>
					</>
				) : null}
			</div>

			{isLoading ? (
				<div className="fixed inset-0 z-50 grid place-items-center bg-[#f6f7f9]/90 backdrop-blur-sm">
					<div className="w-[min(390px,calc(100%_-_30px))] rounded-[14px] border border-[#e6e8eb] bg-white p-[22px] shadow-[0_12px_34px_rgba(22,27,34,.07)]">
						<h3 className="mb-[11px] text-base font-bold">正在生成问题分析</h3>
						<div className="flex items-start gap-3 rounded-[11px] border border-[#d8e2f6] bg-[#edf4ff] p-3 text-xs leading-5 text-[#405a85]">
							<Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" />
							<div>
								<strong className="block text-[#2f5faa]">等待模型返回结果</strong>
								<span className="mt-0.5 block">
									已等待 {handlers.quickReviewElapsedSeconds}{" "}
									秒。返回后会保存本章诊断，并打开章节工作区。
								</span>
							</div>
						</div>
						<div className="mt-3 rounded-[10px] border border-[#e6e8eb] bg-[#fbfcfd] px-3 py-2 text-[11px] leading-5 text-[#69707d]">
							本次只生成诊断和改稿
							Prompt；改稿经验可在结果页手动保存。排队太久可以先取消，正文不会丢。
						</div>
						{handlers.cancelQuickReview ? (
							<Button
								variant="outline"
								className="mt-3 w-full rounded-[9px] border-[#d8dbe0]"
								onClick={handlers.cancelQuickReview}
							>
								取消诊断
							</Button>
						) : null}
					</div>
				</div>
			) : null}
		</RedesignWorkspaceShell>
	);
}

function ResultSection({
	result,
	issues,
	fixes,
	quickScore,
	confidence,
	focusValue,
	rewritePrompt,
	revisionCount,
	methodologyCount,
	platformFit,
	isAnalyzingPlatformFit,
	onAnalyzePlatformFit,
	isGeneratingMethodology,
	onGenerateMethodology,
	onOpenChapter,
}: {
	result: QuickReviewResult;
	issues: QuickIssue[];
	fixes: string[];
	quickScore: string;
	confidence: string;
	focusValue: string;
	rewritePrompt: string;
	revisionCount: number;
	methodologyCount: number;
	platformFit: PlatformFitResult | null;
	isAnalyzingPlatformFit: boolean;
	onAnalyzePlatformFit: () => void;
	isGeneratingMethodology: boolean;
	onGenerateMethodology: () => void;
	onOpenChapter: () => void;
}) {
	return (
		<section className="mt-[22px]">
			<div className="grid items-start gap-5 [grid-template-columns:minmax(0,1fr)_340px] max-[1100px]:grid-cols-1">
				<div className="grid gap-3.5">
					<div className="grid grid-cols-[104px_minmax(0,1fr)] gap-5 rounded-[14px] border border-[#e6e8eb] bg-[radial-gradient(circle_at_top_right,rgba(255,90,31,.09),transparent_36%),#fff] p-5 shadow-[0_4px_18px_rgba(22,27,34,.06)] max-[780px]:grid-cols-1">
						<div
							className="grid size-24 place-items-center rounded-full bg-muted p-2"
							style={{
								background: `conic-gradient(var(--primary) 0 ${Math.max(0, Math.min(100, (result.quickScore || 0) * 10))}%, var(--muted) 0)`,
							}}
						>
							<div className="grid size-20 place-items-center rounded-full bg-white text-center leading-none">
								<strong className="block text-[25px]">{quickScore}</strong>
								<span className="text-[11px] text-[#69707d]">
									{typeof result.quickScore === "number" ? "/ 10" : "暂不评分"}
								</span>
							</div>
						</div>
						<div>
							<div className="flex items-start justify-between gap-[18px]">
								<div>
									<h2 className="m-0 text-[19px] font-bold leading-snug">
										诊断结论：
										{result.oneLineDiagnosis ||
											result.mainProblem ||
											"本次报告未提供诊断结论。"}
									</h2>
									<p className="mt-1.5 text-sm leading-6 text-[#4f5661]">
										{result.positioning || "本次报告未提供作品定位。"}
									</p>
									{typeof result.quickScore === "number" ? (
										<p className="mt-1 text-xs text-[#69707d]">
											分数只用于和下一版前后对比，不是平台过稿线。
										</p>
									) : null}
									<div className="mt-2.5">
										<span className="rounded-full bg-[#eef4ff] px-[9px] py-1 text-[11px] font-bold text-[#295ec2]">
											本次关注：{focusValue}
										</span>
									</div>
								</div>
								<span className="shrink-0 rounded-full bg-[#fff7e6] px-[9px] py-1 text-[11px] font-bold text-[#955208]">
									{formatGateLabel(result.gateDecision)}
								</span>
							</div>
							<div className="mt-[17px] grid grid-cols-2 gap-2">
								{[
									["置信度（参考）", confidence],
									[
										"优点",
										result.strengths?.[0]?.title ||
											result.sellingPoints?.[0] ||
											"未提供",
									],
								].map(([label, value]) => (
									<div
										key={label}
										className="rounded-[10px] border border-[#e6e8eb] bg-white/80 px-[11px] py-2.5"
									>
										<span className="block text-[11px] text-[#69707d]">
											{label}
										</span>
										<strong className="mt-0.5 block text-[13px]">
											{value}
										</strong>
									</div>
								))}
							</div>
							{result.analysisScope?.isPartial ? (
								<div className="mt-3 rounded-[10px] border border-[#f5d9a8] bg-[#fff7e6] px-3 py-2 text-[11px] leading-5 text-[#7f4a0c]">
									本次只检查了开头和结尾：原文{" "}
									{result.analysisScope.originalCharacters} 字， 采样{" "}
									{result.analysisScope.sampledCharacters} 字，中段未完整诊断。
								</div>
							) : null}
						</div>
					</div>

					<SectionCard
						title="关键问题"
						subtitle="只展示会直接影响追读的高优先级问题。"
						badge={`${issues.length} 个问题`}
					>
						<div className="grid gap-3">
							{!issues.length && (
								<p className="text-sm text-muted-foreground">
									本次报告未提供具体问题，请结合原稿核实。
								</p>
							)}
							{issues.map((issue, index) => (
								<article
									key={issue.id || issue.title}
									className={`rounded-xl border border-[#e6e8eb] p-4 ${
										issue.severity === "critical" || issue.severity === "high"
											? "border-l-4 border-l-destructive"
											: "border-l-4 border-l-muted-foreground"
									}`}
								>
									<div className="flex items-start justify-between gap-3.5">
										<div>
											<h3 className="m-0 text-[15px] font-bold">
												{String(index + 1).padStart(2, "0")}. {issue.title}
											</h3>
											<p className="mt-1.5 text-sm leading-6 text-[#545b66]">
												{issue.description || issue.readerImpact}
											</p>
										</div>
										<span
											className={`rounded-full px-[9px] py-1 text-[11px] font-bold ${
												issue.severity === "critical" ||
												issue.severity === "high"
													? "bg-destructive/10 text-destructive"
													: "bg-muted text-muted-foreground"
											}`}
										>
											{{
												critical: "严重",
												high: "高",
												medium: "中",
												low: "低",
											}[issue.severity] || "待确认"}
										</span>
									</div>
									<div className="mt-3 rounded-[10px] border border-[#eceef1] bg-[#f7f8fa] px-3.5 py-3 text-[13px] leading-6 text-[#464d57]">
										<b className="mb-1 block text-xs text-[#303640]">
											正文证据
										</b>
										{issue.evidence?.[0]?.quote ||
											"未提供原文引文，需人工核实。"}
									</div>
									<div className="mt-3 grid grid-cols-2 gap-2.5 max-[780px]:grid-cols-1">
										<div className="rounded-[10px] bg-[#fff2ec] px-3 py-[11px] text-xs leading-5 text-[#7a381c]">
											<b className="mb-0.5 block text-[#b63f12]">修改动作</b>
											{issue.fixAction ||
												fixes[index] ||
												"未提供具体修改动作。"}
										</div>
										<div className="rounded-[10px] bg-[#eef4ff] px-3 py-[11px] text-xs leading-5 text-[#354d78]">
											<b className="mb-0.5 block text-[#2e5ca8]">
												复诊检查点
											</b>
											{result.revisionPlan?.checkpoints?.[index] ||
												"核实上述问题是否改善，并检查保留项是否受损。"}
										</div>
									</div>
								</article>
							))}
						</div>
					</SectionCard>

					<SectionCard
						title="三步修改方案"
						subtitle="按顺序执行，不建议同时重写所有内容。"
					>
						<div className="grid gap-2.5 [counter-reset:plan]">
							{!fixes.length && (
								<p className="text-sm text-muted-foreground">
									未提供具体修改方案。
								</p>
							)}
							{fixes.slice(0, 3).map((fix) => (
								<div
									key={fix}
									className="relative rounded-[11px] border border-[#e6e8eb] bg-white py-[13px] pl-[46px] pr-3.5 before:absolute before:left-[13px] before:top-[13px] before:grid before:size-[22px] before:place-items-center before:rounded-full before:bg-[#ff5a1f] before:text-[11px] before:font-extrabold before:text-white before:[content:counter(plan)] [counter-increment:plan]"
								>
									<b className="mb-0.5 block">{fix}</b>
								</div>
							))}
						</div>
					</SectionCard>

					<SectionCard
						title="可复制的修改指令"
						subtitle="保留原有人物和事件，只修正本次诊断发现的问题。"
						action={
							<Button
								variant="outline"
								className="rounded-[9px] border-[#d8dbe0]"
								disabled={!rewritePrompt}
								onClick={() => {
									if (!navigator.clipboard) {
										toast.error("复制不可用，请手动选择并复制修改指令。");
										return;
									}
									void navigator.clipboard.writeText(rewritePrompt).then(
										() => toast.success("修改指令已复制"),
										() => toast.error("复制失败，请手动选择并复制修改指令。"),
									);
								}}
							>
								<Clipboard className="mr-2 size-4" />
								复制 修改指令
							</Button>
						}
					>
						<div className="whitespace-pre-wrap rounded-xl border border-[#d7e3fb] bg-[#f7faff] p-[15px] text-xs leading-7 text-[#35435b]">
							{rewritePrompt || "本次报告未提供修改指令。"}
						</div>
					</SectionCard>
				</div>

				<aside className="sticky top-[84px] grid gap-3.5 max-[1100px]:static">
					<div className="rounded-[14px] border border-[#e6e8eb] bg-white shadow-[0_4px_18px_rgba(22,27,34,.06)]">
						<header className="border-b border-[#e6e8eb] px-5 py-[18px] pb-3.5">
							<h2 className="m-0 text-base font-bold leading-snug">本次决策</h2>
							<p className="mt-1 text-xs text-[#69707d]">
								先完成一个改稿目标，再进入复诊。
							</p>
						</header>
						<div className="grid gap-3 p-5">
							{[
								["建议动作", fixes[0] || "先核实诊断依据"],
								["保留项", result.revisionPlan?.keep?.join("；") || "请由作者确认"],
								[
									"下次复诊重点",
									result.revisionPlan?.checkpoints?.join("；") ||
										result.mainProblem ||
										"待确认",
								],
							].map(([label, value]) => (
								<div
									key={label}
									className="flex items-center justify-between gap-4 border-b border-[#e6e8eb] pb-2.5 last:border-b-0 last:pb-0"
								>
									<span className="text-xs text-[#69707d]">{label}</span>
									<strong className="text-right text-[13px]">{value}</strong>
								</div>
							))}
						</div>
					</div>
					<div className="rounded-[14px] border border-[#e6e8eb] bg-white p-5 shadow-[0_4px_18px_rgba(22,27,34,.06)]">
						<div className="grid gap-[9px]">
							<Button
								onClick={onOpenChapter}
								className="w-full rounded-[9px] bg-[#ff5a1f] font-bold text-white hover:bg-[#e84b13]"
							>
								<CheckCircle2 className="mr-2 size-4" />
								开始改稿复诊
							</Button>
							<Button
								variant="outline"
								className="w-full rounded-[9px] border-[#d8dbe0]"
								onClick={onAnalyzePlatformFit}
								disabled={isAnalyzingPlatformFit}
							>
								{isAnalyzingPlatformFit ? (
									<Loader2 className="mr-2 size-4 animate-spin" />
								) : null}
								分析平台适配
							</Button>
							<Button
								variant="outline"
								className="w-full rounded-[9px] border-[#d8dbe0]"
								onClick={onGenerateMethodology}
								disabled={isGeneratingMethodology || !issues.length}
							>
								{isGeneratingMethodology ? (
									<Loader2 className="mr-2 size-4 animate-spin" />
								) : null}
								保存为改稿经验
							</Button>
							<Button
								variant="outline"
								className="w-full rounded-[9px] border-[#d8dbe0]"
								onClick={() =>
									downloadExperimentFile(
										`${result.title || "章节诊断"}.md`,
										buildQuickReviewQaReport(result),
										"text/markdown;charset=utf-8",
									)
								}
							>
								导出 Markdown
							</Button>
						</div>
					</div>
					{platformFit ? (
						<div className="rounded-[14px] border border-[#d7e3fb] bg-[#f7faff] p-5 shadow-[0_4px_18px_rgba(22,27,34,.06)]">
							<h3 className="m-0 text-[15px] font-bold">平台适配参考</h3>
							<p className="mt-2 text-xs leading-5 text-[#465979]">
								{platformFit.summary}
							</p>
							<div className="mt-3 grid gap-2">
								{platformFit.recommendations.slice(0, 3).map((item) => (
									<div
										key={`${item.platform}-${item.fitLevel}`}
										className="rounded-[10px] border border-[#d7e3fb] bg-white px-3 py-2.5"
									>
										<div className="flex items-center justify-between gap-3">
											<strong className="text-[13px]">{item.platform}</strong>
											<span className="rounded-full bg-[#eef4ff] px-2 py-0.5 text-[10px] font-bold text-[#2f5faa]">
												{formatPlatformFitLevel(item.fitLevel)}
											</span>
										</div>
										<p className="mt-1.5 text-xs leading-5 text-[#59616c]">
											{item.reason}
										</p>
										<p className="mt-1.5 text-[11px] leading-5 text-[#7f4a0c]">
											下一步：{item.nextAction}
										</p>
									</div>
								))}
							</div>
							<p className="mt-3 text-[10px] leading-5 text-[#69707d]">
								{platformFit.disclaimer}
							</p>
						</div>
					) : null}
					<div className="rounded-[11px] border border-[#f5d9a8] bg-[#fff7e6] px-3.5 py-[13px] text-xs text-[#7f4a0c]">
						报告刻意减少了低优先级建议。完成当前问题后，再通过复诊确认是否引入新问题。
					</div>
					<div className="rounded-[11px] border border-[#e6e8eb] bg-white px-3.5 py-[13px] text-xs text-[#69707d]">
						已记录 {revisionCount} 次修改效果 · {methodologyCount} 条改稿经验。
					</div>
				</aside>
			</div>
		</section>
	);
}

function SectionCard({
	title,
	subtitle,
	badge,
	action,
	children,
}: {
	title: string;
	subtitle: string;
	badge?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="overflow-hidden rounded-[14px] border border-[#e6e8eb] bg-white shadow-[0_4px_18px_rgba(22,27,34,.06)]">
			<header className="flex items-center justify-between gap-4 border-b border-[#e6e8eb] bg-[#fcfcfd] px-5 py-[18px] pb-3.5">
				<div>
					<h2 className="m-0 text-base font-bold leading-snug">{title}</h2>
					<p className="mt-1 text-xs text-[#69707d]">{subtitle}</p>
				</div>
				{action ??
					(badge ? (
						<span className="rounded-full bg-[#fff0f0] px-[9px] py-1 text-[11px] font-bold text-[#a82f2d]">
							{badge}
						</span>
					) : null)}
			</header>
			<div className="p-5">{children}</div>
		</div>
	);
}

function formatGateLabel(gate: string | undefined) {
	const map: Record<string, string> = {
		continue: "可继续",
		revise: "先修改",
		rebuild: "建议重构",
		discard: "建议放弃本版",
		insufficient: "信息不足",
	};

	return map[gate || ""] || "未提供";
}

function formatPlatformFitLevel(level: string) {
	const map: Record<string, string> = {
		high: "高适配",
		medium: "中适配",
		low: "低适配",
		unknown: "待确认",
	};

	return map[level] || "待确认";
}

function buildRewritePrompt(result: QuickReviewResult | null) {
	if (result?.nextPrompt?.prompt) return result.nextPrompt.prompt;
	const changes = result?.revisionPlan?.change?.length
		? result.revisionPlan.change
		: (result?.actionableFixes ?? []);
	if (!changes.length) return "";
	return [
		"请根据以下已给出的诊断建议修改原稿，保留原有创作形式与风格；不确定的意见先与作者核实。",
		...changes,
		...(result?.revisionPlan?.keep ?? []).map((item) => "保留：" + item),
		...(result?.revisionPlan?.avoid ?? []).map((item) => "避免：" + item),
		...(result?.revisionPlan?.checkpoints ?? []).map((item) => "复诊：" + item),
	].join("\n");
}
