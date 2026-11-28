import { AfterViewInit, Component, ElementRef, inject } from '@angular/core';
import { Router } from '@angular/router';
import { API_BASE_URL, resolveApiImageUrl } from '../api-config';

@Component({
  selector: 'app-admin',
  standalone: true,
  templateUrl: './admin.html',
  styleUrl: './admin.css',
})
export class AdminComponent implements AfterViewInit {
  private host: any = inject(ElementRef);
  private router = inject(Router);
  private apiBase = API_BASE_URL;
  private token = localStorage.getItem('mh_admin_token') || '';
  private categories: any[] = [];
  private products: any[] = [];
  private selectedCategory = 'ALL';
  private analyticsData: any = null;
  private analyticsRange = 'today';
  private auditLogs: any[] = [];
  private auditPage = 1;
  private readonly auditPageSize = 10;
  private usersList: any[] = [];
  private userStatusFilter: 'ALL' | 'ACTIVE' | 'INACTIVE' = 'ALL';
  private salesLogs: any[] = [];
  private salesPage = 1;
  private readonly salesPageSize = 10;
  private usersPage = 1;
  private readonly usersPageSize = 10;

  ngAfterViewInit(): void {
    const root: any = this.host.nativeElement;
    const imageFileInput = root.querySelector('#productImageFile');
    const imageUrlInput = root.querySelector('#productImage');
    const imagePreview = root.querySelector('#productImagePreview');
    const menuFormError = root.querySelector('#menuFormError');
    const newStaffPasswordInput = root.querySelector('#newStaffPassword');
    const toggleNewStaffPasswordBtn = root.querySelector('#toggleNewStaffPassword');

    toggleNewStaffPasswordBtn?.addEventListener('click', () => {

      if (!newStaffPasswordInput) return;
      
      const isHidden = newStaffPasswordInput.type === 'password';
      newStaffPasswordInput.type = isHidden ? 'text' : 'password';
      toggleNewStaffPasswordBtn.textContent = isHidden ? 'Hide' : 'Show';
      toggleNewStaffPasswordBtn.setAttribute(
        'aria-label',
        isHidden ? 'Hide password' : 'Show password'
      );
    });
    let previewObjectUrl: string | null = null;

    const clearPreviewObjectUrl = () => {
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    };

    const setImagePreview = (imageUrl: string) => {
      if (!imageUrl) {
        clearPreviewObjectUrl();
        imagePreview?.removeAttribute('src');
        imagePreview?.classList.add('hidden');
        return;
      }

      if (imageUrl.startsWith('blob:')) {
        clearPreviewObjectUrl();
        previewObjectUrl = imageUrl;
      } else {
        clearPreviewObjectUrl();
      }
      imagePreview.src = resolveApiImageUrl(imageUrl) || imageUrl;
      imagePreview.classList.remove('hidden');
    };

    const peso = (num: any) =>
      '₱' +
      Number(num || 0).toLocaleString('en-PH', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });

    const escapeHtml = (value: any) =>
      String(value ?? '').replace(/[&<>"']/g, (character: string) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] || character);

      

    const authHeaders = () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.token}`,
    });
const getTokenPayload = (): any => {
      try {
        return JSON.parse(atob(this.token.split('.')[1] || ''));
      } catch {
        return {};
      }
    };

    const getLoggedInUserId = (): number => {
      const payload = getTokenPayload();
      return Number(payload.user_id ?? payload.id ?? 0);
    };

    const returnToLogin = () => {
      this.token = '';
      localStorage.removeItem('mh_admin_token');
      void this.router.navigate(['/login']);
    };

    const showAdmin = (adminName?: string) => {
      const payload = getTokenPayload();
      const displayName =
        adminName && adminName !== 'Admin'
          ? adminName
          : payload.username || payload.full_name || adminName || 'Admin';
      root.querySelector('#adminShell')?.classList.remove('hidden');
      const badge = root.querySelector('#adminBadge');
      if (badge) badge.textContent = `👤 ${displayName}`;
      loadDashboard();
    };
    
    const loadDashboard = async () => {
      const res = await fetch(`${this.apiBase}/admin/dashboard`, { headers: authHeaders() });
      if (res.status === 401 || res.status === 403) {
        returnToLogin();
        return;
      }
      const data: any = await res.json();

      const kpiSales = root.querySelector('#kpiSales');
      const kpiOrders = root.querySelector('#kpiOrders');
      const kpiActive = root.querySelector('#kpiActiveItems');
      if (kpiSales) kpiSales.textContent = peso(data.totalSales);
      if (kpiOrders) kpiOrders.textContent = String(data.totalOrders ?? 0);
      if (kpiActive) kpiActive.textContent = String(data.activeMenuItems ?? 0);

      const tbody = root.querySelector('#recentSalesBody');
      if (tbody) {
        tbody.innerHTML =
          (data.recentSales || [])
            .map(
              (row: any) => `
              <tr>
                <td>${new Date(row.created_at).toLocaleString()}</td>
                <td>#${row.order_number}</td>
                <td>${peso(row.total_amount)}</td>
                <td>${row.payment_method || 'Pending'}</td>
              </tr>`
            )
            .join('') || `<tr><td colspan="4">No recent sales yet.</td></tr>`;
      }
    };

    const renderCategoryTabs = () => {
      const tabsEl = root.querySelector('#categoryTabs');
      if (!tabsEl) return;

      const allTab = `<button type="button" class="tab-btn ${
        this.selectedCategory === 'ALL' ? 'active' : ''
      }" data-cat="ALL">All Items</button>`;
      const catTabs = this.categories
        .map(
          (c: any) =>
            `<button type="button" class="tab-btn ${
              String(this.selectedCategory) === String(c.category_id) ? 'active' : ''
            }" data-cat="${c.category_id}">${c.category_name}</button>`
        )
        .join('');
      tabsEl.innerHTML = allTab + catTabs;

      tabsEl.querySelectorAll('.tab-btn').forEach((b: any) => {
        b.addEventListener('click', () => {
          this.selectedCategory = b.dataset.cat || 'ALL';
          renderCategoryTabs();
          renderMenuTable();
        });
      });
    };

    const renderMenuTable = () => {
      const filtered =
        this.selectedCategory === 'ALL'
          ? this.products
          : this.products.filter(
              (p: any) => String(p.category_id) === String(this.selectedCategory)
            );

      const tbody = root.querySelector('#menuTableBody');
      if (!tbody) return;

      tbody.innerHTML =
        filtered
          .map((p: any) => {
            const isAvail = Boolean(p.is_available);
            const nextAvail = !isAvail;
            return `
              <tr>
                <td><strong>${p.product_name}</strong></td>
                <td>${p.category_name || ''}</td>
                <td>${peso(p.price)}</td>
                <td><span class="badge ${
                  isAvail ? 'badge-avail' : 'badge-unavail'
                }">${isAvail ? 'Available' : 'Sold Out'}</span></td>
                <td>
                  <button type="button" class="btn btn-sm" data-toggle-id="${
                    p.product_id
                  }" data-next-avail="${nextAvail}">Set ${nextAvail ? 'Available' : 'Sold Out'}</button>
                  <button type="button" class="btn btn-sm" data-edit-id="${
                    p.product_id
                  }">Edit</button>
                  <button type="button" class="btn btn-sm btn-danger" data-delete-id="${
                    p.product_id
                  }">Delete</button>
                </td>
              </tr>`;
          })
          .join('') || `<tr><td colspan="5">No menu items found.</td></tr>`;

      tbody.querySelectorAll('[data-toggle-id]').forEach((btn: any) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.toggleId;
          const isAvailable = btn.dataset.nextAvail === 'true';
          if (!id) return;
          const res = await fetch(`${this.apiBase}/products/${id}/availability`, {
            method: 'PATCH',
            headers: authHeaders(),
            body: JSON.stringify({ is_available: isAvailable }),
          });
          if (res.status === 401 || res.status === 403) {
            returnToLogin();
            return;
          }
          if (res.ok) loadMenuData();
          else {
            const result = await res.json();
            window.alert(result.message || 'Could not update item availability.');
          }
        });
      });

      tbody.querySelectorAll('[data-edit-id]').forEach((btn: any) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.editId);
          const item = this.products.find((p: any) => p.product_id === id);
          if (!item) return;

          const editIdEl = root.querySelector('#editProductId');
          const nameEl = root.querySelector('#productName');
          const catEl = root.querySelector('#categorySelect');
          const priceEl = root.querySelector('#productPrice');
          const availEl = root.querySelector('#productAvailability');
          const imgEl = root.querySelector('#productImage');
          const descEl = root.querySelector('#productDesc');
          const titleEl = root.querySelector('#menuFormTitle');

          if (editIdEl) editIdEl.value = String(item.product_id);
          if (nameEl) nameEl.value = item.product_name;
          if (catEl) catEl.value = String(item.category_id);
          if (priceEl) priceEl.value = String(item.price);
          if (availEl) availEl.value = item.availability;
          if (imgEl) imgEl.value = item.image_url || '';
          if (imageFileInput) imageFileInput.value = '';
          setImagePreview(item.image_url || '');
          if (descEl) descEl.value = item.description || '';
          if (titleEl) titleEl.textContent = `Edit Item: ${item.product_name}`;
          if (menuFormError) {
            menuFormError.textContent = '';
            menuFormError.classList.add('hidden');
          }
          root.querySelector('#cancelEditBtn')?.classList.remove('hidden');
        });
      });

      tbody.querySelectorAll('[data-delete-id]').forEach((btn: any) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.deleteId;
          if (!id || !confirm('Delete this menu item?')) return;
          const res = await fetch(`${this.apiBase}/products/${id}`, {
            method: 'DELETE',
            headers: authHeaders(),
          });
          if (res.status === 401 || res.status === 403) {
            returnToLogin();
            return;
          }
          if (res.ok) loadMenuData();
        });
      });
    };

    const loadMenuData = async () => {
      const [catRes, prodRes] = await Promise.all([
        fetch(`${this.apiBase}/categories`, { headers: authHeaders() }),
        fetch(`${this.apiBase}/products`, { headers: authHeaders() }),
      ]);
      if (catRes.status === 401 || catRes.status === 403 || prodRes.status === 401 || prodRes.status === 403) {
        returnToLogin();
        return;
      }

      this.categories = await catRes.json();
      this.products = await prodRes.json();

      const select = root.querySelector('#categorySelect');
      if (select) {
        select.innerHTML = this.categories
          .map((c: any) => `<option value="${c.category_id}">${c.category_name}</option>`)
          .join('');
      }

      renderCategoryTabs();
      renderMenuTable();
    };

    const resetMenuForm = () => {
      root.querySelector('#menuItemForm')?.reset();
      const editIdEl = root.querySelector('#editProductId');
      const titleEl = root.querySelector('#menuFormTitle');
      if (editIdEl) editIdEl.value = '';
      if (titleEl) titleEl.textContent = 'Add Menu Item';
      if (imageFileInput) imageFileInput.value = '';
      setImagePreview('');
      if (menuFormError) {
        menuFormError.textContent = '';
        menuFormError.classList.add('hidden');
      }
      root.querySelector('#cancelEditBtn')?.classList.add('hidden');
    };

    imageFileInput?.addEventListener('change', () => {
      const file = imageFileInput.files?.[0];
      if (file) {
        imageUrlInput.value = '';
        setImagePreview(URL.createObjectURL(file));
      } else {
        setImagePreview(imageUrlInput.value.trim());
      }
    });

    imageUrlInput?.addEventListener('input', () => {
      if (imageFileInput?.files?.length) imageFileInput.value = '';
      setImagePreview(imageUrlInput.value.trim());
    });

   const renderSalesPage = () => {
      const tbody = root.querySelector('#salesLogsBody');
      const paginationEl = root.querySelector('#salesPagination');
      if (!tbody) return;

      const total = this.salesLogs.length;
      if (!total) {
        tbody.innerHTML = `<tr><td colspan="5">No sales records match this filter.</td></tr>`;
        paginationEl?.classList.add('hidden');
        return;
      }

      const totalPages = Math.max(1, Math.ceil(total / this.salesPageSize));
      this.salesPage = Math.min(Math.max(1, this.salesPage), totalPages);

      const startIndex = (this.salesPage - 1) * this.salesPageSize;
      const pageRows = this.salesLogs.slice(startIndex, startIndex + this.salesPageSize);

      tbody.innerHTML = pageRows
        .map(
          (r: any) => `
          <tr>
            <td>${new Date(r.created_at).toLocaleString()}</td>
            <td>#${r.order_number}</td>
            <td>${r.total_items ?? 0}</td>
            <td>${peso(r.total_amount)}</td>
            <td>${r.payment_method || '—'}</td>
          </tr>`
        )
        .join('');

      if (!paginationEl) return;
      paginationEl.classList.remove('hidden');

      const fromCount = startIndex + 1;
      const toCount = Math.min(startIndex + this.salesPageSize, total);

      const maxButtons = 5;
      let startPage = Math.max(1, this.salesPage - Math.floor(maxButtons / 2));
      const endPage = Math.min(totalPages, startPage + maxButtons - 1);
      startPage = Math.max(1, endPage - maxButtons + 1);

      let pageButtons = '';
      for (let p = startPage; p <= endPage; p++) {
        pageButtons += `<button type="button" class="page-btn ${p === this.salesPage ? 'active' : ''}" data-sales-page="${p}">${p}</button>`;
      }

      paginationEl.innerHTML = `
        <span class="pagination-info">Showing <strong>${fromCount}–${toCount}</strong> of <strong>${total}</strong> records</span>
        <div class="pagination-controls">
          <button type="button" class="page-btn" data-sales-page="${this.salesPage - 1}" ${this.salesPage <= 1 ? 'disabled' : ''}>← Prev</button>
          ${pageButtons}
          <button type="button" class="page-btn" data-sales-page="${this.salesPage + 1}" ${this.salesPage >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>
      `;

      paginationEl.querySelectorAll('[data-sales-page]').forEach((btn: any) => {
        btn.addEventListener('click', () => {
          const targetPage = Number(btn.dataset.salesPage);
          if (!targetPage || targetPage < 1 || targetPage > totalPages) return;
          this.salesPage = targetPage;
          renderSalesPage();
        });
      });
    };

    const loadSalesLogs = async () => {
      const from = root.querySelector('#fromDate')?.value || '';
      const to = root.querySelector('#toDate')?.value || '';
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);

      const res = await fetch(`${this.apiBase}/admin/sales-logs?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (res.status === 401 || res.status === 403) {
        returnToLogin();
        return;
      }
      const rows: any[] = await res.json();
      this.salesLogs = Array.isArray(rows) ? rows : [];
      this.salesPage = 1;
      renderSalesPage();
    };

    const renderAuditPage = () => {
      const tbody = root.querySelector('#auditLogsBody');
      const paginationEl = root.querySelector('#auditPagination');
      if (!tbody) return;

      const total = this.auditLogs.length;
      if (!total) {
        tbody.innerHTML = '<tr><td colspan="5">No audit records match this filter.</td></tr>';
        paginationEl?.classList.add('hidden');
        return;
      }

      const totalPages = Math.max(1, Math.ceil(total / this.auditPageSize));
      this.auditPage = Math.min(Math.max(1, this.auditPage), totalPages);

      const startIndex = (this.auditPage - 1) * this.auditPageSize;
      const pageRows = this.auditLogs.slice(startIndex, startIndex + this.auditPageSize);

      tbody.innerHTML = pageRows
        .map(
          (row: any) => `
          <tr>
            <td>${escapeHtml(new Date(row.created_at).toLocaleString())}</td>
            <td>${escapeHtml(row.username || 'System')} ${row.role ? `(${escapeHtml(row.role)})` : ''}</td>
            <td>${escapeHtml(row.action)}</td>
            <td>${escapeHtml(row.details || '—')}</td>
            <td>${escapeHtml(row.ip_address || '—')}</td>
          </tr>`,
        )
        .join('');

      if (!paginationEl) return;
      paginationEl.classList.remove('hidden');

      const fromCount = startIndex + 1;
      const toCount = Math.min(startIndex + this.auditPageSize, total);

      // Build compact page number buttons (up to 5 visible pages around current page)
      const maxButtons = 5;
      let startPage = Math.max(1, this.auditPage - Math.floor(maxButtons / 2));
      const endPage = Math.min(totalPages, startPage + maxButtons - 1);
      startPage = Math.max(1, endPage - maxButtons + 1);

      let pageButtons = '';
      for (let p = startPage; p <= endPage; p++) {
        pageButtons += `<button type="button" class="page-btn ${p === this.auditPage ? 'active' : ''}" data-audit-page="${p}">${p}</button>`;
      }

      paginationEl.innerHTML = `
        <span class="pagination-info">Showing <strong>${fromCount}–${toCount}</strong> of <strong>${total}</strong> records</span>
        <div class="pagination-controls">
          <button type="button" class="page-btn" data-audit-page="${this.auditPage - 1}" ${this.auditPage <= 1 ? 'disabled' : ''}>← Prev</button>
          ${pageButtons}
          <button type="button" class="page-btn" data-audit-page="${this.auditPage + 1}" ${this.auditPage >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>
      `;

      paginationEl.querySelectorAll('[data-audit-page]').forEach((btn: any) => {
        btn.addEventListener('click', () => {
          const targetPage = Number(btn.dataset.auditPage);
          if (!targetPage || targetPage < 1 || targetPage > totalPages) return;
          this.auditPage = targetPage;
          renderAuditPage();
        });
      });
    };

    const loadAuditLogs = async () => {
      const params = new URLSearchParams();
      const search = root.querySelector('#auditSearch')?.value.trim() || '';
      const action = root.querySelector('#auditAction')?.value.trim() || '';
      const from = root.querySelector('#auditFrom')?.value || '';
      const to = root.querySelector('#auditTo')?.value || '';
      if (search) params.set('q', search);
      if (action) params.set('action', action);
      if (from) params.set('from', from);
      if (to) params.set('to', to);

      const errorEl = root.querySelector('#auditLogsError');
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
      try {
        const res = await fetch(`${this.apiBase}/admin/audit-logs?${params.toString()}`, {
          headers: authHeaders(),
        });
        if (res.status === 401 || res.status === 403) {
          returnToLogin();
          return;
        }
        const rows: any[] = await res.json();
        if (!res.ok) throw new Error((rows as any).message || 'Could not load audit logs.');
        this.auditLogs = Array.isArray(rows) ? rows : [];
        this.auditPage = 1;
        renderAuditPage();
      } catch (error) {
        if (errorEl) {
          errorEl.textContent = error instanceof Error ? error.message : 'Could not load audit logs.';
          errorEl.classList.remove('hidden');
        }
      }
    };

const renderUsersTable = () => {
      const errorEl = root.querySelector('#usersError');
      const tbody = root.querySelector('#usersTableBody');
      const paginationEl = root.querySelector('#usersPagination');
      if (!tbody) return;

      const filteredUsers = this.usersList.filter((u: any) => {
        const active = Boolean(u.is_active);
        if (this.userStatusFilter === 'ACTIVE') return active;
        if (this.userStatusFilter === 'INACTIVE') return !active;
        return true;
      });

      const total = filteredUsers.length;
      if (!total) {
        tbody.innerHTML = `<tr><td colspan="5">No users match this filter.</td></tr>`;
        paginationEl?.classList.add('hidden');
        return;
      }

      const totalPages = Math.max(1, Math.ceil(total / this.usersPageSize));
      this.usersPage = Math.min(Math.max(1, this.usersPage), totalPages);

      const startIndex = (this.usersPage - 1) * this.usersPageSize;
      const pageUsers = filteredUsers.slice(startIndex, startIndex + this.usersPageSize);

      const currentUserId = getLoggedInUserId();
      const roles = ['Admin', 'Cashier', 'Kitchen'];
      tbody.innerHTML = pageUsers
        .map((u: any) => {
          const isSelf = currentUserId > 0 && Number(u.user_id) === currentUserId;
          const isActive = Boolean(u.is_active);
          const nextActive = !isActive;
          const roleOptions = roles
            .map(
              (r) =>
                `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`
            )
            .join('');
          const createdText = u.created_at
            ? escapeHtml(new Date(u.created_at).toLocaleString())
            : '—';

          return `
            <tr>
              <td>
                <strong>${escapeHtml(u.username)}</strong>
                ${isSelf ? '<span class="badge" style="margin-left:6px;">You</span>' : ''}
              </td>
              <td>
                <select
                  class="role-select"
                  data-role-user-id="${u.user_id}"
                  aria-label="Role for ${escapeHtml(u.username)}"
                  ${isSelf ? 'disabled title="You cannot change your own role"' : ''}>
                  ${roleOptions}
                </select>
              </td>
              <td>
                <span class="badge ${isActive ? 'badge-avail' : 'badge-unavail'}">
                  ${isActive ? 'Active' : 'Inactive'}
                </span>
              </td>
              <td>${createdText}</td>
              <td>
                <button
                  type="button"
                  class="btn btn-sm ${isActive ? 'btn-danger' : ''}"
                  data-status-user-id="${u.user_id}"
                  data-next-active="${nextActive}"
                  ${isSelf ? 'disabled title="You cannot deactivate your own account"' : ''}>
                  ${isActive ? 'Deactivate' : 'Activate'}
                </button>
                ${
                  !isActive && !isSelf
                    ? `<button
                        type="button"
                        class="btn btn-sm btn-danger"
                        style="margin-left:6px;"
                        data-delete-user-id="${u.user_id}"
                        data-username="${escapeHtml(u.username)}">
                        Delete
                      </button>`
                    : ''
                }
              </td>
            </tr>`;
        })
        .join('');

      if (paginationEl) {
        paginationEl.classList.remove('hidden');
        const fromCount = startIndex + 1;
        const toCount = Math.min(startIndex + this.usersPageSize, total);

        const maxButtons = 5;
        let startPage = Math.max(1, this.usersPage - Math.floor(maxButtons / 2));
        const endPage = Math.min(totalPages, startPage + maxButtons - 1);
        startPage = Math.max(1, endPage - maxButtons + 1);

        let pageButtons = '';
        for (let p = startPage; p <= endPage; p++) {
          pageButtons += `<button type="button" class="page-btn ${p === this.usersPage ? 'active' : ''}" data-users-page="${p}">${p}</button>`;
        }

        paginationEl.innerHTML = `
          <span class="pagination-info">Showing <strong>${fromCount}–${toCount}</strong> of <strong>${total}</strong> users</span>
          <div class="pagination-controls">
            <button type="button" class="page-btn" data-users-page="${this.usersPage - 1}" ${this.usersPage <= 1 ? 'disabled' : ''}>← Prev</button>
            ${pageButtons}
            <button type="button" class="page-btn" data-users-page="${this.usersPage + 1}" ${this.usersPage >= totalPages ? 'disabled' : ''}>Next →</button>
          </div>
        `;

        paginationEl.querySelectorAll('[data-users-page]').forEach((btn: any) => {
          btn.addEventListener('click', () => {
            const targetPage = Number(btn.dataset.usersPage);
            if (!targetPage || targetPage < 1 || targetPage > totalPages) return;
            this.usersPage = targetPage;
            renderUsersTable();
          });
        });
      }

      // Keep your existing Role Change, Status Toggle, and Delete event listeners right below here...
      // Handle Role Change
      tbody.querySelectorAll('[data-role-user-id]').forEach((select: any) => {
        select.addEventListener('change', async () => {
          const userId = select.dataset.roleUserId;
          const role = select.value;
          select.disabled = true;
          try {
            const patchRes = await fetch(`${this.apiBase}/admin/users/${userId}/role`, {
              method: 'PATCH',
              headers: authHeaders(),
              body: JSON.stringify({ role }),
            });
            if (patchRes.status === 401 || patchRes.status === 403) {
              returnToLogin();
              return;
            }
            const result = await patchRes.json();
            if (!patchRes.ok) throw new Error(result.message || 'Could not update role.');
          } catch (err) {
            if (errorEl) {
              errorEl.textContent = err instanceof Error ? err.message : 'Could not update role.';
              errorEl.classList.remove('hidden');
            }
          } finally {
            await loadUsers();
          }
        });
      });

      // Handle Active / Inactive Toggle
      tbody.querySelectorAll('[data-status-user-id]').forEach((btn: any) => {
        btn.addEventListener('click', async () => {
          const userId = btn.dataset.statusUserId;
          const is_active = btn.dataset.nextActive === 'true';
          btn.disabled = true;
          try {
            const patchRes = await fetch(`${this.apiBase}/admin/users/${userId}/status`, {
              method: 'PATCH',
              headers: authHeaders(),
              body: JSON.stringify({ is_active }),
            });
            if (patchRes.status === 401 || patchRes.status === 403) {
              returnToLogin();
              return;
            }
            const result = await patchRes.json();
            if (!patchRes.ok) throw new Error(result.message || 'Could not update account status.');
          } catch (err) {
            if (errorEl) {
              errorEl.textContent =
                err instanceof Error ? err.message : 'Could not update account status.';
              errorEl.classList.remove('hidden');
            }
          } finally {
            await loadUsers();
          }
        });
      });

      // Handle Permanent Delete (Inactive accounts only)
      tbody.querySelectorAll('[data-delete-user-id]').forEach((btn: any) => {
        btn.addEventListener('click', async () => {
          const userId = btn.dataset.deleteUserId;
          const username = btn.dataset.username || 'this user';
          if (!userId || !confirm(`Permanently delete inactive account "${username}"?`)) return;

          btn.disabled = true;
          try {
            const delRes = await fetch(`${this.apiBase}/admin/users/${userId}`, {
              method: 'DELETE',
              headers: authHeaders(),
            });
            if (delRes.status === 401 || delRes.status === 403) {
              returnToLogin();
              return;
            }
            const result = await delRes.json();
            if (!delRes.ok) throw new Error(result.message || 'Could not delete account.');
            await loadUsers();
          } catch (err) {
            if (errorEl) {
              errorEl.textContent =
                err instanceof Error ? err.message : 'Could not delete account.';
              errorEl.classList.remove('hidden');
            }
            btn.disabled = false;
          }
        });
      });
    };

    const loadUsers = async () => {
      const errorEl = root.querySelector('#usersError');
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }

      try {
        const res = await fetch(`${this.apiBase}/admin/users`, {
          headers: authHeaders(),
        });
        if (res.status === 401 || res.status === 403) {
          returnToLogin();
          return;
        }
        const users: any[] = await res.json();
        if (!res.ok) throw new Error((users as any).message || 'Could not load users.');

        this.usersList = Array.isArray(users) ? users : [];
        renderUsersTable();
      } catch (error) {
        if (errorEl) {
          errorEl.textContent = error instanceof Error ? error.message : 'Could not load users.';
          errorEl.classList.remove('hidden');
        }
      }
    };
    const renderAnalyticsChart = (
      containerId: string,
      rows: any[],
      labelField: string,
      valueField: string,
      formatValue: (value: number, row: any) => string,
    ) => {
      const container = root.querySelector(`#${containerId}`);
      if (!container) return;
      if (!rows.length) {
        container.innerHTML = '<p class="analytics-empty">No sales data for this period.</p>';
        return;
      }

      const width = Math.max(660, rows.length * 78);
      const height = 270;
      const left = 44;
      const right = 18;
      const top = 24;
      const bottom = 54;
      const plotWidth = width - left - right;
      const plotHeight = height - top - bottom;
      const maxValue = Math.max(1, ...rows.map((row: any) => Number(row[valueField]) || 0));
      const slotWidth = plotWidth / rows.length;
      const barWidth = Math.min(46, slotWidth * 0.62);
      const labelStride = Math.max(1, Math.ceil(rows.length / 10));
      const bars = rows.map((row: any, index: number) => {
        const value = Number(row[valueField]) || 0;
        const barHeight = value > 0 ? Math.max(2, (value / maxValue) * plotHeight) : 0;
        const x = left + index * slotWidth + (slotWidth - barWidth) / 2;
        const y = top + plotHeight - barHeight;
        const label = String(row[labelField] ?? '');
        const shortLabel = labelField === 'date' ? label.slice(5) : label.length > 10 ? `${label.slice(0, 9)}…` : label;
        const title = escapeHtml(`${label}: ${formatValue(value, row)}`);
        const tick = index % labelStride === 0 || index === rows.length - 1
          ? `<text x="${x + barWidth / 2}" y="${height - 24}" text-anchor="middle" class="chart-label">${escapeHtml(shortLabel)}</text>`
          : '';
        return `<g><title>${title}</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="5" class="chart-bar"></rect>${tick}</g>`;
      }).join('');
      container.innerHTML = `
        <div class="analytics-chart-scroll">
          <svg viewBox="0 0 ${width} ${height}" role="presentation" aria-hidden="true">
            <line x1="${left}" y1="${top + plotHeight}" x2="${width - right}" y2="${top + plotHeight}" class="chart-axis"></line>
            ${bars}
          </svg>
        </div>`;
    };

    const loadAnalytics = async (range = this.analyticsRange) => {
      this.analyticsRange = range;
      this.analyticsData = null;
      const exportButton = root.querySelector('#exportAnalyticsBtn');
      if (exportButton) exportButton.disabled = true;
      const errorEl = root.querySelector('#analyticsError');
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
      try {
        const res = await fetch(`${this.apiBase}/reports/analytics?range=${encodeURIComponent(range)}`, {
          headers: authHeaders(),
        });
        const data = await res.json();
        if (res.status === 401 || res.status === 403) {
          returnToLogin();
          return;
        }
        if (!res.ok) throw new Error(data.message || 'Could not load sales analytics.');
        this.analyticsData = data;
        if (exportButton) exportButton.disabled = false;
        const summary = data.summary || {};
        root.querySelector('#analyticsGrossSales').textContent = peso(summary.gross_sales);
        root.querySelector('#analyticsDiscounts').textContent = peso(summary.total_discounts_given);
        root.querySelector('#analyticsNetRevenue').textContent = peso(summary.net_revenue);
        root.querySelector('#analyticsPaidOrders').textContent = String(summary.paid_order_count ?? 0);
        root.querySelector('#analyticsAverageOrder').textContent = peso(summary.average_order_value);
        renderAnalyticsChart('dailyRevenueChart', data.daily_revenue || [], 'date', 'revenue', peso);
        renderAnalyticsChart(
          'topItemsChart',
          data.top_items || [],
          'product_name',
          'quantity_sold',
          (quantity, row) => `${quantity} sold, ${peso(row.revenue)} revenue`,
        );
        const topItemsTable = root.querySelector('#topItemsTable');
        if (topItemsTable) {
          topItemsTable.innerHTML = (data.top_items || []).length
            ? `<table><thead><tr><th>Menu Item</th><th>Quantity Sold</th><th>Revenue</th></tr></thead><tbody>${data.top_items.map((row: any) => `
                <tr><td>${escapeHtml(row.product_name)}</td><td>${Number(row.quantity_sold) || 0}</td><td>${peso(row.revenue)}</td></tr>
              `).join('')}</tbody></table>`
            : '<p class="analytics-empty">No item sales for this period.</p>';
        }
        root.querySelectorAll('[data-analytics-range]').forEach((button: any) => {
          button.classList.toggle('active', button.dataset.analyticsRange === range);
        });
      } catch (error) {
        if (errorEl) {
          errorEl.textContent = error instanceof Error ? error.message : 'Could not load sales analytics.';
          errorEl.classList.remove('hidden');
        }
      }
    };

    const exportAnalyticsCsv = () => {
      if (!this.analyticsData) return;
      const csvCell = (value: any) => {
        let text = String(value ?? '');
        if (/^[=+\-@]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const summary = this.analyticsData.summary || {};
      const rows: any[][] = [
        ['Sales Analytics', this.analyticsRange],
        [],
        ['Metric', 'Value'],
        ['Gross Sales', summary.gross_sales ?? 0],
        ['Total Discounts Given', summary.total_discounts_given ?? 0],
        ['Net Revenue', summary.net_revenue ?? 0],
        ['Paid Order Count', summary.paid_order_count ?? 0],
        ['Average Order Value', summary.average_order_value ?? 0],
        [],
        ['Daily Revenue'],
        ['Date', 'Net Revenue'],
        ...(this.analyticsData.daily_revenue || []).map((row: any) => [row.date, row.revenue]),
        [],
        ['Top Selling Items'],
        ['Item', 'Quantity Sold', 'Revenue'],
        ...(this.analyticsData.top_items || []).map((row: any) => [row.product_name, row.quantity_sold, row.revenue]),
      ];
      const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `mr-hungry-sales-${this.analyticsRange}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const viewTitles: any = {
      dashboardView: 'Dashboard',
      menuView: 'Menu Management',
      salesView: 'Sales Logs',
      analyticsView: 'Sales Analytics',
      auditView: 'Audit Logs',
      usersView: 'User Management',
    };

    root.querySelectorAll('.nav-btn[data-view]').forEach((btn: any) => {
      btn.addEventListener('click', () => {
        root.querySelectorAll('.nav-btn[data-view]').forEach((b: any) => b.classList.remove('active'));
        btn.classList.add('active');

        const targetId = btn.dataset.view || 'dashboardView';
        ['dashboardView', 'menuView', 'salesView', 'analyticsView', 'auditView', 'usersView'].forEach((id) => {
          root.querySelector(`#${id}`)?.classList.toggle('hidden', id !== targetId);
        });
        const titleEl = root.querySelector('#topbarTitle');
        if (titleEl) titleEl.textContent = viewTitles[targetId] || 'Dashboard';

        if (targetId === 'dashboardView') loadDashboard();
        if (targetId === 'menuView') loadMenuData();
        if (targetId === 'salesView') loadSalesLogs();
        if (targetId === 'analyticsView') loadAnalytics();
        if (targetId === 'auditView') loadAuditLogs();
        if (targetId === 'usersView') loadUsers();
      });
    });

    root.querySelector('#refreshUsersBtn')?.addEventListener('click', () => loadUsers());
    root.querySelectorAll('[data-user-filter]').forEach((btn: any) => {
      btn.addEventListener('click', () => {
        this.userStatusFilter = (btn.dataset.userFilter as 'ALL' | 'ACTIVE' | 'INACTIVE') || 'ALL';
        root.querySelectorAll('[data-user-filter]').forEach((b: any) =>
          b.classList.toggle('active', b === btn)
        );
        renderUsersTable();
      });
    });

    root.querySelector('#createUserForm')?.addEventListener('submit', async (e: any) => {
      e.preventDefault();
      const errorEl = root.querySelector('#usersError');
      const submitBtn = root.querySelector('#createUserBtn');
      const usernameInput = root.querySelector('#newUsername');
      const passwordInput = root.querySelector('#newPassword');
      const roleSelect = root.querySelector('#newUserRole');

      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
      if (submitBtn) submitBtn.disabled = true;

      try {
        const res = await fetch(`${this.apiBase}/admin/users`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            username: usernameInput?.value.trim() || '',
            password: passwordInput?.value || '',
            role: roleSelect?.value || 'Cashier',
          }),
        });
        if (res.status === 401 || res.status === 403) {
          returnToLogin();
          return;
        }
        const result = await res.json();
        if (!res.ok) throw new Error(result.message || 'Could not create user account.');

        if (usernameInput) usernameInput.value = '';
        if (passwordInput) passwordInput.value = '';
        if (roleSelect) roleSelect.value = 'Cashier';
        await loadUsers();
      } catch (err) {
        if (errorEl) {
          errorEl.textContent =
            err instanceof Error ? err.message : 'Could not create user account.';
          errorEl.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    root.querySelectorAll('[data-analytics-range]').forEach((button: any) => {
      button.addEventListener('click', () => loadAnalytics(button.dataset.analyticsRange));
    });
    root.querySelector('#exportAnalyticsBtn')?.addEventListener('click', exportAnalyticsCsv);

    root.querySelector('#logoutBtn')?.addEventListener('click', returnToLogin);
    root.querySelector('#backBtn')?.addEventListener('click', returnToLogin);

    root.querySelector('#menuItemForm')?.addEventListener('submit', async (e: any) => {
      e.preventDefault();
      if (menuFormError) {
        menuFormError.textContent = '';
        menuFormError.classList.add('hidden');
      }
      const editId = root.querySelector('#editProductId')?.value || '';
      const payload = {
        product_name: root.querySelector('#productName')?.value.trim() || '',
        category_id: Number(root.querySelector('#categorySelect')?.value || 0),
        price: Number(root.querySelector('#productPrice')?.value || 0),
        availability: root.querySelector('#productAvailability')?.value || 'Available',
        image_url: imageUrlInput?.value.trim() || '',
        description: root.querySelector('#productDesc')?.value.trim() || null,
      };

      const url = editId ? `${this.apiBase}/products/${editId}` : `${this.apiBase}/products`;
      const method = editId ? 'PUT' : 'POST';
      const formData = new FormData();
      Object.entries(payload).forEach(([key, value]) => formData.append(key, String(value ?? '')));
      const imageFile = imageFileInput?.files?.[0];
      if (imageFile) formData.append('image', imageFile);

      try {
        const res = await fetch(url, {
          method,
          headers: { Authorization: `Bearer ${this.token}` },
          body: formData,
        });
        if (res.status === 401 || res.status === 403) {
          returnToLogin();
          return;
        }
        const result = await res.json();
        if (!res.ok) {
          if (menuFormError) {
            menuFormError.textContent = result.message || 'Could not save this menu item.';
            menuFormError.classList.remove('hidden');
          }
          return;
        }
        resetMenuForm();
        loadMenuData();
      } catch {
        if (menuFormError) {
          menuFormError.textContent = 'Cannot reach the menu service. Make sure the backend is running and try again.';
          menuFormError.classList.remove('hidden');
        }
      }
    });

    root.querySelector('#cancelEditBtn')?.addEventListener('click', resetMenuForm);
    root.querySelector('#filterSalesBtn')?.addEventListener('click', () => loadSalesLogs());
    root.querySelector('#filterAuditBtn')?.addEventListener('click', () => loadAuditLogs());

    if (!this.token) {
      returnToLogin();
      return;
    }
    showAdmin();
  }
}