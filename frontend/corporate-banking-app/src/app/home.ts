import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { IonBadge } from '@ionic/angular/ion-badge';
import { IonCard } from '@ionic/angular/ion-card';
import { IonCardContent } from '@ionic/angular/ion-card-content';
import { IonContent } from '@ionic/angular/ion-content';
import { IonHeader } from '@ionic/angular/ion-header';
import { IonItem } from '@ionic/angular/ion-item';
import { IonLabel } from '@ionic/angular/ion-label';
import { IonList } from '@ionic/angular/ion-list';
import { IonTitle } from '@ionic/angular/ion-title';
import { IonToolbar } from '@ionic/angular/ion-toolbar';
import { finalize } from 'rxjs';
import { apiErrorMessage } from './api-error';
import { PlatformApi, PlatformCapabilities } from './platform-api';

@Component({
  selector: 'app-home',
  imports: [
    RouterLink,
    IonBadge,
    IonCard,
    IonCardContent,
    IonContent,
    IonHeader,
    IonItem,
    IonLabel,
    IonList,
    IonTitle,
    IonToolbar,
  ],
  template: `
    <ion-header
      ><ion-toolbar color="primary"
        ><ion-title>CIB Corporate Banking</ion-title></ion-toolbar
      ></ion-header
    >
    <ion-content class="ion-padding">
      <ion-card
        ><ion-card-content>
          <h1>New CIB foundation</h1>
          <p>This web and mobile-ready shell is a foundation, not a banking application.</p>
          <ion-badge color="warning">No login, payments, or approvals yet</ion-badge>
        </ion-card-content></ion-card
      >
      <ion-card
        ><ion-card-content>
          @if (capabilities(); as status) {
            <p>Service: {{ status.product }} (phase {{ status.phase }})</p>
            <p>
              Identity: {{ status.authenticationEnabled ? 'Enabled' : 'Not enabled' }} · Payments:
              {{ status.paymentsEnabled ? 'Enabled' : 'Not enabled' }} · Approvals:
              {{ status.approvalsEnabled ? 'Enabled' : 'Not enabled' }} · Business audit:
              {{ status.businessAuditEnabled ? 'Enabled' : 'Not enabled' }}
            </p>
          } @else if (error()) {
            <p role="alert">{{ error() }}</p>
            <button type="button" [disabled]="loading()" (click)="loadCapabilities()">
              Retry service status
            </button>
          } @else {
            <p>Checking service status…</p>
          }
        </ion-card-content></ion-card
      >
      <ion-list inset="true">
        <ion-item
          ><ion-label>Identity and entitlements</ion-label
          ><ion-badge color="medium">Planned</ion-badge></ion-item
        >
        <ion-item
          ><ion-label>Maker–checker approvals</ion-label
          ><ion-badge color="medium">Planned</ion-badge></ion-item
        >
        <ion-item
          ><ion-label>Audit evidence</ion-label
          ><ion-badge color="medium">Planned</ion-badge></ion-item
        >
      </ion-list>
      <ion-card
        ><ion-card-content>
          <h2>In-house payment simulation</h2>
          <p>
            Sample Gulf, India and Asia markets. No real funds, bank connections or verified country
            rails.
          </p>
          <a routerLink="/demo">Open the isolated demo</a>
        </ion-card-content></ion-card
      >
    </ion-content>
  `,
})
export class HomePage {
  private readonly api = inject(PlatformApi);
  private readonly destroyRef = inject(DestroyRef);
  readonly capabilities = signal<PlatformCapabilities | null>(null);
  readonly error = signal('');
  readonly loading = signal(false);

  constructor() {
    this.loadCapabilities();
  }

  loadCapabilities(): void {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set('');
    this.api
      .capabilities()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (capabilities) => this.capabilities.set(capabilities),
        error: (error) =>
          this.error.set(
            apiErrorMessage(
              error,
              'Service status unavailable. Banking features remain inaccessible.',
            ),
          ),
      });
  }
}
