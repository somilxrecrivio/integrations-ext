import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditModule } from './audit/audit.module';
import { RedisModule } from './common/redis.provider';
import { ConfigModule } from './config/config.module';
import { CryptoModule } from './crypto/crypto.module';
import { BgvModule } from './bgv/bgv.module';
import { GreythrModule } from './greythr/greythr.module';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { SyncModule } from './sync/sync.module';

@Module({
  imports: [
    ConfigModule,
    // BullMQ root connection (shared by all queues). Uses the validated env.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST'),
          port: Number(config.get<string>('REDIS_PORT')),
        },
      }),
    }),
    PrismaModule,
    RedisModule,
    CryptoModule,
    AuditModule,
    GreythrModule,
    SyncModule,
    BgvModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
