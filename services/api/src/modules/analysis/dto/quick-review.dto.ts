import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsOptional,
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";
import { ProviderConfigDto } from "@/modules/ai-provider/dto/provider-config.dto";

export class QuickReviewDto {
  @ApiPropertyOptional({
    description:
      "Input source kind. Defaults to human-draft for backwards compatibility.",
    enum: ["human-draft", "ai-draft", "idea", "outline", "prompt"],
    example: "ai-draft",
  })
  @IsOptional()
  @IsString()
  @IsIn(["human-draft", "ai-draft", "idea", "outline", "prompt"])
  inputKind?: "human-draft" | "ai-draft" | "idea" | "outline" | "prompt";

  @ApiPropertyOptional({
    description:
      "Chapter position hint. Use short-story for a full short-story review rather than single-chapter criteria.",
    enum: ["first", "early", "middle", "final", "short-story", "unknown"],
    example: "unknown",
  })
  @IsOptional()
  @IsString()
  @IsIn(["first", "early", "middle", "final", "short-story", "unknown"])
  chapterPosition?:
    | "first"
    | "early"
    | "middle"
    | "final"
    | "short-story"
    | "unknown";

  @ApiPropertyOptional({
    description: "Chapter title. If omitted, the LLM infers one.",
    example: "第一章 退婚之后",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({
    description: "Genre hint. If omitted the LLM guesses from content.",
    example: "xuanhuan",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  genre?: string;

  @ApiProperty({
    description: "Chapter text to review (50-30000 chars).",
    example: "主角刚进入考场，就发现考官正是三年前废掉他经脉的人。",
  })
  @IsString({ message: "正文不能为空，先粘贴要诊断的章节。" })
  @MinLength(50, { message: "正文太短了：至少粘贴 50 字再诊断。" })
  @MaxLength(30000, {
    message: "正文太长了：一次最多诊断 30000 字，请只粘贴要诊断的章节。",
  })
  chapterText!: string;

  @ApiPropertyOptional({
    description:
      "The user's current diagnostic focus. This is separate from the protected core selling point.",
    example: "重点检查男女主关系推进是否自然。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  diagnosticFocus?: string;

  @ApiPropertyOptional({
    description:
      "The previous writing prompt, useful when chapterText is AI-generated.",
    example: "请写一个玄幻退婚流开头，主角要被羞辱后反击。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  previousPrompt?: string;

  @ApiPropertyOptional({
    description:
      "The core appeal the author wants protected, such as anti-power fantasy, comedy, daily-life contrast, or suspense device.",
    example: "隐世强者拒绝权力，用不争制造反差爽感。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  coreSellingPoint?: string;

  @ApiPropertyOptional({
    description:
      "Mechanisms that should not be removed before the model judges whether they work.",
    example: "倒计时、拒绝权势、乡土日常反差。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  mustKeepMechanisms?: string;

  @ApiPropertyOptional({
    description:
      "Target reader pleasures or expected laughs/payoffs used to avoid one-size-fits-all diagnosis.",
    example: "读者想看别人误判林野、京城权力系统被他的拒绝带偏。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  targetReaderPleasures?: string;

  @ApiPropertyOptional({
    description:
      "Deprecated. Methodology cards are now generated through POST /analysis/methodology-cards after quick review.",
    example: false,
    deprecated: true,
  })
  @IsOptional()
  @IsBoolean()
  includeMethodologyCards?: boolean;

  @ApiPropertyOptional({
    description:
      "Provider config. If omitted, the API uses the configured shared model path.",
    type: ProviderConfigDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProviderConfigDto)
  provider?: ProviderConfigDto;
}
