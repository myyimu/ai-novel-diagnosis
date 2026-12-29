import {
  translateValidationMessage,
  validationExceptionFactory,
} from "./validation-messages";

describe("translateValidationMessage", () => {
  it("translates length errors with a human field label", () => {
    expect(
      translateValidationMessage(
        "title",
        "title must be shorter than or equal to 120 characters",
      ),
    ).toBe("标题太长了：最多 120 个字。");
    expect(
      translateValidationMessage(
        "chapterText",
        "chapterText must be longer than or equal to 80 characters",
      ),
    ).toBe("正文太短了：至少需要 80 个字。");
  });

  it("keeps existing Chinese messages untouched", () => {
    expect(
      translateValidationMessage(
        "chapterText",
        "正文太短了：至少粘贴 50 字再诊断。",
      ),
    ).toBe("正文太短了：至少粘贴 50 字再诊断。");
  });

  it("never leaks raw English for unknown messages", () => {
    const result = translateValidationMessage("foo", "foo must be a UUID");
    expect(result).not.toMatch(/[a-zA-Z]{3,}/);
  });

  it("factory dedupes and joins messages", () => {
    const error = validationExceptionFactory([
      {
        property: "title",
        constraints: { isNotEmpty: "title should not be empty" },
        children: [],
      },
      {
        property: "title",
        constraints: { isString: "title must be a string" },
        children: [],
      },
    ] as never);
    expect(error.message).toContain("标题不能为空。");
    expect(error.message).toContain("标题填写格式不对。");
  });
});
