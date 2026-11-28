import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiHttpError, apiErrorMessage } from '../lib/api-error';
import {
  type Catalog,
  type DemoPayment,
  DemoPaymentApi,
} from '../lib/demo-payment-api';
import { RequestIdentityUnavailableError } from '../lib/request-identity';

interface PendingDecision {
  readonly checker: string;
  readonly action: 'APPROVE' | 'REJECT';
}

function rejectedBeforeProcessing(error: unknown): boolean {
  return (
    error instanceof RequestIdentityUnavailableError ||
    (error instanceof ApiHttpError && [400, 413, 415].includes(error.status))
  );
}

export function DemoPaymentsPage() {
  const apiRef = useRef<DemoPaymentApi | null>(null);
  if (!apiRef.current) {
    apiRef.current = new DemoPaymentApi();
  }
  const api = apiRef.current;

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [payment, setPayment] = useState<DemoPayment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [submissionStarted, setSubmissionStarted] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<PendingDecision | null>(null);

  const [fromCountry, setFromCountry] = useState('AE');
  const [toCountry, setToCountry] = useState('IN');
  const [currency, setCurrency] = useState('AED');
  const [amount, setAmount] = useState<number>(100);
  const [beneficiaryAlias, setBeneficiaryAlias] = useState('SampleVendor');
  const [maker, setMaker] = useState('SampleMaker');
  const [checker, setChecker] = useState('SampleChecker');

  const catalogLoadingRef = useRef(false);
  const busyRef = useRef(false);

  const message = (err: unknown): string =>
    apiErrorMessage(
      err,
      'Demo request could not be confirmed. Retry the same instruction to recover its outcome.',
    );

  const loadCatalog = useCallback(async () => {
    if (catalogLoadingRef.current || busyRef.current) return;
    catalogLoadingRef.current = true;
    setCatalogLoading(true);
    setError('');
    try {
      const data = await api.catalog();
      setCatalog(data);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          'In-house simulator is off or unavailable. No business payment API is enabled.',
        ),
      );
    } finally {
      catalogLoadingRef.current = false;
      setCatalogLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const changeSource = (nextFrom: string) => {
    setFromCountry(nextFrom);
    const selected = catalog?.markets.find((market) => market.code === nextFrom);
    if (selected) {
      setCurrency(selected.currency);
    }
  };

  const submit = async () => {
    if (busyRef.current || payment || !catalog) return;
    setError('');
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > 1000000 ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001 ||
      !/^[a-zA-Z0-9 _-]{1,80}$/.test(maker) ||
      !maker.trim() ||
      !/^[a-zA-Z0-9 _-]{1,80}$/.test(beneficiaryAlias) ||
      !beneficiaryAlias.trim()
    ) {
      setError(
        'Enter a positive demo amount up to 1,000,000 with at most two decimals and valid demo aliases.',
      );
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setSubmissionStarted(true);
    const type = fromCountry === toCountry ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER';
    try {
      const created = await api.submit({
        fromCountry,
        toCountry,
        type,
        currency,
        amount,
        beneficiaryAlias,
        maker,
      });
      setPayment(created);
    } catch (err) {
      setError(message(err));
      if (rejectedBeforeProcessing(err)) {
        setSubmissionStarted(false);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const decide = async (action: 'APPROVE' | 'REJECT') => {
    if (!payment || payment.status !== 'AWAITING_DEMO_CHECKER' || busyRef.current) return;
    if (pendingDecision && pendingDecision.action !== action) return;
    const decision = pendingDecision ?? { checker: checker.trim(), action };
    setError('');
    if (!/^[a-zA-Z0-9 _-]{1,80}$/.test(decision.checker)) {
      setError('Enter a valid checker demo alias.');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setPendingDecision(decision);
    try {
      const updated = await api.decide(payment.id, decision.checker, decision.action);
      setPayment(updated);
      setPendingDecision(null);
    } catch (err) {
      setError(message(err));
      if (
        rejectedBeforeProcessing(err) ||
        (err instanceof ApiHttpError &&
          err.status === 409 &&
          decision.checker.toLowerCase() === payment.maker.toLowerCase())
      ) {
        setPendingDecision(null);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const refreshPayment = async () => {
    if (!payment || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await api.payment(payment.id);
      setPayment(updated);
      if (updated.status !== 'AWAITING_DEMO_CHECKER') {
        setPendingDecision(null);
      }
    } catch (err) {
      setError(message(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const newPayment = () => {
    if (
      busyRef.current ||
      !payment ||
      payment.status === 'AWAITING_DEMO_CHECKER' ||
      pendingDecision
    ) {
      return;
    }
    api.newSubmission();
    setPayment(null);
    setSubmissionStarted(false);
    setError('');
  };

  return (
    <div className="cib-app">
      <header className="cib-header">
        <div className="cib-toolbar">
          <h1 className="cib-title">In-house payment simulator</h1>
        </div>
      </header>
      <main className="cib-content">
        <p>
          <Link className="cib-link" to="/">
            ← Back to foundation
          </Link>
        </p>

        <section className="cib-card">
          <div className="cib-card-content">
            <h1>SIMULATION ONLY — NO FUNDS MOVED</h1>
            <p>
              Local demo aliases only. Do not enter real accounts, beneficiaries or personal details.
            </p>
            {catalog ? (
              <p>{catalog.notice}</p>
            ) : catalogLoading ? (
              <p>Loading demo markets…</p>
            ) : (
              <>
                <p>
                  The mock service is unavailable. Start it and the BFF with the mock profile, on a
                  developer machine only.
                </p>
                <button
                  type="button"
                  className="cib-btn"
                  onClick={() => void loadCatalog()}
                >
                  Retry demo catalog
                </button>
              </>
            )}
          </div>
        </section>

        {catalog && (
          <section className="cib-card">
            <div className="cib-card-content">
              <h2>Submit a demo payment</h2>
              <p>Both countries must be in the sample catalog; this is not a real rail selector.</p>
              <fieldset
                className="cib-fieldset"
                disabled={busy || payment !== null || submissionStarted}
              >
                <legend>Demo instruction</legend>
                <p>
                  <label>
                    From country
                    <select
                      value={fromCountry}
                      onChange={(e) => changeSource(e.target.value)}
                    >
                      {catalog.markets.map((market) => (
                        <option key={market.code} value={market.code}>
                          {market.name} ({market.region})
                        </option>
                      ))}
                    </select>
                  </label>
                </p>
                <p>
                  <label>
                    To country
                    <select value={toCountry} onChange={(e) => setToCountry(e.target.value)}>
                      {catalog.markets.map((market) => (
                        <option key={market.code} value={market.code}>
                          {market.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </p>
                <p>
                  <label>
                    Amount ({currency})
                    <input
                      type="number"
                      min="0.01"
                      max="1000000"
                      step="0.01"
                      value={Number.isNaN(amount) ? '' : amount}
                      onChange={(e) => setAmount(e.target.value === '' ? NaN : Number(e.target.value))}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Beneficiary demo alias
                    <input
                      maxLength={80}
                      value={beneficiaryAlias}
                      onChange={(e) => setBeneficiaryAlias(e.target.value)}
                      placeholder="SampleVendor"
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Maker demo alias
                    <input
                      maxLength={80}
                      value={maker}
                      onChange={(e) => setMaker(e.target.value)}
                      placeholder="SampleMaker"
                    />
                  </label>
                </p>
              </fieldset>
              <button
                type="button"
                className="cib-btn"
                disabled={busy || payment !== null}
                onClick={() => void submit()}
              >
                Submit to demo checker
              </button>
              {submissionStarted && !payment && (
                <p>
                  Retry keeps the same demo request identity. Do not change details while the
                  outcome is uncertain.
                </p>
              )}
            </div>
          </section>
        )}

        {payment && (
          <section className="cib-card">
            <div className="cib-card-content">
              <h2>Demo payment {payment.id}</h2>
              <p>
                Status: <strong>{payment.status}</strong>
              </p>
              <p>
                {payment.fromCountry} → {payment.toCountry} · {payment.amount} {payment.currency} ·{' '}
                {payment.type}
              </p>
              <p>
                Maker alias: {payment.maker} · Beneficiary alias: {payment.beneficiaryAlias}
              </p>
              {payment.status === 'AWAITING_DEMO_CHECKER' ? (
                <>
                  <p>
                    <label className="cib-field-label">
                      Checker demo alias
                      <input
                        className="cib-field-input"
                        maxLength={80}
                        value={checker}
                        disabled={busy || pendingDecision !== null}
                        onChange={(e) => setChecker(e.target.value)}
                        placeholder="SampleChecker"
                      />
                    </label>
                  </p>
                  <button
                    type="button"
                    className="cib-btn"
                    disabled={
                      busy || (pendingDecision !== null && pendingDecision.action !== 'APPROVE')
                    }
                    onClick={() => void decide('APPROVE')}
                  >
                    Simulate approval
                  </button>
                  <button
                    type="button"
                    className="cib-btn"
                    disabled={
                      busy || (pendingDecision !== null && pendingDecision.action !== 'REJECT')
                    }
                    onClick={() => void decide('REJECT')}
                  >
                    Simulate rejection
                  </button>
                  {pendingDecision && (
                    <>
                      <p>
                        The decision outcome is not yet confirmed. Retry the same decision or
                        refresh its status; the checker and action stay locked to avoid a
                        conflicting command.
                      </p>
                      <button
                        type="button"
                        className="cib-btn"
                        disabled={busy}
                        onClick={() => void refreshPayment()}
                      >
                        Refresh demo payment status
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <p>
                    Checker alias: {payment.checker}. No real authorization or posting occurred.
                  </p>
                  <button
                    type="button"
                    className="cib-btn"
                    disabled={busy}
                    onClick={newPayment}
                  >
                    Start another demo payment
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {error && (
          <p role="alert" className="cib-alert">
            {error}
          </p>
        )}
      </main>
    </div>
  );
}
