import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, Roles } from '../../common/security';
import { CashoutsService } from './cashouts.service';
import { AdminPayoutSourceDto, AdminSourceTopupDto, AuthorizeMockBankDto, BankFlowDto, CashoutOtpRequestDto, CashoutPaidDto, CashoutReasonDto, LinkMockBankDto, RecipientOtpRequestDto, SetFamilyDigitalOtpDto, SubmitCashoutDto, UpdateCashoutPolicyDto, VerifyFamilyOtpDto, VerifyRecipientOtpDto } from './cashouts.dto';

@ApiTags('cashouts')
@ApiBearerAuth()
@Roles('CUSTOMER')
@Controller()
export class CashoutsController {
  constructor(private readonly service: CashoutsService) {}

  @Get('cashouts/policy') policy() { return this.service.customerPolicy(); }
  @Get('mock-bank/account') mockBankAccount(@Req() req: any) { return this.service.mockBankAccount(req.user.sub); }
  @Get('mock-bank/transfers') mockBankTransfers(@Req() req: any) { return this.service.mockBankTransfers(req.user.sub); }
  @Post('cashouts/recipient/send-otp') @Throttle({ default: { limit: 10, ttl: 60_000 } })
  sendRecipientOtp(@Req() req: any, @Body() dto: RecipientOtpRequestDto) { return this.service.sendRecipientOtp(req.user.sub, dto); }
  @Post('cashouts/recipient/verify-otp') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  verifyRecipientOtp(@Req() req: any, @Body() dto: VerifyRecipientOtpDto) { return this.service.verifyRecipientOtp(req.user.sub, dto); }
  @Post('cashouts/send-otp') @Throttle({ default: { limit: 3, ttl: 60_000 } })
  sendCashoutOtp(@Req() req: any, @Body() dto: CashoutOtpRequestDto) { return this.service.sendCashoutOtp(req.user.sub, dto); }
  @Post('mock-bank/flow') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  bankFlow(@Req() req: any, @Body() dto: BankFlowDto) { return this.service.createBankFlow(req.user.sub, dto); }
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('mock-bank/link') linkMockBank(@Req() req: any, @Body() dto: LinkMockBankDto) {
    return this.service.linkMockBank(req.user.sub, dto);
  }
  @Get('cashouts') list(@Req() req: any, @Query('page') page = '1', @Query('pageSize') pageSize = '10') {
    return this.service.customerList(req.user.sub, page, pageSize);
  }
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('cashouts') create(@Req() req: any, @Body() dto: SubmitCashoutDto) {
    return this.service.submit(req.user.sub, dto);
  }
}

@ApiTags('demo-bank')
@Controller('demo-bank')
export class DemoBankController {
  constructor(private readonly service: CashoutsService) {}
  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('authorize') authorize(@Body() dto: AuthorizeMockBankDto) { return this.service.authorizeMockBank(dto); }
}

@ApiTags('family-bank')
@Controller('family-bank')
export class FamilyBankController {
  constructor(private readonly service: CashoutsService) {}
  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login') login(@Body() dto: AuthorizeMockBankDto) { return this.service.startFamilyBankLogin(dto); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('verify-otp') verify(@Body() dto: VerifyFamilyOtpDto) { return this.service.verifyFamilyBankOtp(dto); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('set-digital-otp') setDigitalOtp(@Body() dto: SetFamilyDigitalOtpDto) { return this.service.setFamilyDigitalOtp(dto); }
}

@ApiTags('admin-cashouts')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/cashouts')
export class AdminCashoutsController {
  constructor(private readonly service: CashoutsService) {}

  @Get('source') source() { return this.service.adminSource(); }
  @Post('source/link') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  linkSource(@Body() dto: AdminPayoutSourceDto, @Req() req: any) { return this.service.linkAdminSource(req.user.sub, dto); }
  @Post('source/topup') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  topupSource(@Body() dto: AdminSourceTopupDto, @Req() req: any) { return this.service.topupAdminSource(req.user.sub, dto); }
  @Get('source/transfers') sourceTransfers() { return this.service.adminSourceTransfers(); }

  @Get('policy') policy() { return this.service.adminPolicy(); }
  @Patch('policy') updatePolicy(@Body() dto: UpdateCashoutPolicyDto, @Req() req: any) {
    return this.service.updatePolicy(dto, req.user.sub, req.ip);
  }
  @Get() list(
    @Query('search') search = '',
    @Query('status') status = '',
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ) { return this.service.adminList(search, status, page, pageSize); }
  @Get(':id') detail(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.adminDetail(String(id), req.user.sub, req.ip);
  }
  @Post(':id/approve') approve(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.approve(String(id), req.user.sub, req.ip);
  }
  @Post(':id/reject') reject(@Param('id', ParseIntPipe) id: number, @Body() dto: CashoutReasonDto, @Req() req: any) {
    return this.service.reject(String(id), dto.reason, req.user.sub, req.ip);
  }
  @Post(':id/paid') paid(@Param('id', ParseIntPipe) id: number, @Body() dto: CashoutPaidDto, @Req() req: any) {
    return this.service.markPaid(String(id), dto.transferReference, req.user.sub, req.ip);
  }
  @Post(':id/failed') failed(@Param('id', ParseIntPipe) id: number, @Body() dto: CashoutReasonDto, @Req() req: any) {
    return this.service.fail(String(id), dto.reason, req.user.sub, req.ip);
  }
}
