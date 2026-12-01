import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { API_BASE_URL } from '../api-config';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class LoginComponent {
  private readonly router = inject(Router);

  continueAsCustomer(): void {
    void this.router.navigate(['/customer']);
  }

  loginAsStaff(): void {
    void this.router.navigate(['/staff-login']);
  }
}

@Component({
  selector: 'app-staff-login',
  standalone: true,
  imports: [FormsModule, NgIf, RouterLink],
  templateUrl: './staff-login.html',
  styleUrl: './login.css',
})
export class StaffLoginComponent {
  private readonly router = inject(Router);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly apiBase = API_BASE_URL;

  username = '';
  password = '';
  showPassword = false;
  error = '';
  loading = false;

  togglePassword(): void {
    this.showPassword = !this.showPassword;
  }

  async login(): Promise<void> {
    this.error = '';
    this.loading = true;
    try {
      const response = await fetch(`${this.apiBase}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: this.username.trim(), password: this.password }),
      });
      const result = await response.json();
      if (!response.ok || !result.token) {
        this.error = result.message || 'Unable to log in. Check your username and password.';
        return;
      }

      if (result.user?.role === 'Admin') {
        localStorage.removeItem('mh_cashier_token');
        localStorage.removeItem('mh_kitchen_token');
        localStorage.setItem('mh_staff_role', 'admin');
        localStorage.setItem('mh_admin_token', result.token);
        await this.router.navigate(['/admin']);
      } else if (result.user?.role === 'Cashier') {
        localStorage.removeItem('mh_admin_token');
        localStorage.removeItem('mh_kitchen_token');
        localStorage.setItem('mh_staff_role', 'cashier');
        localStorage.setItem('mh_cashier_token', result.token);
        localStorage.setItem('mh_cashier_name', result.user.full_name || result.user.username);
        await this.router.navigate(['/cashier']);
      } else if (result.user?.role === 'Kitchen') {
        localStorage.removeItem('mh_admin_token');
        localStorage.removeItem('mh_cashier_token');
        localStorage.setItem('mh_staff_role', 'kitchen');
        localStorage.setItem('mh_kitchen_token', result.token);
        localStorage.setItem('mh_cashier_name', result.user.full_name || result.user.username);
        await this.router.navigate(['/kitchen']);
      } else {
        this.error = 'This account does not have staff access.';
      }
    } catch {
      this.error = 'Cannot reach the server. Make sure the backend is running.';
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }
}