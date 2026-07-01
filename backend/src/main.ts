import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { SyncScheduler } from './sync/sync.scheduler';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  // Global input validation (whitelist strips unknown fields; transform coerces DTOs).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Dashboard (Next.js) calls the API from another origin in dev.
  app.enableCors({
    origin: true,
    allowedHeaders: ['content-type', 'x-tenant-id'],
    methods: ['GET', 'POST', 'DELETE'],
  });

  const config = app.get(ConfigService);

  // Boot reconciliation of per-tenant poll schedules also runs in
  // SyncScheduler.onModuleInit; we log here so the restart-safe behaviour is
  // visible in the boot output (architecture.md §7).
  await app.get(SyncScheduler).reconcile();
  logger.log('Per-tenant poll schedules reconciled on boot.');

  const port = Number(config.get<string>('PORT'));
  await app.listen(port);
  logger.log(`Backend listening on http://localhost:${port}`);
}

bootstrap();
