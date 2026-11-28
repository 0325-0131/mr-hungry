
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, tap } from 'rxjs';
import { API_BASE_URL } from './api-config';

export interface LoginResponse {
  message: string;
  token: string;
  user: {
    id: number;
    username: string;
    full_name: string;
    role: string;
  };
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private http = inject(HttpClient);
  private router = inject(Router);

  private api = API_BASE_URL;

  login(username: string, password: string): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(
      `${this.api}/users/login`,
      { username, password, role: 'Admin' }
    ).pipe(
      tap(response => {
        localStorage.setItem('mhk_token', response.token);
        localStorage.setItem('mhk_user', JSON.stringify(response.user));
      })
    );
  }

  get token(): string | null {
    return localStorage.getItem('mhk_token');
  }

  get user(): LoginResponse['user'] | null {
    try {
      return JSON.parse(localStorage.getItem('mhk_user') || 'null');
    } catch {
      return null;
    }
  }

  isAdmin(): boolean {
    return !!this.token && this.user?.role === 'Admin';
  }

  logout(): void {
    localStorage.removeItem('mhk_token');
    localStorage.removeItem('mhk_user');
    this.router.navigate(['/login']);
  }
}
