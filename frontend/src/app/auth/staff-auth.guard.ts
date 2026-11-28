import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';

export const adminAuthGuard: CanActivateFn = () => {
  const router = inject(Router);
  return localStorage.getItem('mh_admin_token')
    ? true
    : router.createUrlTree(['/login']);
};

export const kitchenAuthGuard: CanActivateFn = () => {
  const router = inject(Router);
  return localStorage.getItem('mh_admin_token')
    || localStorage.getItem('mh_cashier_token')
    || localStorage.getItem('mh_kitchen_token')
    ? true
    : router.createUrlTree(['/staff-login']);
};
