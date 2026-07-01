import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module } from '@nestjs/common';
import { BgvModule } from '../bgv/bgv.module';
import { GreythrModule } from '../greythr/greythr.module';
import { SyncProcessor } from './sync.processor';
import { SyncScheduler } from './sync.scheduler';
import { SyncService } from './sync.service';
import { SYNC_QUEUE } from './sync.constants';

@Module({
  imports: [
    BullModule.registerQueue({ name: SYNC_QUEUE }),
    // GreythrModule <-> SyncModule cycle (connect registers polls; sync reads creds).
    forwardRef(() => GreythrModule),
    BgvModule,
  ],
  providers: [SyncService, SyncProcessor, SyncScheduler],
  exports: [SyncScheduler, SyncService],
})
export class SyncModule {}
