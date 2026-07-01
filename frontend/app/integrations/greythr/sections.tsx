import type { ConnectionStatusView, Verification, VerificationStatus } from '@/lib/api';
import { formatRelative } from '@/lib/format';

/* ---- Connection status pill ---------------------------------------------- */
export function ConnectionBadge({ status }: { status: ConnectionStatusView }) {
  if (status.status === 'CONNECTED') {
    return (
      <span className="pill ok">
        <span className="dot" /> Connected
      </span>
    );
  }
  if (status.status === 'BROKEN') {
    return (
      <span className="pill err">
        <span className="dot" /> Action needed
      </span>
    );
  }
  return (
    <span className="pill muted">
      <span className="dot" /> Not connected
    </span>
  );
}

/* ---- Verification status meta --------------------------------------------- */
const STATUS_META: Record<VerificationStatus, { label: string; cls: string }> = {
  PENDING_CONSENT: { label: 'Awaiting consent', cls: 'warn' },
  NEEDS_DATA: { label: 'Needs data', cls: 'purple' },
  READY: { label: 'Ready', cls: 'info' },
  RUNNING: { label: 'Running', cls: 'info' },
  COMPLETED: { label: 'Completed', cls: 'ok' },
  CANCELLED: { label: 'Cancelled', cls: 'muted' },
};

function initials(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '');
}

/* ---- Stats grid ----------------------------------------------------------- */
export function Stats({ verifications }: { verifications: Verification[] }) {
  const total = verifications.length;
  const pending = verifications.filter((v) => v.status === 'PENDING_CONSENT').length;
  const advanced = verifications.filter((v) =>
    ['READY', 'RUNNING', 'COMPLETED'].includes(v.status),
  ).length;
  return (
    <div className="stats">
      <div className="stat">
        <div className="stat-num">{total}</div>
        <div className="stat-label">Verifications</div>
      </div>
      <div className="stat">
        <div className="stat-num" style={{ color: 'var(--orange)' }}>{pending}</div>
        <div className="stat-label">Awaiting consent</div>
      </div>
      <div className="stat">
        <div className="stat-num" style={{ color: 'var(--green)' }}>{advanced}</div>
        <div className="stat-label">Consented</div>
      </div>
    </div>
  );
}

/* ---- Verification feed ---------------------------------------------------- */
export function VerificationsFeed({
  verifications,
  nowIso,
}: {
  verifications: Verification[];
  nowIso: string;
}) {
  return (
    <>
      <div className="section-label">Verifications</div>
      <div className="card">
        {verifications.length === 0 ? (
          <div className="empty">
            <div className="empty-emoji">🗂️</div>
            <div className="empty-title">No verifications yet</div>
            <div className="empty-desc">
              New employees detected in greytHR will appear here automatically,
              each starting in “Awaiting consent”.
            </div>
          </div>
        ) : (
          <div className="list">
            {verifications.map((v) => {
              const meta = STATUS_META[v.status];
              const name = v.candidate?.name ?? v.externalId;
              return (
                <div className="row" key={v.id}>
                  <div className="avatar">{initials(name).toUpperCase()}</div>
                  <div className="row-body">
                    <div className="row-title">{name}</div>
                    <div className="row-desc">
                      {v.candidate?.email ? `${v.candidate.email} · ` : ''}
                      Detected {formatRelative(v.createdAt, nowIso)}
                    </div>
                  </div>
                  <span className={`pill ${meta.cls}`}>
                    <span className="dot" /> {meta.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

/* ---- How it works timeline ------------------------------------------------ */
const STEPS = [
  {
    title: 'Connect & verify',
    desc: 'We prove your greytHR keys work before saving anything, then encrypt your client secret at rest.',
  },
  {
    title: 'Baseline your roster',
    desc: 'Existing employees are recorded so they’re never mistaken for new hires — zero checks triggered.',
  },
  {
    title: 'Detect new hires',
    desc: 'Every poll we fetch your employee list and compare it to what we’ve seen. Anyone new triggers a verification.',
  },
  {
    title: 'Consent & verify',
    desc: 'The candidate approves on a secure hosted page (DPDP lawful basis), then the background check begins.',
  },
];

export function HowItWorks() {
  return (
    <>
      <div className="section-label">How automatic BGV works</div>
      <div className="card card-pad">
        <div className="steps">
          {STEPS.map((s, i) => (
            <div className="step" key={s.title}>
              <div className="step-rail">
                <div className="step-num">{i + 1}</div>
                <div className="step-line" />
              </div>
              <div>
                <div className="step-title">{s.title}</div>
                <div className="step-desc">{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/* ---- Security & privacy list ---------------------------------------------- */
const SECURITY = [
  {
    icon: '🔒',
    fx: 'fx-green',
    title: 'Encrypted at rest',
    desc: 'Your client secret is sealed with AES-256-GCM. The key lives outside the database.',
  },
  {
    icon: '✅',
    fx: 'fx-blue',
    title: 'Verify before we store',
    desc: 'Keys are tested against greytHR first. Nothing is saved if verification fails.',
  },
  {
    icon: '👁️',
    fx: 'fx-purple',
    title: 'Never shown again',
    desc: 'The secret is masked and never returned to your browser. Use “Replace” to rotate it.',
  },
  {
    icon: '📝',
    fx: 'fx-orange',
    title: 'Audited & consent-gated',
    desc: 'Every connection, trigger and consent is logged; candidates consent before any check runs.',
  },
];

export function SecurityList() {
  return (
    <>
      <div className="section-label">Security & privacy</div>
      <div className="card">
        <div className="list">
          {SECURITY.map((s) => (
            <div className="row" key={s.title}>
              <div className={`row-icon ${s.fx}`}>{s.icon}</div>
              <div className="row-body">
                <div className="row-title">{s.title}</div>
                <div className="row-desc">{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
