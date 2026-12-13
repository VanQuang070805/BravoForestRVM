import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { Public } from '../../common/security';
import { REDIS } from '../../common/redis.module';

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private db: DataSource, @Inject(REDIS) private redis: Redis) {}

  @Public()
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready() {
    const checks: any = { api: 'ok' };
    try {
      await this.db.query('SELECT 1');
      checks.mariadb = 'ok';
    } catch {
      checks.mariadb = 'down';
    }
    try {
      checks.redis = (await this.redis.ping()) === 'PONG' ? 'ok' : 'down';
    } catch {
      checks.redis = 'down';
    }
    if (Object.values(checks).includes('down')) throw new ServiceUnavailableException(checks);
    return { status: 'ready', checks };
  }
}
