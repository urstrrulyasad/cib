import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { defer, timeout } from 'rxjs';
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
@Injectable()
export class DemoPaymentApi {
  private readonly http = inject(HttpClient);
  private submission?: { readonly serialized: string; readonly key: string };

  catalog() {
    return this.http.get<Catalog>('/api/mock/v1/catalog').pipe(timeout(7000));
  }

  submit(payload: DemoSubmission) {
    const serialized = JSON.stringify(payload);
    return defer(() => {
      if (this.submission?.serialized !== serialized) {
        const key = createRequestIdentity();
        if (!key) throw new RequestIdentityUnavailableError();
        this.submission = { serialized, key };
      }
      const headers = new HttpHeaders({
        'Idempotency-Key': this.submission.key,
        'Content-Type': 'application/json',
      });
      // Send the captured bytes, not a form object that could change before subscription.
      // No automatic command retry. Only unchanged data reuses the same key.
      return this.http.post<DemoPayment>('/api/mock/v1/payments', serialized, { headers });
    }).pipe(timeout(7000));
  }

  payment(id: string) {
    return this.http
      .get<DemoPayment>(`/api/mock/v1/payments/${encodeURIComponent(id)}`)
      .pipe(timeout(7000));
  }

  decide(id: string, checker: string, action: 'APPROVE' | 'REJECT') {
    const headers = new HttpHeaders({ 'Content-Type': 'application/json' });
    return this.http
      .post<DemoPayment>(
        `/api/mock/v1/payments/${encodeURIComponent(id)}/decision`,
        { checker, action },
        { headers },
      )
      .pipe(timeout(7000));
  }

  newSubmission(): void {
    this.submission = undefined;
  }
}
