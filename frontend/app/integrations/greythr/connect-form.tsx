'use client';

import { useState, useTransition } from 'react';
import type { ConnectionStatusView } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { connectAction, disconnectAction } from './actions';

/** Map machine-readable backend codes to friendly, actionable copy. */
const ERROR_COPY: Record<string, string> = {
  GREYTHR_AUTH_FAILED:
    'greytHR rejected these credentials. Double-check the Client ID and Client Secret.',
  GREYTHR_DOMAIN_INVALID:
    'We couldn’t reach that greytHR domain. Check for typos (e.g. acme.greythr.com).',
  GREYTHR_ROLE_MISSING:
    'These keys work, but the API user is missing the Employee API role. Grant it in greytHR and try again.',
  GREYTHR_UNAVAILABLE:
    'greytHR is temporarily unavailable. Please try again in a few minutes.',
};

function friendly(code?: string, fallback?: string): string {
  return (code && ERROR_COPY[code]) || fallback || 'Connection failed. Please try again.';
}

export function ConnectForm({
  initialStatus,
  pollLabel,
}: {
  initialStatus: ConnectionStatusView;
  pollLabel: string;
}) {
  const [status, setStatus] = useState<ConnectionStatusView>(initialStatus);
  const [domain, setDomain] = useState(status.domain ?? '');
  const [clientId, setClientId] = useState(status.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(
    !status.connected && status.status !== 'BROKEN',
  );
  const [pending, startTransition] = useTransition();

  const isBroken = status.status === 'BROKEN';

  function submit(reconnect: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await connectAction({ domain, clientId, clientSecret }, reconnect);
      if (res.ok && res.status) {
        setStatus(res.status);
        setClientSecret('');
        setShowForm(false);
      } else {
        setError(friendly(res.error?.code, res.error?.message));
      }
    });
  }

  function onDisconnect() {
    startTransition(async () => {
      await disconnectAction();
      setStatus({
        connected: false,
        status: 'DISABLED',
        domain: null,
        clientId: null,
        secretMask: null,
        baselineComplete: false,
        lastSyncAt: null,
      });
      setDomain('');
      setClientId('');
      setShowForm(true);
    });
  }

  // ---- Connected (healthy) detail view ------------------------------------
  if (status.connected && !showForm) {
    return (
      <>
        <div className="section-label">Connection</div>
        <div className="card">
          <div className="list">
            <div className="row">
              <div className="row-icon fx-teal">🌐</div>
              <div className="row-body"><div className="row-title">Domain</div></div>
              <div className="row-value mono">{status.domain}</div>
            </div>
            <div className="row">
              <div className="row-icon fx-blue">🆔</div>
              <div className="row-body"><div className="row-title">Client ID</div></div>
              <div className="row-value mono">{status.clientId}</div>
            </div>
            <div className="row">
              <div className="row-icon fx-green">🔒</div>
              <div className="row-body">
                <div className="row-title">Client secret</div>
                <div className="row-desc">Encrypted with AES-256-GCM</div>
              </div>
              <div className="row-value mono">{status.secretMask}</div>
            </div>
            <div className="row">
              <div className="row-icon fx-purple">📋</div>
              <div className="row-body"><div className="row-title">Baseline</div></div>
              <div className="row-value">
                {status.baselineComplete ? (
                  <span className="pill ok"><span className="dot" /> Complete</span>
                ) : (
                  <span className="pill info"><span className="dot" /> In progress</span>
                )}
              </div>
            </div>
            <div className="row">
              <div className="row-icon fx-orange">🔁</div>
              <div className="row-body"><div className="row-title">Poll interval</div></div>
              <div className="row-value">Every {pollLabel}</div>
            </div>
            <div className="row">
              <div className="row-icon fx-gray">🕑</div>
              <div className="row-body"><div className="row-title">Last sync</div></div>
              <div className="row-value">{formatDateTime(status.lastSyncAt)}</div>
            </div>
          </div>
        </div>
        <div className="btn-row">
          <button className="btn btn-ghost" onClick={() => setShowForm(true)} disabled={pending}>
            Replace keys
          </button>
          <button className="btn btn-destructive" onClick={onDisconnect} disabled={pending}>
            Disconnect
          </button>
        </div>
      </>
    );
  }

  // ---- Connect / reconnect form -------------------------------------------
  return (
    <>
      <div className="section-label">{isBroken ? 'Reconnect' : 'Connect your account'}</div>
      <div className="card card-pad">
        {isBroken && (
          <div className="banner warn">
            <span className="banner-icon">⚠️</span>
            <div>
              <strong>Connection broken.</strong> greytHR is rejecting the stored
              keys, so polling has stopped. Re-enter your credentials to resume.
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="domain">greytHR domain</label>
          <input
            id="domain"
            placeholder="acme.greythr.com"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="field">
          <label htmlFor="clientId">Client ID</label>
          <input
            id="clientId"
            placeholder="Your greytHR API client ID"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="field">
          <label htmlFor="clientSecret">Client secret</label>
          <input
            id="clientSecret"
            type="password"
            placeholder="Paste your client secret"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            autoComplete="off"
          />
          <p className="field-hint">
            We verify your keys with greytHR before saving. Nothing is stored
            unless verification succeeds, and your secret is encrypted at rest.
          </p>
        </div>

        {error && (
          <div className="banner err" style={{ marginTop: '1.05rem' }}>
            <span className="banner-icon">⚠️</span>
            <div>{error}</div>
          </div>
        )}

        <div className="btn-row">
          <button
            className="btn btn-primary"
            onClick={() => submit(isBroken)}
            disabled={pending || !domain || !clientId || !clientSecret}
          >
            {pending ? 'Verifying…' : isBroken ? 'Reconnect' : 'Test & Save'}
          </button>
        </div>
        {status.connected && (
          <div className="btn-row" style={{ marginTop: '0.7rem' }}>
            <button className="btn btn-ghost" onClick={() => setShowForm(false)} disabled={pending}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </>
  );
}
