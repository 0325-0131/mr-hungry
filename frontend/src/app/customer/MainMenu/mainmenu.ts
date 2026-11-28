import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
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
}

interface CartItem extends MenuProduct {
  quantity: number;
}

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

  products: MenuProduct[] = [];
  categories: string[] = [];
  cart: CartItem[] = [];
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

  scrollToCart(): void {
    document.getElementById('order-cart')?.scrollIntoView({ behavior: 'smooth' });
  }

  get filteredProducts(): MenuProduct[] {
    return this.selectedCategory === 'All'
      ? this.products
      : this.products.filter((product) => product.category_name === this.selectedCategory);
  }

  get cartCount(): number {
    return this.cart.reduce((count, item) => count + item.quantity, 0);
  }

  get total(): number {
    return this.cart.reduce((sum, item) => sum + Number(item.price) * item.quantity, 0);
  }

  async ngOnInit(): Promise<void> {
    try {
      const response = await fetch(`${this.apiBase}/menu`);
      if (!response.ok) throw new Error('Could not load the menu. Please try again.');
      const products: MenuProduct[] = await response.json();
      this.products = products.map((product) => ({
        ...product,
        image_url: resolveApiImageUrl(product.image_url),
      }));
      this.categories = [
        ...new Set(this.products.map((product) => product.category_name).filter((category): category is string => Boolean(category))),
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
    else this.cart = [...this.cart, { ...product, quantity: 1 }];
  }

  changeQuantity(productId: number, change: number): void {
    this.cart = this.cart
      .map((item) => item.product_id === productId ? { ...item, quantity: item.quantity + change } : item)
      .filter((item) => item.quantity > 0);
  }

  removeFromCart(productId: number): void {
    this.cart = this.cart.filter((item) => item.product_id !== productId);
  }

  openPaymentModal(): void {
    if (!this.cart.length) return;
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
          items: this.cart.map(({ product_id, quantity }) => ({ product_id, quantity })),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not place your order.');

      this.orderNumber = result.order_number;
      this.orderId = Number(result.order_id);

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

  startNewOrder(): void {
    this.cart = [];
    this.orderNumber = '';
    this.orderId = 0;
    this.qrCode = '';
    this.paymentModalOpen = false;
    this.diningOption = 'Dine In';
    this.modalError = '';
    this.screen = 'menu';
    this.error = '';
    this.selectedCategory = 'All';
    this.changeDetector.detectChanges();
  }
}