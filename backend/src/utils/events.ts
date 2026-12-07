import { EventEmitter } from 'node:events';

export interface OrderUpdateEvent {
  type: 'order.updated' | 'order.confirmed' | 'menu.updated' | 'print_job.updated';
  orderId?: string;
  status?: string;
  tokenNo?: number | null;
  timestamp: string;
}

class RealtimeBus extends EventEmitter {
  publish(event: OrderUpdateEvent): void {
    this.emit('update', event);
  }
}

export const realtimeBus = new RealtimeBus();
