/**
 * greytHR API types and integration error codes.
 *
 * NOTE: The exact wire shapes below are based on greytHR's public API structure
 * but MUST be confirmed against the official Postman collection / Swagger before
 * production. Fields the mapper depends on are marked "// confirm".
 */

/** Machine-readable failure codes surfaced to the frontend (mapped to friendly copy there). */
export enum IntegrationErrorCode {
  GREYTHR_AUTH_FAILED = 'GREYTHR_AUTH_FAILED', // bad client id/secret (401/403 on token)
  GREYTHR_DOMAIN_INVALID = 'GREYTHR_DOMAIN_INVALID', // DNS / host resolution failure
  GREYTHR_ROLE_MISSING = 'GREYTHR_ROLE_MISSING', // token ok but Employee API role absent (403)
  GREYTHR_UNAVAILABLE = 'GREYTHR_UNAVAILABLE', // 5xx / network / timeout
}

/** Stored connection credentials, decrypted, used to call greytHR. */
export interface GreythrCreds {
  domain: string; // e.g. acme.greythr.com
  clientId: string;
  clientSecret: string;
}

/** Token response from the greytHR OAuth2 client-token endpoint. */
export interface GreythrTokenResponse {
  access_token: string; // confirm field name
  token_type?: string;
  expires_in?: number; // seconds; confirm field name
}

/**
 * One employee record as returned by the Employee API. Only the fields the
 * candidate mapper reads are typed; everything else is passed through untyped.
 */
export interface GreythrEmployee {
  employeeId: string | number; // confirm: unique external id
  employeeNo?: string; // confirm
  firstName?: string; // confirm
  lastName?: string; // confirm
  email?: string; // confirm
  personalEmail?: string; // confirm
  mobile?: string; // confirm
  dateOfJoining?: string; // confirm
  [key: string]: unknown;
}

/** Paged envelope for the Employee API (Spring-style pagination). */
export interface GreythrEmployeePage {
  content: GreythrEmployee[]; // confirm
  last: boolean; // confirm: true on the final page
  number?: number; // current page index
  totalPages?: number;
}
