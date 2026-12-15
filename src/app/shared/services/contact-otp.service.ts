import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from 'src/environments/environment';

export type OtpChannel = 'whatsapp' | 'email';
export type OtpPurpose = 'register' | 'ally_purchase' | 'credit_form';

export interface OtpSendRequest {
  channel: OtpChannel;
  purpose: OtpPurpose;
  email?: string;
  phone?: string;
  prefix?: string;
  rif?: string;
  nombre?: string;
}

export interface OtpSendResponse {
  ok: boolean;
  channel?: OtpChannel;
  purpose?: OtpPurpose;
  target?: string;
  expiresInSeconds?: number;
  error?: string;
  message?: string;
}

export interface OtpVerifyRequest {
  channel: OtpChannel;
  purpose: OtpPurpose;
  code: string;
  email?: string;
  phone?: string;
  prefix?: string;
  rif?: string;
}

export interface OtpVerifyResponse {
  ok: boolean;
  channel?: OtpChannel;
  target?: string;
  verification_token?: string;
  attempts_left?: number;
  error?: string;
  message?: string;
}

export interface OtpStatusRequest {
  email?: string;
  phone?: string;
  prefix?: string;
  rif?: string;
  actor_prefix?: string;
  actor_rif?: string;
  actor_email?: string;
  actor_role?: string;
}

export interface OtpStatusResponse {
  ok: boolean;
  email_verified: boolean;
  phone_verified: boolean;
  third_party_confirmation?: boolean;
  required_channels: OtpChannel[];
}

@Injectable({
  providedIn: 'root',
})
export class ContactOtpService {
  private http = inject(HttpClient);
  private readonly baseUrl = `${environment.polizaqui.baseUrl.replace(/\/$/, '')}/otp`;

  sendCode(payload: OtpSendRequest): Observable<OtpSendResponse> {
    return this.http.post<OtpSendResponse>(`${this.baseUrl}/send`, payload);
  }

  verifyCode(payload: OtpVerifyRequest): Observable<OtpVerifyResponse> {
    return this.http.post<OtpVerifyResponse>(`${this.baseUrl}/verify`, payload);
  }

  getStatus(payload: OtpStatusRequest): Observable<OtpStatusResponse> {
    return this.http.post<OtpStatusResponse>(`${this.baseUrl}/status`, payload);
  }
}
