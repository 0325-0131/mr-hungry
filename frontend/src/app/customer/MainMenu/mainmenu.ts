import { ChangeDetectorRef, Component, HostListener, OnInit, inject } from '@angular/core';
import { CurrencyPipe, NgFor, NgIf } from '@angular/common';
import { RouterLink } from '@angular/router';
import QRCode from 'qrcode';
import { API_BASE_URL, resolveApiImageUrl } from '../../api-config';

interface MenuProduct {
  product_id: number;
  category_name: string;
  product_name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  is_available: boolean | number;
  is_archived?: boolean | number;
  points_earned: number;
  points_required: number;
}

interface CartItem extends MenuProduct {
  quantity: number;
  redeemed_qty: number;
}

interface ActiveOrderSnapshot {
  order_id: number;
  order_number: string;
  dining_option: 'Dine In' | 'Takeout';
  payment_choice: 'Cash' | 'Online';
  saved_at: number;
}

const ACTIVE_ORDER_STORAGE_KEY = 'mh_active_order';
const ACTIVE_ORDER_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

@Component({
  selector: 'app-mainmenu',
  standalone: true,
  imports: [CurrencyPipe, NgFor, NgIf, RouterLink],
  templateUrl: './MainMenu.html',
  styleUrl: './MainMenu.css',
})
export class MainMenuComponent implements OnInit {
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly apiBase = API_BASE_URL;
  private loyaltyLookupSequence = 0;

  products: MenuProduct[] = [];
  categories: string[] = [];
  cart: CartItem[] = [];
  customerPhone = '';
  availablePointsBalance: number | null = null;
  loyaltyLoading = false;
  loyaltyError = '';
  selectedCategory = 'All';
  screen: 'menu' | 'confirmation' = 'menu';
  loading = true;
  error = '';
  paymentModalOpen = false;
  diningOption: 'Dine In' | 'Takeout' = 'Dine In';
  submittingOrder = false;
  pendingPaymentChoice: 'Cash' | 'Online' | null = null;
  modalError = '';
  orderNumber = '';
  orderId = 0;
  qrCode = '';
  activeOrder: ActiveOrderSnapshot | null = null;

  @HostListener('window:popstate')
  onBrowserBack(): void {
    // If the user presses browser Back while on the QR confirmation view,
    // return cleanly to the menu with the Active Order recovery banner visible.
    if (this.screen === 'confirmation') {
      this.screen = 'menu';
      this.loadSavedActiveOrder();
      this.changeDetector.detectChanges();
    }
  }

  scrollToCart(): void {
    document.getElementById('order-cart')?.scrollIntoView({ behavior: 'smooth' });
  }

  get filteredProducts(): MenuProduct[] {
    const activeProducts = this.products.filter((product) => !product.is_archived);
    return this.selectedCategory === 'All'
      ? activeProducts
      : activeProducts.filter((product) => product.category_name === this.selectedCategory);
  }

  get cartCount(): number {
    return this.cart.reduce((count, item) => count + item.quantity, 0);
  }

  get total(): number {
    return this.cart.reduce(
      (sum, item) => sum + Number(item.price) * (item.quantity - item.redeemed_qty),
      0
    );
  }

  get pointsUsed(): number {
    return this.cart.reduce(
      (sum, item) => sum + item.redeemed_qty * (Number(item.points_required) || 0),
      0
    );
  }

  get pointsToEarn(): number {
    return this.cart.reduce(
      (sum, item) => sum + (item.quantity - item.redeemed_qty) * (Number(item.points_earned) || 0),
      0
    );
  }

  canRedeem(item: CartItem): boolean {
    const pointsRequired = Number(item.points_required) || 0;
    return pointsRequired > 0 &&
      this.availablePointsBalance !== null &&
      (this.availablePointsBalance >= pointsRequired || item.redeemed_qty > 0);
  }

  maxRedeemedQty(item: CartItem): number {
    const pointsRequired = Number(item.points_required) || 0;
    if (pointsRequired <= 0 || this.availablePointsBalance === null) return 0;
    const balanceForItem = this.availablePointsBalance -
      (this.pointsUsed - item.redeemed_qty * pointsRequired);
    return Math.max(0, Math.min(item.quantity, Math.floor(balanceForItem / pointsRequired)));
  }

  private saveActiveOrder(snapshot: ActiveOrderSnapshot): void {
    try {
      localStorage.setItem(ACTIVE_ORDER_STORAGE_KEY, JSON.stringify(snapshot));
      this.activeOrder = snapshot;
    } catch {
      // Ignore storage quota errors in private browsing
    }
  }

  private loadSavedActiveOrder(): void {
    try {
      const raw = localStorage.getItem(ACTIVE_ORDER_STORAGE_KEY);
      if (!raw) {
        this.activeOrder = null;
        return;
      }
      const parsed: ActiveOrderSnapshot = JSON.parse(raw);
      if (!parsed?.order_id || !parsed?.order_number || Date.now() - parsed.saved_at > ACTIVE_ORDER_TTL_MS) {
        localStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
        this.activeOrder = null;
        return;
      }
      this.activeOrder = parsed;
    } catch {
      this.activeOrder = null;
    }
  }

  clearSavedActiveOrder(): void {
    try {
      localStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
    } catch {
      // Ignore
    }
    this.activeOrder = null;
    this.changeDetector.detectChanges();
  }

  async reopenActiveOrder(): Promise<void> {
    if (!this.activeOrder) return;
    this.orderId = this.activeOrder.order_id;
    this.orderNumber = this.activeOrder.order_number;
    this.diningOption = this.activeOrder.dining_option || 'Dine In';
    this.qrCode = await this.buildOrderQr(this.activeOrder.order_number);
    this.screen = 'confirmation';
    this.changeDetector.detectChanges();
  }

  async ngOnInit(): Promise<void> {
    this.loadSavedActiveOrder();
    try {
      const response = await fetch(`${this.apiBase}/menu`);
      if (!response.ok) throw new Error('Could not load the menu. Please try again.');
      const products: MenuProduct[] = await response.json();
      this.products = products.map((product) => ({
        ...product,
        image_url: resolveApiImageUrl(product.image_url),
      }));
      this.categories = [
        ...new Set(this.products
          .filter((product) => !product.is_archived)
          .map((product) => product.category_name)
          .filter((category): category is string => Boolean(category))),
      ];
    } catch (error) {
      this.error = error instanceof TypeError
        ? 'Cannot reach the menu service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Could not load the menu.';
    } finally {
      this.loading = false;
      this.changeDetector.detectChanges();
    }
  }

  addToCart(product: MenuProduct): void {
    if (!product.is_available) return;
    const item = this.cart.find((entry) => entry.product_id === product.product_id);
    if (item && item.quantity >= 99) return;
    if (item) item.quantity += 1;
    else this.cart = [...this.cart, { ...product, quantity: 1, redeemed_qty: 0 }];
  }

  changeQuantity(productId: number, change: number): void {
    this.cart = this.cart
      .map((item) => {
        if (item.product_id !== productId) return item;
        const quantity = item.quantity + change;
        return { ...item, quantity, redeemed_qty: Math.min(item.redeemed_qty, quantity) };
      })
      .filter((item) => item.quantity > 0);
  }

  changeRedeemedQty(productId: number, change: number): void {
    const item = this.cart.find((entry) => entry.product_id === productId);
    if (!item) return;
    const redeemedQty = item.redeemed_qty + change;
    if (redeemedQty < 0 || redeemedQty > this.maxRedeemedQty(item)) return;
    this.cart = this.cart.map((entry) =>
      entry.product_id === productId ? { ...entry, redeemed_qty: redeemedQty } : entry
    );
  }

  async onCustomerPhoneInput(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const phone = input.value.replace(/\D/g, '');
    input.value = phone;
    this.customerPhone = phone;
    const requestSequence = ++this.loyaltyLookupSequence;
    this.availablePointsBalance = null;
    this.loyaltyLoading = false;
    this.cart = this.cart.map((item) => ({ ...item, redeemed_qty: 0 }));
    this.loyaltyError = phone && !/^09\d{9}$/.test(phone)
      ? 'Enter an 11-digit mobile number starting with 09.'
      : '';
    if (!/^09\d{9}$/.test(phone)) return;

    this.loyaltyLoading = true;
    try {
      const response = await fetch(`${this.apiBase}/loyalty/${encodeURIComponent(phone)}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not check Hungry Points balance.');
      if (requestSequence !== this.loyaltyLookupSequence) return;
      const pointsBalance = Number(result.points_balance);
      if (!Number.isFinite(pointsBalance) || pointsBalance < 0) {
        throw new Error('The loyalty service returned an invalid points balance.');
      }
      this.availablePointsBalance = pointsBalance;
      this.loyaltyError = '';
    } catch (error) {
      if (requestSequence !== this.loyaltyLookupSequence) return;
      this.loyaltyError = error instanceof TypeError
        ? 'Cannot reach the loyalty service. You can still place an order without redeeming points.'
        : error instanceof Error ? error.message : 'Could not check Hungry Points balance.';
    } finally {
      if (requestSequence === this.loyaltyLookupSequence) {
        this.loyaltyLoading = false;
        this.changeDetector.detectChanges();
      }
    }
  }

  removeFromCart(productId: number): void {
    this.cart = this.cart.filter((item) => item.product_id !== productId);
  }

  openPaymentModal(): void {
    if (!this.cart.length) return;
    if (this.customerPhone && !/^09\d{9}$/.test(this.customerPhone)) {
      this.loyaltyError = 'Enter an 11-digit mobile number starting with 09, or leave it blank.';
      return;
    }
    this.modalError = '';
    this.paymentModalOpen = true;
    this.changeDetector.detectChanges();
  }

  closePaymentModal(): void {
    if (this.submittingOrder) return;
    this.paymentModalOpen = false;
    this.modalError = '';
    this.changeDetector.detectChanges();
  }

  private async buildOrderQr(code: string): Promise<string> {
    try {
      const qrModule = (QRCode as unknown as { default?: typeof QRCode }).default || QRCode;
      return await qrModule.toDataURL(code, {
        width: 240,
        margin: 1,
        color: { dark: '#17231f', light: '#ffffff' },
      });
    } catch {
      return `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(code)}`;
    }
  }

  async confirmOrderWithPayment(choice: 'Cash' | 'Online'): Promise<void> {
    if (!this.cart.length || this.submittingOrder) return;
    this.submittingOrder = true;
    this.pendingPaymentChoice = choice;
    this.modalError = '';
    this.error = '';
    this.changeDetector.detectChanges();

    try {
      const response = await fetch(`${this.apiBase}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dining_option: this.diningOption,
          customer_phone: this.customerPhone || null,
          items: this.cart.map(({ product_id, quantity, redeemed_qty }) => ({
            product_id,
            quantity,
            redeemed_qty,
          })),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not place your order.');

      this.orderNumber = result.order_number;
      this.orderId = Number(result.order_id);

      // 1. Wipe cart immediately so pressing Back never leaves duplicate items
      this.cart = [];

      // 2. Persist active order so she can recover her QR & status anytime
      this.saveActiveOrder({
        order_id: this.orderId,
        order_number: this.orderNumber,
        dining_option: this.diningOption,
        payment_choice: choice,
        saved_at: Date.now(),
      });

      if (choice === 'Online') {
        const checkoutRes = await fetch(`${this.apiBase}/orders/${this.orderId}/online-checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
        const checkoutData = await checkoutRes.json();
        if (!checkoutRes.ok) {
          throw new Error(checkoutData.message || 'Could not start online payment.');
        }

        sessionStorage.setItem(`mh_xendit_invoice_${this.orderId}`, checkoutData.invoice_id);
        window.location.href = checkoutData.checkout_url;
        return;
      }

      // Push a history state so browser Back returns cleanly to menu instead of exiting the app
      window.history.pushState({ mhOrderConfirmation: this.orderId }, '');
      this.qrCode = await this.buildOrderQr(result.order_number);
      this.paymentModalOpen = false;
      this.screen = 'confirmation';
    } catch (error) {
      this.modalError = error instanceof TypeError
        ? 'Cannot reach the ordering service. Make sure the backend is running and try again.'
        : error instanceof Error ? error.message : 'Could not place your order.';
    } finally {
      this.submittingOrder = false;
      this.pendingPaymentChoice = null;
      this.changeDetector.detectChanges();
    }
  }

  backToMenu(): void {
    this.screen = 'menu';
    this.loadSavedActiveOrder();
    this.changeDetector.detectChanges();
  }

  startNewOrder(): void {
    this.cart = [];
    this.customerPhone = '';
    this.availablePointsBalance = null;
    this.loyaltyError = '';
    this.loyaltyLoading = false;
    this.loyaltyLookupSequence += 1;
    this.orderNumber = '';
    this.orderId = 0;
    this.qrCode = '';
    this.paymentModalOpen = false;
    this.diningOption = 'Dine In';
    this.modalError = '';
    this.screen = 'menu';
    this.error = '';
    this.selectedCategory = 'All';
    this.loadSavedActiveOrder();
    this.changeDetector.detectChanges();
  }
}