import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, Roles } from '../../common/security';
import { CreatePartnerLinkDto } from './partner-links.dto';
import { PartnerLinksService } from './partner-links.service';

@ApiTags('partners')
@Controller()
export class PartnerLinksController {
  constructor(private readonly service: PartnerLinksService) {}

  @Public() @Get('partners') partners() { return this.service.partners(); }
  @ApiBearerAuth() @Roles('CUSTOMER') @Get('partner-links') links(@Req() req: any) { return this.service.list(req.user.sub); }
  @ApiBearerAuth() @Roles('CUSTOMER') @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post('partner-links') create(@Req() req: any, @Body() dto: CreatePartnerLinkDto) { return this.service.create(req.user.sub, dto); }
  @ApiBearerAuth() @Roles('CUSTOMER') @Delete('partner-links/:id') revoke(@Req() req: any, @Param('id', ParseIntPipe) id: number) { return this.service.revoke(req.user.sub, String(id)); }
}
