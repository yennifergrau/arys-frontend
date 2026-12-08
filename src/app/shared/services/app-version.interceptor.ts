import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { environment } from 'src/environments/environment';
import { UpdateRequiredService } from './update-required.service';

const ARYS_BACKEND_BASES: readonly string[] = Array.from(
  new Set(
    [
      environment.authentication,
      environment.sarys?.url,
      environment.arys?.url,
      environment.meritop?.url,
      environment.user?.url,
    ]
      .filter((u): u is string => typeof u === 'string' && u.length > 0)
      .map((u) => u.replace(/\/+$/, '').toLowerCase())
  )
);

function isArysBackendRequest(url: string): boolean {
  const normalized = (url || '').toLowerCase();
  return ARYS_BACKEND_BASES.some(
    (base) => normalized === base || normalized.startsWith(`${base}/`) || normalized.startsWith(`${base}?`)
  );
}

export const appVersionInterceptor: HttpInterceptorFn = (req, next) => {
  const versionCode = Number(environment.appVersionCode || 0);
  const shouldAttachHeader = versionCode > 0 && isArysBackendRequest(req.url);
  const cloned = shouldAttachHeader
    ? req.clone({
        setHeaders: {
          'X-App-Version-Code': String(versionCode),
        },
      })
    : req;

  const updateRequired = inject(UpdateRequiredService);
  return next(cloned).pipe(
    catchError((err: unknown) => {
      const httpErr = err as HttpErrorResponse;
      if (httpErr?.status === 426) {
        const body: any = httpErr?.error;
        if (body?.error === 'OUTDATED_APP') {
          void updateRequired.present(
            {
              apkUrl: body?.apkUrl,
              playStoreUrl: body?.playStoreUrl,
              appStoreUrl: body?.appStoreUrl,
            },
            body?.message
          );
        }
      }
      return throwError(() => err);
    })
  );
};

