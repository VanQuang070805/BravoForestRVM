import { IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class RedeemDto {
  @IsInt() @Min(1) @Max(4_294_967_295) voucherId!: number;
  @IsString() @Length(8, 64) @Matches(/^[A-Za-z0-9._:-]{8,64}$/) idempotencyKey!: string;
  @IsOptional() @IsInt() @Min(1) linkId?: number;
}
