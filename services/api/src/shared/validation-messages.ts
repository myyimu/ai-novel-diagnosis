import { BadRequestException, ValidationError } from "@nestjs/common";

/**
 * 把 class-validator 的英文默认报错翻成作者能看懂的中文。
 * 已经是中文的自定义 message 原样保留；翻不出来的统一兜底，
 * 绝不把英文技术报错原样展示给作者。
 */
const FIELD_LABELS: Record<string, string> = {
  title: "标题",
  chapterTitle: "章节标题",
  chapterText: "正文",
  text: "正文",
  referenceTitle: "参考书名",
  referenceText: "参考正文",
  premiseText: "创意描述",
  genre: "题材",
  category: "分类",
  theme: "主题",
  platform: "平台",
  audience: "目标读者",
  readingMode: "阅读模式",
  candidatePlatform: "候选平台",
  targetReader: "目标读者",
  workLength: "篇幅",
  coreSellingPoint: "核心卖点",
  projectId: "项目",
  rubricId: "评分标准",
  rubric: "评分标准",
  provider: "模型设置",
  trigger: "触发方式",
  original: "原稿",
};

function label(property: string): string {
  return FIELD_LABELS[property] || "填写内容";
}

export function translateValidationMessage(
  property: string,
  message: string,
): string {
  if (/[\u4e00-\u9fff]/.test(message)) return message;
  const name = label(property);
  let match = message.match(/must be longer than or equal to (\d+) characters/);
  if (match) return `${name}太短了：至少需要 ${match[1]} 个字。`;
  match = message.match(/must be shorter than or equal to (\d+) characters/);
  if (match) return `${name}太长了：最多 ${match[1]} 个字。`;
  if (/should not be empty/.test(message)) return `${name}不能为空。`;
  if (/should not exist/.test(message))
    return "提交了不需要的字段，请刷新页面后重试。";
  if (/must be a string/.test(message)) return `${name}填写格式不对。`;
  if (/must be an array/.test(message)) return `${name}填写格式不对。`;
  if (/must be an object/.test(message))
    return `${name}还没准备好，请先完成上一步。`;
  if (/must be one of the following values/.test(message))
    return `${name}的选择无效，请重新选择。`;
  if (/should not be null or undefined/.test(message))
    return `${name}不能为空。`;
  if (/must be a number/.test(message)) return `${name}需要填数字。`;
  if (/must be a boolean/.test(message)) return `${name}填写格式不对。`;
  return "填写内容有误，请检查后重试。";
}

function collect(errors: ValidationError[], prefix = ""): string[] {
  const messages: string[] = [];
  for (const error of errors) {
    const property = prefix ? `${prefix}.${error.property}` : error.property;
    for (const message of Object.values(error.constraints || {})) {
      messages.push(translateValidationMessage(error.property, message));
    }
    if (error.children?.length) {
      messages.push(...collect(error.children, property));
    }
  }
  return messages;
}

export function validationExceptionFactory(
  errors: ValidationError[],
): BadRequestException {
  const messages = [...new Set(collect(errors))];
  return new BadRequestException(
    messages.length ? messages.join(" ") : "填写内容有误，请检查后重试。",
  );
}
