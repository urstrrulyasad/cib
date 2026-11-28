import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./home').then((m) => m.HomePage) },
  { path: 'demo', loadComponent: () => import('./demo-payments').then((m) => m.DemoPaymentsPage) },
  { path: '**', redirectTo: '' },
];
