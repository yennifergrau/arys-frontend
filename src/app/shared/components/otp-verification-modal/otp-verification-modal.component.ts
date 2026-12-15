import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ContactOtpService, OtpChannel, OtpPurpose } from '../../services/contact-otp.service';

export interface OtpVerificationResult {
  email_verification_token?: string;
  whatsapp_verification_token?: string;
}

@Component({
  selector: 'app-otp-verification-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './otp-verification-modal.component.html',
  styleUrls: ['./otp-verification-modal.component.scss'],
})
export class OtpVerificationModalComponent implements OnChanges, OnDestroy {
  private otpService = inject(ContactOtpService);

  @Input() open = false;
  @Input() purpose: OtpPurpose = 'register';
  @Input() channels: OtpChannel[] = ['whatsapp', 'email'];
  @Input() email = '';
  @Input() phone = '';
  @Input() prefix = 'V';
  @Input() rif = '';
  @Input() nombre = '';

  @Output() verified = new EventEmitter<OtpVerificationResult>();
  @Output() cancelled = new EventEmitter<void>();

  public activeChannel: OtpChannel = 'whatsapp';
  public verifiedChannels: Record<OtpChannel, boolean> = { whatsapp: false, email: false };
  public tokens: OtpVerificationResult = {};
  public code = '';
  public isSending = false;
  public isVerifying = false;
  public errorMessage = '';
  public infoMessage = '';
  public cooldownSeconds = 0;

  private cooldownTimer: any = null;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['open']) {
      if (this.open) {
        this.initializeFlow();
      } else {
        this.clearTimer();
      }
    }
  }

  ngOnDestroy(): void {
    this.clearTimer();
  }

  get orderedChannels(): OtpChannel[] {
    const unique = Array.from(new Set(this.channels.length ? this.channels : (['whatsapp', 'email'] as OtpChannel[])));
    return unique;
  }

  get maskedTarget(): string {
    if (this.activeChannel === 'whatsapp') {
      const digits = String(this.phone || '').replace(/\D/g, '');
      if (digits.length < 4) return this.phone;
      return `•••• ${digits.slice(-4)}`;
    }
    const parts = String(this.email || '').trim().split('@');
    if (parts.length !== 2) return this.email;
    const local = parts[0];
    const visible = local.length <= 2 ? local[0] || '' : `${local.slice(0, 2)}***`;
    return `${visible}@${parts[1]}`;
  }

  private initializeFlow(): void {
    this.verifiedChannels = { whatsapp: false, email: false };
    this.tokens = {};
    this.code = '';
    this.errorMessage = '';
    this.infoMessage = '';
    this.activeChannel = this.orderedChannels[0];
    this.sendCurrentCode();
  }

  public sendCurrentCode(): void {
    if (this.isSending || this.cooldownSeconds > 0) return;

    this.isSending = true;
    this.errorMessage = '';
    this.infoMessage = '';

    this.otpService
      .sendCode({
        channel: this.activeChannel,
        purpose: this.purpose,
        email: this.email,
        phone: this.phone,
        prefix: this.prefix,
        rif: this.rif,
        nombre: this.nombre,
      })
      .subscribe({
        next: (res) => {
          this.isSending = false;
          if (!res?.ok) {
            this.errorMessage = res?.message || 'No se pudo enviar el código.';
            return;
          }
          this.infoMessage =
            this.activeChannel === 'whatsapp'
              ? `Enviamos un código de 6 dígitos a tu WhatsApp (${this.maskedTarget}).`
              : `Enviamos un código de 6 dígitos a tu correo (${this.maskedTarget}).`;
          this.startCooldown(60);
        },
        error: (err) => {
          this.isSending = false;
          this.errorMessage =
            err?.error?.message ||
            (this.activeChannel === 'whatsapp'
              ? 'No pudimos enviar el código por WhatsApp. Verifica el número e intenta de nuevo.'
              : 'No pudimos enviar el código al correo. Intenta nuevamente.');
        },
      });
  }

  public onCodeInput(value: string): void {
    this.code = String(value || '').replace(/\D/g, '').slice(0, 6);
    if (this.errorMessage) this.errorMessage = '';
  }

  public submitCode(): void {
    const cleanCode = String(this.code || '').replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      this.errorMessage = 'Ingresa los 6 dígitos del código.';
      return;
    }
    if (this.isVerifying) return;

    this.isVerifying = true;
    this.errorMessage = '';

    this.otpService
      .verifyCode({
        channel: this.activeChannel,
        purpose: this.purpose,
        code: cleanCode,
        email: this.email,
        phone: this.phone,
        prefix: this.prefix,
        rif: this.rif,
      })
      .subscribe({
        next: (res) => {
          this.isVerifying = false;
          if (!res?.ok || !res.verification_token) {
            this.errorMessage = res?.message || 'Código incorrecto.';
            return;
          }

          this.verifiedChannels[this.activeChannel] = true;
          if (this.activeChannel === 'email') {
            this.tokens.email_verification_token = res.verification_token;
          } else {
            this.tokens.whatsapp_verification_token = res.verification_token;
          }

          const nextPending = this.orderedChannels.find((ch) => !this.verifiedChannels[ch]);
          if (nextPending) {
            this.activeChannel = nextPending;
            this.code = '';
            this.clearTimer();
            this.cooldownSeconds = 0;
            this.sendCurrentCode();
          } else {
            this.clearTimer();
            this.verified.emit({ ...this.tokens });
          }
        },
        error: (err) => {
          this.isVerifying = false;
          this.errorMessage = err?.error?.message || 'El código es incorrecto o expiró.';
        },
      });
  }

  public onCancel(): void {
    this.clearTimer();
    this.cancelled.emit();
  }

  private startCooldown(seconds: number): void {
    this.clearTimer();
    this.cooldownSeconds = seconds;
    this.cooldownTimer = setInterval(() => {
      this.cooldownSeconds -= 1;
      if (this.cooldownSeconds <= 0) {
        this.clearTimer();
      }
    }, 1000);
  }

  private clearTimer(): void {
    if (this.cooldownTimer) {
      clearInterval(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    this.cooldownSeconds = 0;
  }
}
