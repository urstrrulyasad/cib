import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { logApplicationFailure } from './app/app-error-handler';

bootstrapApplication(App, appConfig).catch(() => logApplicationFailure('bootstrap_failed'));
