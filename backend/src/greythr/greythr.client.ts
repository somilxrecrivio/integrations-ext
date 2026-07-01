import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';
import { IntegrationError } from './integration.error';
import {
  GreythrCreds,
  GreythrEmployee,
  GreythrEmployeePage,
  GreythrTokenResponse,
  IntegrationErrorCode,
} from './greythr.types';

const TOKEN_CACHE_PREFIX = 'greythr:token:';
// Fall back to this TTL if the token response omits expires_in. Skew guard below
// trims the real expiry so we never serve a token in its last few seconds.
const DEFAULT_TOKEN_TTL_SECONDS = 3300; // 55m
const EXPIRY_SKEW_SECONDS = 60;

/**
 * Thin HTTP client for greytHR. Owns:
 *  - the token request (isolated in ONE private method — see the TODO),
 *  - a per-tenant token cache in Redis (refresh on 401),
 *  - paged employee listing as an async generator.
 */
@Injectable()
export class GreythrClient {
  private readonly logger = new Logger(GreythrClient.name);
  private readonly baseUrl: string;

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.baseUrl = this.config.get<string>('GREYTHR_BASE_URL')!.replace(/\/+$/, '');
  }

  // ===========================================================================
  // Token request — THE ONE PLACE the greytHR auth contract lives.
  // ===========================================================================
  /**
   * TODO: confirm token request shape against greytHR Postman/Swagger.
   *
   * greytHR's docs describe an OAuth2 client-token exchange at
   * POST /uas/v1/oauth2/client-token. The precise body/auth style (form-encoded
   * vs JSON, header names) has NOT been verified against the official collection.
   * This method is deliberately the only code that knows the wire shape, so a
   * correction here touches nothing else. Current assumption:
   *   - form-encoded body: grant_type=client_credentials
   *   - client id/secret sent as headers (some greytHR tenants use x-greythr-* )
   * Adjust ALL of the below together once confirmed.
   */
  private async requestToken(creds: GreythrCreds): Promise<GreythrTokenResponse> {
    const url = `${this.baseUrl}/uas/v1/oauth2/client-token`;
    try {
      const resp = await firstValueFrom(
        this.http.post<GreythrTokenResponse>(
          url,
          // body — confirm shape:
          new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              // confirm: greytHR client-credentials header names
              'x-greythr-domain': creds.domain,
              client_id: creds.clientId,
              client_secret: creds.clientSecret,
            },
            timeout: 15_000,
          },
        ),
      );
      if (!resp.data?.access_token) {
        throw new IntegrationError(
          IntegrationErrorCode.GREYTHR_AUTH_FAILED,
          'greytHR token response contained no access_token.',
        );
      }
      return resp.data;
    } catch (err) {
      throw this.mapAxiosError(err, IntegrationErrorCode.GREYTHR_AUTH_FAILED);
    }
  }

  /**
   * Fetch a token for the given creds, using the per-tenant Redis cache.
   * Pass forceRefresh=true after a 401 to bypass the cache once.
   */
  async fetchToken(
    tenantId: string,
    creds: GreythrCreds,
    forceRefresh = false,
  ): Promise<string> {
    const cacheKey = `${TOKEN_CACHE_PREFIX}${tenantId}`;
    if (!forceRefresh) {
      const cached = await this.redis.get(cacheKey);
      if (cached) return cached;
    }

    const token = await this.requestToken(creds);
    const ttl = Math.max(
      60,
      (token.expires_in ?? DEFAULT_TOKEN_TTL_SECONDS) - EXPIRY_SKEW_SECONDS,
    );
    await this.redis.set(cacheKey, token.access_token, 'EX', ttl);
    this.logger.log(`greythr.token.fetched tenant=${tenantId} ttl=${ttl}s`);
    return token.access_token;
  }

  /** Drop the cached token for a tenant (used on 401 before a refetch). */
  async invalidateToken(tenantId: string): Promise<void> {
    await this.redis.del(`${TOKEN_CACHE_PREFIX}${tenantId}`);
  }

  /**
   * Prove the credentials by fetching a token AND confirming the Employee API
   * role is present (reading a single employee). Used by verifyAndSave; never
   * caches on the pre-save path (tenantId here is the prospective tenant).
   */
  async verifyCredentials(tenantId: string, creds: GreythrCreds): Promise<void> {
    const token = await this.fetchToken(tenantId, creds, true);
    await this.confirmEmployeeRole(creds.domain, token);
  }

  /**
   * Read one employee to confirm the token grants Employee API access.
   * 403 -> role missing (distinct from bad credentials).
   */
  async confirmEmployeeRole(domain: string, token: string): Promise<void> {
    const url = `${this.baseUrl}/employee/v2/employees`;
    try {
      await firstValueFrom(
        this.http.get<GreythrEmployeePage>(url, {
          headers: this.employeeHeaders(domain, token),
          params: { page: 0, size: 1 },
          timeout: 15_000,
        }),
      );
    } catch (err) {
      // A 403 here means the token is valid but lacks the Employee API role.
      const status = (err as AxiosError)?.response?.status;
      if (status === 403) {
        throw new IntegrationError(
          IntegrationErrorCode.GREYTHR_ROLE_MISSING,
          'The greytHR API user is missing the Employee API role.',
        );
      }
      throw this.mapAxiosError(err, IntegrationErrorCode.GREYTHR_UNAVAILABLE);
    }
  }

  /**
   * Async generator paging through all employees. Yields each page's `content`
   * items until the API reports `last: true` or returns an empty page.
   *
   * On 401 it refreshes the token ONCE (via onUnauthorized) and retries the page.
   */
  async *listEmployees(
    tenantId: string,
    creds: GreythrCreds,
    initialToken: string,
  ): AsyncGenerator<GreythrEmployee, void, unknown> {
    const url = `${this.baseUrl}/employee/v2/employees`;
    let token = initialToken;
    let page = 0;
    let retriedAuth = false;

    while (true) {
      let data: GreythrEmployeePage;
      try {
        const resp = await firstValueFrom(
          this.http.get<GreythrEmployeePage>(url, {
            headers: this.employeeHeaders(creds.domain, token),
            params: { page },
            timeout: 20_000,
          }),
        );
        data = resp.data;
      } catch (err) {
        const status = (err as AxiosError)?.response?.status;
        if (status === 401 && !retriedAuth) {
          // Token expired/revoked mid-run: refresh once and retry this page.
          retriedAuth = true;
          await this.invalidateToken(tenantId);
          token = await this.fetchToken(tenantId, creds, true);
          continue;
        }
        throw this.mapAxiosError(err, IntegrationErrorCode.GREYTHR_UNAVAILABLE);
      }

      const items = data?.content ?? [];
      if (items.length === 0) return;
      for (const emp of items) yield emp;
      if (data.last === true) return;
      page += 1;
    }
  }

  private employeeHeaders(domain: string, token: string): Record<string, string> {
    return {
      // confirm: greytHR employee API auth headers
      'Access-Token': token,
      'x-greythr-domain': domain,
    };
  }

  /** Translate an axios/network error into a machine-readable IntegrationError. */
  private mapAxiosError(err: unknown, fallback: IntegrationErrorCode): IntegrationError {
    if (err instanceof IntegrationError) return err;
    const axErr = err as AxiosError;
    const status = axErr?.response?.status;
    const code = axErr?.code;

    if (status === 401 || status === 403) {
      return new IntegrationError(
        IntegrationErrorCode.GREYTHR_AUTH_FAILED,
        'greytHR rejected the credentials.',
      );
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED') {
      return new IntegrationError(
        IntegrationErrorCode.GREYTHR_DOMAIN_INVALID,
        'Could not resolve or reach the greytHR host.',
      );
    }
    if (status && status >= 500) {
      return new IntegrationError(
        IntegrationErrorCode.GREYTHR_UNAVAILABLE,
        'greytHR is temporarily unavailable.',
      );
    }
    return new IntegrationError(fallback, axErr?.message ?? 'greytHR request failed.');
  }
}
