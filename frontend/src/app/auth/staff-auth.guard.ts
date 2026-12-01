import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';

export function isJwtExpired(token: string): boolean {
  try {
    const payload = token.split('.')[1];
    if (!payload) return false;
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof decoded.exp === 'number' && decoded.exp <= Date.now() / 1000;
  } catch {
    return false;
  }
}

function getUnexpiredToken(key: string): string | null {
  const token = localStorage.getItem(key);
  if (token && isJwtExpired(token)) {
    localStorage.removeItem(key);
    return null;
  }
  return token;
}

export const adminAuthGuard: CanActivateFn = () => {
  const router = inject(Router);
  const token = getUnexpiredToken('mh_admin_token');
  if (token) return true;
  if (localStorage.getItem('mh_staff_role') === 'admin') {
    localStorage.removeItem('mh_staff_role');
  }
  return router.createUrlTree(['/login']);
};

export const kitchenAuthGuard: CanActivateFn = () => {
  const router = inject(Router);
  const hasStaffToken = [
    getUnexpiredToken('mh_admin_token'),
    getUnexpiredToken('mh_cashier_token'),
    getUnexpiredToken('mh_kitchen_token'),
  ].some(Boolean);
  if (hasStaffToken) return true;
  localStorage.removeItem('mh_staff_role');
  return router.createUrlTree(['/staff-login']);
};
