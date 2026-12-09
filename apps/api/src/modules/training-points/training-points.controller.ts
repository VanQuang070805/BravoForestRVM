import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../common/security';
import {
  SubmitTrainingPointDto,
  TrainingPointCompleteDto,
  TrainingPointReasonDto,
  UpdateTrainingPointPolicyDto,
} from './training-points.dto';
import { TrainingPointsService } from './training-points.service';

@ApiTags('training-points')
@ApiBearerAuth()
@Roles('CUSTOMER')
@Controller()
export class TrainingPointsController {
  constructor(private readonly service: TrainingPointsService) {}

  @Get('training-points/policy') policy() { return this.service.customerPolicy(); }
  @Get('training-points') list(@Req() req: any, @Query('page') page = '1', @Query('pageSize') pageSize = '10') {
    return this.service.customerList(req.user.sub, page, pageSize);
  }
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('training-points') create(@Req() req: any, @Body() dto: SubmitTrainingPointDto) {
    return this.service.submit(req.user.sub, dto);
  }
}

@ApiTags('admin-training-points')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/training-points')
export class AdminTrainingPointsController {
  constructor(private readonly service: TrainingPointsService) {}

  @Get('policy') policy() { return this.service.adminPolicy(); }
  @Patch('policy') updatePolicy(@Body() dto: UpdateTrainingPointPolicyDto, @Req() req: any) {
    return this.service.updatePolicy(dto, req.user.sub, req.ip);
  }
  @Get() list(@Query('search') search = '', @Query('status') status = '', @Query('page') page = '1', @Query('pageSize') pageSize = '20') {
    return this.service.adminList(search, status, page, pageSize);
  }
  @Get('export') export(@Query('search') search = '', @Query('status') status = '', @Req() req: any) {
    return this.service.adminExport(search, status, req.user.sub, req.ip);
  }
  @Get(':id') detail(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.adminDetail(String(id), req.user.sub, req.ip);
  }
  @Post(':id/approve') approve(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.approve(String(id), req.user.sub, req.ip);
  }
  @Post(':id/reject') reject(@Param('id', ParseIntPipe) id: number, @Body() dto: TrainingPointReasonDto, @Req() req: any) {
    return this.service.reject(String(id), dto.reason, req.user.sub, req.ip);
  }
  @Post(':id/complete') complete(@Param('id', ParseIntPipe) id: number, @Body() dto: TrainingPointCompleteDto, @Req() req: any) {
    return this.service.complete(String(id), dto.completionReference, req.user.sub, req.ip);
  }
  @Post(':id/failed') failed(@Param('id', ParseIntPipe) id: number, @Body() dto: TrainingPointReasonDto, @Req() req: any) {
    return this.service.fail(String(id), dto.reason, req.user.sub, req.ip);
  }
}
