import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { promotionSummary, todaysPromotion } from "./promotionModel.js";

// "−10 %" for a percentage; the other offers read as in Promociones ("3x2", "2ª al 50 %").
function badge(promotion) {
  const summary = promotionSummary(promotion, formatMoney, formatQuantity);
  return promotion.kind === "percent" ? `−${summary.replace(/ de descuento$/, "")}` : summary;
}

// The products of Caja in one list, which the search filters in place. The focus stays in the search:
// arrows move the selection and a click adds the product.
export function ProductShelf({ products, filtering, activeId, listRef, disabled, onAdd }) {
  if (!products.length) return null;

  return (
    <ul className="cashier-shelf" id="cashier-search-results" role="listbox" aria-label="Productos" ref={listRef}
      data-filtering={filtering || undefined}>
      {products.map((product) => {
        const promotion = todaysPromotion(product);
        return (
          <li key={product.id} role="presentation">
            <button type="button" role="option" id={`cashier-product-${product.id}`} aria-selected={product.id === activeId}
              tabIndex={-1} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => onAdd(product)}>
              <span className="cashier-shelf-name">{product.name}</span>
              {promotion && <em>{badge(promotion)}</em>}
              {product.stock_milli != null && <small>Stock {formatQuantity(product.stock_milli)}</small>}
              <span className="cashier-price">{product.unit_type === "variable" ? "Importe variable" : <>
                {formatMoney(product.price_cents)}{product.unit_type === "kg" && <small> /kg</small>}
              </>}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
