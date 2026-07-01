import {
  getConnection,
  getVerifications,
  type ConnectionStatusView,
  type Verification,
} from '@/lib/api';
import { formatInterval } from '@/lib/format';
import { ConnectForm } from './connect-form';
import {
  ConnectionBadge,
  HowItWorks,
  SecurityList,
  Stats,
  VerificationsFeed,
} from './sections';

// Always fetch fresh status for a live integration screen.
export const dynamic = 'force-dynamic';

const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 1_200_000);

export default async function GreythrIntegrationPage() {
  let status: ConnectionStatusView | null = null;
  let verifications: Verification[] = [];
  let loadError: string | null = null;

  try {
    status = await getConnection();
    if (status.connected) verifications = await getVerifications();
  } catch (e) {
    loadError = (e as Error).message;
  }

  const nowIso = new Date().toISOString();
  const pollLabel = formatInterval(POLL_INTERVAL_MS);
  const connected = status?.status === 'CONNECTED';

  return (
    <>
      <div className="nav">
        <div className="nav-inner">
          <span className="nav-title">Recrivio</span>
          <span className="nav-spacer" />
          {status && <ConnectionBadge status={status} />}
        </div>
      </div>

      <main className="shell">
        <header className="hero">
          <div className="app-tile">gH</div>
          <div>
            <p className="eyebrow">Integrations</p>
            <h1>greytHR</h1>
            <p>Auto-start a background verification when a new employee is hired.</p>
          </div>
        </header>

        {loadError ? (
          <div className="card card-pad">
            <div className="banner err">
              <span className="banner-icon">⚠️</span>
              <div>
                <strong>Can’t reach the backend.</strong> {loadError} Make sure the
                API is running on port 3000, then refresh.
              </div>
            </div>
          </div>
        ) : (
          <>
            <ConnectForm initialStatus={status!} pollLabel={pollLabel} />

            {connected && (
              <>
                <div className="section-label">At a glance</div>
                <Stats verifications={verifications} />
                <VerificationsFeed verifications={verifications} nowIso={nowIso} />
              </>
            )}

            <HowItWorks />
            <SecurityList />

            <p className="foot">
              Polling every {pollLabel} · greytHR has no webhooks, so new hires are
              detected on a schedule.
              <br />
              Consent links are hosted at <code>/consent/:token</code> and captured
              before any check runs.
            </p>
          </>
        )}
      </main>
    </>
  );
}
