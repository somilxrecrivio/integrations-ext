import { Global, Module } from '@nestjs/common';
import { CryptoService } from './crypto.service';
import { EnvKeyProvider, KEY_PROVIDER } from './key-provider';

/**
 * Global so any module can inject CryptoService. The KEY_PROVIDER binding is the
 * seam — swap EnvKeyProvider for a SecretsManagerKeyProvider in production.
 */
@Global()
@Module({
  providers: [
    CryptoService,
    { provide: KEY_PROVIDER, useClass: EnvKeyProvider },
  ],
  exports: [CryptoService],
})
export class CryptoModule {}
