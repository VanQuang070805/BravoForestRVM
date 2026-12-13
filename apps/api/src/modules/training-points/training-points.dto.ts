import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

const trimString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SubmitTrainingPointDto {
  @IsInt() @Min(1) @Max(2_000_000_000) points!: number;
  @IsInt() @Min(1) policyVersion!: number;
  @IsString() @Length(8, 64) @Matches(/^[A-Za-z0-9._:-]{8,64}$/) idempotencyKey!: string;
  @Transform(trimString) @IsString() @Length(2, 120) @Matches(/^[^=+\-@\t\r]/, { message: 'Tên sinh viên không hợp lệ.' }) studentName!: string;
  @Transform(trimString) @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{1,49}$/) studentCode!: string;
  @Transform(trimString) @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._/-]{1,49}$/) courseCode!: string;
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
  @Transform(trimString) @IsString() @Length(4, 255) reason!: string;
}

export class TrainingPointCompleteDto {
  @Transform(trimString) @IsString() @Length(3, 120) completionReference!: string;
}
