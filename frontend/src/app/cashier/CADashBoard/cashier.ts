import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';import { CurrencyPipe, DatePipe, NgFor, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';
import QRCode from 'qrcode';
import { API_BASE_URL } from '../../api-config';


interface OrderItem {
  order_item_id?: number;
  product_id?: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  redeemed_qty?: number;
}

interface OrderRecord {
  order_id: number;
  order_number: string;
  dining_option: 'Dine In' | 'Takeout';
  subtotal: number;
  discount_type: string;
  discount_amount: number;
  total_amount: number;
  status: string;
  payment_status: 'Unpaid' | 'Paid';
  paid_at: string | null;
  created_at: string;
  customer_phone?: string | null;
  points_earned?: number;
  points_redeemed?: number;
}

interface OrderSummary {
  order_id: number;
  order_number: string;
  dining_option: 'Dine In' | 'Takeout';
  total_amount: number;
  status: string;
  payment_status: 'Unpaid' | 'Paid';
  created_at: string;
}

interface CashierMenuItem {
  product_id: number;
  product_name: string;
  price?: number;
  is_available: boolean | number;
  is_archived?: boolean | number;
}

@Component({
  selector: 'app-cashier',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, FormsModule, NgFor, NgIf],
  templateUrl: './cashier.html',
  styleUrl: './cashier.css',
})
export class CashierComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly apiBase = API_BASE_URL;
  private readonly qrReader = new BrowserMultiFormatReader();
  private scannerControls: IScannerControls | null = null;
  private scannerStarting = false;
  private ordersRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private gcashPollTimer: ReturnType<typeof setInterval> | null = null;
  private verifiedOrderIds = new Set<number>();

  @ViewChild('scannerVideo') private scannerVideo?: ElementRef<HTMLVideoElement>;
  @ViewChild('lookupSection') private lookupSection?: ElementRef<HTMLElement>;
  @ViewChild('orderDetailsSection') private orderDetailsSection?: ElementRef<HTMLElement>;
  @ViewChild('ordersListSection') private ordersListSection?: ElementRef<HTMLElement>;
  @ViewChild('menuControlSection') private menuControlSection?: ElementRef<HTMLElement>;

  cashierName = localStorage.getItem('mh_cashier_name') || 'Cashier';
  activeNav: 'lookup' | 'orders' | 'menu' = 'lookup';
  identifier = '';
  order: OrderRecord | null = null;
  items: OrderItem[] = [];
  ordersList: OrderSummary[] = [];
  ordersListError = '';
  orderFilter: 'ALL' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED' = 'ALL';
  ordersPage = 1;
  readonly ordersPageSize = 10;
  busyListOrderIds = new Set<number>();
  menuAvailability: CashierMenuItem[] = [];
  menuError = '';
  paymentMethod: 'Cash' | 'GCash' = 'Cash';
  amountPaid = '';
  discountSelection: 'None' | 'Student / Senior / PWD (20%)' | 'Fixed Amount' | 'Percentage' = 'None';
  discountCustomValue = '';
  discountSaving = false;
  diningUpdating = false;
  selectedAddProductId = '';
  selectedAddQty = 1;
  itemUpdating = false;
  gcashCheckoutUrl = '';
  gcashInvoiceId = '';
  gcashQrCode = '';
  gcashPolling = false;
  message = '';
  error = '';
  scannerError = '';
  scannerOpen = false;
  scannerLoading = false;
  cameraFacingMode: 'environment' | 'user' = 'environment';
  loading = false;
  showScrollTop = false;

  @HostListener('window:scroll')
  onWindowScroll(): void {
    this.showScrollTop = window.scrollY > 240;
  }

  scrollToTop(): void {
    this.activeNav = 'lookup';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  get canEditOrderItems(): boolean {
    return Boolean(
      this.order &&
      this.order.status === 'Pending Payment' &&
      this.order.payment_status === 'Unpaid'
    );
  }

  get availableProductsForOrder(): CashierMenuItem[] {
    return this.menuAvailability.filter((item) => !item.is_archived && Boolean(item.is_available));
  }

  get activeMenuAvailability(): CashierMenuItem[] {
    return this.menuAvailability.filter((item) => !item.is_archived);
  }

  get pendingOrdersCount(): number {
    return this.ordersList.filter((o) => o.status !== 'Completed' && o.status !== 'Cancelled').length;
  }

  get cancelledOrdersCount(): number {
    return this.ordersList.filter((o) => o.status === 'Cancelled').length;
  }

  get filteredOrders(): OrderSummary[] {
    if (this.orderFilter === 'COMPLETED') {
      return this.ordersList.filter((o) => o.status === 'Completed');
    }
    if (this.orderFilter === 'ACTIVE') {
      return this.ordersList.filter((o) => o.status !== 'Completed' && o.status !== 'Cancelled');
    }
    if (this.orderFilter === 'CANCELLED') {
      return this.ordersList.filter((o) => o.status === 'Cancelled');
    }
    return this.ordersList;
  }

  get totalOrdersPages(): number {
    return Math.max(1, Math.ceil(this.filteredOrders.length / this.ordersPageSize));
  }

  get currentOrdersPage(): number {
    return Math.min(Math.max(1, this.ordersPage), this.totalOrdersPages);
  }

  get paginatedOrders(): OrderSummary[] {
    const start = (this.currentOrdersPage - 1) * this.ordersPageSize;
    return this.filteredOrders.slice(start, start + this.ordersPageSize);
  }

  get ordersRangeStart(): number {
    return this.filteredOrders.length ? (this.currentOrdersPage - 1) * this.ordersPageSize + 1 : 0;
  }

  get ordersRangeEnd(): number {
    return Math.min(this.currentOrdersPage * this.ordersPageSize, this.filteredOrders.length);
  }

  get ordersPageNumbers(): number[] {
    const total = this.totalOrdersPages;
    const current = this.currentOrdersPage;
    const maxButtons = 5;
    let start = Math.max(1, current - Math.floor(maxButtons / 2));
    const end = Math.min(total, start + maxButtons - 1);
    start = Math.max(1, end - maxButtons + 1);
    const pages: number[] = [];
    for (let p = start; p <= end; p++) pages.push(p);
    return pages;
  }

  setOrderFilter(filter: 'ALL' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED'): void {
    this.orderFilter = filter;
    this.ordersPage = 1;
  }

  goToOrdersPage(page: number): void {
    if (page < 1 || page > this.totalOrdersPages) return;
    this.ordersPage = page;
  }

  get changeAmount(): number {
    return Math.max(0, Number(this.amountPaid || 0) - Number(this.order?.total_amount || 0));
  }

  ngOnInit(): void {
    if (!localStorage.getItem('mh_cashier_token')) {
      void this.router.navigate(['/login']);
      return;
    }
    void this.loadMenuAvailability();
    void this.loadOrdersList();
    this.ordersRefreshTimer = setInterval(() => void this.loadOrdersList(), 10000);
  }

  ngOnDestroy(): void {
    this.stopQrScanner();
    this.resetGcashSession();
    if (this.ordersRefreshTimer) clearInterval(this.ordersRefreshTimer);
  }

  navigateToSection(section: 'lookup' | 'orders' | 'menu', openScanner = false): void {
    this.activeNav = section;
    const target =
      section === 'lookup'
        ? this.lookupSection
        : section === 'orders'
          ? this.ordersListSection
          : this.menuControlSection;

    target?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (openScanner && !this.scannerOpen) {
      void this.startQrScanner();
    }
  }

  async loadOrdersList(): Promise<void> {
    this.ordersListError = '';
    try {
      const response = await fetch(`${this.apiBase}/cashier/orders`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not load orders list.');

      this.ordersList = (Array.isArray(result) ? result : [])
        .map((o: OrderSummary) => ({
          ...o,
          dining_option: (o.dining_option === 'Takeout' ? 'Takeout' : 'Dine In') as 'Dine In' | 'Takeout',
        }))
        .filter(
          (o: OrderSummary) => o.status !== 'Pending Payment' || this.verifiedOrderIds.has(o.order_id),
        );

      if (this.ordersPage > this.totalOrdersPages) {
        this.ordersPage = this.totalOrdersPages;
      }
    } catch (error) {
      this.ordersListError = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running.'
        : error instanceof Error ? error.message : 'Could not load orders list.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  async quickAdvanceOrder(item: OrderSummary): Promise<void> {
    if (this.busyListOrderIds.has(item.order_id)) return;
    this.busyListOrderIds.add(item.order_id);
    this.ordersListError = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${item.order_id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to update order status.');

      if (this.order?.order_id === item.order_id) {
        this.order = { ...this.order, status: result.status };
      }
      await this.loadOrdersList();
    } catch (error) {
      this.ordersListError = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running.'
        : error instanceof Error ? error.message : 'Unable to update order status.';
    } finally {
      this.busyListOrderIds.delete(item.order_id);
      this.changeDetector.markForCheck();
    }
  }

  async toggleQrScanner(): Promise<void> {
    if (this.scannerOpen) {
      this.stopQrScanner();
      return;
    }
    await this.startQrScanner();
  }

  async switchCamera(): Promise<void> {
    if (!this.scannerOpen || this.scannerStarting) return;
    this.cameraFacingMode = this.cameraFacingMode === 'environment' ? 'user' : 'environment';
    this.stopQrScanner();
    await this.startQrScanner();
  }

  private async startQrScanner(): Promise<void> {
    if (this.scannerStarting) return;
    this.scannerStarting = true;
    this.scannerLoading = true;
    this.scannerOpen = true;
    this.scannerError = '';
    this.changeDetector.markForCheck();

    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Live scanning requires HTTPS on a phone or localhost on this device.');
      }

      const video = this.scannerVideo?.nativeElement;
      if (!video) throw new Error('The camera preview is unavailable. Refresh the cashier page and try again.');

      const controls = await this.qrReader.decodeFromConstraints(
        { video: { facingMode: { ideal: this.cameraFacingMode } } },
        video,
        (result) => {
          if (!result || !this.scannerOpen) return;
          const code = result.getText().trim();
          if (!code) return;
          this.identifier = code;
          this.scannerError = '';
          this.stopQrScanner();
          void this.lookupOrder(code);
        },
      );

      if (this.scannerOpen) {
        this.scannerControls = controls;
      } else {
        controls.stop();
      }
    } catch (error) {
      this.stopQrScanner();
      this.scannerError = error instanceof Error
        ? error.message
        : 'Could not start the camera. Check camera permission or scan a QR photo instead.';
    } finally {
      this.scannerStarting = false;
      this.scannerLoading = false;
      this.changeDetector.markForCheck();
    }
  }

  private stopQrScanner(): void {
    this.scannerControls?.stop();
    this.scannerControls = null;
    const video = this.scannerVideo?.nativeElement;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    this.scannerOpen = false;
  }

  async lookupOrder(identifier = this.identifier, scrollToOrder = false): Promise<void> {
    const code = identifier.trim();
    if (!code) {
      this.error = 'Enter an order number first.';
      return;
    }
    this.stopQrScanner();
    this.resetGcashSession();
    this.loading = true;
    this.error = '';
    this.message = '';
    this.order = null;
    this.items = [];
    try {
      const response = await fetch(`${this.apiBase}/orders/${encodeURIComponent(code)}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Order not found.');
      this.order = {
        ...result.order,
        dining_option: result.order.dining_option === 'Takeout' ? 'Takeout' : 'Dine In',
      };
      this.items = result.items;
      this.identifier = result.order.order_number;
      this.amountPaid = result.order.total_amount.toString();
      this.selectedAddProductId = '';
      this.selectedAddQty = 1;
      this.verifiedOrderIds.add(result.order.order_id);
      this.syncDiscountControls(result.order);
      this.activeNav = 'lookup';
      this.changeDetector.detectChanges();
      void this.loadOrdersList();

      if (scrollToOrder) {
        this.orderDetailsSection?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to retrieve this order.';
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  async addOrderItem(): Promise<void> {
    if (!this.canEditOrderItems || !this.selectedAddProductId || this.itemUpdating) return;
    await this.mutateOrderItem({
      action: 'add',
      product_id: Number(this.selectedAddProductId),
      quantity: Math.max(1, Math.floor(Number(this.selectedAddQty) || 1)),
    });
    this.selectedAddQty = 1;
  }

  async changeItemQuantity(item: OrderItem, delta: number): Promise<void> {
    if (!this.canEditOrderItems || this.itemUpdating) return;
    const nextQty = Number(item.quantity) + delta;
    if (nextQty <= 0) {
      await this.voidOrderItem(item);
      return;
    }
    await this.mutateOrderItem({
      action: 'update',
      order_item_id: item.order_item_id,
      product_id: item.product_id,
      quantity: nextQty,
    });
  }

  async voidOrderItem(item: OrderItem): Promise<void> {
    if (!this.canEditOrderItems || !this.order || this.itemUpdating) return;
    if (this.items.length <= 1) {
      this.error = 'Cannot void the only item in the order. Use "Cancel" instead.';
      return;
    }
    if (!window.confirm(`Void ${item.quantity}x ${item.product_name} from ${this.order.order_number}?`)) {
      return;
    }
    await this.mutateOrderItem({
      action: 'remove',
      order_item_id: item.order_item_id,
      product_id: item.product_id,
    });
  }

  private async mutateOrderItem(payload: Record<string, unknown>): Promise<void> {
    if (!this.order || !this.canEditOrderItems) return;
    this.resetGcashSession();
    this.itemUpdating = true;
    this.error = '';
    this.message = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/items`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to update order items.');

      this.order = {
        ...result.order,
        dining_option: result.order.dining_option === 'Takeout' ? 'Takeout' : 'Dine In',
      };
      this.items = result.items;
      if (this.order?.status === 'Pending Payment') {
        this.amountPaid = Number(this.order.total_amount).toFixed(2);
      }
      this.message = 'Order items updated.';
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running.'
        : error instanceof Error ? error.message : 'Unable to update order items.';
    } finally {
      this.itemUpdating = false;
      this.changeDetector.markForCheck();
    }
  }

  private async buildCheckoutQr(url: string): Promise<string> {
    try {
      const qrModule = (QRCode as unknown as { default?: typeof QRCode }).default || QRCode;
      return await qrModule.toDataURL(url, {
        width: 220,
        margin: 1,
        color: { dark: '#17231f', light: '#ffffff' },
      });
    } catch {
      return `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(url)}`;
    }
  }

  async startGcashOnlinePayment(): Promise<void> {
    if (!this.order || this.gcashPolling) return;
    this.error = '';
    this.message = '';
    this.discountSaving = true;
    this.changeDetector.detectChanges();

    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/gcash-checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not start GCash payment.');

      this.gcashInvoiceId = result.invoice_id;
      this.gcashCheckoutUrl = result.checkout_url;
      this.gcashQrCode = await this.buildCheckoutQr(result.checkout_url);
      this.message = 'Ask the customer to scan the QR code below with their phone to pay via GCash / Card.';
      this.beginGcashPolling();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not start GCash payment.';
    } finally {
      this.discountSaving = false;
      this.changeDetector.detectChanges();
    }
  }

  private beginGcashPolling(): void {
    this.stopGcashPolling();
    this.gcashPolling = true;
    this.gcashPollTimer = setInterval(() => void this.checkGcashPaymentStatus(), 3000);
  }

  private stopGcashPolling(): void {
    if (this.gcashPollTimer) {
      clearInterval(this.gcashPollTimer);
      this.gcashPollTimer = null;
    }
    this.gcashPolling = false;
  }

  private resetGcashSession(): void {
    this.stopGcashPolling();
    this.gcashCheckoutUrl = '';
    this.gcashInvoiceId = '';
    this.gcashQrCode = '';
  }

  async checkGcashPaymentStatus(): Promise<void> {
    if (!this.order || !this.gcashInvoiceId) return;
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/gcash-verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify({ invoice_id: this.gcashInvoiceId }),
      });
      const result = await response.json();
      if (response.ok && result.paid) {
        this.resetGcashSession();
        this.order = {
          ...this.order,
          status: result.status,
          payment_status: result.payment_status,
          paid_at: result.paid_at,
        };
        this.message = `Online payment confirmed (${result.reference}).`;
        void this.loadOrdersList();
        this.changeDetector.detectChanges();
      }
    } catch {
      // Keep polling silently on transient network hiccups
    }
  }

  async processPayment(): Promise<void> {
    if (!this.order) return;
    this.error = '';
    this.message = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify({ payment_method: this.paymentMethod, amount_paid: Number(this.amountPaid) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to complete payment.');
      this.order = {
        ...this.order,
        status: result.status,
        payment_status: result.payment_status,
        paid_at: result.paid_at,
      };
      this.message = `Payment confirmed. Change due: ₱${Number(result.change_amount).toFixed(2)}.`;
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the payment service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to complete payment.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  private syncDiscountControls(order: OrderRecord): void {
    const percentageMatch = /^Percentage \(([\d.]+)%\)$/.exec(order.discount_type);
    if (percentageMatch) {
      this.discountSelection = 'Percentage';
      this.discountCustomValue = percentageMatch[1];
    } else if (order.discount_type === 'Fixed Amount') {
      this.discountSelection = 'Fixed Amount';
      this.discountCustomValue = Number(order.discount_amount).toFixed(2);
    } else if (order.discount_type === 'Student / Senior / PWD (20%)') {
      this.discountSelection = 'Student / Senior / PWD (20%)';
      this.discountCustomValue = '';
    } else {
      this.discountSelection = 'None';
      this.discountCustomValue = '';
    }
  }

  async applyDiscount(): Promise<void> {
    if (!this.order || this.order.status !== 'Pending Payment' || this.order.payment_status !== 'Unpaid') return;
    this.resetGcashSession();
    this.error = '';
    this.message = '';
    this.discountSaving = true;
    try {
      const needsValue = this.discountSelection === 'Fixed Amount' || this.discountSelection === 'Percentage';
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/discount`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify({
          discount_type: this.discountSelection,
          discount_value: needsValue ? Number(this.discountCustomValue) : 0,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to apply discount.');
      this.order = {
        ...this.order,
        subtotal: Number(result.subtotal),
        discount_type: result.discount_type,
        discount_amount: Number(result.discount_amount),
        total_amount: Number(result.total_amount),
      };
      this.amountPaid = this.order.total_amount.toFixed(2);
      this.syncDiscountControls(this.order);
      this.message = 'Discount applied. Confirm payment for the updated amount due.';
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to apply discount.';
    } finally {
      this.discountSaving = false;
      this.changeDetector.markForCheck();
    }
  }

  async setDiningOption(nextOption: 'Dine In' | 'Takeout'): Promise<void> {
    if (
      !this.order ||
      this.order.status !== 'Pending Payment' ||
      this.order.payment_status !== 'Unpaid' ||
      this.diningUpdating ||
      this.order.dining_option === nextOption
    ) {
      return;
    }

    this.diningUpdating = true;
    this.error = '';
    this.message = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/dining-option`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify({ dining_option: nextOption }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to update dining option.');

      const updatedOption: 'Dine In' | 'Takeout' =
        result.dining_option === 'Takeout' ? 'Takeout' : 'Dine In';
      this.order = { ...this.order, dining_option: updatedOption };
      this.ordersList = this.ordersList.map((entry) =>
        entry.order_id === this.order?.order_id ? { ...entry, dining_option: updatedOption } : entry,
      );
      this.message = `Dining option updated to ${updatedOption === 'Takeout' ? 'Takeout' : 'Dine-In'}.`;
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to update dining option.';
    } finally {
      this.diningUpdating = false;
      this.changeDetector.markForCheck();
    }
  }

  async advanceOrderStatus(): Promise<void> {
    if (!this.order) return;
    this.error = '';
    this.message = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to update order status.');
      this.order = { ...this.order, status: result.status };
      this.message = `Order moved to ${result.status}.`;
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to update order status.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  async cancelOrder(): Promise<void> {
    if (!this.order || this.order.status !== 'Pending Payment' || this.order.payment_status !== 'Unpaid') {
      return;
    }

    this.resetGcashSession();
    this.error = '';
    this.message = '';
    try {
      const response = await fetch(`${this.apiBase}/orders/${this.order.order_id}/cancel`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to cancel this order.');
      this.order = { ...this.order, status: result.status };
      this.message = 'Unpaid order cancelled.';
      void this.loadOrdersList();
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the order service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Unable to cancel this order.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  async loadMenuAvailability(): Promise<void> {
    this.menuError = '';
    try {
      const response = await fetch(`${this.apiBase}/cashier/products`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not load menu availability.');
      this.menuAvailability = result;
    } catch (error) {
      this.menuError = error instanceof TypeError
        ? 'Cannot reach the menu service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Could not load menu availability.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  async toggleMenuAvailability(item: CashierMenuItem): Promise<void> {
    this.menuError = '';
    const isAvailable = !item.is_available;
    try {
      const response = await fetch(`${this.apiBase}/products/${item.product_id}/availability`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('mh_cashier_token') || ''}`,
        },
        body: JSON.stringify({ is_available: isAvailable }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not update item availability.');
      this.menuAvailability = this.menuAvailability.map((entry) => entry.product_id === item.product_id
        ? { ...entry, is_available: result.is_available }
        : entry);
    } catch (error) {
      this.menuError = error instanceof TypeError
        ? 'Cannot reach the menu service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Could not update item availability.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  resetOrder(): void {
    this.resetGcashSession();
    this.order = null;
    this.items = [];
    this.identifier = '';
    this.amountPaid = '';
    this.selectedAddProductId = '';
    this.selectedAddQty = 1;
    this.message = '';
    this.error = '';
  }

  logout(): void {
    localStorage.removeItem('mh_cashier_token');
    localStorage.removeItem('mh_cashier_name');
    localStorage.removeItem('mh_staff_role');
    void this.router.navigate(['/login']);
  }

  backToVerifyOrder(): void {
    if (this.activeNav !== 'lookup') {
      this.navigateToSection('lookup');
      return;
    }
    void this.router.navigate(['/customer']);
  }
}