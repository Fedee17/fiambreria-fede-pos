# Progreso autónomo

## Último checkpoint terminado

Checkpoint 2 — Persistencia de ajustes de stock en Electron (2026-10-09).

- El ajuste manual ahora usa un IPC específico y una transacción SQLite en vez de modificar sólo el estado visual.
- Altas y mermas quedan persistidas con movimiento, motivo, dueño y stock anterior/posterior.
- Los reintentos con el mismo identificador son idempotentes; una reutilización con datos distintos se rechaza.
- Cantidades incompatibles con la unidad y productos sin control de stock se rechazan sin efectos parciales.
- Los ajustes confirmados encolan una copia automática.
- Se preservó sin cambios el bloque protegido del botón 2.
- PR borrador: <https://github.com/Fedee17/fiambreria-fede-pos/pull/1>.

## Pruebas ejecutadas

- Línea base previa: `npm test` (83 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 1: `node --test tests/sqlite-commerce.test.mjs tests/fiscal-checkout.test.mjs` (24 aprobadas) y verificación publicable completa (83 + 1 + 4 pruebas; build correcto).
- Checkpoint 2 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/master-data-sqlite.test.mjs tests/fiscal-checkout.test.mjs` (39 aprobadas).
- Checkpoint 2 publicable: `npm test` (84 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- `npm run electron:preview:temp`: no inició porque el host no tiene `chrome-sandbox` con propietario root y modo 4755; no se deshabilitó el sandbox.

## Próximo trabajo

- Revisar límites e identificadores de ítems en Compras para evitar colisiones y errores no accionables sin ampliar reglas contables.
- Continuar con Productos y Proveedores, priorizando persistencia y mensajes de error verificables.

## Bloqueos

- La validación interactiva con `electron:preview:temp` está bloqueada por la configuración SUID de `chrome-sandbox` del host. Las pruebas SQLite/Electron automatizadas siguen disponibles.

## Decisiones que requieren intervención humana

- Ninguna para este checkpoint.
- Siguen fuera de alcance las decisiones fiscales, contables, de hardware, impresión y credenciales reales.
