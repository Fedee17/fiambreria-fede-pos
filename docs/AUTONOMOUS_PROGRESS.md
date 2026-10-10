# Progreso autónomo

## Último checkpoint terminado

Checkpoint 6 — Transición segura del control de stock (2026-10-09).

- No se puede desactivar el control de stock mientras la existencia sea distinta de cero; primero debe registrarse un ajuste auditable.
- Al reactivar el control, la existencia se inicializa en cero y no acepta un saldo inyectado desde el renderer.
- La transición conserva el historial de movimientos y evita perder o crear stock silenciosamente.
- Se preservó sin cambios el bloque protegido del botón 2.
- PR borrador: <https://github.com/Fedee17/fiambreria-fede-pos/pull/1>.

## Pruebas ejecutadas

- Línea base previa: `npm test` (83 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 1: `node --test tests/sqlite-commerce.test.mjs tests/fiscal-checkout.test.mjs` (24 aprobadas) y verificación publicable completa (83 + 1 + 4 pruebas; build correcto).
- Checkpoint 2 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/master-data-sqlite.test.mjs tests/fiscal-checkout.test.mjs` (39 aprobadas).
- Checkpoint 2 publicable: `npm test` (84 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 3 focalizado: `node --test tests/purchase-sqlite-operational.test.mjs tests/sqlite-commerce.test.mjs` (20 aprobadas).
- Checkpoint 3 publicable: `npm test` (85 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 4 focalizado: `node --test tests/purchase-sqlite-operational.test.mjs` (13 aprobadas).
- Checkpoint 4 publicable: `npm test` (86 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 5 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/master-data-sqlite.test.mjs` (23 aprobadas).
- Checkpoint 5 publicable: `npm test` (87 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 6 focalizado: `node --test tests/sqlite-commerce.test.mjs` (10 aprobadas).
- Checkpoint 6 publicable: `npm test` (88 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- `npm run electron:preview:temp`: no inició porque el host no tiene `chrome-sandbox` con propietario root y modo 4755; no se deshabilitó el sandbox.

## Próximo trabajo

- Mejorar mensajes de validación de Productos y Proveedores que todavía llegan en inglés desde repositorios.
- Auditar límites numéricos agregados en ventas y compras para evitar desbordes de enteros seguros.

## Bloqueos

- La validación interactiva con `electron:preview:temp` está bloqueada por la configuración SUID de `chrome-sandbox` del host. Las pruebas SQLite/Electron automatizadas siguen disponibles.

## Decisiones que requieren intervención humana

- Ninguna para este checkpoint.
- Siguen fuera de alcance las decisiones fiscales, contables, de hardware, impresión y credenciales reales.
