import { formatRupees } from '../../api';
import { useI18n } from '../../i18n/translations';
import { MenuItem, Order, PickupSlot } from '../../types';
import { Button, Modal, Toast } from '../ui';

export function CheckoutModal({
  open,
  pendingOrder,
  allowMockPayment,
  submitting,
  checkoutError,
  cartItems,
  totalPaise,
  slots,
  selectedSlotId,
  estimatedWaitMinutes,
  studentName,
  studentPhone,
  onSelectSlot,
  onChangeName,
  onChangePhone,
  onSubmitOrder,
  onMockPaySuccess,
  onCancelPending,
  onClose,
}: {
  open: boolean;
  pendingOrder: Order | null;
  allowMockPayment: boolean;
  submitting: boolean;
  checkoutError: string | null;
  cartItems: Array<{ item: MenuItem; qty: number }>;
  totalPaise: number;
  slots: PickupSlot[];
  selectedSlotId: string;
  estimatedWaitMinutes: number;
  studentName: string;
  studentPhone: string;
  onSelectSlot: (slotId: string) => void;
  onChangeName: (name: string) => void;
  onChangePhone: (phone: string) => void;
  onSubmitOrder: (e: React.FormEvent) => void;
  onMockPaySuccess: () => void;
  onCancelPending: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const isAllInstantCart = cartItems.length > 0 && cartItems.every(({ item }) => Boolean(item.isInstant));
  const isMixedCart =
    cartItems.some(({ item }) => Boolean(item.isInstant)) &&
    cartItems.some(({ item }) => !item.isInstant);

  return (
    <Modal
      open={open}
      title={pendingOrder ? 'Mock UPI Payment' : t('confirmOrder')}
      disableClose={submitting}
      onClose={onClose}
    >
      {checkoutError && <Toast type="error" message={checkoutError} />}
      {!pendingOrder ? (
        <form className="stack" onSubmit={onSubmitOrder}>
          {isAllInstantCart && (
            <Toast type="success" message={`⚡ ${t('instantNoCouponHint')}`} />
          )}
          {isMixedCart && (
            <Toast
              type="info"
              message="⚡ Split order: Instant items (Samosa/Poha/Kachori) get a one-tap DONE copy on your phone. Kitchen meals go straight to the kitchen with a token & coupon."
            />
          )}
          <div className="card" style={{ background: 'var(--surface-alt)' }}>
            {cartItems.map(({ item, qty }) => (
              <div key={item.id} className="row" style={{ padding: '4px 0' }}>
                <span>
                  {qty}× {item.name}
                  {item.isInstant && (
                    <span style={{ marginLeft: 6, fontSize: '0.72rem', fontWeight: 700, color: '#047857' }}>
                      ⚡ Instant
                    </span>
                  )}
                </span>
                <strong>{formatRupees(item.pricePaise * qty)}</strong>
              </div>
            ))}
            <hr style={{ border: 'none', borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
            <div className="row">
              <strong>Total (server-verified)</strong>
              <strong>{formatRupees(totalPaise)}</strong>
            </div>
          </div>

          <div>
            <label className="label">{t('pickupSlotLabel')}</label>
            <select
              className="select"
              value={selectedSlotId}
              onChange={(e) => onSelectSlot(e.target.value)}
            >
              <option value="">
                Immediate / Counter Queue (~{estimatedWaitMinutes} min)
              </option>
              {slots.map((slot) => (
                <option key={slot.id} value={slot.id} disabled={slot.remainingCapacity <= 0}>
                  {slot.label} ({slot.remainingCapacity > 0 ? `${slot.remainingCapacity} left` : 'FULL'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">{t('yourName')}</label>
            <input
              className="input"
              required
              placeholder="e.g. Aarav Sharma"
              value={studentName}
              onChange={(e) => onChangeName(e.target.value)}
            />
          </div>

          <div>
            <label className="label">{t('phoneLabel')}</label>
            <input
              className="input"
              placeholder="e.g. 9876543210"
              value={studentPhone}
              onChange={(e) => onChangePhone(e.target.value)}
            />
          </div>

          <Button type="submit" loading={submitting}>
            {submitting ? 'Creating Order…' : `${t('proceedToPay')} ${formatRupees(totalPaise)}`}
          </Button>
        </form>
      ) : allowMockPayment ? (
        <div className="stack">
          <Toast
            type="info"
            message={`Test Mode (Mock Payment Provider). Order ID: ${pendingOrder.id.slice(0, 8)}`}
          />
          <div className="card" style={{ background: 'var(--surface-alt)', textAlign: 'center' }}>
            <div className="muted">Amount Payable via UPI</div>
            <div style={{ fontSize: '2rem', fontWeight: 900 }}>
              {formatRupees(pendingOrder.totalPaise)}
            </div>
            <div className="muted">Gateway Order: {pendingOrder.payment?.gatewayOrderId}</div>
          </div>
          <Button variant="green" loading={submitting} onClick={onMockPaySuccess}>
            {submitting ? 'Confirming Payment…' : 'Simulate UPI Payment Success'}
          </Button>
          <Button variant="outline" disabled={submitting} onClick={onCancelPending}>
            Cancel
          </Button>
        </div>
      ) : (
        <Toast
          type="error"
          message="Simulated payments are disabled in production. Please use Razorpay checkout."
        />
      )}
    </Modal>
  );
}
