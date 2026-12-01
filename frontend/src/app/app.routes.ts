import { Routes } from '@angular/router';
import { AdminComponent } from './admin/admin';
import { adminAuthGuard, kitchenAuthGuard } from './auth/staff-auth.guard';
import { LoginComponent, StaffLoginComponent } from './auth/login';
import { CashierComponent } from './cashier/CADashBoard/cashier';
import { KitchenComponent } from './kitchen/kitchen';
import { StartScreen } from './customer/StartScreen/CUStartScreen';
import { MainMenuComponent } from './customer/MainMenu/mainmenu';
import { CustomerOrderStatusComponent } from './customer/OrderStatus/order-status';

export const routes: Routes = [
  { path: '', redirectTo: 'customer', pathMatch: 'full' },
  { path: 'login', component: LoginComponent },
  { path: 'staff-login', component: StaffLoginComponent },
  { path: 'customer', component: StartScreen },
  { path: 'customer/menu', component: MainMenuComponent },
  { path: 'customer/order/:id', component: CustomerOrderStatusComponent },
  { path: 'cashier', component: CashierComponent },
  { path: 'kitchen', component: KitchenComponent, canActivate: [kitchenAuthGuard] },
  { path: 'admin', component: AdminComponent, canActivate: [adminAuthGuard] },
  { path: '**', redirectTo: 'login' },
];