import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { promotionSummary, shelfOffers } from "./promotionModel.js";

// The products on promotion today, as shelf price tags: one click puts them on the ticket.
export function PromotionShelf({ products, disabled, onAdd }) {
  const offers = shelfOffers(products);
  if (!offers.length) return null;

  return (
    <section className="cashier-shelf" aria-labelledby="shelf-title">
      <h2 id="shelf-title">Promociones de hoy</h2>
      <ul>
        {offers.map(({ product, promotion }) => (
          <li key={product.id}>
            <button type="button" disabled={disabled} onClick={() => onAdd(product)} aria-label={`Agregar ${product.name}`}>
              <span className="cashier-shelf-name">{product.name}</span>
              <span className="cashier-shelf-price">
                <strong>{formatMoney(product.price_cents)}{product.unit_type === "kg" && <small> /kg</small>}</strong>
                <em>{promotionSummary(promotion, formatMoney, formatQuantity)}</em>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
