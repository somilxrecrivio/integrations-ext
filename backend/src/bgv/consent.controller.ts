import { Controller, Get, Param, Post, Res } from '@nestjs/common';
import { Response } from 'express';
import { VerificationStatus } from '@prisma/client';
import { BgvService } from './bgv.service';
import { Candidate } from './candidate';

/**
 * PUBLIC hosted consent page (architecture.md §6, §9). Plain server-rendered
 * HTML from NestJS — deliberately NOT in the Next.js dashboard: it is public,
 * single-page, and self-contained. No tenant guard.
 *
 * The candidate captures the DPDP lawful basis here before any check runs.
 */
@Controller('consent')
export class ConsentController {
  constructor(private readonly bgv: BgvService) {}

  @Get(':token')
  async page(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const v = await this.bgv.findByConsentToken(token);
    if (!v) {
      // Unknown or already-consumed token (single-use burns it).
      res.status(404).type('html').send(
        this.shell(
          'Link not valid',
          `<p>This consent link is invalid or has already been used. If you believe
           this is an error, please contact your employer.</p>`,
        ),
      );
      return;
    }
    if (v.status !== VerificationStatus.PENDING_CONSENT) {
      res.status(200).type('html').send(
        this.shell(
          'Already recorded',
          `<p>Your consent has already been recorded. Thank you.</p>`,
        ),
      );
      return;
    }

    const candidate = v.candidate as unknown as Candidate;
    const name = this.escape(candidate?.name ?? 'Candidate');
    res
      .status(200)
      .type('html')
      .send(
        this.shell(
          'Background verification consent',
          `
          <p>Hello <strong>${name}</strong>,</p>
          <p>Your employer has requested a background verification (BGV). Before any
             checks begin, we need your consent to process your personal data for
             this purpose.</p>
          <p>By clicking <strong>“I consent”</strong> you agree to this processing.</p>
          <form method="POST" action="/consent/${this.escape(token)}">
            <button type="submit" class="btn">I consent</button>
          </form>
          <p class="fine">You can withdraw consent later by contacting your employer.</p>
        `,
        ),
      );
  }

  @Post(':token')
  async submit(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const outcome = await this.bgv.confirmConsent(token);
    switch (outcome) {
      case 'ok':
        res.status(200).type('html').send(
          this.shell(
            'Thank you',
            `<p>Your consent has been recorded. Your background verification will now
             proceed. You may close this page.</p>`,
          ),
        );
        return;
      case 'already_used':
        res.status(200).type('html').send(
          this.shell('Already recorded', `<p>Your consent has already been recorded. Thank you.</p>`),
        );
        return;
      case 'expired':
        res.status(410).type('html').send(
          this.shell(
            'Link expired',
            `<p>This consent link has expired. Please contact your employer for a new one.</p>`,
          ),
        );
        return;
      case 'not_found':
      default:
        res.status(404).type('html').send(
          this.shell('Link not valid', `<p>This consent link is invalid or has already been used.</p>`),
        );
        return;
    }
  }

  /** Minimal self-contained HTML shell (no external assets). */
  private shell(title: string, body: string): string {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${this.escape(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
           background: #f5f6f8; color: #1a1a2e; margin: 0; padding: 2rem; }
    .card { max-width: 34rem; margin: 3rem auto; background: #fff; border-radius: 12px;
            padding: 2rem 2.25rem; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
    h1 { font-size: 1.4rem; margin-top: 0; }
    p { line-height: 1.55; }
    .btn { background: #2b59ff; color: #fff; border: 0; border-radius: 8px;
           padding: .75rem 1.5rem; font-size: 1rem; cursor: pointer; }
    .btn:hover { background: #1e46d8; }
    .fine { color: #667085; font-size: .85rem; margin-top: 1.5rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${this.escape(title)}</h1>
    ${body}
  </div>
</body>
</html>`;
  }

  /** Escape untrusted values interpolated into HTML. */
  private escape(s: string): string {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
