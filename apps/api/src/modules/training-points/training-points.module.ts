import { Module } from '@nestjs/common';
import { AdminTrainingPointsController, TrainingPointsController } from './training-points.controller';
import { TrainingPointsService } from './training-points.service';

@Module({ controllers: [TrainingPointsController, AdminTrainingPointsController], providers: [TrainingPointsService] })
export class TrainingPointsModule {}
