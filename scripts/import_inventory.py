import json
from pathlib import Path
import sys

from inspect_xls import CompoundFile, norm_code, norm_number, parse_biff


def js_string(value):
    return json.dumps(value, ensure_ascii=False)


def load_generic_products(config_path):
    if config_path is None:
        return {}
    payload = json.loads(Path(config_path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("La configuración local de productos genéricos debe ser un objeto JSON.")
    return {str(code).strip(): str(name).strip() for code, name in payload.items() if str(code).strip() and str(name).strip()}


def load_products(xls_path, generic_products):
    data = Path(xls_path).read_bytes()
    cf = CompoundFile(data)
    stream = "BOOK" if any(entry["name"].lower() == "book" for entry in cf.dir_entries) else "Workbook"
    workbook = cf.read_stream(stream)
    sheets, cells = parse_biff(workbook)
    grid = cells[0]
    max_row = max(row for row, _col in grid)
    products = []

    for row_index in range(5, max_row + 1):
        code = norm_code(grid.get((row_index, 0)))
        name = str(grid.get((row_index, 1)) or "").strip()
        if not code or not name:
            continue

        stock_value = norm_number(grid.get((row_index, 8)))
        cost_value = norm_number(grid.get((row_index, 9)))
        is_generic = code in generic_products
        products.append(
            {
                "id": f"imp-{code}",
                "internalCode": code,
                "barcode": "",
                "name": generic_products.get(code, name),
                "category": "Genéricos" if is_generic else "Sin clasificar",
                "unitType": "variable" if is_generic else "unit",
                "salePrice": None,
                "importedCost": round(cost_value or 0, 4),
                "averageCost": round(cost_value or 0, 4),
                "stock": None if is_generic else 0,
                "importedStock": stock_value if stock_value is not None else 0,
                "controlsStock": False if is_generic else True,
                "isGeneric": is_generic,
                "sourceRow": row_index + 1,
            }
        )
    return products


def main():
    if len(sys.argv) not in (3, 4):
        raise SystemExit("Usage: python import_inventory.py <local-source.xls> <ignored-output.js> [ignored-generic-products.json]")
    generic_products = load_generic_products(sys.argv[3] if len(sys.argv) == 4 else None)
    products = load_products(sys.argv[1], generic_products)
    output_path = Path(sys.argv[2])
    output_path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(products, ensure_ascii=False, indent=2)
    output_path.write_text(
        "// Archivo generado desde una fuente local externa e ignorada. No versionar.\n"
        f"export const inventorySeed = {body};\n"
        f"export const importedProductCount = {len(products)};\n",
        encoding="utf-8",
    )
    print(f"Imported {len(products)} products into {output_path}")


if __name__ == "__main__":
    main()
