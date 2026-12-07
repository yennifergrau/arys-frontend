import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { TabComponent } from 'src/app/shared/components/tab/tab.component';
import { ServiceOrderService } from '../services/service-order.service';
import { HttpClientModule } from '@angular/common/http';
import { jwtDecode } from 'jwt-decode';
import { SpinnerComponent } from 'src/app/shared/components/spinner.component';
import { ServiceOrder, CreditInfo, ApplyCreditResponse, CustomerProductSummary } from '../interface/service-order.interface';
import { MeritopService } from '../services/meritop.service';
import { DataArysService } from '../services/data-arys.service';
import {
  MERITOP_SUMMARY_CACHE_KEY,
  MeritopSummaryCacheService,
  PENDING_ORDERS_CACHE_KEY,
} from '../services/meritop-summary-cache.service';
import { resolveMeritopClientIdentity } from '../utils/meritop-identity.util';
import {
  formatMeritopWarningMessage,
  getMeritopOperationMessage,
  isMeritopOperationFailed,
  isMeritopWarningMessage,
} from '../utils/meritop-feedback.util';
import { IonicModule, ToastController, ViewWillEnter } from '@ionic/angular';
import { TokenStoreService } from 'src/app/shared/services/token-store.service';
import { PolizaquiService } from '../services/polizaqui.service';
import { catchError, of } from 'rxjs';

@Component({
  selector: 'app-service-order',
  templateUrl: './service-order.page.html',
  styleUrls: ['./service-order.page.scss'],
  standalone: true,
  imports: [
    CommonModule,
    IonicModule,
    RouterLink,
    TabComponent,
    HttpClientModule,
    SpinnerComponent,
  ],
  providers: [ServiceOrderService, DataArysService]
})
export class ServiceOrderPage implements OnInit, ViewWillEnter {

  private serviceOrderService = inject(ServiceOrderService)
  private meritopService = inject(MeritopService)
  private dataArysService = inject(DataArysService)
  private meritopCache = inject(MeritopSummaryCacheService)
  private tokenStore = inject(TokenStoreService)
  private toastCtrl = inject(ToastController)
  private polizaquiService = inject(PolizaquiService)
  id_user!: number
  private id_member: number = 0
  public pendingOrders: ServiceOrder[] = []
  public showLoading: boolean = false
  public customerProduct: CustomerProductSummary | null = null
  public customerProductFetchReason: string = ''
  private accessTokenData: any = null

  /** Crédito persistido en ARYS (tabla membership); respaldo si Meritop no devuelve producto. */
  public membershipSummary: {
    credit_line_id: string | null;
    cedrif_credit?: string | null;
    credit_limit: string | number | null;
    credit_available: string | number | null;
    credit_used: string | number | null;
  } | null = null

  // Evita “parpadeo” de saldos (membresía -> Meritop)
  // - loading: esperamos respuesta de Meritop antes de pintar montos
  // - ready: ya tenemos datos de Meritop (customerProduct)
  // - fallback: Meritop falló; mostramos membresía ARYS si existe
  public summaryState: 'loading' | 'ready' | 'fallback' = 'loading'
  public summaryMessage: string = ''
  private readonly PENDING_ORDERS_CACHE_KEY = PENDING_ORDERS_CACHE_KEY
  /** Evita doble carga inicial: ngOnInit + ionViewWillEnter en primer render. */
  private hasEnteredOnce = false

  public activeOrderId: string | null = null
  public creditInfo: CreditInfo | null = null
  public isApplyingCredit: boolean = false
  public applyResult: ApplyCreditResponse | null = null
  private orderDetails: any = null
  public isLoadingCreditPanel: boolean = false
  public creditPanelMessage: string = ''

  /** Tasa BCV del día (USD → Bs) para montos de órdenes de servicio. */
  public bcvRate = 0
  public bcvRateReady = false

  private parseBcvRate(response: any): number {
    const raw = Array.isArray(response) ? response[0]?.rate ?? response[0] : response?.rate ?? response
    const rate = this.toNumber(raw)
    return rate > 0 ? rate : 0
  }

  /** Convierte monto USD (backend) a Bs con la tasa BCV cargada. */
  usdToBs(amountUsd: number | string): number {
    const usd = this.toNumber(amountUsd)
    if (!this.bcvRateReady || this.bcvRate <= 0) return 0
    return parseFloat((usd * this.bcvRate).toFixed(2))
  }

  orderAmountBs(order: ServiceOrder): number {
    return this.usdToBs(order.amount)
  }

  private loadBcvRate(): void {
    this.polizaquiService.tase_api().subscribe({
      next: (response) => {
        this.bcvRate = this.parseBcvRate(response)
        this.bcvRateReady = this.bcvRate > 0
        if (!this.bcvRateReady) {
          void this.presentToast('No se pudo obtener la tasa BCV del día.', 'warning')
        }
      },
      error: () => {
        this.bcvRate = 0
        this.bcvRateReady = false
        void this.presentToast('Error al cargar la tasa BCV. Los montos de órdenes no están disponibles.', 'warning')
      },
    })
  }

  private toNumber(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0
    if (typeof value === 'string') {
      const trimmed = value.trim()
      let normalized: string
      if (trimmed.includes(',')) {
        // Formato venezolano: punto=miles, coma=decimal → "1.500,00" → "1500.00"
        normalized = trimmed.replace(/\./g, '').replace(',', '.')
      } else {
        // Formato estándar (API): punto=decimal → "150.00" se conserva tal cual
        normalized = trimmed
      }
      const parsed = Number(normalized)
      return Number.isFinite(parsed) ? parsed : 0
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  /** Pago mínimo: solo campos de Meritop; si no envía monto, 0. */
  private resolveMeritopMinPayment(product: any): number {
    if (!product || typeof product !== 'object') return 0
    const candidates = [
      product.amount_share_to_pay,
      product.amount_share_to_pay_converted,
      product.min_pay,
      product.minimum_payment,
      product.share_to_pay,
    ]
    for (const c of candidates) {
      const n = this.toNumber(c)
      if (n > 0) return parseFloat(n.toFixed(2))
    }
    return 0
  }

  constructor() {
    this.showLoading = true
    const token = this.tokenStore.getAccessTokenSync()
    if (!token) return

    try {
      this.accessTokenData = jwtDecode(token)
      this.id_user = Number(this.accessTokenData?.id_user || 0)
      this.id_member = Number(this.accessTokenData?.id_member || 0)
    } catch (e) {
      console.error('Token invalido en service-order', e)
    }
  }

  private persistMeritopCacheFromProduct(product: any): void {
    this.meritopCache.persistFromProduct(product)
  }

  private mapMeritopProduct(product: any): CustomerProductSummary {
    const usedConvertedRaw = product.amount_used_converted ?? product.present_debt_amt_converted
    return {
      id: String(product.id ?? ''),
      cardnumber: String(product.cardnumber ?? ''),
      limit: this.toNumber(product.limit ?? 0),
      limit_converted: product.limit_converted != null ? this.toNumber(product.limit_converted) : undefined,
      available: this.toNumber(product.available ?? 0),
      available_converted:
        product.available_converted != null ? this.toNumber(product.available_converted) : undefined,
      amount_used: this.toNumber(product.amount_used ?? product.present_debt_amt ?? 0),
      amount_used_converted: usedConvertedRaw != null ? this.toNumber(usedConvertedRaw) : undefined,
      amount_share_to_pay: this.resolveMeritopMinPayment(product),
      amount_share_to_pay_converted:
        product.amount_share_to_pay_converted != null
          ? this.toNumber(product.amount_share_to_pay_converted)
          : undefined,
      credit_pay_before: String(product.credit_pay_before ?? ''),
    }
  }

  private applyMeritopProduct(product: any): void {
    this.customerProduct = this.mapMeritopProduct(product)
    this.customerProductFetchReason = ''
    this.summaryState = 'ready'
    this.summaryMessage = ''
    this.persistMeritopCacheFromProduct(product)
  }

  /**
   * Tras consumo (addPurchased): vuelve a leer Meritop y actualiza caché sin poner la pantalla en “loading”.
   */
  private refreshMeritopProductSilent(): void {
    const identity = this.getCustomerIdentity()
    if (!identity) return
    this.meritopCache.refreshFromServer$(identity).subscribe({
      next: (product) => {
        if (product) this.applyMeritopProduct(product)
      },
      error: () => {
        void this.presentToast('No se pudo refrescar el saldo en línea.', 'warning')
      },
    })
  }

  private hydrateFromCache(): { meritop: boolean; pending: boolean } {
    let meritopOk = false
    let pendingOk = false
    try {
      const raw = sessionStorage.getItem(MERITOP_SUMMARY_CACHE_KEY)
      if (raw) {
        const cached = JSON.parse(raw)
        const limit = this.toNumber(cached?.limit ?? 0)
        const available = this.toNumber(cached?.available ?? 0)
        if (limit > 0) {
          const usedConvertedRaw = cached?.amount_used_converted ?? cached?.present_debt_amt_converted
          this.customerProduct = {
            id: String(cached?.id ?? ''),
            cardnumber: String(cached?.cardnumber ?? ''),
            limit,
            limit_converted: cached?.limit_converted != null ? this.toNumber(cached.limit_converted) : undefined,
            available,
            available_converted:
              cached?.available_converted != null ? this.toNumber(cached.available_converted) : undefined,
            amount_used: this.toNumber(cached?.amount_used ?? 0),
            amount_used_converted: usedConvertedRaw != null ? this.toNumber(usedConvertedRaw) : undefined,
            amount_share_to_pay: this.resolveMeritopMinPayment({
              amount_share_to_pay: cached?.amount_share_to_pay,
              amount_share_to_pay_converted: cached?.amount_share_to_pay_converted,
              min_pay: cached?.min_pay,
              minimum_payment: cached?.minimum_payment,
              share_to_pay: cached?.share_to_pay,
            }),
            amount_share_to_pay_converted:
              cached?.amount_share_to_pay_converted != null
                ? this.toNumber(cached.amount_share_to_pay_converted)
                : undefined,
            credit_pay_before: String(cached?.credit_pay_before ?? ''),
          }
          this.summaryState = 'ready'
          this.summaryMessage = ''
          meritopOk = true
        }
      }
    } catch {
      // noop
    }

    try {
      const raw = sessionStorage.getItem(this.PENDING_ORDERS_CACHE_KEY)
      if (raw) {
        const list = JSON.parse(raw)
        this.pendingOrders = Array.isArray(list) ? list : []
        pendingOk = true
        // Si ya tenemos las órdenes, no dejamos el spinner global pegado.
        this.showLoading = false
      }
    } catch {
      // noop
    }

    return { meritop: meritopOk, pending: pendingOk }
  }

  formatBs(amount: number): string {
    return new Intl.NumberFormat('es-VE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }

  private async presentToast(message: string, color: 'success' | 'danger' | 'warning' = 'success') {
    const toast = await this.toastCtrl.create({
      message,
      duration: color === 'warning' ? 4500 : 2500,
      position: 'top',
      color,
    });
    await toast.present();
  }

  get hasDebt(): boolean {
    return this.summaryState === 'ready' && this.displayCreditUsed > 0
  }

  get isPayBeforeExpired(): boolean {
    if (!this.hasDebt || (this.customerProduct?.amount_share_to_pay ?? 0) <= 0) return false;
    const raw = (this.customerProduct?.credit_pay_before ?? '').toString().trim();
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
    if (this.summaryState !== 'ready' && this.summaryState !== 'fallback') return '--'
    const raw = (this.customerProduct?.credit_pay_before ?? '').toString().trim()
    if (!raw) return '--'
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) return raw
    return new Intl.DateTimeFormat('es-VE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date)
  }

  get cardMask(): string {
    const card = this.customerProduct?.cardnumber?.trim()
    if (card) {
      const last4 = card.slice(-4)
      return `**** ${last4}`
    }
    return this.membershipCreditLineHint || '----'
  }

  /** Valor `cardnumber` que Meritop espera en addPurchase: tarjeta del producto o línea guardada en membresía. */
  private resolveMeritopCardnumber(): string {
    const fromProduct = this.customerProduct?.cardnumber?.trim()
    if (fromProduct) return fromProduct
    return (this.membershipSummary?.credit_line_id ?? '').trim()
  }

  /** Límite: Meritop `limit` o, en fallback, membresía ARYS (sin calcular). */
  get displayCreditLimit(): number {
    if (this.summaryState === 'ready' && this.customerProduct) {
      return this.toNumber(this.customerProduct.limit);
    }
    return 0;
  }

  /** Disponible real devuelto por el servicio en línea (evita montos falsos en contingencia). */
  get displayCreditAvailable(): number {
    if (this.summaryState === 'ready' && this.customerProduct) {
      return this.toNumber(this.customerProduct.available);
    }
    return 0;
  }

  /** Deuda real devuelta por el servicio en línea. */
  get displayCreditUsed(): number {
    if (this.summaryState === 'ready' && this.customerProduct) {
      return this.toNumber(this.customerProduct.amount_used);
    }
    return 0;
  }

  get membershipCreditLineHint(): string {
    const id = this.membershipSummary?.credit_line_id?.trim()
    if (!id) return ''
    const tail = id.length <= 4 ? id : id.slice(-4)
    return `Línea •••• ${tail}`
  }

  getStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      'pending': 'Pendiente',
      'credit_applied': 'Credito Aplicado',
      'payment_pending': 'Pago Pendiente',
      'approved': 'Aprobada',
      'rejected': 'Rechazada',
      'completed': 'Completada',
      'cancelled': 'Cancelada'
    };
    return labels[status] || status;
  }

  getStatusClass(status: string): string {
    const classes: Record<string, string> = {
      'pending': 'badge-warning',
      'credit_applied': 'badge-info',
      'payment_pending': 'badge-warning',
      'approved': 'badge-success',
      'rejected': 'badge-danger',
      'completed': 'badge-success',
      'cancelled': 'badge-danger'
    };
    return classes[status] || 'badge-secondary';
  }

  public retryLoadSummary(): void {
    this.summaryState = 'loading';
    this.summaryMessage = '';
    this.loadBcvRate();
    this.loadCustomerProduct(false);
    this.loadMembershipSummary(true);
  }

  toggleCreditPanel(order: ServiceOrder) {
    if (!this.bcvRateReady) {
      void this.presentToast('Cargando la tasa BCV del día. Intenta de nuevo en un momento.', 'warning')
      return
    }

    if (this.summaryState !== 'ready' || !this.customerProduct) {
      void this.presentToast('No se pudo verificar tu saldo en línea. Por favor toca Reintentar.', 'warning');
      this.retryLoadSummary();
      return;
    }

    if (this.activeOrderId === order.order_id) {
      this.activeOrderId = null
      this.creditInfo = null
      this.applyResult = null
      this.isLoadingCreditPanel = false
      this.creditPanelMessage = ''
      return
    }

    this.activeOrderId = order.order_id
    this.applyResult = null
    this.isApplyingCredit = false
    this.creditInfo = null
    this.isLoadingCreditPanel = true
    this.creditPanelMessage = ''

    const idMemberRaw = sessionStorage.getItem('id_member');
    const idMember = idMemberRaw ? Number(idMemberRaw) : undefined;
    this.serviceOrderService
      .getOrderDetails(order.order_id, idMember && !Number.isNaN(idMember) ? idMember : undefined)
      .subscribe({
      next: (result) => {
        this.isLoadingCreditPanel = false
        if (result.status && result.credit) {
          let resolvedAvailable: number
          if (this.displayCreditAvailable > 0) {
            resolvedAvailable = this.displayCreditAvailable
          } else if (this.summaryState === 'ready' && this.customerProduct) {
            resolvedAvailable = this.toNumber(this.customerProduct.available)
          } else if (this.summaryState === 'fallback' && this.membershipSummary) {
            resolvedAvailable = this.toNumber(this.membershipSummary.credit_available)
          } else {
            resolvedAvailable = this.toNumber(result.credit.available)
          }

          this.creditInfo = {
            ...result.credit,
            available: resolvedAvailable
          }
          this.orderDetails = result
        } else {
          this.creditInfo = null
          this.creditPanelMessage =
            result?.message ||
            'No se pudo obtener la información de crédito para esta orden.'
        }
      },
      error: () => {
        this.isLoadingCreditPanel = false
        this.creditInfo = null
        this.creditPanelMessage = 'Error al cargar el detalle de la orden.'
      }
    })
  }

  confirmarConsumo(orderId: string) {
    if (!orderId) {
      this.applyResult = { status: false, message: 'No se encontró el id de la orden.' };
      return;
    }

    const order = this.orderDetails;
    if (!order) {
      this.applyResult = {
        status: false,
        message: 'Primero abre el panel de la orden para cargar el detalle antes de confirmar.'
      };
      return;
    }

    const amountToApply = this.usdToBs(order?.order?.amount);
    if (amountToApply <= 0) {
      this.applyResult = {
        status: false,
        message: 'No se pudo calcular el monto total de la orden. Verifica la tasa BCV.'
      };
      return;
    }

    const available = this.displayCreditAvailable != null
      ? this.displayCreditAvailable
      : this.toNumber(this.creditInfo?.available);
    if (this.summaryState !== 'ready' || available == null || available <= 0) {
      void this.presentToast('No se pudo verificar el saldo disponible en línea. Por favor reintenta.', 'warning');
      this.retryLoadSummary();
      return;
    }
    if (available < amountToApply || available <= 0) {
      const msg = 'El saldo disponible en tu cupo es insuficiente para cubrir el monto total de esta orden.';
      this.applyResult = {
        status: false,
        message: msg
      };
      void this.presentToast(msg, 'warning');
      return;
    }

    const identity = this.getCustomerIdentity();
    if (!identity) {
      this.applyResult = {
        status: false,
        message:
          'No se pudo obtener tu identificación. Verifica tu cupo de financiamiento en ARYS.'
      };
      return;
    }

    const cardnumber = this.resolveMeritopCardnumber();
    if (!cardnumber) {
      this.applyResult = {
        status: false,
        message:
          'No hay número de cupo activo. Verifica el estado de tu financiamiento en membresía.',
      };
      return;
    }

    this.isApplyingCredit = true;
    this.applyResult = null;
    console.log('[ARYS crédito] Confirmar consumo', {
      orderId,
      amountToApply,
      identity,
    });

    // Usamos los datos de provider_payment_mobile que vienen del endpoint de la orden
    const providerPayment = order.order.provider_payment_mobile;
    if (!providerPayment) {
      this.isApplyingCredit = false;
      this.applyResult = {
        status: false,
        message:
          'La orden no trae `provider_payment_mobile` (datos de pago del proveedor). Sin esos datos no se puede procesar el consumo.'
      };
      return;
    }
    const rawDoc = providerPayment?.id_number || '';
    const benefitDoctype = rawDoc.match(/^[a-zA-Z]/) ? rawDoc.charAt(0).toUpperCase() : 'V';
    const benefitDocid = rawDoc.replace(/^[a-zA-Z]/, '').trim();
    const providerRif = rawDoc.trim() || `${benefitDoctype}${benefitDocid}`;
    const bankcode = providerPayment?.bank_code || '';
    const phonenumber = providerPayment?.mobile_number || '';
    const rawAccountNumber = providerPayment?.account_number;
    const accountNumber =
      rawAccountNumber != null && String(rawAccountNumber).trim() !== ''
        ? String(rawAccountNumber).trim()
        : null;
    if (!bankcode || !benefitDocid || !phonenumber) {
      this.isApplyingCredit = false;
      this.applyResult = {
        status: false,
        message:
          'Faltan datos del proveedor para el pago (bank_code / id_number / mobile_number).'
      };
      return;
    }

    // Payload según doc.md para /transaction/addPurchase
    const payload = {
      client: {
        doctype: identity.doctype,
        docid: identity.docid
      },
      cardnumber,
      amount: amountToApply,
      concept: `Pago Movil`,
      channel: 'APP',
      payment: {
        bankcode,
        doctype: benefitDoctype,
        docid: String(benefitDocid),
        name: order.order.provider_name,
        phonenumber,
        account: accountNumber
      },
      reference: null,
      ip: '127.0.0.1'
    };

    this.meritopService.addPurchased(payload).subscribe({
      next: (result) => {
        if (result?.status && !isMeritopOperationFailed(result)) {
          const txId =
            result?.payid ??
            result?.transaction_id ??
            result?.transactionId ??
            result?.id ??
            null;
          const msg = txId != null && String(txId).trim() !== ''
            ? `Transacción ${txId} creada exitosamente`
            : 'Pago con financiamiento realizado correctamente';
          void this.presentToast(msg, 'success');
          this.applyResult = { ...result, message: msg };
          this.persistCreditPaymentFromMeritop(result, bankcode, phonenumber, providerRif);
          // Luego del consumo en Meritop, marcamos la orden como pagada con crédito en ARYS
          // para que salga de pendientes.
          this.serviceOrderService.payWithCredit(orderId).subscribe({
            next: () => {
              try {
                // Remover de la lista local + persistir caché de pendientes
                this.pendingOrders = this.pendingOrders.filter((o: any) => String(o?.order_id ?? o?.id ?? '') !== String(orderId));
                sessionStorage.setItem(this.PENDING_ORDERS_CACHE_KEY, JSON.stringify(this.pendingOrders));
              } catch {
                // noop
              }
              if (order.order) {
                order.order.status = 'paid_with_credit' as any;
              }
              void this.presentToast('Orden marcada como pagada con financiamiento.', 'success');
              this.refreshMeritopProductSilent();
              this.loadMembershipSummary();
              this.isApplyingCredit = false;
            },
            error: (err) => {
              // El consumo ya pasó en Meritop; si falla ARYS, avisamos para que soporte lo revise.
              void this.presentToast(
                err?.message || 'El pago se aplicó correctamente, pero no se pudo cerrar la orden en ARYS.',
                'warning'
              );
              this.refreshMeritopProductSilent();
              this.loadMembershipSummary();
              this.isApplyingCredit = false;
            }
          });
        } else {
          this.isApplyingCredit = false;
          let msg = getMeritopOperationMessage(
            result,
            'No se pudo procesar el pago con financiamiento. Verifica tu saldo e intenta de nuevo.'
          );
          const isWarning = isMeritopWarningMessage(msg);
          if (isWarning) {
            msg = formatMeritopWarningMessage(msg);
          }
          this.applyResult = { status: false, message: msg, isWarning };
          void this.presentToast(msg, isWarning ? 'warning' : 'danger');
        }
        // Actualiza el estado de la orden si es necesario
        if (order.order && result.status) {
          order.order.status = (result.order_status as any) || 'credit_applied';
        }
      },
      error: (err) => {
        this.isApplyingCredit = false;
        let msg = err?.message || 'Error al procesar el pago. Intenta de nuevo.';
        if (typeof msg === 'string' && msg.includes('Http failure response')) {
          msg = 'No se pudo conectar con el servidor. Verifica tu conexión a internet o intenta nuevamente.';
        }
        const isWarning = isMeritopWarningMessage(msg);
        if (isWarning) {
          msg = formatMeritopWarningMessage(msg);
        }
        this.applyResult = { status: false, message: msg, isWarning };
        void this.presentToast(msg, isWarning ? 'warning' : 'danger');
      }
    });
  }

  /** Persiste consumo en ARYS: destino = proveedor de la orden (no payment_dest Meritop, que es cuenta ARYS). */
  private persistCreditPaymentFromMeritop(
    result: any,
    providerBank: string,
    providerPhone: string,
    providerRif: string
  ): void {
    const paymentId = result?.payid != null ? String(result.payid).trim() : '';
    if (!paymentId) return;
    const bank = String(providerBank ?? '').trim();
    const phone = String(providerPhone ?? '').trim();
    const rif = String(providerRif ?? '').trim();
    const reference = String(
      result?.payment_dest?.payment_reference ?? result?.payment_reference ?? ''
    ).trim();
    this.dataArysService
      .save_credit_payment({ payment_id: paymentId, bank, phone, rif, reference: reference || undefined })
      .pipe(catchError(() => of(null)))
      .subscribe();
  }

  private loadMembershipSummary(refreshOrders = false) {
    const idRaw = sessionStorage.getItem('id_member')
    const idMember = idRaw ? Number(idRaw) : NaN
    const email =
      this.accessTokenData?.email != null ? String(this.accessTokenData.email).trim() : ''

    const req =
      !Number.isNaN(idMember) && idMember > 0
        ? this.dataArysService.get_membership(idMember)
        : email
          ? this.dataArysService.get_membership_by_email(email)
          : null

    if (!req) return

    req.subscribe({
      next: (res: any) => {
        const row = res?.status && Array.isArray(res.data) && res.data.length ? res.data[0] : null
        if (!row) {
          this.membershipSummary = null
          if (refreshOrders) this.getPendingOrders()
          return
        }
        const resolvedMemberId = row.id_master != null ? Number(row.id_master) : NaN
        this.membershipSummary = {
          credit_line_id: row.credit_line_id != null ? String(row.credit_line_id) : null,
          cedrif_credit: row.cedrif_credit != null ? String(row.cedrif_credit) : null,
          credit_limit: row.credit_limit,
          credit_available: row.credit_available,
          credit_used: row.credit_used,
        }
        if (!Number.isNaN(resolvedMemberId) && resolvedMemberId > 0) {
          this.id_member = resolvedMemberId
          sessionStorage.setItem('id_member', String(resolvedMemberId))
          if (refreshOrders) this.getPendingOrders(resolvedMemberId)
        } else if (refreshOrders) {
          this.getPendingOrders()
        }
      },
      error: () => {
        this.membershipSummary = null
        if (refreshOrders) this.getPendingOrders()
      },
    })
  }

  private getPendingOrders(memberIdOverride?: number) {
    try {
      const storedMember = sessionStorage.getItem('id_member')
      const fromStorage = storedMember ? Number(storedMember) : NaN
      const membershipId =
        memberIdOverride != null && !Number.isNaN(memberIdOverride) && memberIdOverride > 0
          ? memberIdOverride
          : !Number.isNaN(fromStorage) && fromStorage > 0
            ? fromStorage
            : this.id_member

      if (!membershipId || Number.isNaN(membershipId) || membershipId <= 0) {
        this.pendingOrders = []
        this.showLoading = false
        return
      }
      this.serviceOrderService.getPendingOrders(membershipId).subscribe({
        next: (result) => {
          this.pendingOrders = result?.status && Array.isArray(result.data) ? result.data : []
          this.meritopCache.persistPendingOrders(this.pendingOrders)
          this.showLoading = false
        },
        error: (error) => {
          this.showLoading = false
          console.log(error);
        }
      })
    } catch (e) {
      console.error(e);
    }
  }

  private loadCustomerProduct(silentRefresh = false) {
    if (!silentRefresh) {
      this.summaryState = 'loading'
      this.summaryMessage = ''
    }
    try {
      const identity = this.getCustomerIdentity()
      const doctype = identity?.doctype || ''
      const docid = Number(identity?.docid || 0)

      if (!doctype || !docid) {
        this.customerProductFetchReason = 'Falta cedrif_credit en membresía para consultar customer/products'
        this.customerProduct = null
        this.summaryState = 'fallback'
        this.summaryMessage = 'No se pudo consultar el financiamiento (falta cédula/RIF en membresía).'
        return
      }

      const payload = {
        bank: 'BAA600D1-4826-483A-8A49-81C92D6F9DBD',
        channel: 'eea602fb-749e-460a-9805-9f993fc0036a',
        terminal: '0',
        ip: '127.0.0.1',
        clientid: {
          doctype,
          docid
        }
      }

      this.meritopService.getAccessToken().subscribe({
        next: () => {
          this.meritopService.customerProduct(payload).subscribe({
            next: (result: any) => {
              const product = result?.products?.[0]
              if (!product) {
                this.customerProductFetchReason = 'customer/products respondio sin products[0]'
                this.customerProduct = null
                this.summaryState = 'fallback'
                this.summaryMessage = 'No se encontró información de financiamiento activo.'
                return
              }

              this.applyMeritopProduct(product)
            },
            error: (error) => {
              this.customerProduct = null
              this.customerProductFetchReason = error?.message || 'Error al consultar customer/products'
              this.summaryState = 'fallback'
              this.summaryMessage = 'No se pudo consultar el saldo en línea en este momento.'
            }
          })
        },
        error: (error) => {
          this.customerProduct = null
          this.customerProductFetchReason = error?.message || 'No se pudo obtener tokenAccess para customer/products'
          this.summaryState = 'fallback'
          this.summaryMessage = 'No se pudo conectar con el servicio de financiamiento en línea.'
        }
      })
    } catch (e) {
      this.customerProduct = null
      this.customerProductFetchReason = 'Error inesperado consultando customer/products'
      console.error(e)
      this.summaryState = 'fallback'
      this.summaryMessage = 'No se pudo consultar el financiamiento en este momento.'
    }
  }

  private getUserDataFromLocalStorage(): any {
    try {
      const raw = localStorage.getItem('userData')
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }

  private getCustomerIdentity() {
    return resolveMeritopClientIdentity({
      membershipRow: this.membershipSummary,
      accessToken: this.tokenStore.getAccessTokenSync(),
    });
  }

  ngOnInit() {
    this.summaryState = 'loading'
    this.summaryMessage = ''
    this.loadBcvRate()
    this.loadMembershipSummary(true)
    const cached = this.hydrateFromCache()
    this.loadCustomerProduct(cached.meritop)
  }

  ionViewWillEnter() {
    // En Ionic, la primera entrada puede ejecutar ngOnInit y luego ionViewWillEnter;
    // omitimos este primer ionViewWillEnter para no duplicar requests.
    if (!this.hasEnteredOnce) {
      this.hasEnteredOnce = true
      return
    }
    this.loadBcvRate()
    if (this.summaryState === 'fallback' || !this.customerProduct) {
      this.loadCustomerProduct(false);
    } else {
      this.refreshMeritopProductSilent();
    }
    this.loadMembershipSummary(true)
  }
}
