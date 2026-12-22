import { EventEmitter } from 'node:events';

export interface OrderUpdateEvent {
  type: 'order.updated' | 'order.confirmed' | 'menu.updated' | 'print_job.updated';
  tenantId: string;
  orderId?: string;
  status?: string;
  tokenNo?: number | null;
  timestamp: string;
}

class RealtimeBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
  }

  publish(event: OrderUpdateEvent): void {
    this.emit('update', event);
  }
}

export const realtimeBus = new RealtimeBus();
