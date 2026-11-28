import { fetchApiJson } from './api-error';
import { createRequestIdentity, RequestIdentityUnavailableError } from './request-identity';

export interface Market {
  code: string;
  name: string;
  region: string;
  currency: string;
}

export interface Catalog {
  environment: string;
  markets: Market[];
  types: string[];
  notice: string;
}

export interface DemoSubmission {
  fromCountry: string;
  toCountry: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER';
  amount: number;
  currency: string;
  beneficiaryAlias: string;
  maker: string;
}

export interface DemoPayment extends DemoSubmission {
  id: string;
  environment: string;
  status: string;
  checker: string | null;
  updatedAt: string;
}

/** Feature-scoped transport and retry identity, never a production payment client. */
export class DemoPaymentApi {
  private submission?: { readonly serialized: string; readonly key: string };

  catalog(): Promise<Catalog> {
    return fetchApiJson<Catalog>('/api/mock/v1/catalog');
  }

  async submit(payload: DemoSubmission): Promise<DemoPayment> {
    const serialized = JSON.stringify(payload);
    if (this.submission?.serialized !== serialized) {
      const key = createRequestIdentity();
      if (!key) throw new RequestIdentityUnavailableError();
      this.submission = { serialized, key };
    }
    return fetchApiJson<DemoPayment>('/api/mock/v1/payments', {
      method: 'POST',
      headers: {
        'Idempotency-Key': this.submission.key,
        'Content-Type': 'application/json',
      },
      body: serialized,
    });
  }

  payment(id: string): Promise<DemoPayment> {
    return fetchApiJson<DemoPayment>(`/api/mock/v1/payments/${encodeURIComponent(id)}`);
  }

  decide(id: string, checker: string, action: 'APPROVE' | 'REJECT'): Promise<DemoPayment> {
    return fetchApiJson<DemoPayment>(`/api/mock/v1/payments/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checker, action }),
    });
  }

  newSubmission(): void {
    this.submission = undefined;
  }
}
