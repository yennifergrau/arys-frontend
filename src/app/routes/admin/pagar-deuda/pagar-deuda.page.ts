import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonicModule, NavController, ToastController, ViewWillEnter } from '@ionic/angular';
import { MeritopService } from '../services/meritop.service';
import { addPayment } from '../interface/meritop.interface';
import { TabComponent } from 'src/app/shared/components/tab/tab.component';
import { jwtDecode } from 'jwt-decode';
import { catchError, finalize, map, of, switchMap, tap, throwError } from 'rxjs';
import {
  formatMeritopWarningMessage,
  getMeritopOperationMessage,
  isMeritopDuplicateTransaction,
  isMeritopOperationFailed,
  isMeritopWarningMessage,
} from '../utils/meritop-feedback.util';
import { DataArysService } from '../services/data-arys.service';
import { MeritopSummaryCacheService } from '../services/meritop-summary-cache.service';
import {
  certificateFromUserData,
  formatCedrifRif,
  pickActiveMembershipRow,
  resolveMeritopClientIdentity,
} from '../utils/meritop-identity.util';
import { NgxMaskDirective, provideNgxMask } from 'ngx-mask';
import { TokenStoreService } from 'src/app/shared/services/token-store.service';
import { environment } from 'src/environments/environment';
import { openWhatsappUrl } from 'src/app/shared/utils/whatsapp.util';

@Component({
  selector: 'app-pagar-deuda',
  templateUrl: './pagar-deuda.page.html',
  styleUrls: ['./pagar-deuda.page.scss'],
  standalone: true,
  imports: [IonicModule, CommonModule, FormsModule, TabComponent, NgxMaskDirective],
  providers: [DataArysService, provideNgxMask()]
})
export class PagarDeudaPage implements OnInit, ViewWillEnter {
  private meritopService = inject(MeritopService);
  private meritopCache = inject(MeritopSummaryCacheService);
  private dataArysService = inject(DataArysService);
  private tokenStore = inject(TokenStoreService);
  private navCtrl = inject(NavController);
  private toastCtrl = inject(ToastController);

  public showLoading = false;
  public showSuccess = false;
  public showVerificationError = false;
  public verificationErrorMessage = '02 Pago no encontrado con los datos proporcionados.';
  public debtAmount = 0;
  public limitAmount = 0;
  public creditAvailableAmount = 0;
  public minPayAmount = 0;
  public creditPayBefore = '';

  public membershipSummary: any = null;

  private accessTokenData: any = null;
  /** Evita doble refetch Meritop en la primera entrada (ngOnInit ya refresca). */
  private skipNextMeritopViewRefresh = true;

  public payAmount: number | null = null;
  /** Input de monto: se escribe como “céntimos” y se muestra con coma. */
  public payAmountDisplay = '';
  private payAmountCents = 0;
  public paymentType: '1' | '2' = '1';

  public readonly paymentTypes: Array<{ code: '1' | '2'; name: string }> = [
    { code: '1', name: 'Pago Móvil' },
    { code: '2', name: 'Transferencia' },
  ];

  public get selectedPaymentTypeName(): string {
    return this.paymentTypes.find(t => t.code === this.paymentType)?.name ?? 'Pago Móvil';
  }
  public reference = '';
  public bankCode = '';
  public payPhone = '';
  public paidOn = '';
  public concept = '';
  public isThirdPartyPayer = false;
  public payerDocType: 'V' | 'E' | 'J' | 'G' | 'P' = 'V';
  public payerDocId = '';
  public readonly payerDocTypes: Array<'V' | 'E' | 'J' | 'G' | 'P'> = ['V', 'E', 'J', 'G', 'P'];

  public setThirdPartyPayer(isThirdParty: boolean): void {
    this.isThirdPartyPayer = isThirdParty;
    if (!isThirdParty) {
      this.payerDocId = '';
    }
  }

  public onPayerDocIdInput(ev: any): void {
    const raw = (ev?.target?.value ?? '').toString();
    const digits = raw.replace(/\D/g, '').slice(0, 12);
    this.payerDocId = digits;
    if (ev?.target && ev.target.value !== digits) {
      ev.target.value = digits;
    }
  }

  public get todayDateString(): string {
    return this.toDateInputString(new Date());
  }

  public get yesterdayDateString(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.toDateInputString(d);
  }

  private toDateInputString(d: Date): string {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  public setToday(): void {
    this.paidOn = this.todayDateString;
  }

  public setYesterday(): void {
    this.paidOn = this.yesterdayDateString;
  }

  public isToday(val: string): boolean {
    return !!val && val === this.todayDateString;
  }

  public isYesterday(val: string): boolean {
    return !!val && val === this.yesterdayDateString;
  }

  public isDatePickerOpen = false;

  // Calendario Angular 100% nativo y robusto
  public calendarYear = new Date().getFullYear();
  public calendarMonth = new Date().getMonth();
  public readonly monthNames = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  public readonly weekDayNames = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];

  public get calendarTitle(): string {
    return `${this.monthNames[this.calendarMonth]} ${this.calendarYear}`;
  }

  public get calendarDays(): Array<{ day: number; dateString: string; isCurrentMonth: boolean; isFuture: boolean }> {
    const days: Array<{ day: number; dateString: string; isCurrentMonth: boolean; isFuture: boolean }> = [];
    const firstDayIndex = (new Date(this.calendarYear, this.calendarMonth, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(this.calendarYear, this.calendarMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(this.calendarYear, this.calendarMonth, 0).getDate();

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = firstDayIndex - 1; i >= 0; i--) {
      days.push({
        day: daysInPrevMonth - i,
        dateString: '',
        isCurrentMonth: false,
        isFuture: false
      });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dObj = new Date(this.calendarYear, this.calendarMonth, d);
      dObj.setHours(0, 0, 0, 0);
      const mStr = String(this.calendarMonth + 1).padStart(2, '0');
      const dStr = String(d).padStart(2, '0');
      days.push({
        day: d,
        dateString: `${this.calendarYear}-${mStr}-${dStr}`,
        isCurrentMonth: true,
        isFuture: dObj > today
      });
    }

    return days;
  }

  public prevMonth(): void {
    if (this.calendarMonth === 0) {
      this.calendarMonth = 11;
      this.calendarYear--;
    } else {
      this.calendarMonth--;
    }
  }

  public nextMonth(): void {
    if (!this.canGoNextMonth()) return;
    if (this.calendarMonth === 11) {
      this.calendarMonth = 0;
      this.calendarYear++;
    } else {
      this.calendarMonth++;
    }
  }

  public canGoNextMonth(): boolean {
    const today = new Date();
    return this.calendarYear < today.getFullYear() ||
      (this.calendarYear === today.getFullYear() && this.calendarMonth < today.getMonth());
  }

  public selectCalendarDay(item: { day: number; dateString: string; isCurrentMonth: boolean; isFuture: boolean }): void {
    if (!item.isCurrentMonth || item.isFuture || !item.dateString) {
      return;
    }
    this.paidOn = item.dateString;
    this.closeDateModal();
  }

  public isDaySelected(dateString: string): boolean {
    return !!dateString && this.paidOn === dateString;
  }

  public get displayFormattedDate(): string {
    if (!this.paidOn) {
      return 'DD/MM/AAAA';
    }
    const parts = this.paidOn.split('-');
    if (parts.length === 3) {
      const [year, month, day] = parts;
      return day + '/' + month + '/' + year;
    }
    return this.paidOn;
  }

  public openDateModal(): void {
    if (this.paidOn) {
      const parts = this.paidOn.split('-');
      if (parts.length === 3) {
        this.calendarYear = parseInt(parts[0], 10);
        this.calendarMonth = parseInt(parts[1], 10) - 1;
      }
    } else {
      const now = new Date();
      this.calendarYear = now.getFullYear();
      this.calendarMonth = now.getMonth();
    }
    this.isDatePickerOpen = true;
  }

  public closeDateModal(): void {
    this.isDatePickerOpen = false;
  }

  public openDatePicker(inputEl: HTMLInputElement): void {
    if (!inputEl) return;
    try {
      if (typeof inputEl.showPicker === 'function') {
        inputEl.showPicker();
      } else {
        inputEl.focus();
      }
    } catch {
      inputEl.focus();
    }
  }

  /** Bancos Venezuela (código pago móvil → nombre). */
  public readonly banksVE: Array<{ code: string; name: string }> = [
    { code: '0102', name: 'Banco de Venezuela' },
    { code: '0104', name: 'Venezolano de Crédito' },
    { code: '0105', name: 'Banco Mercantil' },
    { code: '0108', name: 'Banco Provincial' },
    { code: '0114', name: 'Bancaribe' },
    { code: '0115', name: 'Banco Exterior' },
    { code: '0128', name: 'Banco Caroní' },
    { code: '0134', name: 'Banesco' },
    { code: '0137', name: 'Banco Sofitasa' },
    { code: '0138', name: 'Banco Plaza' },
    { code: '0146', name: 'Banco de la Gente Emprendedora (BANGENTE)' },
    { code: '0151', name: 'BFC Banco Fondo Común' },
    { code: '0156', name: '100% Banco' },
    { code: '0157', name: 'DelSur Banco Universal' },
    { code: '0163', name: 'Banco del Tesoro' },
    { code: '0166', name: 'Banco Agrícola de Venezuela' },
    { code: '0168', name: 'Bancrecer' },
    { code: '0169', name: 'Mi Banco' },
    { code: '0171', name: 'Banco Activo' },
    { code: '0172', name: 'Bancamiga' },
    { code: '0173', name: 'Banco Internacional de Desarrollo' },
    { code: '0174', name: 'Banplus' },
    { code: '0175', name: 'Banco Bicentenario del Pueblo' },
    { code: '0177', name: 'Banco de la Fuerza Armada Nacional Bolivariana (BANFANB)' },
    { code: '0190', name: 'Citibank' },
    { code: '0191', name: 'Banco Nacional de Crédito (BNC)' },
  ];

  public get selectedBankName(): string {
    const code = (this.bankCode ?? '').toString().trim();
    if (!code) return '';
    return this.banksVE.find(b => b.code === code)?.name ?? '';
  }

  private formatAmountFromCents(cents: number): string {
    const safe = Number.isFinite(cents) ? Math.max(0, Math.trunc(cents)) : 0;
    const amount = safe / 100;
    // es-VE usa coma decimal; incluye separador de miles si aplica.
    return new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  }

  public onPayAmountInput(ev: any): void {
    const raw = (ev?.target?.value ?? '').toString();
    const digits = raw.replace(/\D/g, '');
    const cents = digits ? Number(digits) : 0;
    this.payAmountCents = Number.isFinite(cents) ? cents : 0;
    this.payAmount = this.payAmountCents > 0 ? this.payAmountCents / 100 : null;
    this.payAmountDisplay = digits ? this.formatAmountFromCents(this.payAmountCents) : '';
    if (ev?.target) {
      ev.target.value = this.payAmountDisplay;
    }
    try {
      // Mantener cursor al final en móvil
      if (ev?.target?.setSelectionRange) {
        const len = this.payAmountDisplay.length;
        ev.target.setSelectionRange(len, len);
      }
    } catch {
      // noop
    }
  }

  public onPayAmountBlur(): void {
    // Normaliza display si hay algo escrito
    if (this.payAmountCents > 0) {
      this.payAmountDisplay = this.formatAmountFromCents(this.payAmountCents);
    }
  }

  public onReferenceInput(ev: any): void {
    const raw = (ev?.target?.value ?? '').toString();
    const digits = raw.replace(/\D/g, '').slice(0, 20);
    this.reference = digits;
    if (ev?.target && ev.target.value !== digits) {
      ev.target.value = digits;
    }
  }

  private setPayAmountFromBs(amount: number): void {
    const safe = Math.max(0, this.toNumber(amount));
    this.payAmountCents = Math.round(safe * 100);
    this.payAmount = safe > 0 ? safe : null;
    this.payAmountDisplay = safe > 0 ? this.formatAmountFromCents(this.payAmountCents) : '';
  }

  public useTotalDebt(): void {
    this.setPayAmountFromBs(this.displayDebtAmount);
  }

  public useMinPay(): void {
    this.setPayAmountFromBs(this.minPayAmount);
  }

  public normalizePayPhone(value: string): string {
    let digits = (value ?? '').toString().replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('58') && (digits.length === 12 || digits.length === 13)) {
      const rest = digits.slice(2);
      digits = rest.startsWith('0') ? rest : `0${rest}`;
    } else if (digits.length === 10 && !digits.startsWith('0')) {
      digits = `0${digits}`;
    }
    return digits;
  }

  public normalizePaidOn(value: string): string {
    const raw = (value ?? '').toString().trim();
    if (!raw) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    const offset = d.getTimezoneOffset();
    const adjusted = new Date(d.getTime() - offset * 60000);
    return adjusted.toISOString().slice(0, 10);
  }

  public cardNumber = '';
  public docId: string | number = '';
  public docType = '';

  /** Cuenta receptora para abonos (customer/products → receiving_account). */
  public receivingAccount: {
    bankname: string;
    bankcode: string;
    clientid: string;
    phonenumber: string;
  } | null = null;


  // Evita “parpadeo” de saldos (membresía -> Meritop)
  public summaryReady = false;
  private membershipLoaded = false;
  private productLoaded = false;
  /** Evita redirección o toast duplicado si no hay deuda. */
  private debtGateHandled = false;

  private updateSummaryReady() {
    this.summaryReady = this.membershipLoaded && this.productLoaded;
    if (this.summaryReady) {
      void this.maybeBlockPagarDeudaWithoutDebt();
    }
  }

  /** Sin deuda no se permite usar esta pantalla (evita URL directa). */
  private async maybeBlockPagarDeudaWithoutDebt() {
    if (this.debtGateHandled || this.showSuccess) return;
    if (this.displayDebtAmount > 0) return;
    this.debtGateHandled = true;
    await this.showToast('No tienes deuda pendiente para abonar.', 'warning');
    this.navCtrl.navigateRoot('/admin/dashboard/sarys');
  }

  private toNumber(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      let normalized: string;
      if (trimmed.includes(',')) {
        normalized = trimmed.replace(/\./g, '').replace(',', '.');
      } else {
        normalized = trimmed;
      }
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /**
   * Pago mínimo: solo lo que envía Meritop en customer/products (varias claves posibles).
   * Si no viene ningún monto, 0 (no se calcula nada en el cliente).
   */
  private resolveMeritopMinPayment(product: any): number {
    if (!product || typeof product !== 'object') return 0;
    const candidates = [
      product.amount_share_to_pay,
      product.amount_share_to_pay_converted,
      product.min_pay,
      product.minimum_payment,
      product.share_to_pay,
    ];
    for (const c of candidates) {
      const n = this.toNumber(c);
      if (n > 0) return parseFloat(n.toFixed(2));
    }
    return 0;
  }

  private mapReceivingAccount(product: any): void {
    const ra = product?.receiving_account;
    if (!ra || typeof ra !== 'object') {
      this.receivingAccount = null;
      return;
    }
    const bankname = ra.bankname != null ? String(ra.bankname).trim() : '';
    const bankcode = ra.bankcode != null ? String(ra.bankcode).trim() : '';
    const clientid = ra.clientid != null ? String(ra.clientid).trim() : '';
    const phonenumber = ra.phonenumber != null ? String(ra.phonenumber).trim() : '';
    if (!bankname && !bankcode && !clientid && !phonenumber) {
      this.receivingAccount = null;
      return;
    }
    this.receivingAccount = { bankname, bankcode, clientid, phonenumber };
  }

  constructor() {
    const token = this.tokenStore.getAccessTokenSync();
    if (token) {
      try {
        this.accessTokenData = jwtDecode(token);
      } catch (e) {
        console.error('Token invalido', e);
      }
    }
  }

  ngOnInit() {
    if (!this.paidOn) {
      this.setToday();
    }
    this.summaryReady = false;
    this.membershipLoaded = false;
    this.productLoaded = false;
    /** Siempre: sin esto, la ruta con caché omite `loadCustomerProduct` y docType/docId quedan vacíos. */
    this.syncIdentityFromToken();
    this.loadMembershipSummary();
    // Si Inicio ya precargó Meritop, no lo volvemos a pedir aquí.
    const usedCache = this.hydrateMeritopFromCache();
    if (usedCache) {
      this.productLoaded = true;
      this.updateSummaryReady();
    }
    this.loadCustomerProduct(usedCache);
  }

  ionViewWillEnter(): void {
    this.showVerificationError = false;
    if (this.skipNextMeritopViewRefresh) {
      this.skipNextMeritopViewRefresh = false;
      return;
    }
    this.refreshMeritopSilent();
  }

  private hydrateMeritopFromCache(): boolean {
    try {
      const cached = this.meritopCache.read();
      if (!cached) return false;
      const limit = this.toNumber(cached?.limit ?? 0);
      const available = this.toNumber(cached?.available ?? 0);
      if (limit <= 0) return false;
      this.limitAmount = limit;
      this.creditAvailableAmount = available;
      this.debtAmount = this.toNumber(cached?.amount_used ?? 0);
      this.minPayAmount = this.resolveMeritopMinPayment({
        amount_share_to_pay: cached?.amount_share_to_pay,
        amount_share_to_pay_converted: cached?.amount_share_to_pay_converted,
        min_pay: cached?.min_pay,
        minimum_payment: cached?.minimum_payment,
        share_to_pay: cached?.share_to_pay,
      });
      this.creditPayBefore = cached?.credit_pay_before != null ? String(cached.credit_pay_before) : '';
      this.cardNumber = cached?.cardnumber != null ? String(cached.cardnumber) : this.cardNumber;
      // Guardado desde Inicio: permite mostrar Pago móvil sin refetch.
      if (cached?.receiving_account) {
        this.mapReceivingAccount({ receiving_account: cached.receiving_account });
      }
      return true;
    } catch {
      return false;
    }
  }

  private loadMembershipSummary() {
    const idRaw = sessionStorage.getItem('id_member');
    const idMember = idRaw ? Number(idRaw) : NaN;
    const validIdMember = !Number.isNaN(idMember) && idMember > 0 ? idMember : null;
    const email = this.accessTokenData?.email != null ? String(this.accessTokenData.email).trim() : null;

    this.dataArysService
      .get_membership_for_user({ id_member: validIdMember, email })
      .subscribe({
        next: (res: any) => {
          const rows = res?.status && Array.isArray(res.data) ? res.data : [];
          const row = pickActiveMembershipRow(rows, {
            idMember: validIdMember,
            certificate: certificateFromUserData() || null,
          });
          if (!row) {
            this.membershipSummary = null;
            this.membershipLoaded = true;
            this.updateSummaryReady();
            return;
          }
          const prevDocType = this.docType;
          const prevDocId = this.docId;
          this.membershipSummary = {
            credit_line_id: row['credit_line_id'] != null ? String(row['credit_line_id']) : null,
            cedrif_credit: row['cedrif_credit'] != null ? String(row['cedrif_credit']) : null,
            credit_limit: row['credit_limit'],
            credit_available: row['credit_available'],
            credit_used: row['credit_used'],
          };
          this.syncIdentityFromToken();
          if (
            (!this.cardNumber && this.membershipSummary.credit_line_id) ||
            prevDocType !== this.docType ||
            String(prevDocId) !== String(this.docId)
          ) {
            if (!this.cardNumber && this.membershipSummary.credit_line_id) {
              this.cardNumber = this.membershipSummary.credit_line_id;
            }
            this.loadCustomerProduct(true);
          }
          this.membershipLoaded = true;
          this.updateSummaryReady();
        },
        error: () => {
          this.membershipSummary = null;
          this.membershipLoaded = true;
          this.updateSummaryReady();
        }
      });
  }

  private getIdentity() {
    return resolveMeritopClientIdentity({
      membershipRow: this.membershipSummary,
      accessToken: this.tokenStore.getAccessTokenSync(),
    });
  }

  /** Rellena docType/docId desde token o userData (necesario aunque Meritop venga solo de caché). */
  private syncIdentityFromToken(): void {
    const identity = this.getIdentity();
    if (!identity) return;
    this.docType = identity.doctype;
    this.docId = identity.docid;
  }

  private persistMeritopCacheFromProduct(product: any): void {
    this.meritopCache.persistFromProduct(product);
  }

  private applyMeritopProductFromResponse(result: any): void {
    const product = result?.products?.[0];
    if (!product) return;
    this.debtAmount = this.toNumber(product.amount_used ?? product.present_debt_amt ?? 0);
    this.limitAmount = this.toNumber(product.limit ?? 0);
    this.creditAvailableAmount = this.toNumber(product.available ?? 0);
    this.cardNumber = String(product.cardnumber ?? '');
    this.minPayAmount = this.resolveMeritopMinPayment(product);
    this.mapReceivingAccount(product);
    this.creditPayBefore = String(product.credit_pay_before ?? '');
    this.persistMeritopCacheFromProduct(product);
  }

  /**
   * Vuelve a pedir `customer/products` y persiste caché (misma fuente que Inicio / órdenes).
   * Encadenado tras addPayment para que el saldo refleje lo último antes de cerrar el loading.
   */
  private refreshMeritopFromServer$() {
    const identity = this.getIdentity();
    if (!identity) {
      return of(undefined);
    }
    return this.meritopCache.refreshFromServer$(identity).pipe(
      tap((product: unknown) => {
        if (product) this.applyMeritopProductFromResponse({ products: [product] });
      }),
      map(() => undefined),
      catchError(() => {
        void this.showToast('No se pudo actualizar el saldo.', 'warning');
        return of(undefined);
      })
    );
  }

  private refreshMeritopSilent(): void {
    const identity = this.getIdentity();
    if (!identity) return;
    this.meritopCache.refreshFromServer$(identity).subscribe({
      next: (product) => {
        if (product) this.applyMeritopProductFromResponse({ products: [product] });
      },
    });
  }

  private loadCustomerProduct(silentRefresh = false) {
    const identity = this.getIdentity();
    if (!identity) {
      this.productLoaded = true;
      this.updateSummaryReady();
      return;
    }

    this.docType = identity.doctype;
    this.docId = identity.docid;

    this.meritopCache.refreshFromServer$(identity).subscribe({
      next: (product) => {
        if (product) this.applyMeritopProductFromResponse({ products: [product] });
      },
      error: () => {
        if (!silentRefresh) {
          void this.showToast('No se pudo cargar la informacion de tu tarjeta.', 'warning');
        }
      },
      complete: () => {
        this.productLoaded = true;
        this.updateSummaryReady();
      },
    });
  }

  get displayCreditLimit(): number {
    const cLim = this.toNumber(this.limitAmount);
    const mLim = this.toNumber(this.membershipSummary?.credit_limit);
    if (cLim <= 0 && mLim > 0) return mLim;
    return cLim;
  }

  get displayDebtAmount(): number {
    const cDebt = this.toNumber(this.debtAmount);
    const mDebt = this.toNumber(this.membershipSummary?.credit_used);
    if (this.toNumber(this.limitAmount) <= 0 && mDebt > 0) return mDebt;
    return cDebt;
  }

  get availableAmount(): number {
    if (this.toNumber(this.limitAmount) > 0) {
      return this.toNumber(this.creditAvailableAmount);
    }
    return this.toNumber(this.membershipSummary?.credit_available);
  }

  get hasDebt(): boolean {
    return this.summaryReady && this.displayDebtAmount > 0;
  }

  get cardMask(): string {
    const card = (this.cardNumber || '').trim();
    if (!card) return '----';
    return `**** ${card.slice(-4)}`;
  }

  get isPayBeforeExpired(): boolean {
    if (!this.summaryReady || !this.hasDebt || this.minPayAmount <= 0) return false;
    const raw = (this.creditPayBefore ?? '').toString().trim();
    if (!raw) return false;
    let targetDate: Date | null = null;
    if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(raw)) {
      const parts = raw.slice(0, 10).split(/[-/]/);
      targetDate = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    } else if (/^\d{2}[-/]\d{2}[-/]\d{4}/.test(raw)) {
      const parts = raw.slice(0, 10).split(/[-/]/);
      targetDate = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
    } else {
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) targetDate = d;
    }
    if (!targetDate || Number.isNaN(targetDate.getTime())) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    targetDate.setHours(0, 0, 0, 0);
    return targetDate.getTime() < today.getTime();
  }

  get payBeforeLabel(): string {
    return this.isPayBeforeExpired ? 'Venció el' : 'Pague antes de';
  }

  get formattedPayBefore(): string {
    const raw = (this.creditPayBefore ?? '').toString().trim();
    if (!raw) return '--';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    return new Intl.DateTimeFormat('es-VE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date);
  }

  public async confirmPayment() {
    if (!this.hasDebt) {
      this.showToast('No tienes deuda pendiente para pagar.', 'warning');
      return;
    }
    if (!this.payAmount || this.payAmount <= 0) {
      this.showToast('El monto debe ser mayor a 0', 'warning');
      return;
    }

    if (this.displayDebtAmount > 0 && this.payAmount > this.displayDebtAmount + 1) {
      this.showToast('Recuerda no pagar más de tu deuda actual.', 'warning');
      return;
    }

    this.syncIdentityFromToken();
    if (!this.cardNumber && this.membershipSummary?.credit_line_id) {
      this.cardNumber = String(this.membershipSummary.credit_line_id).trim();
    }

    if (!this.docType || !this.docId || !this.cardNumber) {
      this.showToast('Faltan datos del cliente o de la tarjeta.', 'warning');
      return;
    }

    const cleanReference = (this.reference ?? '').toString().replace(/\D/g, '');
    this.reference = cleanReference;

    const cleanPhone = this.normalizePayPhone(this.payPhone);
    this.payPhone = cleanPhone;

    if (!this.bankCode || !cleanPhone || !this.paidOn || !cleanReference || !this.paymentType) {
      this.showToast('Por favor, complete todos los campos obligatorios (incluyendo la referencia).', 'warning');
      return;
    }

    if (!/^0\d{10}$/.test(cleanPhone)) {
      this.showToast('Ingresa un número de teléfono válido de 11 dígitos (ej. 04141234567).', 'warning');
      return;
    }

    if (cleanReference.length < 4 || cleanReference.length > 20) {
      this.showToast('El número de referencia debe tener entre 4 y 20 dígitos.', 'warning');
      return;
    }

    const clientIdentity = {
      doctype: String(this.docType).trim().toUpperCase(),
      docid: Number(this.docId)
    };

    let payerIdentity = { ...clientIdentity };
    if (this.isThirdPartyPayer) {
      const cleanPayerDocType = String(this.payerDocType || '').trim().toUpperCase();
      const cleanPayerDocId = (this.payerDocId ?? '').toString().replace(/\D/g, '');
      this.payerDocId = cleanPayerDocId;

      if (!cleanPayerDocType || !/^\d{5,12}$/.test(cleanPayerDocId)) {
        this.showToast('Ingresa una cédula o RIF válido de la persona que realizó el pago.', 'warning');
        return;
      }

      payerIdentity = {
        doctype: cleanPayerDocType,
        docid: Number(cleanPayerDocId)
      };
    }

    this.showLoading = true;
    this.showVerificationError = false;

    const paymentData: addPayment = {
      ip: '127.0.0.1',
      channel: 'APP',
      client: clientIdentity,
      payer: payerIdentity,
      cardnumber: String(this.cardNumber).trim(),
      amount: this.payAmount,
      payphone: cleanPhone,
      paidon: this.normalizePaidOn(this.paidOn),
      bankcode: String(this.bankCode).trim(),
      concept: this.concept.trim() || 'Abono cupo ARYS',
      paymentType: String(this.paymentType || '1'),
      reference: cleanReference
    };

    this.meritopService
      .addPayment(paymentData)
      .pipe(
        switchMap((res) => {
          if (isMeritopOperationFailed(res)) {
            if (isMeritopDuplicateTransaction(res)) {
              const err: any = new Error(
                getMeritopOperationMessage(
                  res,
                  '02 Datos de transacción usados en otro pago. Su pago no pudo ser verificado'
                )
              );
              err.raw = res;
              err.code = (res as any)?.error?.code ?? (res as any)?.code ?? 706;
              err.isDuplicate = true;
              return throwError(() => err);
            }
            return throwError(
              () =>
                new Error(
                  getMeritopOperationMessage(res, 'No se pudo registrar el abono. Intenta de nuevo.')
                )
            );
          }
          // Pantalla "Abono realizado" en cuanto el POST responde OK (no esperar refresh).
          this.showSuccess = true;

          const paymentId = res?.payid != null ? String(res.payid).trim() : '';
          const bank = String(res?.payment_orig?.bankcode ?? paymentData.bankcode ?? '').trim();
          const phone = String(res?.payment_orig?.phonenumber ?? paymentData.payphone ?? '').trim();
          const rif = String(
            res?.payment_orig?.clientid ?? formatCedrifRif(this.docType, this.docId)
          ).trim();
          const reference = String(
            paymentData.reference || res?.payment_orig?.payment_reference || ''
          ).trim();

          // Persistencia adicional en ARYS: no bloquea la UI si falla.
          const save$ = paymentId
            ? this.dataArysService.save_credit_payment({ payment_id: paymentId, bank, phone, rif, reference }).pipe(
                catchError(() => of(null))
              )
            : of(null);

          return save$.pipe(
            switchMap(() =>
              this.refreshMeritopFromServer$().pipe(
                map(() => res),
                catchError(() => of(res))
              )
            )
          );
        }),
        finalize(() => {
          this.showLoading = false;
        })
      )
      .subscribe({
        next: async () => {
          await this.showToast('¡Abono registrado correctamente!', 'success');
          this.loadMembershipSummary();
        },
        error: async (err) => {
          console.error('Error en pago:', err);
          if (
            isMeritopDuplicateTransaction(err) ||
            isMeritopDuplicateTransaction(err?.error) ||
            isMeritopDuplicateTransaction(err?.raw)
          ) {
            this.verificationErrorMessage = getMeritopOperationMessage(
              err?.error ?? err?.raw ?? err,
              '02 Pago no encontrado con los datos proporcionados.'
            );
            this.showVerificationError = true;
            if (this.paymentType === '1') {
              void this.showToast('Código 02: Si realizaste el pago por Pago Móvil, repórtalo como Transferencia.', 'warning');
            }
            return;
          }

          let msg =
            err?.message && String(err.message).trim()
              ? String(err.message)
              : 'Error al procesar el pago. Intente de nuevo.';
          if (typeof msg === 'string' && msg.includes('Http failure response')) {
            msg = 'No se pudo conectar con el servidor. Verifica tu conexión a internet o intenta nuevamente.';
          }
          const isWarning = isMeritopWarningMessage(msg);
          if (isWarning) {
            msg = formatMeritopWarningMessage(msg);
          }
          await this.showToast(msg, isWarning ? 'warning' : 'danger');
        },
      });
  }

  public goBack() {
    if (this.showVerificationError) {
      this.dismissVerificationError();
    } else if (this.showSuccess) {
      this.navCtrl.navigateRoot('/admin/dashboard/sarys');
    } else {
      this.navCtrl.back();
    }
  }

  public finishVerification(): void {
    this.showVerificationError = false;
    this.navCtrl.navigateRoot('/admin/dashboard/sarys');
  }

  public dismissVerificationError(): void {
    this.showVerificationError = false;
  }

  public retryAsTransfer(): void {
    this.paymentType = '2';
    this.showVerificationError = false;
    void this.showToast('Método cambiado a Transferencia. Presiona "Confirmar pago" para reintentar.', 'warning');
  }

  private getClientFullName(): string {
    let clientName = '';
    try {
      const rawUser = localStorage.getItem('userData');
      const u = rawUser ? JSON.parse(rawUser) : null;
      clientName = [u?.name, u?.lastname, u?.first_name, u?.last_name]
        .filter(Boolean)
        .join(' ')
        .trim();
    } catch {
      // noop
    }
    if (!clientName && this.accessTokenData) {
      clientName = [this.accessTokenData?.name, this.accessTokenData?.sub_ape]
        .filter(Boolean)
        .join(' ')
        .trim();
    }
    return clientName;
  }

  private getClientCedula(): string {
    if (this.docType && this.docId) {
      return `${String(this.docType).toUpperCase()}-${this.docId}`;
    }
    const identity = this.getIdentity();
    if (identity && identity.docid) {
      const prefix = (identity.doctype || 'V').toUpperCase();
      return `${prefix}-${identity.docid}`;
    }
    try {
      const rawUser = localStorage.getItem('userData');
      const u = rawUser ? JSON.parse(rawUser) : null;
      if (u?.cedula || u?.cedrif || u?.docid) {
        return String(u.cedula || u.cedrif || u.docid);
      }
    } catch {
      // noop
    }
    return '';
  }

  public openMeritopWhatsappSupport(): void {
    const raw =
      environment.contact?.whatsappMeritopPhone ||
      environment.contact?.whatsappFinancingPhone ||
      '584242318020';
    const phone = String(raw).replace(/\D/g, '');

    const clientName = this.getClientFullName();
    const clientCedula = this.getClientCedula();
    const bankName = this.selectedBankName || this.bankCode || 'No especificado';
    const amountStr = this.payAmountDisplay
      ? `${this.payAmountDisplay} Bs`
      : `${Number(this.payAmount || 0).toFixed(2)} Bs`;

    const lines = [
      '¡Hola! Necesito apoyo con la verificación de un pago para mi cupo ARYS.',
      '',
      'El sistema indicó: "02 Datos de transacción usados en otro pago. Su pago no pudo ser verificado".',
      '',
      '📌 Datos del cliente y del pago:',
      clientName ? `• Cliente: ${clientName}` : '',
      clientCedula ? `• Cédula/RIF: ${clientCedula}` : '',
      this.isThirdPartyPayer && this.payerDocId
        ? `• Cédula/RIF del pagador: ${this.payerDocType}-${this.payerDocId}`
        : '',
      `• Método intentado: ${this.selectedPaymentTypeName}`,
      this.payPhone ? `• Teléfono emisor: ${this.payPhone}` : '',
      `• Banco emisor: ${bankName}`,
      this.reference ? `• Referencia: ${this.reference}` : '',
      `• Monto: ${amountStr}`,
      this.paidOn ? `• Fecha: ${this.paidOn}` : '',
      this.concept ? `• Concepto: ${this.concept}` : '',
      '',
      '¿Podrían ayudarme a verificarlo manualmente, por favor?'
    ].filter(Boolean);

    const text = lines.join('\n');
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
    openWhatsappUrl(url);
  }

  public goToMovements() {
    this.navCtrl.navigateForward('/admin/movimientos');
  }

  /** En móvil, copiar RIF/teléfono/código evita errores al hacer el pago. */
  public async copyReceivingValue(value: string, label: string) {
    const v = (value ?? '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      await this.showToast(`${label} copiado al portapapeles`, 'success');
    } catch {
      await this.showToast('No se pudo copiar. Selecciona el texto manualmente.', 'warning');
    }
  }

  private async showToast(message: string, color: string) {
    const toast = await this.toastCtrl.create({
      message,
      duration: 2000,
      color,
      position: 'bottom'
    });
    toast.present();
  }

  public contactFinancingSupport(): void {
    const clientName = this.getClientFullName();
    const clientCedula = this.getClientCedula();

    const lines = [
      '¡Hola, buen día! Quisiera aclarar dudas sobre el pago o saldo de mi financiamiento activo de ARYS.',
      '',
      '📌 Datos del cliente:',
      clientName ? `• Cliente: ${clientName}` : '',
      clientCedula ? `• Cédula/RIF: ${clientCedula}` : '',
    ].filter(Boolean);

    const text = lines.join('\n');
    const raw = environment.contact?.whatsappFinancingPhone || '584242318020';
    const phone = raw.replace(/\D/g, '');
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
    openWhatsappUrl(url);
  }
}
