import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DatePipe, NgFor, NgIf } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import QRCode from 'qrcode';
import { API_BASE_URL } from '../../api-config';

interface CustomerOrderStatus {
  order_id: number;
  order_number: string;
  dining_option?: 'Dine In' | 'Takeout';
  status: string;
  payment_status: 'Unpaid' | 'Paid';
  created_at: string;
  customer_phone?: string | null;
  points_earned?: number;
  points_redeemed?: number;
  current_points_balance?: number | string | null;
}

interface OrderStage {
  status: string;
  title: string;
  description: string;
}

const ACTIVE_ORDER_STORAGE_KEY = 'mh_active_order';

@Component({
  selector: 'app-customer-order-status',
  standalone: true,
  imports: [DatePipe, NgFor, NgIf, RouterLink],
  templateUrl: './order-status.html',
  styleUrl: './order-status.css',
})
export class CustomerOrderStatusComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly apiBase = API_BASE_URL;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  readonly steps: OrderStage[] = [
    {
      status: 'Pending Payment',
      title: 'Order Placed (Pay at Counter)',
      description: 'Show your queue/order number at the counter and pay before preparation starts.',
    },
    {
      status: 'Paid',
      title: 'Payment Confirmed',
      description: 'Your payment is confirmed. The kitchen can now start your order.',
    },
    {
      status: 'Preparing',
      title: 'Preparing',
      description: 'The kitchen is preparing your food.',
    },
    {
      status: 'Ready for Pickup',
      title: 'Ready for Pickup',
      description: 'Your order is ready at the counter.',
    },
    {
      status: 'Completed',
      title: 'Completed',
      description: 'Your order has been picked up.',
    },
  ];
  order: CustomerOrderStatus | null = null;
  qrCode = '';
  error = '';
  loading = true;

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id') || '';
    void this.verifyPendingOnlinePayment(id).then(() => this.loadStatus(id));
  }

  ngOnDestroy(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
  }

  isComplete(stageStatus: string): boolean {
    if (!this.order) return false;
    const currentIndex = this.steps.findIndex((step) => step.status === this.order?.status);
    const stageIndex = this.steps.findIndex((step) => step.status === stageStatus);
    return currentIndex >= 0 && stageIndex <= currentIndex;
  }

  private syncActiveOrderStorage(order: CustomerOrderStatus): void {
    try {
      if (['Completed', 'Cancelled'].includes(order.status)) {
        localStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
        return;
      }

      const raw = localStorage.getItem(ACTIVE_ORDER_STORAGE_KEY);
      const existing = raw ? JSON.parse(raw) : {};
      localStorage.setItem(
        ACTIVE_ORDER_STORAGE_KEY,
        JSON.stringify({
          order_id: order.order_id,
          order_number: order.order_number,
          dining_option: order.dining_option || existing.dining_option || 'Dine In',
          payment_choice: order.payment_status === 'Paid' ? 'Online' : (existing.payment_choice || 'Cash'),
          saved_at: existing.saved_at || Date.now(),
        })
      );
    } catch {
      // Ignore storage errors in private browsing
    }
  }

  private async buildOrderQr(code: string): Promise<string> {
    try {
      const qrModule = (QRCode as unknown as { default?: typeof QRCode }).default || QRCode;
      return await qrModule.toDataURL(code, {
        width: 210,
        margin: 1,
        color: { dark: '#17231f', light: '#ffffff' },
      });
    } catch {
      return `https://api.qrserver.com/v1/create-qr-code/?size=210x210&data=${encodeURIComponent(code)}`;
    }
  }

  private async verifyPendingOnlinePayment(id: string): Promise<void> {
    const storageKey = `mh_xendit_invoice_${id}`;
    const invoiceId = sessionStorage.getItem(storageKey);
    if (!invoiceId) return;

    try {
      const res = await fetch(`${this.apiBase}/orders/${encodeURIComponent(id)}/online-verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoice_id: invoiceId }),
      });
      const data = await res.json();
      if (res.ok && data.paid) {
        sessionStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore transient network errors; polling will continue
    }
  }

  private async loadStatus(id: string): Promise<void> {
    try {
      const response = await fetch(`${this.apiBase}/orders/${encodeURIComponent(id)}/status`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not load this order.');
      const rawOrder = result as CustomerOrderStatus;
      this.order = {
        ...rawOrder,
        dining_option: rawOrder.dining_option === 'Takeout' ? 'Takeout' : 'Dine In',
      };
      this.syncActiveOrderStorage(this.order);
      if (!this.qrCode && this.order.order_number) {
        this.qrCode = await this.buildOrderQr(this.order.order_number);
      }
      this.error = '';
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Please try again shortly.'
        : error instanceof Error ? error.message : 'Could not load this order.';
    } finally {
      this.loading = false;
      this.changeDetector.detectChanges();
      if (this.order && !['Completed', 'Cancelled'].includes(this.order.status)) {
        this.pollTimer = setTimeout(() => void this.loadStatus(id), 5000);
      }
    }
  }
}