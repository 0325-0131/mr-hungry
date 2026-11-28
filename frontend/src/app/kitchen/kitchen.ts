import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DatePipe, NgClass, NgFor, NgIf } from '@angular/common';
import { Router } from '@angular/router';
import { API_BASE_URL } from '../api-config';

interface KitchenOrderItem {
  product_name: string;
  quantity: number;
}

interface KitchenOrder {
  order_id: number;
  order_number: string;
  status: 'Paid' | 'Preparing';
  created_at: string;
  items: KitchenOrderItem[];
}

@Component({
  selector: 'app-kitchen',
  standalone: true,
  imports: [DatePipe, NgClass, NgFor, NgIf],
  templateUrl: './kitchen.html',
  styleUrl: './kitchen.css',
})
export class KitchenComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly apiBase = API_BASE_URL;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private queueLoading = false;
  private audioContext: AudioContext | null = null;
  private knownPaidOrderIds = new Set<number>();
  private hasLoadedQueue = false;
  busyOrderIds = new Set<number>();

  orders: KitchenOrder[] = [];
  now = Date.now();
  loading = true;
  soundEnabled = false;
  error = '';

  get dashboardReturnTarget(): '/admin' | '/cashier' | null {
    const params = new URLSearchParams(window.location.search);
    const fromAdmin = params.get('from') === 'admin';
    const hasAdminToken = Boolean(localStorage.getItem('mh_admin_token'));
    const hasCashierToken = Boolean(localStorage.getItem('mh_cashier_token'));

    if (fromAdmin || (hasAdminToken && !hasCashierToken)) {
      return '/admin';
    }
    if (hasCashierToken) {
      return '/cashier';
    }
    return null;
  }

  get canReturnToDashboard(): boolean {
    return this.dashboardReturnTarget !== null;
  }

  get dashboardReturnLabel(): string {
    return this.dashboardReturnTarget === '/admin' ? 'Admin Dashboard' : 'Cashier Dashboard';
  }

  ngOnInit(): void {
    void this.loadQueue();
    this.refreshTimer = setInterval(() => void this.loadQueue(), 5000);
    this.clockTimer = setInterval(() => {
      this.now = Date.now();
      this.changeDetector.markForCheck();
    }, 1000);
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.audioContext) void this.audioContext.close();
  }

  waitTime(order: KitchenOrder): string {
    const elapsedSeconds = Math.max(0, Math.floor((this.now - new Date(order.created_at).getTime()) / 1000));
    const minutes = Math.floor(elapsedSeconds / 60);
    const seconds = elapsedSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  waitClass(order: KitchenOrder): string {
    const elapsedMinutes = (this.now - new Date(order.created_at).getTime()) / 60_000;
    if (elapsedMinutes < 5) return 'wait-green';
    if (elapsedMinutes <= 10) return 'wait-amber';
    return 'wait-red';
  }

  async toggleChime(): Promise<void> {
    if (this.soundEnabled) {
      this.soundEnabled = false;
      if (this.audioContext?.state === 'running') await this.audioContext.suspend();
    } else {
      try {
        this.audioContext ??= new AudioContext();
        await this.audioContext.resume();
        this.soundEnabled = true;
      } catch {
        this.error = 'Audio chime is unavailable in this browser.';
      }
    }
    this.changeDetector.markForCheck();
  }

  async advanceOrder(order: KitchenOrder): Promise<void> {
    if (this.busyOrderIds.has(order.order_id)) return;
    this.busyOrderIds.add(order.order_id);
    this.error = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${order.order_id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${this.staffToken()}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not advance this order.');
      await this.loadQueue();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the kitchen service. Check the backend connection.'
        : error instanceof Error ? error.message : 'Could not advance this order.';
    } finally {
      this.busyOrderIds.delete(order.order_id);
      this.changeDetector.markForCheck();
    }
  }

  goBackToDashboard(): void {
    const target = this.dashboardReturnTarget;
    if (target) {
      void this.router.navigate([target]);
    }
  }

  logout(): void {
    localStorage.removeItem('mh_admin_token');
    localStorage.removeItem('mh_cashier_token');
    localStorage.removeItem('mh_cashier_name');
    localStorage.removeItem('mh_kitchen_token');
    void this.router.navigate(['/staff-login']);
  }

  private staffToken(): string {
    return localStorage.getItem('mh_admin_token')
      || localStorage.getItem('mh_cashier_token')
      || localStorage.getItem('mh_kitchen_token')
      || '';
  }

  private async loadQueue(): Promise<void> {
    if (this.queueLoading) return;
    this.queueLoading = true;
    try {
      const response = await fetch(`${this.apiBase}/kitchen/orders`, {
        headers: { Authorization: `Bearer ${this.staffToken()}` },
      });
      if (response.status === 401 || response.status === 403) {
        this.error = 'Your staff session is invalid or does not have kitchen access.';
        this.logout();
        return;
      }
      const orders = await response.json();
      if (!response.ok) throw new Error(orders.message || 'Could not load the kitchen queue.');

      const paidOrderIds = new Set<number>(
        (orders as KitchenOrder[]).filter((order) => order.status === 'Paid').map((order) => order.order_id),
      );
      if (this.hasLoadedQueue && this.soundEnabled) {
        const newPaidOrderArrived = [...paidOrderIds].some((id) => !this.knownPaidOrderIds.has(id));
        if (newPaidOrderArrived) this.playChime();
      }
      this.knownPaidOrderIds = paidOrderIds;
      this.orders = orders as KitchenOrder[];
      this.error = '';
      this.hasLoadedQueue = true;
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the kitchen service. Check the backend connection.'
        : error instanceof Error ? error.message : 'Could not load the kitchen queue.';
    } finally {
      this.loading = false;
      this.queueLoading = false;
      this.changeDetector.markForCheck();
    }
  }

  private playChime(): void {
    if (!this.audioContext || this.audioContext.state !== 'running') return;
    const startTime = this.audioContext.currentTime;
    const oscillator = this.audioContext.createOscillator();
    const volume = this.audioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, startTime);
    volume.gain.setValueAtTime(0.0001, startTime);
    volume.gain.exponentialRampToValueAtTime(0.18, startTime + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.42);
    oscillator.connect(volume);
    volume.connect(this.audioContext.destination);
    oscillator.start(startTime);
    oscillator.stop(startTime + 0.43);
  }
}