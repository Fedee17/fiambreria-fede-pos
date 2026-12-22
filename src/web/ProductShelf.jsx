import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { promotionSummary, shelfOffers } from "./promotionModel.js";

// "−10 %" for a percentage on the tag; the other offers read as in Promociones ("3x2", "2ª al 50 %").
function badge(promotion) {
  const summary = promotionSummary(promotion, formatMoney, formatQuantity);
  return promotion.kind === "percent" ? `−${summary.replace(/ de descuento$/, "")}` : summary;
}

// The shelf of Caja as price tags: today's promotions first, then the rest of the catalog. One click
// puts the product on the ticket, like choosing it in the search.
export function ProductShelf({ products, disabled, onAdd }) {
  const offers = shelfOffers(products);
  if (!offers.length) return null;

  return (
    <section className="cashier-shelf" aria-label="Productos">
      <ul>
        {offers.map(({ product, promotion }) => {
          const unit = product.unit_type === "kg" ? "por kg" : "por unidad";
          return (
            <li key={product.id}>
              <button type="button" className={promotion ? "cashier-tag cashier-tag-promo" : "cashier-tag"} disabled={disabled}
                onClick={() => onAdd(product)}
                aria-label={`Agregar ${product.name}, ${formatMoney(product.price_cents)} ${unit}${promotion ? `, ${badge(promotion)}` : ""}`}>
                <span className="cashier-tag-name">{product.name}<small>{unit}</small></span>
                <span className="cashier-tag-price">
                  <strong>{formatMoney(product.price_cents)}</strong>
                  {promotion ? <em>{badge(promotion)}</em> : <small>{product.unit_type === "kg" ? "/kg" : "u."}</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
