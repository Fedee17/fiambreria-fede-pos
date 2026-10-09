# Progreso autónomo

## Último checkpoint terminado

Checkpoint 3 — Líneas duplicadas en Compras (2026-10-09).

- La confirmación rechaza el mismo producto en más de una línea para evitar que dos cálculos basados en el mismo stock inicial se pisen.
- También rechaza identificadores de ítem repetidos y reutilizar el ID de una compra ya confirmada con otra clave.
- Los rechazos ocurren antes de persistir compra, actualizar costos/precios o generar movimientos.
- Se preservó sin cambios el bloque protegido del botón 2.
- PR borrador: <https://github.com/Fedee17/fiambreria-fede-pos/pull/1>.

## Pruebas ejecutadas

- Línea base previa: `npm test` (83 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 1: `node --test tests/sqlite-commerce.test.mjs tests/fiscal-checkout.test.mjs` (24 aprobadas) y verificación publicable completa (83 + 1 + 4 pruebas; build correcto).
- Checkpoint 2 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/master-data-sqlite.test.mjs tests/fiscal-checkout.test.mjs` (39 aprobadas).
- Checkpoint 2 publicable: `npm test` (84 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 3 focalizado: `node --test tests/purchase-sqlite-operational.test.mjs tests/sqlite-commerce.test.mjs` (20 aprobadas).
- Checkpoint 3 publicable: `npm test` (85 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- `npm run electron:preview:temp`: no inició porque el host no tiene `chrome-sandbox` con propietario root y modo 4755; no se deshabilitó el sandbox.

## Próximo trabajo

- Revisar consistencia del total declarado de Compras contra el total calculado antes de confirmar.
- Continuar con Productos y Proveedores, priorizando persistencia y mensajes de error verificables.

## Bloqueos

- La validación interactiva con `electron:preview:temp` está bloqueada por la configuración SUID de `chrome-sandbox` del host. Las pruebas SQLite/Electron automatizadas siguen disponibles.

## Decisiones que requieren intervención humana

- Ninguna para este checkpoint.
- Siguen fuera de alcance las decisiones fiscales, contables, de hardware, impresión y credenciales reales.
