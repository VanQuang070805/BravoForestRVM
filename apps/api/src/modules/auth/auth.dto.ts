import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsPhoneNumber, IsString, Length, Matches, MaxLength } from 'class-validator';

const trimString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class RegisterDto {
  @Transform(trimString) @IsString() @Length(2, 100) fullName!: string;
  @Transform(trimString) @IsEmail() @Length(3, 150) email!: string;
  @IsOptional() @Transform(trimString) @IsPhoneNumber('VN') @Matches(/^0\d{9}$/) phone?: string;
  @IsString() @Length(10, 72) @Matches(/\S/, { message: 'Mật khẩu không được chỉ chứa khoảng trắng.' }) password!: string;
}

export class RegisterVerifyDto {
  @Transform(trimString) @IsEmail() @Length(3, 150) email!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

export class EmailOtpDto {
  @Transform(trimString) @IsEmail() @Length(3, 150) email!: string;
}

export class PasswordResetVerifyDto extends EmailOtpDto {
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

export class PasswordResetDto extends EmailOtpDto {
  @IsString() @Matches(/^\d{6}$/) code!: string;
  @IsString() @Length(10, 72) @Matches(/\S/, { message: 'Mật khẩu mới không được chỉ chứa khoảng trắng.' }) newPassword!: string;
}

export class ChangePasswordDto {
  @IsString() @Length(1, 72) currentPassword!: string;
  @IsString() @Length(10, 72) @Matches(/\S/, { message: 'Mật khẩu mới không được chỉ chứa khoảng trắng.' }) newPassword!: string;
}

export class LoginDto {
  @Transform(trimString) @IsString() @Length(1, 150) @Matches(/^(?:[^\s@]+@[^\s@]+\.[^\s@]+|[A-Za-z0-9_.-]{1,60})$/, { message: 'Vui lòng nhập email hoặc tên đăng nhập hợp lệ.' }) identifier!: string;
  @IsString() @Length(1, 72) password!: string;
}

export class RefreshDto { @IsOptional() @IsString() @MaxLength(2048) refreshToken?: string; }

export class UpdateProfileDto {
  @IsOptional() @Transform(trimString) @IsString() @Length(2, 100) fullName?: string;
  @IsOptional() @Transform(trimString) @IsPhoneNumber('VN') @Matches(/^0\d{9}$/) phone?: string;
}
