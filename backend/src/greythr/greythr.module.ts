import { HttpModule } from '@nestjs/axios';
import { forwardRef, Module } from '@nestjs/common';
import { SyncModule } from '../sync/sync.module';
import { ConnectionController } from './connection.controller';
import { ConnectionService } from './connection.service';
import { GreythrClient } from './greythr.client';

@Module({
  imports: [
    HttpModule,
    // GreythrModule <-> SyncModule are mutually dependent (connect registers
    // poll jobs; sync reads decrypted creds). forwardRef breaks the cycle.
    forwardRef(() => SyncModule),
  ],
  providers: [GreythrClient, ConnectionService],
  controllers: [ConnectionController],
  exports: [GreythrClient, ConnectionService],
})
export class GreythrModule {}
