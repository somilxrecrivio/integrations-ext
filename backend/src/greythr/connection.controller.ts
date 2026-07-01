import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { CurrentTenant } from '../common/current-tenant.decorator';
import { TenantAuthGuard } from '../common/tenant.guard';
import { ConnectionService } from './connection.service';
import { ConnectDto } from './dto/connect.dto';
import { IntegrationError } from './integration.error';
import { IntegrationErrorCode } from './greythr.types';

/**
 * Tenant-scoped connection lifecycle. All routes behind the tenant guard.
 * Integration failures are surfaced with their machine-readable `code` so the
 * frontend can render precise copy — the secret is never echoed back.
 */
@Controller('integrations/greythr')
@UseGuards(TenantAuthGuard)
export class ConnectionController {
  private readonly logger = new Logger(ConnectionController.name);

  constructor(private readonly connection: ConnectionService) {}

  @Post('connect')
  async connect(@CurrentTenant() tenantId: string, @Body() dto: ConnectDto) {
    try {
      return await this.connection.verifyAndSave(tenantId, dto);
    } catch (err) {
      throw this.toHttp(err);
    }
  }

  @Post('reconnect')
  async reconnect(@CurrentTenant() tenantId: string, @Body() dto: ConnectDto) {
    try {
      return await this.connection.reconnect(tenantId, dto);
    } catch (err) {
      throw this.toHttp(err);
    }
  }

  @Get('connection')
  async status(@CurrentTenant() tenantId: string) {
    return this.connection.getStatus(tenantId);
  }

  @Delete('connection')
  @HttpCode(200)
  async disconnect(@CurrentTenant() tenantId: string) {
    await this.connection.disconnect(tenantId);
    return { disconnected: true };
  }

  /**
   * Map an IntegrationError's machine-readable code to an HTTP error whose body
   * carries `{ code, message }`. Bodies never contain secrets.
   */
  private toHttp(err: unknown): Error {
    if (err instanceof IntegrationError) {
      const body = { code: err.code, message: err.message };
      switch (err.code) {
        case IntegrationErrorCode.GREYTHR_AUTH_FAILED:
        case IntegrationErrorCode.GREYTHR_ROLE_MISSING:
          return new UnauthorizedException(body);
        case IntegrationErrorCode.GREYTHR_DOMAIN_INVALID:
          return new BadRequestException(body);
        case IntegrationErrorCode.GREYTHR_UNAVAILABLE:
          return new ServiceUnavailableException(body);
      }
    }
    this.logger.error(`connect.unexpected_error: ${(err as Error)?.message}`);
    return err instanceof Error ? err : new Error('Unexpected error');
  }
}
