import { Module } from '@nestjs/common';
import { BgvController } from './bgv.controller';
import { BgvService } from './bgv.service';
import { ConsentController } from './consent.controller';

@Module({
  providers: [BgvService],
  controllers: [BgvController, ConsentController],
  exports: [BgvService],
})
export class BgvModule {}
