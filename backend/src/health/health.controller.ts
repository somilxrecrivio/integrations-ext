import { Controller, Get } from '@nestjs/common';

/** Public liveness probe. No auth, no DB dependency. */
@Controller('health')
export class HealthController {
  @Get()
  health() {
    return { status: 'ok' };
  }
}
