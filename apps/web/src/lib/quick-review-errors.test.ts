import { describe, expect, it } from "vitest";
import { toQuickReviewErrorMessage } from "./quick-review-errors";

describe("toQuickReviewErrorMessage", () => {
	it("keeps Chinese user-facing messages as-is", () => {
		expect(
			toQuickReviewErrorMessage(new Error("正文太短了：至少粘贴 50 字再诊断。")),
		).toBe("正文太短了：至少粘贴 50 字再诊断。");
	});

	it("does not show raw English technical errors to authors", () => {
		const message = toQuickReviewErrorMessage(
			new Error("chapterText must be longer than or equal to 50 characters"),
		);
		expect(message).not.toContain("chapterText");
		expect(message).toContain("诊断没完成");
	});

	it("still maps rate limits to a queue hint", () => {
		expect(toQuickReviewErrorMessage(new Error("HTTP 429"))).toContain("排队");
	});
});
