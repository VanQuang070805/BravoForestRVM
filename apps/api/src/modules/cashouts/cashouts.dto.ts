import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class SubmitCashoutDto {
  @IsInt() @Min(1) @Max(2_000_000_000) points!: number;
  @IsInt() @Min(1) policyVersion!: number;
  @IsString() @Length(8, 64) idempotencyKey!: string;
  @IsInt() @Min(1) bankAccountId!: number;
  @IsOptional() @IsString() @Length(8, 72) currentPassword?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) transferApprovalCode?: string;
  @IsOptional() @IsString() flowToken?: string;
  @IsOptional() @IsString() @Length(36, 36) emailChallengeId?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) emailOtp?: string;
}

export class RecipientOtpRequestDto {
  @IsString() @Length(2, 100) bankName!: string;
  @IsString() @Matches(/^\d{6,34}$/) accountNumber!: string;
  @IsString() @Length(2, 120) accountHolderName!: string;
}

export class CashoutOtpRequestDto {
  @IsInt() @Min(1) bankAccountId!: number;
  @IsInt() @Min(1) points!: number;
  @IsInt() @Min(1) policyVersion!: number;
  @IsString() @Length(8, 64) idempotencyKey!: string;
  @IsString() @Length(8, 72) currentPassword!: string;
}

export class VerifyRecipientOtpDto {
  @IsString() @Length(36, 36) challengeId!: string;
  @IsString() @Matches(/^\d{6}$/) emailOtp!: string;
}

export class AdminPayoutSourceDto {
  @IsString() @Length(3, 150) login!: string;
  @IsString() @Length(8, 72) password!: string;
  @IsString() @Matches(/^\d{6}$/) digitalOtp!: string;
}

export class AdminSourceTopupDto {
  @IsInt() @Min(1) @Max(1_000_000_000) amountVnd!: number;
}

export class BankFlowDto {
  @IsIn(['LINK','TRANSFER']) purpose!: 'LINK' | 'TRANSFER';
  @IsOptional() @IsInt() @Min(1) bankAccountId?: number;
  @IsOptional() @IsInt() @Min(1) points?: number;
  @IsOptional() @IsInt() @Min(1) policyVersion?: number;
  @IsOptional() @IsString() @Length(8, 72) currentPassword?: string;
  @IsOptional() @IsString() @Length(8, 64) idempotencyKey?: string;
}

export class SetFamilyDigitalOtpDto {
  @IsString() @Length(3, 150) login!: string;
  @IsString() @Length(8, 72) password!: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) currentDigitalOtp?: string;
  @IsString() @Matches(/^\d{6}$/) newDigitalOtp!: string;
}

export class LinkMockBankDto {
  @IsString() @Matches(/^\d{6,34}$/) accountNumber!: string;
  @IsString() @Matches(/^\d{6}$/) approvalCode!: string;
  @IsString() @Length(8, 72) currentPassword!: string;
}

export class AuthorizeMockBankDto {
  @IsString() @Length(3, 150) login!: string;
  @IsString() @Length(8, 72) password!: string;
  @IsOptional() @IsString() flowToken?: string;
}

export class VerifyFamilyOtpDto {
  @IsString() @Length(36, 36) challengeId!: string;
  @IsString() @Matches(/^\d{6}$/) digitalOtp!: string;
}

export class UpdateCashoutPolicyDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) pointsPerStep?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) vndPerStep?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) minPoints?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) maxPointsPerRequest?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) maxPointsPerDay?: number | null;
}

export class CashoutReasonDto {
  @IsString() @Length(4, 255) reason!: string;
}

export class CashoutPaidDto {
  @IsOptional() @IsString() @Length(3, 120) transferReference?: string;
}
