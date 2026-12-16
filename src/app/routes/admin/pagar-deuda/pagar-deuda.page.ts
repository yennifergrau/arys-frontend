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
import { sharePaymentReceipt } from '../utils/payment-receipt-share.util';
import { TokenStoreService } from 'src/app/shared/services/token-store.service';
import { environment } from 'src/environments/environment';
import { openWhatsappUrl } from 'src/app/shared/utils/whatsapp.util';

export type PayDebtStep = 'method' | 'destination' | 'form' | 'review' | 'receipt' | 'hard-error';
export type ReviewSubStep = 1 | 2 | 3 | 4 | 5 | 6;

export interface CompletedPaymentReceipt {
  amount: number;
  reference: string;
  formattedPhone: string;
  bankLabel: string;
  dateTimeLabel: string;
  paymentMethodLabel: string;
}

@Component({
  selector: 'app-pagar-deuda',
  templateUrl: './pagar-deuda.page.html',
  styleUrls: ['./pagar-deuda.page.scss'],
  standalone: true,
  imports: [IonicModule, CommonModule, FormsModule, TabComponent],
  providers: [DataArysService],
})
export class PagarDeudaPage implements OnInit, ViewWillEnter {
  private meritopService = inject(MeritopService);
  private meritopCache = inject(MeritopSummaryCacheService);
  private dataArysService = inject(DataArysService);
  private tokenStore = inject(TokenStoreService);
  private navCtrl = inject(NavController);
  private toastCtrl = inject(ToastController);

  public currentStep: PayDebtStep = 'method';
  public reviewSubStep: ReviewSubStep = 1;
  private returnToSummaryAfterEdit = false;

  public showLoading = false;
  public sharingReceipt = false;
  public verificationErrorMessage = '02 Pago no encontrado con los datos proporcionados.';

  // Saldos y resumen de deuda
  public debtAmount = 0;
  public debtConvertedAmount = 0;
  public limitAmount = 0;
  public creditAvailableAmount = 0;
  public minPayAmount = 0;
  public minPayConvertedAmount = 0;
  public creditPayBefore = '';
  public membershipSummary: any = null;

  private accessTokenData: any = null;
  private skipNextMeritopViewRefresh = true;

  // Datos del formulario de reporte
  public paymentType: '1' | '2' = '1';
  public readonly phonePrefixes: string[] = ['0412', '0414', '0416', '0422', '0424', '0426'];
  public phonePrefix = '0412';
  public phoneBody = '';

  public bankCode = '';
  public bankSearchQuery = '';

  public readonly payerDocTypes: Array<'V' | 'E' | 'J' | 'G' | 'P'> = ['V', 'E', 'J', 'G', 'P'];
  public payerDocType: 'V' | 'E' | 'J' | 'G' | 'P' = 'V';
  public payerDocId = '';
  private payerDocTouchedByUser = false;

  public reference = '';
  public paidOn = '';
  public concept = '';

  public payAmount: number | null = null;
  public payAmountDisplay = '';
  private payAmountCents = 0;

  // Estados de edición dentro del asistente "Revisa tu pago (1 de 6)"
  public editingReviewPhone = false;
  public editingReviewAmount = false;

  // Modales selectores tipo bottom-sheet (Prefijo, Banco, Tipo Doc, Calendario)
  public isPrefixModalOpen = false;
  public isBankModalOpen = false;
  public isDocTypeModalOpen = false;
  public isDatePickerOpen = false;

  // Aviso de cambio de banco receptor (Banco Plaza)
  public isBankChangeNoticeOpen = true;

  // Feedback copiar todos los datos
  public allCopiedFeedback = false;
  private allCopiedTimer: any = null;

  // Recibo generado tras pago exitoso
  public completedReceipt: CompletedPaymentReceipt | null = null;

  // Identidad del titular y tarjeta Meritop
  public cardNumber = '';
  public docId: string | number = '';
  public docType = '';

  // Cuenta destino Pago Móvil
  public receivingAccount: {
    bankname: string;
    bankcode: string;
    clientid: string;
    phonenumber: string;
  } | null = null;

  public summaryReady = false;
  private membershipLoaded = false;
  private productLoaded = false;
  private debtGateHandled = false;

  /** Bancos de Venezuela ordenados como en la banca nacional / Xtracash */
  public readonly banksVE: Array<{ code: string; name: string }> = [
    { code: '0001', name: 'BCV' },
    { code: '0175', name: 'BDT (Bicentenario)' },
    { code: '0102', name: 'Venezuela' },
    { code: '0104', name: 'Venezolano de Crédito' },
    { code: '0105', name: 'Mercantil' },
    { code: '0108', name: 'Provincial' },
    { code: '0114', name: 'Bancaribe' },
    { code: '0115', name: 'Exterior' },
    { code: '0128', name: 'Caroní' },
    { code: '0134', name: 'Banesco' },
    { code: '0137', name: 'Sofitasa' },
    { code: '0138', name: 'Banco Plaza' },
    { code: '0146', name: 'Bangente' },
    { code: '0151', name: 'BFC Fondo Común' },
    { code: '0156', name: '100% Banco' },
    { code: '0157', name: 'DelSur' },
    { code: '0163', name: 'Banco del Tesoro' },
    { code: '0166', name: 'Banco Agrícola' },
    { code: '0168', name: 'Bancrecer' },
    { code: '0169', name: 'R4 / Mi Banco' },
    { code: '0171', name: 'Banco Activo' },
    { code: '0172', name: 'Bancamiga' },
    { code: '0173', name: 'Internacional de Desarrollo' },
    { code: '0174', name: 'Banplus' },
    { code: '0177', name: 'BANFANB' },
    { code: '0178', name: 'N58 Banco Digital' },
    { code: '0191', name: 'BNC' },
  ];

  // Calendario Angular 100% nativo (mismo que ya tenía PagarDeuda / Movimientos)
  public calendarYear = new Date().getFullYear();
  public calendarMonth = new Date().getMonth();
  public readonly monthNames = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
  ];
  public readonly weekDayNames = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];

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

  ngOnInit(): void {
    this.summaryReady = false;
    this.membershipLoaded = false;
    this.productLoaded = false;
    this.syncIdentityFromToken();
    this.prefillPayerDocumentFromClient();
    this.loadMembershipSummary();

    const usedCache = this.hydrateMeritopFromCache();
    if (usedCache) {
      this.productLoaded = true;
      this.updateSummaryReady();
    }
    this.loadCustomerProduct(usedCache);
  }

  ionViewWillEnter(): void {
    if (this.currentStep === 'method') {
      this.isBankChangeNoticeOpen = true;
    }
    if (this.skipNextMeritopViewRefresh) {
      this.skipNextMeritopViewRefresh = false;
      return;
    }
    if (this.currentStep !== 'receipt') {
      this.refreshMeritopSilent();
    }
  }

  public closeBankChangeNotice(): void {
    this.isBankChangeNoticeOpen = false;
  }

  // ---------------------------------------------------------------------------
  // Navegación entre pasos
  // ---------------------------------------------------------------------------

  public get headerTitle(): string {
    switch (this.currentStep) {
      case 'method':
        return 'Pagar deuda';
      case 'destination':
        return 'Datos de pago';
      case 'form':
        return 'Reporta tu pago';
      case 'review':
        return 'Revisa tu pago';
      case 'receipt':
        return 'Recibo de pago';
      case 'hard-error':
        return 'Verificación';
      default:
        return 'Pagar deuda';
    }
  }

  public get stepBadgeLabel(): string {
    switch (this.currentStep) {
      case 'method':
        return 'Paso 1 de 3';
      case 'destination':
        return 'Paso 2 de 3';
      case 'form':
        return this.paymentType === '1' && this.receivingAccount ? 'Paso 3 de 3' : 'Paso 2 de 2';
      default:
        return 'Club ARYS';
    }
  }

  public get cardMask(): string {
    const card = (this.cardNumber || '').replace(/\D/g, '');
    if (card.length >= 4) return `•••• ${card.slice(-4)}`;
    return 'Cupo activo';
  }

  public get selectedPaymentTypeName(): string {
    return this.paymentType === '2' ? 'Transferencia' : 'Pago Móvil';
  }

  public get reviewProgressPercent(): number {
    return (this.reviewSubStep / 6) * 100;
  }

  public selectPaymentMethod(type: '1' | '2'): void {
    this.paymentType = type;
    if (type === '1' && this.receivingAccount) {
      this.currentStep = 'destination';
    } else {
      this.currentStep = 'form';
    }
    this.scrollToTop();
  }

  public openDestinationFromForm(): void {
    if (this.receivingAccount) {
      this.currentStep = 'destination';
      this.scrollToTop();
    }
  }

  public continueFromDestination(): void {
    this.currentStep = 'form';
    this.scrollToTop();
  }

  public cancelReport(): void {
    this.editingReviewPhone = false;
    this.editingReviewAmount = false;
    this.returnToSummaryAfterEdit = false;
    this.currentStep = 'method';
    this.scrollToTop();
  }

  public handleHeaderBack(): void {
    if (this.showLoading) return;

    if (this.currentStep === 'receipt') {
      this.finishPayment();
      return;
    }

    if (this.currentStep === 'hard-error') {
      this.currentStep = 'review';
      this.reviewSubStep = 6;
      this.scrollToTop();
      return;
    }

    if (this.currentStep === 'review') {
      this.editingReviewPhone = false;
      this.editingReviewAmount = false;
      if (this.returnToSummaryAfterEdit) {
        this.returnToSummaryAfterEdit = false;
        this.reviewSubStep = 6;
      } else if (this.reviewSubStep > 1) {
        this.reviewSubStep = (this.reviewSubStep - 1) as ReviewSubStep;
      } else {
        this.currentStep = 'form';
      }
      this.scrollToTop();
      return;
    }

    if (this.currentStep === 'form') {
      if (this.paymentType === '1' && this.receivingAccount) {
        this.currentStep = 'destination';
      } else {
        this.currentStep = 'method';
      }
      this.scrollToTop();
      return;
    }

    if (this.currentStep === 'destination') {
      this.currentStep = 'method';
      this.scrollToTop();
      return;
    }

    this.navCtrl.back();
  }

  private scrollToTop(): void {
    try {
      const container = document.querySelector('app-pagar-deuda .overflow-auto');
      if (container) {
        container.scrollTop = 0;
      }
    } catch {
      // noop
    }
  }

  // ---------------------------------------------------------------------------
  // Flujo guiado "Revisa tu pago - 1 de 6"
  // ---------------------------------------------------------------------------

  private startGuidedReview(): void {
    this.reviewSubStep = 1;
    this.returnToSummaryAfterEdit = false;
    this.editingReviewPhone = false;
    this.editingReviewAmount = false;
    this.bankSearchQuery = '';
    this.currentStep = 'review';
    this.scrollToTop();
  }

  private advanceFromReviewStep(nextStep: ReviewSubStep): void {
    if (this.returnToSummaryAfterEdit) {
      this.returnToSummaryAfterEdit = false;
      this.reviewSubStep = 6;
    } else {
      this.reviewSubStep = nextStep;
    }
    this.scrollToTop();
  }

  public confirmReviewPhone(): void {
    const clean = this.fullPayPhone;
    if (!/^0\d{10}$/.test(clean)) {
      void this.showToast('Ingresa los 7 dígitos válidos del número de teléfono.', 'warning');
      this.editingReviewPhone = true;
      return;
    }
    this.editingReviewPhone = false;
    this.advanceFromReviewStep(2);
  }

  public startEditReviewPhone(): void {
    this.editingReviewPhone = true;
  }

  public confirmReviewBank(): void {
    if (!this.bankCode) {
      void this.showToast('Selecciona el banco desde el que realizaste el pago.', 'warning');
      return;
    }
    this.advanceFromReviewStep(3);
  }

  public confirmReviewDate(): void {
    if (!this.paidOn) {
      void this.showToast('Selecciona la fecha que aparece en tu comprobante.', 'warning');
      return;
    }
    this.advanceFromReviewStep(4);
  }

  public confirmReviewReferenceAndPayer(): void {
    const cleanRef = (this.reference ?? '').replace(/\D/g, '');
    this.reference = cleanRef;
    if (cleanRef.length < 4 || cleanRef.length > 20) {
      void this.showToast('La referencia debe tener entre 4 y 20 dígitos.', 'warning');
      return;
    }
    const cleanDoc = (this.payerDocId ?? '').replace(/\D/g, '');
    this.payerDocId = cleanDoc;
    if (!/^\d{5,12}$/.test(cleanDoc)) {
      void this.showToast('Ingresa un documento del pagador válido.', 'warning');
      return;
    }
    this.advanceFromReviewStep(5);
  }

  public confirmReviewAmount(): void {
    if (!this.payAmount || this.payAmount <= 0) {
      void this.showToast('Ingresa un monto mayor a 0,00 Bs.', 'warning');
      this.editingReviewAmount = true;
      return;
    }
    if (this.displayDebtAmount > 0 && this.payAmount > this.displayDebtAmount + 1) {
      void this.showToast('Recuerda no pagar más de tu deuda total.', 'warning');
      return;
    }
    this.editingReviewAmount = false;
    this.advanceFromReviewStep(6);
  }

  public startEditReviewAmount(): void {
    this.editingReviewAmount = true;
  }

  public editFromReviewSummary(targetStep: ReviewSubStep): void {
    this.returnToSummaryAfterEdit = true;
    this.editingReviewPhone = targetStep === 1;
    this.editingReviewAmount = targetStep === 5;
    this.bankSearchQuery = '';
    this.reviewSubStep = targetStep;
    this.scrollToTop();
  }

  public async pasteReferenceFromClipboard(): Promise<void> {
    try {
      if (!navigator?.clipboard?.readText) {
        await this.showToast('Tu navegador no permite pegar automáticamente. Mantén presionado el campo.', 'warning');
        return;
      }
      const clip = await navigator.clipboard.readText();
      const digits = (clip ?? '').replace(/\D/g, '').slice(0, 20);
      if (!digits) {
        await this.showToast('El portapapeles no contiene números de referencia.', 'warning');
        return;
      }
      this.reference = digits;
      await this.showToast('Referencia pegada', 'success');
    } catch {
      await this.showToast('Mantén presionado el campo de referencia para pegar.', 'warning');
    }
  }

  // ---------------------------------------------------------------------------
  // Selectores modales (Prefijo, Banco, Tipo Doc, Fecha)
  // ---------------------------------------------------------------------------

  public openPrefixModal(): void {
    this.isPrefixModalOpen = true;
  }

  public closePrefixModal(): void {
    this.isPrefixModalOpen = false;
  }

  public selectPhonePrefix(prefix: string): void {
    this.phonePrefix = prefix;
    this.isPrefixModalOpen = false;
  }

  public openBankModal(): void {
    this.bankSearchQuery = '';
    this.isBankModalOpen = true;
  }

  public closeBankModal(): void {
    this.isBankModalOpen = false;
  }

  public selectBankFromModal(code: string): void {
    this.bankCode = code;
    this.isBankModalOpen = false;
  }

  public get filteredBanksVE(): Array<{ code: string; name: string }> {
    const q = (this.bankSearchQuery ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
    if (!q) return this.banksVE;
    return this.banksVE.filter((b) => {
      const target = `${b.code} ${b.name}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return target.includes(q);
    });
  }

  public get selectedBankLabel(): string {
    const code = (this.bankCode ?? '').trim();
    if (!code) return '';
    const found = this.banksVE.find((b) => b.code === code);
    return found ? `${found.code} - ${found.name}` : code;
  }

  public get selectedBankName(): string {
    const code = (this.bankCode ?? '').trim();
    if (!code) return '';
    return this.banksVE.find((b) => b.code === code)?.name ?? '';
  }

  public openDocTypeModal(): void {
    this.isDocTypeModalOpen = true;
  }

  public closeDocTypeModal(): void {
    this.isDocTypeModalOpen = false;
  }

  public selectPayerDocType(dt: 'V' | 'E' | 'J' | 'G' | 'P'): void {
    this.payerDocType = dt;
    this.payerDocTouchedByUser = true;
    this.isDocTypeModalOpen = false;
  }

  // ---------------------------------------------------------------------------
  // Entradas del formulario (Teléfono, Cédula, Referencia, Monto, Fecha)
  // ---------------------------------------------------------------------------

  public onPhoneBodyInput(ev: any): void {
    const raw = (ev?.target?.value ?? '').toString();
    let digits = raw.replace(/\D/g, '');

    // Si el usuario pega el número completo (ej. 04241174906 o 584241174906), separamos prefijo automáticamente
    if (digits.startsWith('58') && digits.length >= 12) {
      const local = `0${digits.slice(2).replace(/^0/, '')}`;
      const maybePrefix = local.slice(0, 4);
      if (this.phonePrefixes.includes(maybePrefix)) {
        this.phonePrefix = maybePrefix;
        digits = local.slice(4, 11);
      }
    } else if (digits.length >= 11 && digits.startsWith('04')) {
      const maybePrefix = digits.slice(0, 4);
      if (this.phonePrefixes.includes(maybePrefix)) {
        this.phonePrefix = maybePrefix;
        digits = digits.slice(4, 11);
      }
    }

    const clipped = digits.slice(0, 7);
    this.phoneBody = clipped;
    if (ev?.target && ev.target.value !== clipped) {
      ev.target.value = clipped;
    }
  }

  public get fullPayPhone(): string {
    const body = (this.phoneBody ?? '').replace(/\D/g, '');
    if (!body) return '';
    return `${this.phonePrefix}${body}`;
  }

  public get formattedPayPhoneHyphen(): string {
    const body = (this.phoneBody ?? '').replace(/\D/g, '');
    if (!body) return '';
    return `${this.phonePrefix}-${body}`;
  }

  public onPayerDocIdInput(ev: any): void {
    this.payerDocTouchedByUser = true;
    const raw = (ev?.target?.value ?? '').toString();
    const digits = raw.replace(/\D/g, '').slice(0, 12);
    this.payerDocId = digits;
    if (ev?.target && ev.target.value !== digits) {
      ev.target.value = digits;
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

  private formatAmountFromCents(cents: number): string {
    const safe = Number.isFinite(cents) ? Math.max(0, Math.trunc(cents)) : 0;
    const amount = safe / 100;
    return new Intl.NumberFormat('es-VE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }

  public onPayAmountInput(ev: any): void {
    const raw = (ev?.target?.value ?? '').toString();
    const digits = raw.replace(/\D/g, '').slice(0, 12);
    const cents = digits ? Number(digits) : 0;
    this.payAmountCents = Number.isFinite(cents) ? cents : 0;
    this.payAmount = this.payAmountCents > 0 ? this.payAmountCents / 100 : null;
    this.payAmountDisplay = digits ? this.formatAmountFromCents(this.payAmountCents) : '';
    if (ev?.target) {
      ev.target.value = this.payAmountDisplay;
    }
    try {
      if (ev?.target?.setSelectionRange) {
        const len = this.payAmountDisplay.length;
        ev.target.setSelectionRange(len, len);
      }
    } catch {
      // noop
    }
  }

  public onPayAmountBlur(): void {
    if (this.payAmountCents > 0) {
      this.payAmountDisplay = this.formatAmountFromCents(this.payAmountCents);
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

  public get isFormComplete(): boolean {
    const cleanRef = (this.reference ?? '').replace(/\D/g, '');
    const cleanDoc = (this.payerDocId ?? '').replace(/\D/g, '');
    return (
      this.phoneBody.replace(/\D/g, '').length === 7 &&
      !!this.bankCode &&
      cleanDoc.length >= 5 &&
      cleanRef.length >= 4 &&
      !!this.paidOn &&
      !!this.payAmount &&
      this.payAmount > 0
    );
  }

  // ---------------------------------------------------------------------------
  // Fechas y Calendario
  // ---------------------------------------------------------------------------

  private toDateInputString(d: Date): string {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  public formatIsoToSlash(iso: string): string {
    if (!iso) return '';
    const parts = iso.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return iso;
  }

  public get todayDateString(): string {
    return this.toDateInputString(new Date());
  }

  public get yesterdayDateString(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.toDateInputString(d);
  }

  public get beforeYesterdayDateString(): string {
    const d = new Date();
    d.setDate(d.getDate() - 2);
    return this.toDateInputString(d);
  }

  public get todaySlashLabel(): string {
    return this.formatIsoToSlash(this.todayDateString);
  }

  public get yesterdaySlashLabel(): string {
    return this.formatIsoToSlash(this.yesterdayDateString);
  }

  public get beforeYesterdaySlashLabel(): string {
    return this.formatIsoToSlash(this.beforeYesterdayDateString);
  }

  public selectQuickPaidOn(iso: string): void {
    this.paidOn = iso;
  }

  public get displayFormattedDate(): string {
    if (!this.paidOn) return 'dd/mm/aaaa';
    return this.formatIsoToSlash(this.paidOn);
  }

  public formatMoneyVe(value: number | null | undefined): string {
    const safe = this.toNumber(value ?? 0);
    return new Intl.NumberFormat('es-VE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe);
  }

  public get calendarTitle(): string {
    return `${this.monthNames[this.calendarMonth]} ${this.calendarYear}`;
  }

  public get calendarDays(): Array<{
    day: number;
    dateString: string;
    isCurrentMonth: boolean;
    isFuture: boolean;
  }> {
    const days: Array<{
      day: number;
      dateString: string;
      isCurrentMonth: boolean;
      isFuture: boolean;
    }> = [];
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
        isFuture: false,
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
        isFuture: dObj > today,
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
    return (
      this.calendarYear < today.getFullYear() ||
      (this.calendarYear === today.getFullYear() && this.calendarMonth < today.getMonth())
    );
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

  public selectCalendarDay(item: {
    day: number;
    dateString: string;
    isCurrentMonth: boolean;
    isFuture: boolean;
  }): void {
    if (!item.isCurrentMonth || item.isFuture || !item.dateString) return;
    this.paidOn = item.dateString;
    this.closeDateModal();
  }

  public isDaySelected(dateString: string): boolean {
    return !!dateString && this.paidOn === dateString;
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

  // ---------------------------------------------------------------------------
  // Carga de datos Meritop y Membresía
  // ---------------------------------------------------------------------------

  private updateSummaryReady(): void {
    this.summaryReady = this.membershipLoaded && this.productLoaded;
    if (this.summaryReady) {
      void this.maybeBlockPagarDeudaWithoutDebt();
    }
  }

  private async maybeBlockPagarDeudaWithoutDebt(): Promise<void> {
    if (this.debtGateHandled || this.currentStep === 'receipt') return;
    if (this.displayDebtAmount > 0) return;
    this.debtGateHandled = true;
    await this.showToast('No tienes deuda pendiente para abonar.', 'warning');
    this.navCtrl.navigateRoot('/admin/dashboard/sarys');
  }

  private toNumber(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const normalized = trimmed.includes(',')
        ? trimmed.replace(/\./g, '').replace(',', '.')
        : trimmed;
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private resolveMeritopMinPayment(product: any): number {
    if (!product || typeof product !== 'object') return 0;
    const candidates = [
      product.amount_share_to_pay,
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

  public get receivingBankDisplay(): string {
    if (!this.receivingAccount) return '';
    const { bankname, bankcode } = this.receivingAccount;
    const resolvedName =
      bankname || (bankcode ? this.banksVE.find((b) => b.code === bankcode)?.name ?? '' : '');
    if (resolvedName && bankcode) return `${resolvedName} (${bankcode})`;
    return resolvedName || bankcode;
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
      this.debtConvertedAmount = this.toNumber(cached?.amount_used_converted ?? 0);
      this.minPayAmount = this.resolveMeritopMinPayment(cached);
      this.minPayConvertedAmount = this.toNumber(cached?.amount_share_to_pay_converted ?? 0);
      this.creditPayBefore = cached?.credit_pay_before != null ? String(cached.credit_pay_before) : '';
      this.cardNumber = cached?.cardnumber != null ? String(cached.cardnumber) : this.cardNumber;
      if (cached?.receiving_account) {
        this.mapReceivingAccount({ receiving_account: cached.receiving_account });
      }
      return true;
    } catch {
      return false;
    }
  }

  private loadMembershipSummary(): void {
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
          this.prefillPayerDocumentFromClient();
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
        },
      });
  }

  private getIdentity() {
    return resolveMeritopClientIdentity({
      membershipRow: this.membershipSummary,
      accessToken: this.tokenStore.getAccessTokenSync(),
    });
  }

  private syncIdentityFromToken(): void {
    const identity = this.getIdentity();
    if (!identity) return;
    this.docType = identity.doctype;
    this.docId = identity.docid;
  }

  private prefillPayerDocumentFromClient(): void {
    if (this.payerDocTouchedByUser) return;
    if (this.docType) {
      const upper = String(this.docType).trim().toUpperCase();
      if ((this.payerDocTypes as string[]).includes(upper)) {
        this.payerDocType = upper as 'V' | 'E' | 'J' | 'G' | 'P';
      }
    }
    if (this.docId != null && String(this.docId).trim() !== '') {
      const clean = String(this.docId).replace(/\D/g, '');
      if (clean) {
        this.payerDocId = clean;
      }
    }
  }

  private applyMeritopProductFromResponse(result: any): void {
    const product = result?.products?.[0];
    if (!product) return;
    this.debtAmount = this.toNumber(product.amount_used ?? product.present_debt_amt ?? 0);
    this.debtConvertedAmount = this.toNumber(
      product.amount_used_converted ?? product.present_debt_amt_converted ?? 0
    );
    this.limitAmount = this.toNumber(product.limit ?? 0);
    this.creditAvailableAmount = this.toNumber(product.available ?? 0);
    this.cardNumber = String(product.cardnumber ?? '');
    this.minPayAmount = this.resolveMeritopMinPayment(product);
    this.minPayConvertedAmount = this.toNumber(product.amount_share_to_pay_converted ?? 0);
    this.mapReceivingAccount(product);
    this.creditPayBefore = String(product.credit_pay_before ?? '');
    this.meritopCache.persistFromProduct(product);
  }

  private refreshMeritopFromServer$() {
    const identity = this.getIdentity();
    if (!identity) return of(undefined);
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

  private loadCustomerProduct(silentRefresh = false): void {
    const identity = this.getIdentity();
    if (!identity) {
      this.productLoaded = true;
      this.updateSummaryReady();
      return;
    }

    this.docType = identity.doctype;
    this.docId = identity.docid;
    this.prefillPayerDocumentFromClient();

    this.meritopCache.refreshFromServer$(identity).subscribe({
      next: (product) => {
        if (product) this.applyMeritopProductFromResponse({ products: [product] });
      },
      error: () => {
        if (!silentRefresh) {
          void this.showToast('No se pudo cargar la información de tu cupo.', 'warning');
        }
      },
      complete: () => {
        this.productLoaded = true;
        this.updateSummaryReady();
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Getters del encabezado compacto de deuda
  // ---------------------------------------------------------------------------

  get displayDebtAmount(): number {
    const cDebt = this.toNumber(this.debtAmount);
    const mDebt = this.toNumber(this.membershipSummary?.credit_used);
    if (this.toNumber(this.limitAmount) <= 0 && mDebt > 0) return mDebt;
    return cDebt;
  }

  get hasDebt(): boolean {
    return this.summaryReady && this.displayDebtAmount > 0;
  }

  private parsePayBeforeDate(): Date | null {
    const raw = (this.creditPayBefore ?? '').toString().trim();
    if (!raw) return null;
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
    if (!targetDate || Number.isNaN(targetDate.getTime())) return null;
    targetDate.setHours(0, 0, 0, 0);
    return targetDate;
  }

  get isPayBeforeExpired(): boolean {
    if (!this.summaryReady || !this.hasDebt || this.minPayAmount <= 0) return false;
    const targetDate = this.parsePayBeforeDate();
    if (!targetDate) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return targetDate.getTime() < today.getTime();
  }

  get payBeforeBadgeText(): string {
    const targetDate = this.parsePayBeforeDate();
    if (!targetDate) return '';

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((targetDate.getTime() - today.getTime()) / 86400000);

    if (diffDays < 0 && this.minPayAmount > 0) {
      return 'Inmediato · Vencido';
    }

    const dd = String(targetDate.getDate()).padStart(2, '0');
    const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
    const yy = String(targetDate.getFullYear()).slice(-2);
    const shortDate = `${dd}/${mm}/${yy}`;

    if (diffDays === 0) return `${shortDate} · Hoy`;
    if (diffDays === 1) return `${shortDate} · Mañana`;
    if (diffDays > 1) return `${shortDate} · En ${diffDays} días`;
    return shortDate;
  }

  // ---------------------------------------------------------------------------
  // Envío y verificación del pago
  // ---------------------------------------------------------------------------

  public async submitPayment(origin: 'form' | 'review' = 'form'): Promise<void> {
    if (!this.hasDebt) {
      await this.showToast('No tienes deuda pendiente para pagar.', 'warning');
      return;
    }
    if (!this.payAmount || this.payAmount <= 0) {
      await this.showToast('El monto debe ser mayor a 0,00 Bs.', 'warning');
      return;
    }
    if (this.displayDebtAmount > 0 && this.payAmount > this.displayDebtAmount + 1) {
      await this.showToast('Recuerda no pagar más de tu deuda total.', 'warning');
      return;
    }

    this.syncIdentityFromToken();
    if (!this.cardNumber && this.membershipSummary?.credit_line_id) {
      this.cardNumber = String(this.membershipSummary.credit_line_id).trim();
    }

    if (!this.docType || !this.docId || !this.cardNumber) {
      await this.showToast('Faltan datos del cliente o de tu cupo.', 'warning');
      return;
    }

    const cleanReference = (this.reference ?? '').toString().replace(/\D/g, '');
    this.reference = cleanReference;

    const cleanPhone = this.fullPayPhone;

    if (!this.bankCode || !cleanPhone || !this.paidOn || !cleanReference || !this.paymentType) {
      await this.showToast('Por favor completa todos los datos del pago.', 'warning');
      return;
    }

    if (!/^0\d{10}$/.test(cleanPhone)) {
      await this.showToast('Ingresa un número de teléfono válido de 11 dígitos.', 'warning');
      return;
    }

    if (cleanReference.length < 4 || cleanReference.length > 20) {
      await this.showToast('El número de referencia debe tener entre 4 y 20 dígitos.', 'warning');
      return;
    }

    const cleanPayerDocType = String(this.payerDocType || 'V').trim().toUpperCase();
    const cleanPayerDocId = (this.payerDocId ?? '').toString().replace(/\D/g, '');
    this.payerDocId = cleanPayerDocId;

    if (!cleanPayerDocType || !/^\d{5,12}$/.test(cleanPayerDocId)) {
      await this.showToast('Ingresa un documento del pagador válido.', 'warning');
      return;
    }

    const clientIdentity = {
      doctype: String(this.docType).trim().toUpperCase(),
      docid: Number(this.docId),
    };

    const payerIdentity = {
      doctype: cleanPayerDocType,
      docid: Number(cleanPayerDocId),
    };

    this.showLoading = true;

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
      reference: cleanReference,
    };

    const submittedAmount = this.payAmount;
    const submittedBankLabel = this.selectedBankLabel || paymentData.bankcode;
    const submittedPhoneFormatted = this.formattedPayPhoneHyphen || cleanPhone;
    const submittedDateSlash = this.formatIsoToSlash(this.paidOn);

    this.meritopService
      .addPayment(paymentData)
      .pipe(
        switchMap((res) => {
          if (isMeritopOperationFailed(res)) {
            if (isMeritopDuplicateTransaction(res)) {
              const err: any = new Error(
                getMeritopOperationMessage(
                  res,
                  '02 Pago no encontrado con los datos proporcionados.'
                )
              );
              err.raw = res;
              err.code = (res as any)?.error?.code ?? (res as any)?.code ?? 706;
              err.isDuplicate = true;
              return throwError(() => err);
            }
            const validationErr: any = new Error(
              getMeritopOperationMessage(res, 'No se pudo validar el pago con los datos suministrados.')
            );
            validationErr.raw = res;
            return throwError(() => validationErr);
          }

          const nowTime = new Intl.DateTimeFormat('es-VE', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          }).format(new Date());

          const displayRef = String(
            res?.payment_orig?.payment_reference || cleanReference
          ).trim();

          this.completedReceipt = {
            amount: submittedAmount,
            reference: displayRef,
            formattedPhone: submittedPhoneFormatted,
            bankLabel: submittedBankLabel,
            dateTimeLabel: `${submittedDateSlash} - ${nowTime}`,
            paymentMethodLabel: this.selectedPaymentTypeName,
          };

          this.currentStep = 'receipt';
          this.scrollToTop();

          const paymentId = res?.payid != null ? String(res.payid).trim() : '';
          const bank = String(res?.payment_orig?.bankcode ?? paymentData.bankcode ?? '').trim();
          const phone = String(res?.payment_orig?.phonenumber ?? paymentData.payphone ?? '').trim();
          const rif = String(
            res?.payment_orig?.clientid ?? formatCedrifRif(payerIdentity.doctype, payerIdentity.docid)
          ).trim();
          const referenceToSave = String(
            paymentData.reference || res?.payment_orig?.payment_reference || ''
          ).trim();

          const save$ = paymentId
            ? this.dataArysService
                .save_credit_payment({
                  payment_id: paymentId,
                  bank,
                  phone,
                  rif,
                  reference: referenceToSave,
                })
                .pipe(catchError(() => of(null)))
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
        next: () => {
          this.loadMembershipSummary();
        },
        error: async (err) => {
          console.error('Error en pago:', err);

          const rawMsg = getMeritopOperationMessage(
            err?.error ?? err?.raw ?? err,
            err?.message && String(err.message).trim()
              ? String(err.message).trim()
              : '02 Pago no encontrado con los datos proporcionados.'
          );

          const isOfflineError =
            err?.status === 0 ||
            (typeof rawMsg === 'string' && rawMsg.includes('Http failure response'));

          if (isOfflineError) {
            await this.showToast(
              'No se pudo conectar con el servidor. Verifica tu conexión a internet o intenta nuevamente.',
              'danger'
            );
            return;
          }

          let cleanMsg = rawMsg;
          if (isMeritopWarningMessage(cleanMsg)) {
            cleanMsg = formatMeritopWarningMessage(cleanMsg);
          }
          this.verificationErrorMessage =
            cleanMsg || '02 Pago no encontrado con los datos proporcionados.';

          // En el primer intento desde el formulario (código 02/706 o fallo de validación de datos),
          // abrimos primero el asistente guiado 1-de-6 salvo que sea la espera de 5 minutos.
          if (origin === 'form' && !isMeritopWarningMessage(rawMsg)) {
            this.startGuidedReview();
            return;
          }

          // Si termina fallando tras revisar los datos (código 02, 706 o cualquier fallo al validar),
          // llevamos a la pantalla con el WhatsApp de ayuda de Meritop tal como estaba antes.
          this.currentStep = 'hard-error';
          if (this.paymentType === '1' && isMeritopDuplicateTransaction(err)) {
            void this.showToast(
              'Código 02: Si realizaste el pago por Pago Móvil, repórtalo como Transferencia o escríbenos por WhatsApp.',
              'warning'
            );
          }
          this.scrollToTop();
        },
      });
  }

  public retryAsTransferNow(): void {
    this.paymentType = '2';
    void this.submitPayment('review');
  }

  public reopenGuidedReview(): void {
    this.startGuidedReview();
  }

  public finishPayment(): void {
    this.navCtrl.navigateRoot('/admin/dashboard/sarys');
  }

  public goToMovements(): void {
    this.navCtrl.navigateForward('/admin/movimientos');
  }

  // ---------------------------------------------------------------------------
  // Copiar datos y Compartir recibo
  // ---------------------------------------------------------------------------

  public async copyReceivingValue(value: string, label: string): Promise<void> {
    const v = (value ?? '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      await this.showToast(`${label} copiado`, 'success');
    } catch {
      await this.showToast('No se pudo copiar. Selecciona el texto manualmente.', 'warning');
    }
  }

  public async copyAllReceivingData(): Promise<void> {
    if (!this.receivingAccount) return;
    const parts: string[] = [];
    if (this.receivingAccount.bankcode || this.receivingAccount.bankname) {
      parts.push(this.receivingAccount.bankcode || this.receivingAccount.bankname);
    }
    if (this.receivingAccount.clientid) {
      parts.push(this.receivingAccount.clientid);
    }
    if (this.receivingAccount.phonenumber) {
      parts.push(this.receivingAccount.phonenumber);
    }
    const text = parts.join('\n');
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      this.allCopiedFeedback = true;
      if (this.allCopiedTimer) clearTimeout(this.allCopiedTimer);
      this.allCopiedTimer = setTimeout(() => {
        this.allCopiedFeedback = false;
      }, 3500);
      await this.showToast('Todos los datos copiados al portapapeles', 'success');
    } catch {
      await this.showToast('No se pudo copiar automáticamente.', 'warning');
    }
  }

  public async shareCompletedReceipt(): Promise<void> {
    if (!this.completedReceipt || this.sharingReceipt) return;
    this.sharingReceipt = true;
    try {
      const amountFormatted = `Bs ${this.formatAmountFromCents(
        Math.round(this.completedReceipt.amount * 100)
      )}`;
      const outcome = await sharePaymentReceipt({
        title: 'Recibo de Pago',
        statusText: 'Pago exitoso',
        isSuccess: true,
        amountFormatted,
        fileNamePrefix: `recibo-arys-${this.completedReceipt.reference || 'pago'}`,
        rows: [
          { label: 'Referencia', value: this.completedReceipt.reference },
          { label: 'Nro de Teléfono', value: this.completedReceipt.formattedPhone },
          { label: 'Banco origen', value: this.completedReceipt.bankLabel },
          { label: 'Fecha y Hora', value: this.completedReceipt.dateTimeLabel },
        ],
      });
      if (outcome === 'copied') {
        await this.showToast('Datos del recibo copiados para compartir', 'success');
      } else if (outcome === 'downloaded') {
        await this.showToast('Imagen del recibo descargada', 'success');
      }
    } finally {
      this.sharingReceipt = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Soporte por WhatsApp
  // ---------------------------------------------------------------------------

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
    const payerFullDoc = this.payerDocId ? `${this.payerDocType}-${this.payerDocId}` : '';
    const isDifferentPayer =
      !!payerFullDoc &&
      payerFullDoc.replace(/\W/g, '').toUpperCase() !==
        clientCedula.replace(/\W/g, '').toUpperCase();
    const bankName = this.selectedBankLabel || this.bankCode || 'No especificado';
    const amountStr = this.payAmountDisplay
      ? `${this.payAmountDisplay} Bs`
      : `${Number(this.payAmount || 0).toFixed(2)} Bs`;

    const lines = [
      '¡Hola! Necesito apoyo con la verificación de un pago para mi cupo ARYS.',
      '',
      `El sistema indicó: "${this.verificationErrorMessage || '02 Pago no encontrado con los datos proporcionados.'}".`,
      '',
      '📌 Datos del cliente y del pago:',
      clientName ? `• Cliente: ${clientName}` : '',
      clientCedula ? `• Cédula/RIF: ${clientCedula}` : '',
      isDifferentPayer ? `• Cédula/RIF del pagador: ${payerFullDoc}` : '',
      `• Método intentado: ${this.selectedPaymentTypeName}`,
      this.fullPayPhone ? `• Teléfono emisor: ${this.fullPayPhone}` : '',
      `• Banco emisor: ${bankName}`,
      this.reference ? `• Referencia: ${this.reference}` : '',
      `• Monto: ${amountStr}`,
      this.paidOn ? `• Fecha: ${this.displayFormattedDate}` : '',
      this.concept ? `• Concepto: ${this.concept}` : '',
      '',
      '¿Podrían ayudarme a verificarlo manualmente, por favor?',
    ].filter(Boolean);

    const url = `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
    openWhatsappUrl(url);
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

    const raw = environment.contact?.whatsappFinancingPhone || '584242318020';
    const phone = raw.replace(/\D/g, '');
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
    openWhatsappUrl(url);
  }

  private async showToast(message: string, color: string): Promise<void> {
    const toast = await this.toastCtrl.create({
      message,
      duration: 2200,
      color,
      position: 'bottom',
    });
    await toast.present();
  }
}
