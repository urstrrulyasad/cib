import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiErrorMessage } from '../lib/api-error';
import { fetchPlatformCapabilities, type PlatformCapabilities } from '../lib/platform-api';

export function HomePage() {
  const [capabilities, setCapabilities] = useState<PlatformCapabilities | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);

  const loadCapabilities = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    try {
      const data = await fetchPlatformCapabilities();
      setCapabilities(data);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          'Service status unavailable. Banking features remain inaccessible.',
        ),
      );
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCapabilities();
  }, [loadCapabilities]);

  return (
    <div className="cib-app">
      <header className="cib-header">
        <div className="cib-toolbar">
          <h1 className="cib-title">CIB Corporate Banking</h1>
        </div>
      </header>
      <main className="cib-content">
        <section className="cib-card">
          <div className="cib-card-content">
            <h1>New CIB foundation</h1>
            <p>This web and mobile-ready shell is a foundation, not a banking application.</p>
            <span className="cib-badge cib-badge-warning">
              No login, payments, or approvals yet
            </span>
          </div>
        </section>

        <section className="cib-card">
          <div className="cib-card-content">
            {capabilities ? (
              <>
                <p>
                  Service: {capabilities.product} (phase {capabilities.phase})
                </p>
                <p>
                  Identity: {capabilities.authenticationEnabled ? 'Enabled' : 'Not enabled'} ·
                  Payments: {capabilities.paymentsEnabled ? 'Enabled' : 'Not enabled'} · Approvals:{' '}
                  {capabilities.approvalsEnabled ? 'Enabled' : 'Not enabled'} · Business audit:{' '}
                  {capabilities.businessAuditEnabled ? 'Enabled' : 'Not enabled'}
                </p>
              </>
            ) : error ? (
              <>
                <p role="alert" className="cib-alert">
                  {error}
                </p>
                <button
                  type="button"
                  className="cib-btn"
                  disabled={loading}
                  onClick={() => void loadCapabilities()}
                >
                  Retry service status
                </button>
              </>
            ) : (
              <p>Checking service status…</p>
            )}
          </div>
        </section>

        <ul className="cib-list-inset">
          <li className="cib-item">
            <span className="cib-label">Identity and entitlements</span>
            <span className="cib-badge cib-badge-medium">Planned</span>
          </li>
          <li className="cib-item">
            <span className="cib-label">Maker–checker approvals</span>
            <span className="cib-badge cib-badge-medium">Planned</span>
          </li>
          <li className="cib-item">
            <span className="cib-label">Audit evidence</span>
            <span className="cib-badge cib-badge-medium">Planned</span>
          </li>
        </ul>

        <section className="cib-card">
          <div className="cib-card-content">
            <h2>In-house payment simulation</h2>
            <p>
              Sample Gulf, India and Asia markets. No real funds, bank connections or verified
              country rails.
            </p>
            <Link className="cib-link" to="/demo">
              Open the isolated demo
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
