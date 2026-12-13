import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/security';
import { RecordCollectionDto } from './collections.dto';
import { CollectionsService } from './collections.service';

@ApiTags('collections')
@ApiBearerAuth()
@Roles('ADMIN', 'TECHNICIAN')
@Controller('admin/collections')
export class CollectionsController {
  constructor(private s: CollectionsService) {}
  @Get('bins') bins() { return this.s.bins(); }
  @Get() history(@Query('binId') id?: string) {
    const parsed = id && /^\d{1,10}$/.test(id) ? Number.parseInt(id, 10) : undefined;
    return this.s.history(parsed);
  }
  @Post('bins/:id') record(@Param('id', ParseIntPipe) id: number, @Req() r: any, @Body() d: RecordCollectionDto) {
    return this.s.record(id, r.user.sub, d.weightKg, d.note);
  }
}
