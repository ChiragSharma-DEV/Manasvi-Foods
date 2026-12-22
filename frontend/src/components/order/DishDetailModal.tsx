import { formatRupees } from '../../api';
import { MenuItem } from '../../types';
import { Button, FoodThumb, Modal } from '../ui';

export function DishDetailModal({
  item,
  canteenName,
  cartQty,
  estimatedWaitMinutes,
  onClose,
  onFilterCategory,
  onUpdateQty,
}: {
  item: MenuItem | null;
  canteenName: string;
  cartQty: number;
  estimatedWaitMinutes: number;
  onClose: () => void;
  onFilterCategory: (category: string) => void;
  onUpdateQty: (item: MenuItem, delta: number) => void;
}) {
  return (
    <Modal open={Boolean(item)} title={item?.name ?? 'Dish Details'} onClose={onClose}>
      {item && (
        <div className="stack">
          <div className="dish-media-wrap" style={{ height: 210, cursor: 'default' }}>
            <FoodThumb name={item.name} category={item.category} imageUrl={item.imageUrl} />
          </div>

          <div className="vendor-banner">
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{canteenName}</div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                {item.category} • Fresh Canteen Kitchen
              </div>
            </div>
            <Button
              size="sm"
              onClick={() => {
                onFilterCategory(item.category);
                onClose();
              }}
            >
              View
            </Button>
          </div>

          <div className="detail-stat-grid">
            <div className="detail-stat-tile active">
              <span>🔥</span>
              <strong>Freshly Made</strong>
            </div>
            <div className="detail-stat-tile">
              <span>⏱</span>
              <strong>~{estimatedWaitMinutes} min</strong>
            </div>
            <div className="detail-stat-tile">
              <span>{item.isVeg ? '🌿' : '🍗'}</span>
              <strong>{item.isVeg ? 'Pure Veg' : 'Non-Veg'}</strong>
            </div>
            <div className="detail-stat-tile">
              <span>♥</span>
              <strong>
                {item.remainingStock !== null ? `${item.remainingStock} left` : 'In Stock'}
              </strong>
            </div>
          </div>

          <div>
            <h4 style={{ margin: '0 0 4px', fontSize: '0.95rem' }}>Description</h4>
            <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
              {item.description ||
                `Freshly prepared ${item.name} from ${canteenName}'s ${item.category} counter.`}
            </p>
          </div>

          <div className="row" style={{ marginTop: 6 }}>
            <div className="qty-control">
              <button
                type="button"
                className="qty-btn"
                aria-label={`Decrease ${item.name} quantity`}
                onClick={() => onUpdateQty(item, -1)}
                disabled={cartQty === 0}
              >
                −
              </button>
              <strong style={{ minWidth: 24, textAlign: 'center' }}>
                {String(cartQty).padStart(2, '0')}
              </strong>
              <button
                type="button"
                className="qty-btn qty-btn-plus"
                aria-label={`Increase ${item.name} quantity`}
                onClick={() => onUpdateQty(item, 1)}
                disabled={
                  !item.isAvailable ||
                  (item.remainingStock !== null && item.remainingStock <= 0)
                }
              >
                +
              </button>
            </div>

            <Button
              style={{ flex: 1 }}
              disabled={
                !item.isAvailable ||
                (item.remainingStock !== null && item.remainingStock <= 0)
              }
              onClick={() => {
                if (cartQty === 0) {
                  onUpdateQty(item, 1);
                }
                onClose();
              }}
            >
              {cartQty > 0
                ? `Done • ${formatRupees(item.pricePaise * cartQty)}`
                : `Add to cart • ${formatRupees(item.pricePaise)}`}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
