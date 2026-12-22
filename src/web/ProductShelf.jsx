import { useMemo } from "react";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { promotionSummary } from "./promotionModel.js";
import { shelfProducts } from "./shelfModel.js";

// "−10 %" for a percentage; the other offers read as in Promociones ("3x2", "2ª al 50 %").
function badge(promotion) {
  const summary = promotionSummary(promotion, formatMoney, formatQuantity);
  return promotion.kind === "percent" ? `−${summary.replace(/ de descuento$/, "")}` : summary;
}

// The shelf of Caja as a price list. One click puts the product on the ticket, like choosing it in the search.
export function ProductShelf({ products, sold, disabled, onAdd }) {
  const offers = useMemo(() => shelfProducts(products, sold), [products, sold]);
  if (!offers.length) return null;

  return (
    <section className="cashier-shelf" aria-label="Productos">
      <ul>
        {offers.map(({ product, promotion }) => {
          const byWeight = product.unit_type === "kg";
          return (
            <li key={product.id}>
              <button type="button" disabled={disabled} onClick={() => onAdd(product)}
                aria-label={`Agregar ${product.name}, ${formatMoney(product.price_cents)} ${byWeight ? "por kg" : "por unidad"}${promotion ? `, ${badge(promotion)}` : ""}`}>
                <span className="cashier-shelf-name">{product.name}</span>
                {promotion && <em>{badge(promotion)}</em>}
                <span className="cashier-price">{formatMoney(product.price_cents)}{byWeight && <small> /kg</small>}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
