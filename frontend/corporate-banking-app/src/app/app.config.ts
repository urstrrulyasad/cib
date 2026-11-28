import { ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideIonicAngular } from '@ionic/angular/provide';
import { routes } from './app.routes';
import { apiCorrelationInterceptor } from './api-correlation-interceptor';
import { AppErrorHandler } from './app-error-handler';

export const appConfig: ApplicationConfig = {
  providers: [
    { provide: ErrorHandler, useClass: AppErrorHandler },
    provideBrowserGlobalErrorListeners(),
    provideIonicAngular(),
    provideHttpClient(withInterceptors([apiCorrelationInterceptor])),
    provideRouter(routes),
  ],
};
