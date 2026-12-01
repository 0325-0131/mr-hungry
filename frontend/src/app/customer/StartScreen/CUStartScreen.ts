import { Component, OnInit } from '@angular/core';
import { NgIf } from '@angular/common';
import { RouterLink } from '@angular/router';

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
  selector: 'app-custart-screen',
  standalone: true,
  imports: [NgIf, RouterLink],
  templateUrl: './CUStartScreen.html',
  styleUrl: './CUStartScreen.css',
})
export class StartScreen implements OnInit {
  activeOrder: ActiveOrderSnapshot | null = null;

  ngOnInit(): void {
    try {
      const raw = localStorage.getItem(ACTIVE_ORDER_STORAGE_KEY);
      if (!raw) return;
      const parsed: ActiveOrderSnapshot = JSON.parse(raw);
      if (!parsed?.order_id || !parsed?.order_number || Date.now() - parsed.saved_at > ACTIVE_ORDER_TTL_MS) {
        localStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
        return;
      }
      this.activeOrder = parsed;
    } catch {
      this.activeOrder = null;
    }
  }
}