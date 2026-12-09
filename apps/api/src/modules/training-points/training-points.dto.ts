import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class SubmitTrainingPointDto {
  @IsInt() @Min(1) @Max(2_000_000_000) points!: number;
  @IsInt() @Min(1) policyVersion!: number;
  @IsString() @Length(8, 64) idempotencyKey!: string;
  @IsString() @Length(2, 120) studentName!: string;
  @IsString() @Matches(/^[A-Za-z0-9._-]{2,50}$/) studentCode!: string;
  @IsString() @Matches(/^[A-Za-z0-9._/-]{2,50}$/) courseCode!: string;
  @IsString() @Length(8, 72) currentPassword!: string;
}

export class UpdateTrainingPointPolicyDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) pointsPerStep?: number | null;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) @Max(1_000_000) trainingPointsPerStep?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) minPoints?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) maxPointsPerRequest?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) maxPointsPerDay?: number | null;
}

export class TrainingPointReasonDto {
  @IsString() @Length(4, 255) reason!: string;
}

export class TrainingPointCompleteDto {
  @IsString() @Length(3, 120) completionReference!: string;
}
