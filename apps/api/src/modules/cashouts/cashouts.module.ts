import { Module } from '@nestjs/common';
import { AdminCashoutsController, CashoutsController, DemoBankController, FamilyBankController } from './cashouts.controller';
import { CashoutsService } from './cashouts.service';

@Module({ controllers: [CashoutsController, AdminCashoutsController, DemoBankController, FamilyBankController], providers: [CashoutsService] })
export class CashoutsModule {}
