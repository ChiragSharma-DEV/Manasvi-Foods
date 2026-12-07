export interface GatewayOrderRequest {
  orderId: string;
  amountPaise: number;
  currency: string;
  receipt: string;
}

export interface GatewayOrderResponse {
  provider: 'MOCK' | 'RAZORPAY';
  gatewayOrderId: string;
  amountPaise: number;
  currency: string;
  keyId?: string;
}

export interface ClientPaymentVerification {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  signature: string;
}

export interface ParsedWebhookEvent {
  event: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
  status: 'CAPTURED' | 'FAILED' | 'IGNORED';
  rawPayload: string;
}

export interface RefundRequest {
  gatewayPaymentId: string;
  amountPaise: number;
  reason?: string;
}

export interface RefundResponse {
  refundId: string;
  status: 'REFUNDED';
}

export interface PaymentAdapter {
  readonly providerName: 'MOCK' | 'RAZORPAY';
  createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse>;
  verifyClientPayment(input: ClientPaymentVerification): boolean;
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
  parseWebhookEvent(rawBody: Buffer): ParsedWebhookEvent;
  refundPayment(req: RefundRequest): Promise<RefundResponse>;
}
