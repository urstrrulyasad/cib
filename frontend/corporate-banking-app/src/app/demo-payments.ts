import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { IonCard } from '@ionic/angular/ion-card';
import { IonCardContent } from '@ionic/angular/ion-card-content';
import { IonContent } from '@ionic/angular/ion-content';
import { IonHeader } from '@ionic/angular/ion-header';
import { IonTitle } from '@ionic/angular/ion-title';
import { IonToolbar } from '@ionic/angular/ion-toolbar';
import { finalize } from 'rxjs';
import { apiErrorMessage } from './api-error';
import { Catalog, DemoPayment, DemoPaymentApi } from './demo-payment-api';
import { RequestIdentityUnavailableError } from './request-identity';

interface PendingDecision {
  readonly checker: string;
  readonly action: 'APPROVE' | 'REJECT';
}

@Component({
  selector: 'app-demo-payments',
  providers: [DemoPaymentApi],
  imports: [
    FormsModule,
    RouterLink,
    IonCard,
    IonCardContent,
    IonContent,
    IonHeader,
    IonTitle,
    IonToolbar,
  ],
  template: `
    <ion-header
      ><ion-toolbar color="primary"
        ><ion-title>In-house payment simulator</ion-title></ion-toolbar
      ></ion-header
    >
    <ion-content class="ion-padding">
      <p><a routerLink="/">← Back to foundation</a></p>
      <ion-card
        ><ion-card-content>
          <h1>SIMULATION ONLY — NO FUNDS MOVED</h1>
          <p>
            Local demo aliases only. Do not enter real accounts, beneficiaries or personal details.
          </p>
          @if (catalog(); as available) {
            <p>{{ available.notice }}</p>
          } @else if (catalogLoading()) {
            <p>Loading demo markets…</p>
          } @else {
            <p>
              The mock service is unavailable. Start it and the BFF with the mock profile, on a
              developer machine only.
            </p>
            <button type="button" (click)="loadCatalog()">Retry demo catalog</button>
          }
        </ion-card-content></ion-card
      >
      @if (catalog()) {
        <ion-card
          ><ion-card-content>
            <h2>Submit a demo payment</h2>
            <p>Both countries must be in the sample catalog; this is not a real rail selector.</p>
            <fieldset [disabled]="busy() || payment() !== null || submissionStarted()">
              <legend>Demo instruction</legend>
              <p>
                <label
                  >From country
                  <select [(ngModel)]="fromCountry" (ngModelChange)="changeSource()">
                    @for (market of catalog()!.markets; track market.code) {
                      <option [value]="market.code">{{ market.name }} ({{ market.region }})</option>
                    }
                  </select></label
                >
              </p>
              <p>
                <label
                  >To country
                  <select [(ngModel)]="toCountry">
                    @for (market of catalog()!.markets; track market.code) {
                      <option [value]="market.code">{{ market.name }}</option>
                    }
                  </select></label
                >
              </p>
              <p>
                <label
                  >Amount ({{ currency }})
                  <input type="number" min="0.01" max="1000000" step="0.01" [(ngModel)]="amount"
                /></label>
              </p>
              <p>
                <label
                  >Beneficiary demo alias
                  <input maxlength="80" [(ngModel)]="beneficiaryAlias" placeholder="SampleVendor"
                /></label>
              </p>
              <p>
                <label
                  >Maker demo alias
                  <input maxlength="80" [(ngModel)]="maker" placeholder="SampleMaker"
                /></label>
              </p>
            </fieldset>
            <button type="button" [disabled]="busy() || payment() !== null" (click)="submit()">
              Submit to demo checker
            </button>
            @if (submissionStarted() && !payment()) {
              <p>
                Retry keeps the same demo request identity. Do not change details while the outcome
                is uncertain.
              </p>
            }
          </ion-card-content></ion-card
        >
      }
      @if (payment(); as current) {
        <ion-card
          ><ion-card-content>
            <h2>Demo payment {{ current.id }}</h2>
            <p>
              Status: <strong>{{ current.status }}</strong>
            </p>
            <p>
              {{ current.fromCountry }} → {{ current.toCountry }} · {{ current.amount }}
              {{ current.currency }} · {{ current.type }}
            </p>
            <p>
              Maker alias: {{ current.maker }} · Beneficiary alias: {{ current.beneficiaryAlias }}
            </p>
            @if (current.status === 'AWAITING_DEMO_CHECKER') {
              <p>
                <label
                  >Checker demo alias
                  <input
                    maxlength="80"
                    [(ngModel)]="checker"
                    [disabled]="busy() || pendingDecision() !== null"
                    placeholder="SampleChecker"
                /></label>
              </p>
              <button
                type="button"
                [disabled]="
                  busy() || (pendingDecision() !== null && pendingDecision()!.action !== 'APPROVE')
                "
                (click)="decide('APPROVE')"
              >
                Simulate approval
              </button>
              <button
                type="button"
                [disabled]="
                  busy() || (pendingDecision() !== null && pendingDecision()!.action !== 'REJECT')
                "
                (click)="decide('REJECT')"
              >
                Simulate rejection
              </button>
              @if (pendingDecision()) {
                <p>
                  The decision outcome is not yet confirmed. Retry the same decision or refresh its
                  status; the checker and action stay locked to avoid a conflicting command.
                </p>
                <button type="button" [disabled]="busy()" (click)="refreshPayment()">
                  Refresh demo payment status
                </button>
              }
            } @else {
              <p>
                Checker alias: {{ current.checker }}. No real authorization or posting occurred.
              </p>
              <button type="button" [disabled]="busy()" (click)="newPayment()">
                Start another demo payment
              </button>
            }
          </ion-card-content></ion-card
        >
      }
      @if (error()) {
        <p role="alert">{{ error() }}</p>
      }
    </ion-content>
  `,
})
export class DemoPaymentsPage {
  private readonly api = inject(DemoPaymentApi);
  private readonly destroyRef = inject(DestroyRef);
  readonly catalog = signal<Catalog | null>(null);
  readonly payment = signal<DemoPayment | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly catalogLoading = signal(false);
  readonly submissionStarted = signal(false);
  readonly pendingDecision = signal<PendingDecision | null>(null);
  fromCountry = 'AE';
  toCountry = 'IN';
  currency = 'AED';
  amount = 100;
  beneficiaryAlias = 'SampleVendor';
  maker = 'SampleMaker';
  checker = 'SampleChecker';

  constructor() {
    this.loadCatalog();
  }

  loadCatalog(): void {
    if (this.catalogLoading() || this.busy()) return;
    this.catalogLoading.set(true);
    this.error.set('');
    this.api
      .catalog()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.catalogLoading.set(false)),
      )
      .subscribe({
        next: (catalog) => this.catalog.set(catalog),
        error: (error) =>
          this.error.set(
            apiErrorMessage(
              error,
              'In-house simulator is off or unavailable. No business payment API is enabled.',
            ),
          ),
      });
  }

  changeSource(): void {
    const selected = this.catalog()?.markets.find((market) => market.code === this.fromCountry);
    if (selected) this.currency = selected.currency;
  }

  submit(): void {
    if (this.busy() || this.payment() || !this.catalog()) return;
    this.error.set('');
    if (
      !Number.isFinite(this.amount) ||
      this.amount <= 0 ||
      this.amount > 1000000 ||
      Math.abs(this.amount * 100 - Math.round(this.amount * 100)) > 0.000001 ||
      !/^[a-zA-Z0-9 _-]{1,80}$/.test(this.maker) ||
      !this.maker.trim() ||
      !/^[a-zA-Z0-9 _-]{1,80}$/.test(this.beneficiaryAlias) ||
      !this.beneficiaryAlias.trim()
    ) {
      this.error.set(
        'Enter a positive demo amount up to 1,000,000 with at most two decimals and valid demo aliases.',
      );
      return;
    }
    this.busy.set(true);
    this.submissionStarted.set(true);
    const type = this.fromCountry === this.toCountry ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER';
    this.api
      .submit({
        fromCountry: this.fromCountry,
        toCountry: this.toCountry,
        type,
        currency: this.currency,
        amount: this.amount,
        beneficiaryAlias: this.beneficiaryAlias,
        maker: this.maker,
      })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (payment) => this.payment.set(payment),
        error: (error) => {
          this.error.set(this.message(error));
          if (this.rejectedBeforeProcessing(error)) this.submissionStarted.set(false);
        },
      });
  }

  decide(action: 'APPROVE' | 'REJECT'): void {
    const payment = this.payment();
    if (!payment || payment.status !== 'AWAITING_DEMO_CHECKER' || this.busy()) return;
    const pending = this.pendingDecision();
    if (pending && pending.action !== action) return;
    const decision = pending ?? { checker: this.checker.trim(), action };
    this.error.set('');
    if (!/^[a-zA-Z0-9 _-]{1,80}$/.test(decision.checker)) {
      this.error.set('Enter a valid checker demo alias.');
      return;
    }
    this.busy.set(true);
    this.pendingDecision.set(decision);
    this.api
      .decide(payment.id, decision.checker, decision.action)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (updated) => {
          this.payment.set(updated);
          this.pendingDecision.set(null);
        },
        error: (error) => {
          this.error.set(this.message(error));
          if (
            this.rejectedBeforeProcessing(error) ||
            (error instanceof HttpErrorResponse &&
              error.status === 409 &&
              decision.checker.toLowerCase() === payment.maker.toLowerCase())
          ) {
            this.pendingDecision.set(null);
          }
        },
      });
  }

  refreshPayment(): void {
    const payment = this.payment();
    if (!payment || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.api
      .payment(payment.id)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (updated) => {
          this.payment.set(updated);
          // A pending read does not prove a previously dispatched command cannot still complete.
          if (updated.status !== 'AWAITING_DEMO_CHECKER') this.pendingDecision.set(null);
        },
        error: (error) => this.error.set(this.message(error)),
      });
  }

  newPayment(): void {
    const payment = this.payment();
    if (
      this.busy() ||
      !payment ||
      payment.status === 'AWAITING_DEMO_CHECKER' ||
      this.pendingDecision()
    ) {
      return;
    }
    this.api.newSubmission();
    this.payment.set(null);
    this.submissionStarted.set(false);
    this.error.set('');
  }

  private message(error: unknown): string {
    return apiErrorMessage(
      error,
      'Demo request could not be confirmed. Retry the same instruction to recover its outcome.',
    );
  }

  private rejectedBeforeProcessing(error: unknown): boolean {
    return (
      error instanceof RequestIdentityUnavailableError ||
      (error instanceof HttpErrorResponse && [400, 413, 415].includes(error.status))
    );
  }
}
