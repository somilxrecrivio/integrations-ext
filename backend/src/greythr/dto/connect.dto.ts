import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class ConnectDto {
  /** greytHR domain, e.g. acme.greythr.com. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  // Allow a hostname; reject obvious junk/schemes so we fail before hitting the network.
  @Matches(/^[a-zA-Z0-9.-]+$/, {
    message: 'domain must be a bare hostname like acme.greythr.com (no scheme or path).',
  })
  domain!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  clientId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  clientSecret!: string;
}
