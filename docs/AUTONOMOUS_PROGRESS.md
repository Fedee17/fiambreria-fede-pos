# Progreso autónomo

## Último checkpoint terminado

Checkpoint 87 — Catálogo real publicado en Caja.

- Vercel sirve la Caja del checkpoint 86 (`86fc443`) en el dominio del POS. Despliegue de producción `dpl_ALupA2neNBSEXaEAeYnnD2tJfZEv`, estado `READY`.
- Supabase aplicó `pos_fiscal_reservation`, `pos_fiscal_test_settlement`, `pos_real_product_management` y `pos_real_checkout` en ese orden. El conector registró las versiones `20261210134754`, `20261210134808`, `20261210134817` y `20261210134825`, respectivamente. Para el próximo despliegue, cotejar el historial por nombre y contenido antes de aplicar versiones del repositorio.
- La consulta real con permisos de operador devolvió cero productos elegibles. Hay productos con precio que siguen inactivos. Chrome sobre el dominio publicado verificó el acceso y, con respuestas sintéticas, que el artículo real aparece en la búsqueda, se mantiene separado del catálogo de prueba y entra al ticket en pantalla chica. Sin cambiar fichas reales ni registrar ventas de prueba en producción.
- Pasaron `npm test` (176), `npm run test:electron-sqlite` (1), `npm run build` y `npm run test:sites` (4). Las activaciones quedan a cargo de quien gestione Productos. Siguen pendientes la verificación fiscal real y la prueba física en el local. Drive y el cálculo de precio informado siguen en pausa.

### Checkpoint 86 — Compatibilidad del catálogo con el piloto publicado.

- El piloto permite que Productos lea las fichas importadas mediante `pos_test_catalog`. La nueva versión filtra esa respuesta en la gestión de prueba, de modo que Productos, Inicio, Compras y Stock de prueba solo vean artículos con `is_test`. El catálogo real usa sus propias consultas. La versión publicada conserva el acceso actual a las fichas.
- Supabase confirmó que los artículos importados siguen inactivos y que Caja publicada sigue usando el catálogo de prueba. Antes de publicar el cliente, queda aplicar las migraciones de Caja real y sus prerrequisitos de reserva y liquidación fiscal simulada. Después de publicar, verificar el catálogo real sin registrar ventas de prueba en la base operativa.
- Pasaron `npm test` (176), `npm run test:electron-sqlite` (1), `npm run build` y `npm run test:sites` (4). La regresión reproduce la respuesta mixta del piloto y verifica que se preserve un código personalizado en una ficha marcada como prueba. La corrección del precio informado queda en pausa. Sin cambios en la base ni despliegue.

### Checkpoint 85 — Edición y cobro del catálogo real.

- Productos permite buscar fichas importadas por nombre, código o código de barras, cargar el precio y activar el artículo. El guardado verifica permisos y revisión. No modifica costos, existencias ni otros datos de la ficha.
- Caja separa el catálogo real del de prueba, ofrece únicamente artículos reales activos con precio positivo y valida de nuevo el precio, el estado y el catálogo al cobrar. El cierre reutiliza la misma transacción de venta, pagos y stock. Las ventas reales tienen su propio historial en Caja y el ticket común se identifica como no fiscal. Facturación A/B real, Compras y Stock del catálogo real siguen pendientes.
- Chrome local con datos sintéticos a 1366×768 y 390×844 verificó el alta de precio, la activación, la búsqueda, el cobro interno y la consulta del historial. Se perdió deliberadamente la respuesta después de guardar y el reintento del mismo cobro conservó una sola venta. Postgres temporal verificó permisos, rechazo de precio cambiado y de tickets mezclados, ausencia del cobro real en el historial de prueba y un único movimiento.
- Pasaron `npm test` (175), `npm run test:electron-sqlite` (1), `npm run build` y `npm run test:sites` (4). Siguiente paso de salida: aplicar las dos migraciones al proyecto del POS y publicar la versión validada cuando se autorice esa etapa. Sin despliegue, cambios en datos reales ni activación masiva.

### Checkpoint 84 — Desplegable unido a la barra de búsqueda de Caja.

- Los resultados comparten el ancho de la barra y arrancan en su borde inferior. La ayuda vuelve a verse al cerrar la lista y el ticket conserva su posición.
- Chrome local con datos sintéticos verificó la unión visual y el ancho a 874×678, 1366×768 y 390×844. También se verificaron el filtrado, la selección con teclado y clic y el cierre con Escape o al salir del buscador.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run build` y `npm run test:sites` (4). Sin cambios en datos reales ni despliegue. Siguen pendientes las pruebas físicas de lector e impresora en el local y la configuración fiscal real. Drive sigue en pausa.

### Checkpoint 83 — Pruebas finales locales de operación, recuperación, comprobantes y respaldo.

- Chrome con Postgres temporal verificó el alta de un producto y un proveedor TEST-*, la compra de 4 unidades por $ 3.600 y el precio recalculado de $ 1.125 con costo efectivo de $ 900 y ganancia del 25 %. Caja cobró una venta en efectivo con $ 375 de vuelto y otra combinada con $ 500 en efectivo y $ 625 por transferencia, sin vuelto. Proveedor, catálogo e historial de stock coincidieron en una compra, dos salidas y 2 unidades finales.
- El navegador recuperó el ticket abierto tras recargar. Se perdió deliberadamente la respuesta del primer cobro después de guardarlo. Al recargar y reintentar se mantuvo el mismo pedido y una sola venta con su salida de stock. Las pruebas de permisos en Postgres confirmaron que una cuenta ajena al POS no puede consultar ni cobrar.
- La compra por kilo y la lectura simulada de la etiqueta conservaron el precio de $ 1.200/kg, la salida de 0,300 kg y el saldo de 1,825 kg a 1366 y 390 px. La simulación fiscal completó A y B, incluida la recuperación de B con el número original tras perder la respuesta.
- El ticket común de prueba salió en PDF de una página a 80 mm, con artículos, cantidades, total, efectivo, recibido y vuelto legibles. Repetir la impresión desde el mismo diálogo no duplicó la venta en la vista previa. El historial permite consultar el cobro y todavía no ofrece reimpresión.
- Se restauró una copia de Postgres en una instancia temporal separada y se cotejaron ventas, pagos, catálogo, compras, stock, movimientos y permisos. Drive sigue en pausa.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run build` y `npm run test:sites` (4). Solo se actualizó el registro de progreso. Queda la prueba física en la PC del local, la configuración fiscal real y la publicación de la versión aprobada. Las pruebas usaron datos sintéticos, sin despliegue ni acceso operativo al piloto.

### Checkpoint 82 — Cambio de stock con una venta abierta en Caja.

- En Chrome local a 1366 y 390 px, un ticket pidió 13 unidades de un producto sintético con 12 disponibles. Caja mostró el faltante y exigió confirmación. Tras ajustar a 10 desde Stock y volver a Caja, conservó el ticket y pidió confirmar el nuevo saldo.
- Con el pago abierto, otro ajuste bajó la existencia de 10 a 9. Postgres rechazó el cobro con la confirmación anterior. Caja mostró el saldo vigente, conservó el ticket y deshabilitó Cobrar hasta confirmar de nuevo. El intento rechazado dejó cero ventas y solo los dos movimientos manuales.
- Al confirmar las 9 disponibles y hacer doble clic, quedó una venta, un único movimiento de salida por 13 unidades y una existencia final de −4. Ambos intentos conservaron el mismo identificador de venta.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run test:sites` (4) y `npm run build`. Se revisó visualmente el aviso en ambas pantallas. La prueba usó Postgres temporal y datos `TEST-*`, sin despliegue ni escrituras en el piloto.
- Queda validar la impresión del ticket común en la Hasar del local. Para la facturación real A y B ya se consultó que el punto 0004 figura como «RECE para aplicativo y web services». Sigue pendiente acordar la continuidad del punto y la numeración con el contador y configurar la integración. Drive sigue en pausa.

### Checkpoint 81 — Compras por kilo, lectura de etiqueta y salida de stock exacta.

- Compras identifica el campo de costo como «Costo de factura por kg» para artículos por peso y conserva «Costo de factura por unidad» para los demás.
- En Chrome local a 1366 y 390 px, una compra sintética de 2,125 kg a $ 1.000/kg totalizó $ 2.125. Con 20 % de ganancia sobre costo, el catálogo temporal quedó a $ 1.200/kg y Caja tomó el precio al volver de Compras.
- Se emuló la secuencia de un lector con una etiqueta sintética de balanza asociada al PLU de un producto `TEST-*`. Con el foco fuera del buscador, Caja agregó 0,300 kg al ticket y respetó los $ 360 de la etiqueta. Un doble clic al cerrar guardó una sola venta. El historial y Postgres temporal coincidieron en los movimientos 0 → 2,125 → 1,825 kg.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run test:sites` (4) y `npm run build`. Se comprobó visualmente el flujo y se verificó el formulario por unidad en los mismos tamaños. Las pruebas de navegador usaron una base temporal y datos sintéticos, sin lector físico, impresión, contacto con ARCA, cambios en Supabase remoto ni despliegue.
- Próxima verificación operativa: probar en Caja el aviso de stock insuficiente y su resolución cuando cambia la existencia desde Stock. Facturación real, validación física de impresión y Drive mantienen sus pendientes.

### Checkpoint 80 — Verificación en navegador del circuito de compras, costos, Caja y reposición.

- Chrome local a 1366 y 390 px usó las pantallas del POS y las migraciones vigentes en Postgres temporal, con un proveedor y productos `TEST-*`. La sesión de la vista previa usa una identidad simulada y una base aislada.
- Se ingresó un remito de dos unidades a $ 1.000 cada una y un descuento de $ 200 en el ítem. Se guardó una compra por $ 1.800, con costo efectivo de $ 900, costo promedio de $ 642,857143 y precio de venta de $ 1.125 por unidad con ganancia del 25 % sobre costo.
- Caja tomó el precio actualizado al volver de Compras y cobró $ 2.250 por dos unidades. Stock pasó de 12 a 14 y volvió a 12. El aviso desapareció tras la compra y reapareció al alcanzar el mínimo. El acceso desde Inicio abrió el producto correcto con una entrada y una salida. El proveedor quedó con una única compra por $ 1.800.
- Se probó doble clic en compra y venta. Tras perder la respuesta de compra después de guardar, se recargó la página y el reintento conservó la misma solicitud y una sola compra. Se registró una única venta.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. El checkpoint documenta la verificación y la vista previa queda en local. Sin despliegue, impresión, contacto con ARCA ni cambios en Supabase remoto.
- Próxima verificación de gestión: recorrer la carga por peso desde Compras y su venta en Caja. Facturación real, validación física de impresión y Drive mantienen sus pendientes.

### Checkpoint 79 — Acceso desde Inicio al stock de un producto a reponer.

- Cada fila de «Productos a reponer» abre Stock con ese producto seleccionado y su historial filtrado. Inicio reutiliza el filtro de existencia controlada con mínimo inclusivo. Si hay un ajuste pendiente, Stock conserva seleccionado su producto hasta resolverlo.
- Chrome local con datos sintéticos verificó la navegación por teclado, el foco, el historial del producto, el cambio de filtro y volver a abrir el mismo artículo a 320 y 1366 px. También se probó la navegación con un ajuste pendiente y se revisó el diseño en ambos tamaños.
- Pasaron `npm test` (174), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. Sin despliegue ni cambios en Supabase.
- Próximo trabajo de gestión: repetir el circuito completo de compra, costo, venta y reposición desde la interfaz con un catálogo sintético. Queda pendiente confirmar el tipo de punto de venta en ARCA para la facturación real y verificar el ticket común en la impresora del local. Drive sigue en pausa.

### Checkpoint 78 — Factura A y B simuladas con cierre de Caja.

- El Botón 1 de la vista previa local permite simular Factura A o B. Postgres valida catálogo de prueba, cantidades, precios, descuentos, recargos, pagos y dueño antes del envío. La reserva guarda ese cálculo con el número y la fecha.
- Tras la aprobación simulada, la misma transacción guarda el resultado fiscal, la venta, los pagos y los movimientos de stock. Si falta stock al volver, la reserva original sigue pendiente. Se conserva el precio calculado en la reserva aunque haya cambiado el precio del catálogo. Un resultado incierto solo se consulta por el número original. Un rechazo confirmado mantiene abierta la venta.
- Postgres temporal verificó permisos, doble clic, rechazo, respuesta incorrecta, respuesta perdida, stock cambiado y un fallo después de aplicar stock y pagos. Chrome local verificó A a 320 px y B a 1366 px, incluido perder la respuesta y recuperar el mismo comprobante después de recargar.
- Pasaron `npm test` (173), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. La migración se probó en Postgres temporal. La vista previa usa datos sintéticos separados por sesión y se reinicia con su servidor.
- Quedan pendientes la configuración y revisión contable para facturación real y la prueba del ticket común en la impresora del local. Drive sigue en pausa. Sin despliegue, fusión, migración remota ni contacto con ARCA.

### Checkpoint 77 — Ticket común opcional desde el Botón 2 de Caja web.

- El Botón 2 abre «Volver a Caja» e «Imprimir ticket». Ambas acciones usan la misma confirmación idempotente de venta, pagos y stock. Abrir el menú o volver atrás conserva el ticket abierto.
- Para imprimir se consulta la venta confirmada por su identificador y se prepara un ticket no fiscal de prueba con los productos, importes, pagos y vuelto aplicable. El navegador maneja la selección de impresora. Reabrir la impresión vuelve a usar el mismo ticket.
- Con datos sintéticos, Chrome verificó ambas opciones a 320 y 1366 px, doble clic con un solo descuento, regreso a Caja y un PDF de una página. Pasaron `npm test` (173), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Queda pendiente validar ancho, márgenes y salida física en la impresora del local. Próximo trabajo fiscal: conectar el Botón 1 al cierre transaccional de prueba tras la aprobación simulada. Sin despliegue. Drive sigue en pausa.

### Checkpoint 76 — Venta interna desde el Botón 2 de Caja web.

- El Botón 2 usa la confirmación transaccional de prueba existente. Guarda la venta y sus pagos, descuenta solo el stock controlado y vuelve al mostrador de Caja con un ticket nuevo. Ante una respuesta incierta conserva la confirmación para reintentar con el mismo identificador.
- En Postgres temporal, el mismo pedido por duplicado devolvió una única venta, un pago y un movimiento de stock. La prueba de fallo intermedio confirmó que se revierten los registros comerciales y la existencia antes de reintentar. Chrome local verificó a 320 y 1366 px el doble clic, el descuento del catálogo de ejemplo, el ticket vacío y la recarga.
- Pasaron `npm test` (173), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. La vista previa usa datos sintéticos y el cambio queda en la rama de revisión, sin despliegue.
- Próximo trabajo: conectar el Botón 1 al cierre transaccional de prueba tras la aprobación simulada. Facturación real e impresión siguen pendientes. Drive sigue en pausa.

### Checkpoint 75 — Elección de facturación después de cobrar en Caja web.

- Se revisó el flujo de escritorio. En la web, un pago válido abre «Elegí cómo facturar» con el total. «Facturar» lleva a la selección de Factura A o B. El Botón 2 queda deshabilitado y sin acción, reservado para Fede.
- Volver conserva el medio de pago y los importes ingresados. La elección y la selección de tipo no confirman la venta, registran pagos ni mueven stock. Sigue disponible la recuperación de confirmaciones pendientes de versiones previas.
- Con datos sintéticos, Chrome verificó efectivo, combinado, ambos botones, retorno por teclado y conservación del ticket a 320, 874 y 1366 px. Pasaron `npm test` (173), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. El cambio queda para revisión, sin despliegue.
- Próximo trabajo: conectar el primer botón al cierre transaccional de prueba tras la aprobación simulada. La emisión real sigue pendiente de configuración y autorización. Drive sigue en pausa.

### Checkpoint 74 — Recuperación del comprobante con el simulador fiscal.

- El servicio de servidor usa la reserva privada de Postgres. El primer pedido puede enviar al simulador. El doble clic y los reintentos consultan con el mismo número, fecha e importe, incluso al iniciar otra instancia del servicio. Una respuesta de otro comprobante queda incierta.
- La prueba con Postgres temporal simuló la aprobación con respuesta perdida, la recuperación, el rechazo y una consulta con número incorrecto. Hubo un solo envío para el ticket recuperado, sin escrituras comerciales durante la simulación.
- Pasaron `npm test` (172), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo: validar el ticket comercial antes del envío y guardar el resultado fiscal aprobado junto con una única venta, sus pagos y movimientos de stock en una transacción. El servicio se ejecuta en pruebas locales. La facturación real y la impresión siguen pendientes de validación y autorización. Drive sigue en pausa.

### Checkpoint 73 — Cobro compacto en Caja web.

- Se integró el diseño aprobado en el mockup. Efectivo muestra el total una vez, precarga el importe exacto y alinea el dinero recibido editable con el vuelto. En combinado se deriva el importe restante y se muestran los ajustes aplicables.
- Se reutilizó el cálculo de pagos del POS. Chrome verificó efectivo exacto, importe insuficiente, vuelto, crédito y combinado con datos sintéticos. A 320, 390, 874 y 1366 px se verificaron la alineación y el acceso al botón de cobro.
- Pasaron `npm test` (171), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. El checkpoint queda en la rama de revisión.
- Próximo trabajo: conectar la reserva fiscal al servidor simulado y probar autorizaciones y reintentos con datos sintéticos. Facturación real e impresión siguen pendientes de validación y autorización. Drive sigue en pausa.

### Checkpoint 72 — Navegación del POS web con identidad e íconos.

- Se revisó la barra lateral de la referencia. El POS muestra el logo junto a la marca, un ícono por módulo, una separación entre Caja y gestión, y la sección activa en bordó. Las opciones siguen los permisos de la cuenta.
- Se verificó el menú en Chrome local en siete tamaños con una sesión de gestión simulada. En escritorio y celular también se verificaron el acceso, la cuenta de Caja y la conservación del ticket al volver de Productos. Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo visual: distribución de catálogo, ticket y cobro en Caja. Continúan pendientes el circuito fiscal simulado, la facturación real, la impresión y Drive.

### Checkpoint 71 — Menú del POS web sin etiqueta de prueba.

- El menú de la sesión iniciada muestra el logo y los módulos. La etiqueta «Modo de prueba» queda en el acceso al piloto. El logo permanece centrado en la barra lateral de escritorio.
- Chrome local verificó el menú con una sesión simulada en siete tamaños y la etiqueta del acceso a 390 y 1366 px. Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo: completar el circuito fiscal simulado y la reorganización de Caja. La facturación real, la impresión y Drive siguen pendientes.

### Checkpoint 70 — Logo integrado al fondo del POS web.

- El encabezado recorta el contorno exterior del PNG original. El logo se ve sobre el fondo del menú y de inicio de sesión y conserva los detalles claros del dibujo.
- Chrome local verificó la carga y el recorte en siete tamaños de Caja y en el inicio de sesión de escritorio y celular. Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo: completar el circuito fiscal simulado y la reorganización de Caja. La facturación real, la impresión y Drive siguen pendientes.

### Checkpoint 69 — Publicación de la versión web en producción.

- Se publicó la versión verificada `db5934291c3b` en [Caja del piloto](https://fiambreria-fede-pos-piloto.vercel.app/caja/), con el logo original, el menú lateral, Inicio y las mejoras acumuladas de la web. Vercel usa el despliegue `dpl_3Hj7zSZfjrqCrBuXue3shq799nuZ`. El despliegue anterior para recuperación es `dpl_Yty9ScbVZg5tyXH3fzykhLacKXFD`.
- El enlace redirige a Caja, sirve el PNG original y conserva la indicación de no indexar. En el despliegue de producción se comprobó el inicio de sesión visible y, con una sesión y catálogo simulados en el navegador, el menú adaptable y la conservación del ticket al abrir Productos y volver. El despliegue conserva la sesión real de Supabase para los usuarios habilitados.
- La versión base pasó 175 pruebas. Para producción se repitieron `npm run build` y `npm run test:sites` (4) con la configuración del piloto. Las 13 migraciones requeridas ya estaban aplicadas. Se verificaron los permisos de lectura del catálogo por columna y se mantuvo el piloto en modo de prueba.
- Próximo trabajo: completar el circuito fiscal simulado y la reorganización de Caja. La activación de la facturación real, la impresión y los respaldos con Drive siguen pendientes.

### Checkpoint 68 — Logo original de Fiambrería Fede en el POS web.

- El encabezado muestra el PNG compartido por Fede en el menú y en el inicio de sesión. La compilación conserva los mismos bytes que el archivo original.
- Chrome local verificó Caja con datos sintéticos en siete tamaños de 320 a 1920 px. También comprobó la carga del logo en el inicio de sesión a 390 y 1366 px.
- Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo visual: acercar catálogo, ticket, cobro y ventas recientes en Caja. Continúan pendientes la conexión al servidor fiscal simulado, la validación fiscal real, la impresión y Drive.

### Checkpoint 67 — Encabezado lateral del POS web en pantallas amplias.

- Desde 1024 píxeles de ancho, el encabezado con la marca y los módulos queda fijo a la izquierda. En ventanas angostas, aparece arriba. La barra usa la paleta del logo y conserva su ubicación al cambiar de módulo.
- Chrome local reprodujo el fallo a 1920 px. Con la corrección se verificaron 1920, 1366, 1093, 1024, 911, 390 y 320 px. Se comprobó que la página no requiera desplazamiento horizontal y que un ticket sintético conserve su artículo al pasar de Caja a Productos y volver.
- Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. El cambio se verificó localmente con datos de prueba.
- Próximo trabajo visual: acercar catálogo, ticket, cobro y ventas recientes en Caja. El próximo trabajo fiscal sigue siendo conectar las reservas con el servidor simulado. La autorización real, la impresión y Drive siguen pendientes.

### Checkpoint 66 — Reserva persistente del número fiscal en Caja web.

- La migración agrega una reserva privada por operador y ticket. Solo el servidor puede reclamar el envío inicial. Si se vuelve a pedir la reserva, devuelve el número, fecha y datos originales para consulta. Otra venta de la misma serie espera mientras exista una reserva pendiente.
- En Postgres de prueba, dos pedidos del mismo ticket recibieron un único permiso de envío. La recuperación conservó la reserva original, rechazó cambios del ticket y verificó que las cuentas web no tienen acceso directo. No se registraron venta, pago ni salida de stock. Los asesores de Supabase sobre Postgres local no reportaron observaciones.
- Pasaron `npm test` (170), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Se revisó la referencia externa de Caja. El próximo diseño propio usará su organización de catálogo, pedido, cobro y ventas recientes, con la paleta del logo y la operación de mostrador de la app propia.
- Próximo trabajo fiscal: conectar la reserva con el servidor simulado y resolver los resultados en la misma transacción que la venta. La migración se validó localmente. La autorización real y la impresión siguen pendientes. Drive sigue en pausa.

### Checkpoint 65 — Recuperación de comprobantes ante respuestas tardías.

- En el motor fiscal de escritorio del botón 1, una consulta tardía ya no puede pasar a incierto un comprobante autorizado por otra consulta. El motor conserva la autorización guardada y solo la transición inicial ejecuta la confirmación comercial.
- La reproducción con SQLite temporal y respuestas simuladas falló antes de la corrección. Después se conservó una sola venta, un solo pago y un único descuento de stock. La prueba base del botón 2 pasó.
- Pasaron `npm test` (169), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Fede dejó Drive en pausa. El próximo paso del botón 1 es preparar la integración web conservando el número reservado ante una respuesta incierta y validarla con datos sintéticos. La habilitación fiscal real requiere la configuración y revisión contable pendientes, homologación autorizada y validación de impresión en el local.

### Checkpoint 64 — Proyecto de Google Cloud dedicado a los respaldos del POS.

- Con autorización de Fede se creó el proyecto `fiambreria-fede-pos`, separado de los demás sistemas. La API de Drive quedó habilitada en ese proyecto. [Proyecto del POS](https://console.cloud.google.com/welcome?project=fiambreria-fede-pos) · [API de Drive](https://console.cloud.google.com/apis/api/drive.googleapis.com/metrics?project=fiambreria-fede-pos)
- La consola confirmó que el proyecto todavía no tiene cuenta de facturación y que la sesión de Google no administra ninguna cuenta que pueda vincular. La activación de Cloud Run y Cloud Scheduler queda pendiente de ese paso. También falta completar la aplicación de Google y probar la primera restauración del piloto antes de programar las 03:00 de Buenos Aires. [Facturación del POS](https://console.cloud.google.com/billing/linkedaccount?project=fiambreria-fede-pos)
- Se verificaron el alta del proyecto y el estado de facturación en la consola de Google Cloud. Pasaron `npm test` (168), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 63 — Transferencia de copias grandes a Google Drive.

- El proceso abre una sesión de subida de Drive y transmite el archivo cifrado desde disco. Después de una transferencia incompleta, un reintento vuelve a enviar la copia con el identificador reservado. Si Drive ya la guardó, el proceso la recupera y comprueba el contenido descargado antes de aplicar la retención.
- Se probó una copia sintética de 6 MB con una transferencia incompleta, el reintento y la descarga completa. También se comprobó que el proceso rechaza una dirección de transferencia fuera de Drive antes de enviar los datos. Pasaron `npm test` (168), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo paso: preparar el servicio central en la nube y la primera restauración del piloto. Cloud Run Jobs y Cloud Scheduler admiten el horario requerido, con facturación asociada y sujeta a las cuotas gratuitas y al uso. Faltan confirmar el entorno y el acceso al proyecto de Google del producto. Hasta entonces las copias automáticas siguen inactivas. [Programar Cloud Run Jobs](https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule) · [Precios de Cloud Run](https://cloud.google.com/run/pricing) · [Precios de Cloud Scheduler](https://cloud.google.com/scheduler/pricing)

### Checkpoint 62 — Proceso de respaldo conectado a la autorización y la reserva persistente.

- El proceso de respaldo lee del servidor la conexión activa, renueva su permiso y reutiliza el identificador de Drive guardado para el negocio, cuenta y día. La migración crea un registro privado que queda fuera del archivo del negocio. Los roles web siguen sin poder consultar credenciales, carpetas o reservas del proceso.
- La base temporal verificó reservas simultáneas, recuperación después de reiniciar, separación de fechas y rechazo de conexiones que cambiaron. Se probó el proceso con Drive y archivos sintéticos. El asesor de Supabase sobre Postgres local no informó observaciones.
- Pasaron `npm test` (166), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo trabajo: preparar el entorno de ejecución y definir cómo se registra y avisa un fallo. Quedan pendientes la aplicación de Google del producto, aprobar el entorno de nube, validar el tamaño y restaurar una copia desde el Drive del piloto antes de encender el horario de las 03:00 de Buenos Aires.

### Checkpoint 61 — Copias cifradas verificadas con el protocolo de Drive.

- El generador existente conserva la herramienta local y admite el destino privado autorizado desde el POS. El nuevo destino vuelve a comprobar la privacidad y la pertenencia de la carpeta, recupera el archivo reservado para el día y calcula el SHA-256 tras descargarlo. Solo entonces manda a papelera las copias propias que exceden las últimas 30.
- Cinco pruebas con archivos sintéticos y respuestas de Drive simuladas cubrieron paginación, respuesta perdida, ejecuciones paralelas que comparten una misma reserva, descarga corrupta y cambio de privacidad. Pasaron `npm test` (165), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo checkpoint: conectar la reserva persistente y el permiso activo al proceso de respaldo. Quedan pendientes una única aplicación de Google para el POS, el entorno en la nube a las 03:00 de Buenos Aires y una prueba de volumen y restauración desde Drive. El piloto sigue sin copias automáticas.

### Checkpoint 60 — Carpeta privada de respaldos conectada desde el POS.

- Después del permiso, el POS crea o recupera la carpeta privada y conserva el estado al recargar. Si se interrumpe la creación, el gestor puede reintentar con el permiso ya guardado. La pantalla aclara que el respaldo automático sigue pendiente.
- Se reserva un único identificador de Drive por negocio y cuenta. Las pruebas simularon dos solicitudes simultáneas, la pérdida de respuesta después de crear, la revocación y una carpeta compartida, en papelera o ajena. La base temporal solo activó la autorización vigente, con las tablas y operaciones privadas. El asesor de Supabase sobre Postgres local no informó observaciones.
- Chrome local verificó autorización, denegación, preparación, reintento tras recargar y acceso limitado a gestión, con Google simulado, a 1366, 1093, 911 y 390 px. Pasaron `npm test` (160), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo checkpoint: conectar el generador y verificador de respaldos al destino autorizado y preparar la ejecución en la nube a las 03:00 de Buenos Aires. Quedan pendientes una única aplicación de Google para todo el POS, el entorno de ejecución y una restauración del piloto. No se aplicó la migración ni se publicó una versión nueva del piloto.

### Checkpoint 59 — Autorización de Google Drive desde el POS web.

- La vista Respaldos usa la paleta del logo y aparece para cuentas con permiso de gestión cuando se habilita la función. El inicio usa la sesión del POS y el regreso de Google conserva el código solo hasta enviarlo al servidor. El servidor verifica la sesión, toma el negocio de su configuración y guarda el permiso cifrado mediante las operaciones del checkpoint 58.
- Chrome local verificó el regreso autorizado, el rechazo, el envío único y el acceso por permiso a 1366, 1093, 911 y 390 px, con Google y la sesión simulados. Pasaron `npm test` (156), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo checkpoint: crear o recuperar sin duplicados la carpeta privada y mostrar su estado. Siguen pendientes el alta de la aplicación de Google para todo el POS, la ejecución en la nube a las 03:00 de Buenos Aires y la restauración desde una copia de prueba de Drive. El piloto publicado mantiene su versión actual.

### Checkpoint 58 — Autorizaciones de Drive en un esquema privado de Supabase.

- Se versionó la migración que guarda los intentos de conexión y las credenciales pendientes fuera de las tablas incluidas en el respaldo del negocio. El servidor usa los permisos de gestión existentes del POS y conserva el permiso de Google cifrado.
- En Postgres local, dos callbacks simultáneos consumieron un solo intento. Se verificó que los intentos reemplazados, vencidos o de otro negocio se rechacen y que, si se revoca el permiso de gestión, el usuario no pueda completar ni guardar una autorización. Los roles web no pueden leer las tablas ni ejecutar las operaciones del servidor.
- Pasaron `npm test` (153), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff. El asesor de Supabase no informó observaciones en la base temporal.
- Próximo checkpoint: conectar el inicio y el regreso de Google a una sesión verificada del POS, y crear la carpeta del negocio. La migración y el flujo todavía no están habilitados en el piloto.

### Checkpoint 57 — Autorización de Drive y renovación en el servidor.

- Se agregó el intercambio de autorización para Google Drive con acceso limitado a archivos del POS. El intento es de un solo uso, vence a los diez minutos y está ligado a la sesión de gestión y al negocio. El permiso se cifra antes de enviarlo al almacenamiento y solo se puede descifrar para el mismo negocio.
- Se probaron con respuestas simuladas la autorización, la renovación sin navegador, el callback paralelo, la revocación, el acceso parcial y la separación entre negocios. Pasaron `npm test` (151), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y la revisión del diff.
- Próximo checkpoint: conectar el componente a un almacenamiento privado y a los permisos de gestión. Quedan pendientes la pantalla de conexión, la carpeta, la programación y la prueba en el piloto con la aplicación de Google del POS.

### Checkpoint 56 — Diseño del respaldo web centralizado.

- Fede confirmó que la PC de esta sesión no es la del local y que cada negocio debe autorizar su propia cuenta de Drive desde el POS. La programación en Windows se descarta como solución operativa de la versión web.
- Se documentó un servicio en la nube que conserva el horario de las 03:00 de Buenos Aires y las últimas 30 copias cifradas. La autorización de Google se configura una vez para el producto y cada negocio conecta su cuenta sin intervención técnica.
- Próximo checkpoint: probar el servicio con credenciales simuladas y una base sintética. Falta preparar una única aplicación de Google y verificar el servicio de ejecución, la primera restauración y el horario en el piloto antes de habilitar copias automáticas.

### Checkpoint 55 — Restauración con PostgreSQL verificada en Windows.

- Se comprobó que el piloto usa PostgreSQL 17.12. Las herramientas portátiles de PostgreSQL 17.12 y rclone 1.76.0 se verificaron con los SHA-256 de sus distribuidores.
- Dos bases locales separadas recibieron las migraciones vigentes. El script generó la copia cifrada con `pg_dump` y `age`, y `rclone` la guardó y volvió a leer desde un destino local de prueba. El reintento reutilizó el mismo archivo. `pg_restore` restauró el contenido en una sola transacción.
- Con datos sintéticos se verificaron la identidad de Auth, el permiso de gestión, la compra, la venta, el pago, los movimientos, el saldo de stock y la secuencia de numeración. Reintentar el cobro restaurado devolvió el mismo comprobante y conservó los saldos.
- Pasaron `npm test` (147), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- La tarea de las 03:00 sigue desactivada. Antes de activarla falta confirmar la PC del local, configurar en privado los accesos de Supabase y Drive y la clave de recuperación, y restaurar una copia del piloto descargada de Drive en una instancia separada. Sigue pendiente acordar quién revisa los fallos.

### Checkpoint 54 — Horario diario de respaldo configurado.

- Fede fijó las 03:00, hora de Buenos Aires. Se registró la tarea de Windows en la PC de esta sesión y se comprobó la frecuencia diaria y el estado desactivado. Su ejecución requiere que la cuenta de Windows tenga una sesión iniciada.
- Para activarla falta configurar el acceso a Supabase y Drive y verificar la restauración de una copia del piloto en un entorno separado.

### Checkpoint 53 — Copia diaria cifrada preparada.

- Se confirmó Supabase gratuito y una carpeta privada de Google Drive, con una copia al cierre y retención de las últimas 30. Se agregó una tarea que cifra antes de guardar a disco, verifica la copia recuperada de Drive y solo después aplica la retención.
- Se probaron el reintento en el mismo día, la retención y la protección de copias anteriores ante una exportación parcial o descarga corrupta, con almacenamiento simulado.
- Un archivo SQL sintético se cifró y descifró localmente con `age`, conservando el SHA-256 original. Se subió el archivo cifrado a la carpeta de respaldos y se confirmó su descarga desde Drive. La prueba de restauración del checkpoint anterior se hizo en una base separada con datos sintéticos.
- Pasaron `npm test` (147), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Pendiente: habilitar el acceso local de respaldo a PostgreSQL y Drive, acordar la hora del cierre y el responsable, y probar una copia del piloto restaurada en un entorno separado antes de activar el horario diario.

### Checkpoint 52 — Ensayo de restauración aislada.

- Una base Postgres local con las migraciones y una compra y venta sintéticas se copió y restauró en una segunda instancia. La prueba verifica catálogo, existencia, movimientos, acumulado del proveedor y permisos. Repetir las solicitudes originales recupera los mismos comprobantes.
- Pasaron `npm test` (144), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- El piloto de Supabase está en el plan gratuito. Para validar el respaldo operativo falta acordar frecuencia, retención, destino, responsables y tiempo de recuperación aceptable, configurar las copias y restaurar una en un entorno separado.
- Próximo trabajo: cerrar el respaldo operativo y seguir con las simulaciones fiscales del botón 1 y la validación de equipos que correspondan.

### Checkpoint 51 — Compras y reposición verificadas en el piloto.

- Se editó una ficha sintética y se creó un proveedor de prueba. Compras rechazó un total declarado de $ 4.499 y registró un único remito de $ 4.500 para cinco unidades, con $ 500 de descuento.
- Supabase confirmó un último costo efectivo de $ 900, un costo promedio de $ 644,117647 y un precio nuevo de $ 1.125 con una ganancia del 25 %. Se verificaron el acumulado del proveedor, el precio vigente en Caja y el movimiento de 29 a 34 unidades. Al quedar en el mínimo de 34, Stock mostró el aviso de reposición.
- Pasaron `npm test` (143), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: ensayo de respaldo y restauración en una base aislada. Quedan por acordar la frecuencia, retención y responsabilidad del respaldo operativo.

### Checkpoint 50 — Caja probada de punta a punta en el piloto.

- La web publicada registró dos cobros sintéticos. El primero leyó un código exacto de catálogo y cobró $ 1.200 en efectivo con $ 300 de vuelto. El segundo leyó una etiqueta de 0,500 kg, agregó un importe variable y cobró $ 6.750 combinados entre efectivo y transferencia, sin vuelto. Se verificaron los cambios entre los tres dueños de Caja y los dos recibos en el historial.
- El doble clic registró una sola venta. Supabase devolvió los mismos recibos al repetir ambas solicitudes y rechazó solicitudes modificadas con los mismos identificadores. Conservó dos ventas, tres pagos y dos movimientos. El artículo de importe variable no movió stock.
- En Chrome local se simuló la pérdida de la respuesta después de guardar. Caja recuperó el ticket tras recargar y reenvió la misma solicitud. La suite de Supabase en una base aislada comprobó la reversión ante un fallo posterior a la actualización de stock.
- Pasaron `npm test` (143), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`. La prueba en línea usó códigos ingresados desde el navegador. El lector físico queda para la validación en el local.
- Próximo trabajo: comprobar el recorrido de Productos, Proveedores, Compras y Stock en el piloto con datos sintéticos.

### Checkpoint 49 — Inicio del POS web.

- Inicio muestra los borradores del navegador, las últimas cinco ventas de la cuenta y, con permiso de gestión, los productos activos que alcanzaron el mínimo de stock. Incluye acceso directo a Caja, Historial y Stock. Entrar por `/caja/` sigue abriendo Caja.
- Chrome con datos sintéticos verificó la reapertura en un clic del ticket de Fede desde el de María, con su producto y el foco en el buscador. También se probó el detalle de una venta, el acceso al historial y a Stock, el estado vacío y la navegación de una cuenta sin permisos de gestión.
- Se revisó Inicio a 1366, 1094, 911 y 390 px. Pasaron `npm test` (143), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: verificar el cobro de punta a punta con datos de prueba en el piloto. La facturación, la política de respaldo y las variantes de etiquetas de balanza siguen pendientes.

### Checkpoint 48 — Acceso al piloto verificado.

- Supabase registró el inicio de sesión de la cuenta habilitada. Se verificaron sus permisos de gestión y la lectura de las tres fichas de prueba.
- En Chrome, con sesión en el piloto publicado, Caja mostró las tres coincidencias al abrir el buscador y solo TEST-Varios al escribir «varios». Se comprobó el cierre con Escape. La base sigue sin ventas ni productos reales.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: Inicio, con ventas abiertas, últimas ventas y productos a reponer. Quedan pendientes la prueba de cobro web de punta a punta en el piloto, la definición contable del flujo fiscal, la política de respaldo y las muestras de otras balanzas.

### Checkpoint 47 — Piloto web publicado (2026-12-04).

- Con autorización explícita se publicó solo la entrada web de prueba del checkpoint 46 en [Caja piloto](https://fiambreria-fede-pos-piloto.vercel.app/caja/). Se verificaron la redirección desde la raíz y la pantalla de inicio de sesión en el navegador.
- Se reactivó el proyecto Supabase dedicado, se aplicaron las 13 migraciones con sus versiones y se cargaron tres productos sintéticos. Se comprobaron RLS del catálogo, ausencia de ventas y denegación de consultas y operaciones POS al rol anónimo. Se deshabilitó el registro público y se verificó que el inicio anónimo ya estaba desactivado.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4) y `npm run build`. En la nube queda pendiente que el dueño cree la cuenta piloto con su propia contraseña, que se le conceda acceso y que se verifique el recorrido con sesión.
- Próximo trabajo: completar el acceso y verificar Caja en nube con los datos de prueba. Después, implementar Inicio. Siguen pendientes el flujo fiscal, la política de respaldo y las muestras de otros formatos de balanza.

### Checkpoint 46 — Desplegable de productos en Caja (2026-12-03).

- El buscador abre el catálogo al entrar y filtra mientras se escribe. La lista se cierra al elegir, con Escape o al salir del buscador, sin desplazar el ticket. Con el campo vacío, Enter agrega un producto únicamente si el operador eligió una fila con las flechas.
- En Chrome a 1366, 1093, 911 y 390 px se verificaron apertura por clic, toque o Tab, filtrado, selección, cierre y lectura de un código exacto fuera del buscador. Se usó un catálogo sintético y un borrador.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: vista de Inicio con ventas abiertas, últimas ventas y productos a reponer según los permisos vigentes. Siguen pendientes las muestras de otros formatos de balanza, el flujo fiscal y la política de respaldo.

### Checkpoint 45 — Lista de coincidencias en Caja (2026-12-03).

- El buscador muestra un encabezado de Resultados con el número de coincidencias. Los productos se presentan como filas compactas con separadores, un indicador de selección y una flecha por fila. El ticket empieza debajo de la lista.
- En Chrome a 1366, 1093, 911 y 390 px se verificaron una coincidencia por nombre parcial, varias coincidencias, clic, flechas, Enter y desplazamiento en una lista de 12 de 14 resultados. Se usó un catálogo sintético y un borrador.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: vista de Inicio con ventas abiertas, últimas ventas y productos a reponer según los permisos vigentes. Siguen pendientes las muestras de otros formatos de balanza, el flujo fiscal y la política de respaldo.

### Checkpoint 44 — Resultados e importes legibles en Caja (2026-12-03).

- La lista aparece debajo de la ayuda del buscador y deja su espacio antes del ticket. En móvil conserva una altura acotada y permite desplazarse dentro de la lista. Los precios y subtotales del ticket mantienen el importe completo en una línea. Los productos por kilo muestran la unidad debajo del precio.
- En Chrome a 1366, 1093, 911 y 390 px se comprobaron la separación de los bloques, la ausencia de desborde horizontal, los importes completos y la selección con flechas y Enter. Se usó un catálogo sintético y el flujo terminó en el borrador.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: vista de Inicio con ventas abiertas, últimas ventas y productos a reponer según los permisos vigentes. Siguen pendientes las muestras de otros formatos de balanza, el flujo fiscal y la política de respaldo.

### Checkpoint 43 — Búsqueda de Caja con catálogo desactualizado (2026-12-03).

- Si una búsqueda manual no tiene coincidencias, Caja vuelve a consultar el catálogo después de una pausa breve. Mantiene el texto y el foco, limita la consulta automática cuando la búsqueda sigue sin resultados y conserva la actualización manual.
- En Chrome a 1366 y 390 px se probó buscar «varios», elegir la ficha de importe variable y entrar por su código exacto. La prueba reprodujo una carga anterior que omitía la ficha y verificó que la búsqueda la recupera sin confirmar cobros.
- Pasaron `npm test` (142), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: vista de Inicio con ventas abiertas, últimas ventas y productos a reponer según los permisos vigentes. Siguen pendientes las muestras de otros formatos de balanza, el flujo fiscal y la política de respaldo.

### Checkpoint 42 — Artículos de importe variable para los tres dueños (2026-12-03).

- Productos permite configurar **Importe variable**. Fede, María y Juan pueden elegir el artículo en Caja, completar un solo monto y agregarlo al ticket. Cada carga conserva su propio renglón. Se excluye este tipo de Compras y no se generan movimientos de stock por esos renglones.
- Chrome a 1366 y 390 px verificó la ficha, el rechazo de un monto cero, el retorno al buscador, la carga para los tres dueños y la recuperación de dos importes al reabrir Caja. La prueba llegó a la revisión del cobro. La ficha sintética quedó disponible en el piloto local.
- Una base aislada verificó los pagos combinados, el historial por dueño, la salida de stock de un producto físico en el mismo cobro y un solo registro por solicitud reintentada. La migración se aplicó solo en Supabase local y los asesores no reportaron advertencias.
- Pasaron `npm test` (141), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: vista de Inicio con ventas abiertas, últimas ventas y productos a reponer, usando las consultas existentes y los permisos de cada cuenta. Cotejar otras etiquetas cuando haya muestras. El flujo fiscal y la política de respaldo siguen pendientes para operar con datos reales.

### Checkpoint 41 — PLU independiente y carga inicial de stock (2026-12-03).

- Productos muestra **PLU de balanza** al elegir Kilogramo. El campo es opcional, admite de uno a cinco dígitos, conserva un código interno independiente y rechaza duplicados. La migración conservó las asociaciones anteriores en Supabase local.
- Chrome a 1366 y 390 px confirmó alta, reapertura y carga en Caja de una etiqueta sintética de 300 g. Después, **Stock → Carga inicial** guardó 7 unidades y 2,375 kg en dos productos sintéticos, con un movimiento por ficha y sin registrar compras ni cobros. Las fichas de prueba quedaron en el piloto local.
- Pasaron `npm test` (139), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`. Los asesores de Supabase local no reportaron advertencias.
- Próximo trabajo: revisar variantes de etiqueta si se reciben nuevas muestras y retomar los artículos de importe variable según la regla operativa que se acuerde. Las ventas reales siguen pendientes de las decisiones documentadas de fiscalidad y respaldo.

### Checkpoint 40 — Stock de una venta por etiqueta (2026-12-03).

- El lector físico agregó al ticket un producto por kilo vinculado al PLU de una etiqueta, sin ingreso manual del peso. La comprobación en mostrador se detuvo con el ticket abierto.
- En una base aislada con datos sintéticos, Compras ingresó 2 kg y actualizó el precio. Caja resolvió la etiqueta, calculó 300 g y registró una venta por $ 360,00. Stock quedó en 1,700 kg con una entrada y una salida. Repetir la compra y el cobro con los mismos identificadores conservó una sola operación de cada tipo.
- Pasaron `npm test` (138), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo trabajo: ampliar la validación a otros formatos de etiqueta cuando haya muestras. Las pruebas de venta web siguen restringidas al piloto. Habilitar ventas reales requiere resolver las decisiones de fiscalidad y respaldo detalladas abajo.

### Checkpoint 39 — Carga automática de etiquetas de balanza (2026-12-03).

- Con el precio por kilo que se mantiene actualizado en el sistema, Caja calcula el peso en gramos y agrega el producto directamente si un único peso reproduce el importe impreso. Si no puede determinarlo, pide el peso de la etiqueta y conserva la validación del importe.
- El lector físico ya agregó un envase al borrador y transmitió una etiqueta de balanza cuyo PLU se vinculó en el piloto. En Chrome a 1366 y 390 px se probaron dos lecturas sintéticas, la acumulación del peso y el formulario de respaldo ante un importe que no coincide. No se registraron cobros.
- Pasaron `npm test` (137), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo paso operativo: repetir el escaneo físico de la etiqueta vinculada para cotejar el peso y el importe del ticket con los impresos.

### Checkpoint 38 — Código interno libre y rubro seleccionable (2026-12-03).

- El alta y la edición ofrecen rubros iniciales y los rubros ya guardados. El código interno es obligatorio y único, conserva ceros a la izquierda y acepta de 1 a 80 caracteres.
- La migración separa la marca de prueba del código interno. Conserva la elegibilidad de los productos y líneas históricas `TEST-*` y mantiene permisos de Caja y gestión. Las pruebas cubren alta, edición, duplicados, compras, stock, cobro e historial con códigos sin prefijo.
- Se aplicó la migración solo en Supabase local. Los ocho productos de prueba anteriores siguieron disponibles y los asesores no reportaron advertencias. En Chrome a 1366 y 390 px se guardó y reabrió una ficha sintética con rubro Almacén, se agregó al ticket por su código con ceros y se retiró la ficha de prueba después. No se registraron cobros en la vista local.
- Pasaron `npm test` (135), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próximo paso operativo: comprobar el escaneo directo en Caja con un código físico asociado a una ficha de prueba. El lector respondió con un envase y no pudo leer el código mostrado en pantalla.

### Checkpoint 37 — Código recibido visible en Caja (2026-12-03).

- El lector físico provocó el aviso de código ausente. Todavía falta cotejar la secuencia recibida con los dígitos impresos. Caja ahora muestra el código recibido y queda lista para el siguiente escaneo. Las secuencias numéricas de longitud habitual de códigos de barras (8, 12, 13 o 14 dígitos) reciben el mismo aviso cuando el buscador tiene el foco.
- En Chrome a 1366 y 390 px se reprodujo el aviso fuera del buscador, se verificó un segundo código ausente con el buscador enfocado, y luego se cargaron dos unidades y una etiqueta de balanza de prueba. El ticket quedó vacío durante los rechazos. Se verificó además búsqueda manual y pausa del lector en historial. No se registraron cobros.
- Pasaron `npm test` (133), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.
- Próxima verificación física: cotejar código recibido e impreso o escanear la etiqueta sintética del checkpoint 35. El catálogo del piloto sigue siendo sintético.

### Checkpoint 36 — Escaneo directo y ticket sin Referencia (2026-12-03).

- Caja de prueba recibe secuencias rápidas del lector sin exigir foco en el buscador. Resuelve el código exacto con Enter o tras una pausa breve. Los formularios de peso, pago e historial no agregan productos por escaneo directo.
- Se retiró Referencia del ticket, de las ventas abiertas y de la confirmación visible. Se conservan el valor guardado en borradores previos y las referencias históricas.
- En Chrome a 1366 y 390 px se emularon lecturas seguidas con y sin Enter, etiqueta de balanza, búsqueda manual y pausa en el historial. Se usó el catálogo local de prueba sin confirmar cobros.
- Pasaron `npm test` (133), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`. Queda validar en mostrador la cadencia y el Enter del lector físico.

### Checkpoint 35 — Lectura de etiquetas de balanza en Caja de prueba (2026-12-03).

- Una muestra de la balanza permitió identificar el PLU y el importe total en el código. El peso neto figura impreso en la etiqueta. La prueba admite el formato de 13 dígitos con prefijo 2, cinco dígitos de PLU, seis de importe en pesos enteros y dígito verificador. La distribución de los dígitos se cotejó con el lector sintético del escritorio.
- Caja busca un producto por kilo con código interno `TEST-PLU-xxxxx` y solicita el peso impreso. Si el importe no coincide con el precio vigente y el peso, la etiqueta queda fuera del ticket. Los códigos de catálogo exactos mantienen prioridad.
- En Chrome a 1366 y 390 px se verificaron código inválido, PLU sin asociación, rechazo por importe, foco y dos etiquetas iguales que sumaron 0,600 kg y $ 480,00. La prueba llegó a la revisión de cobro con Supabase local y datos sintéticos.
- Pasaron `npm test` (133), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 34 — Recuperación de Caja al cerrar el navegador (2026-12-03).

- Caja guarda las ventas abiertas por perfil de navegador, origen y cuenta. Al volver recupera dueño, referencia, productos y cantidades. Si hay otra pestaña operando la misma Caja, la nueva espera y toma el control al cerrarla. Los datos previos de la pestaña activa se recuperan al actualizar.
- La solicitud de cobro se guarda antes de enviarla. Caja recupera la misma solicitud después de un cierre y retira el borrador confirmado antes de liberar el cobro pendiente. El guardado depende de que se conserven los datos del sitio en el navegador.
- En Chrome a 1366×768 y 390×768 se probó cerrar la pestaña, retomar la venta de María en la segunda, confirmar en Supabase local sin devolver la respuesta y cerrar el navegador. Al reabrir, se recuperó el mismo recibo de $ 3.700,00 con un solo pago. El borrador de Fede siguió disponible.
- Se archivó solo la venta sintética del checkpoint. Quedaron cero ventas y pagos activos. Pasaron `npm test` (129), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 33 — Historial de ventas de prueba en Caja (2026-12-03).

- Desde el pie de Caja se consultan las ventas de prueba de la cuenta activa, incluidas las de los tres dueños dentro de la sesión compartida. La búsqueda usa número definitivo, referencia parcial u operación exacta y filtra antes de limitar a las 30 más recientes.
- Supabase asigna un número único a cada venta confirmada. El listado muestra referencia, dueño, fecha, productos y medios de pago a partir de los datos guardados al cobrar. En los cobros anteriores sin dueño se muestra «Sin dueño registrado».
- En el navegador se verificaron el historial vacío, una venta combinada de María por $ 1.850,00, búsqueda por referencia y número, detalle, foco visible y cierre con Escape en escritorio y pantalla de 390 px.
- El reintento de la misma solicitud en Supabase local devolvió la misma venta y una sola coincidencia. Se archivó el cobro sintético y quedaron cero ventas y pagos activos. El asesor local no detectó advertencias.
- Pasaron `npm test` (126), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 32 — Cambio de dueño en Caja compartida (2026-12-03).

- La Caja usa una sola sesión autenticada y permite alternar entre Fede, María y Juan con un clic. Cada dueño ve su cantidad de ventas abiertas y recupera la más reciente. F2 abre otra venta para el dueño activo.
- Los borradores y sus referencias se conservan al recargar la misma pestaña. Los borradores previos sin dueño se asignan a Fede al recuperarse. Las ventas históricas conservan sus datos.
- Supabase local registra el dueño por separado de la cuenta autenticada, dentro de la transacción del cobro. Las pruebas cubren permisos, asignación e idempotencia de la solicitud.
- Se verificaron en el navegador la alternancia de los tres dueños, la recuperación de sus referencias y la recarga de la pestaña con datos `TEST-*`. Pasaron `npm test` (124), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 31 — Interfaz de Caja según la captura aprobada (2026-12-02).

- La Caja web reproduce la distribución de la app propia con la paleta del logo. Incluye escáner ancho, ticket tabular con referencia y guardado, panel de total, tarjetas de ventas abiertas y pie de estado.
- Los borradores conservan un número visible desde la misma pestaña. Las tarjetas permiten retomar, y descartar requiere confirmación. La cabecera representa la sesión de prueba activa.
- Se verificaron el estado vacío en escritorio, el ticket con productos por unidad y peso en móvil, F2, F3, F4 y el importe restante en un pago combinado. La prueba visual se detuvo antes de confirmar un cobro.
- Pasaron `npm test` (122), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 30 — Selector de cobro compartido con la app (2026-12-02).

- La app y la web usan el mismo componente de cobro. Cobrar y F4 abren la elección de medio, efectivo calcula vuelto y el combinado calcula el importe restante. La confirmación web sigue conectada al cobro de prueba en Supabase.
- La búsqueda acepta flechas y Enter como la app y prioriza el código exacto. Los controles de cantidad cambian una unidad o 50 g por pulsación.
- Se comprobó el selector en el renderer de la app con sus fixtures, y en Caja web a 1366 y 390 px. Se verificaron efectivo, combinado, foco de retorno por Escape y los controles de búsqueda y cantidad. Las pruebas visuales llegaron hasta la revisión del pago.
- Pasaron `npm test` (121), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`. La prueba protegida del botón 2 confirmó identidad byte a byte y la base local conservó cero ventas y pagos activos.

### Checkpoint 29 — Referencias y atajos de Caja (2026-12-02).

- Caja guarda la referencia opcional con la venta. F2 guarda y abre otra venta, F3 lleva a Ventas abiertas y F4 lleva a Cobro. Los borradores se conservan por cuenta en la misma pestaña, incluso al recargar.
- En navegador a 1366 y 390 px se alternaron dos ventas, se retomó la primera tras recargar y se confirmó por doble clic. Quedó un solo recibo con la referencia esperada.
- Se archivaron las seis ventas sintéticas anteriores y el cobro de verificación en Supabase local. Se repuso el stock de las siete, quedaron cero ventas y pagos activos y se conservaron los tres remitos.
- Pasaron `npm test` (120), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`. Los asesores de Supabase local no detectaron hallazgos.

### Checkpoint 28 — Caja web basada en la app propia (2026-12-02).

- La Caja de escritorio pasa a ser la referencia visual y funcional de Caja web. La referencia externa guía la navegación general y el resto de los módulos.
- La venta actual queda debajo de la búsqueda y muestra precio por unidad o kilo e importe por línea. El panel de cobro se ve al costado en escritorio y debajo de la venta en celular.
- En navegador local a 1366 y 390 px se verificó búsqueda por código con Enter y por nombre, venta de una unidad y 0,250 kg, cálculo de vuelto de $ 375,00 y un cobro combinado de prueba por $ 1.625,00.
- Pasaron `npm test` (118), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 27 — Relevamiento de la referencia habilitada (2026-12-02).

- Se revisó la [referencia funcional y de diseño](WEB_POS.md#referencia-funcional-y-de-diseño) en solo lectura, incluyendo Caja a 1366 y 390 px. La dirección web quedó registrada en `AGENTS.md`.
- Pasaron `npm test` (118), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 26 — Recorrido completo de mostrador (2026-12-02).

- En el POS web local, el remito sintético `TEST-MOSTRADOR-20261202-01` por $ 4.600,00 actualizó costos, precios, existencias y el acumulado del proveedor desde una sola carga. Caja mostró $ 875,00 por unidad y $ 3.000,00 por kilo.
- Se verificó una venta en efectivo de $ 875,00 con $ 125,00 de vuelto y una venta de $ 2.375,00 con $ 1.000,00 en efectivo y $ 1.375,00 por transferencia. El doble clic dejó un registro por venta y Stock mostró tres unidades y 1,5 kg restantes. Proveedores pasó de dos remitos por $ 1.950,00 a tres por $ 6.550,00.
- Una prueba de integración reproduce compra, ventas, reintentos y conciliación de datos entre los módulos. El criterio operativo es ingresar cada dato una sola vez y calcular los derivados con las reglas confirmadas.
- Supabase local confirmó un remito por $ 4.600,00, dos ventas y tres pagos por $ 3.250,00. Pasaron `npm test` (118), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check`.

### Checkpoint 25 — Totales de compras por proveedor (2026-12-02).

- Proveedores muestra la cantidad y el importe acumulado de las compras confirmadas, incluidas las de proveedores inactivos. El acumulado abarca todo el historial y excluye los borradores.
- Supabase calcula los totales en centavos y requiere permiso de gestión. La interfaz conserva centavos exactos incluso para sumas por encima del máximo entero seguro de JavaScript.
- En navegador local a 1366×768 y 390×768, el proveedor sintético muestra dos compras por $ 1.950,00, igual a la suma de sus remitos de $ 650,00 y $ 1.300,00.
- Verificación: `npm test` (117), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check` correctos. Asesores de Supabase local sin hallazgos.

### Checkpoint 24 — Paleta del logo en el POS web (2026-12-02).

- El tema compartido aplica bordó, crema, marrón, dorado y oliva en Caja, Productos, Proveedores, Compras y Stock. La decisión de marca queda registrada en AGENTS.md.
- Navegador local a 1366×768 y 390×768, con los cinco módulos visibles sin desborde horizontal. Prueba automatizada de contraste para texto, controles y foco.
- Verificación: `npm test` (116), `npm run test:electron-sqlite` (1), `npm run test:sites` (4), `npm run build` y `git diff --check` correctos.
- Próximo checkpoint: totales históricos de compras por proveedor. Siguen pendientes el acceso a la referencia y las decisiones de piloto detalladas abajo.

### Checkpoint 23 — Borradores de compras de prueba (2026-12-01).

- Compras permite guardar un formulario incompleto y retomarlo tras recargar. El historial de borradores se limita a la cuenta de gestión autenticada. El formulario advierte antes de reemplazar cambios sin guardar.
- Cada guardado conserva una revisión para detectar ediciones concurrentes. Confirmar vincula la compra al borrador y lo cierra en la misma transacción que actualiza costos, precios y stock. El reintento recupera el recibo original.
- El escritorio muestra los borradores de su instalación. La versión web los mantiene privados por cuenta y permite reabrirlos desde otra sesión de esa cuenta.

### Checkpoint 22 — Historial de compras por proveedor (2026-12-01)

- Compras filtra por proveedor desde Supabase antes de tomar los 30 comprobantes más recientes. El historial conserva nombre, líneas y precios de la operación original incluso si se renombra o inactiva al proveedor.
- Los proveedores inactivos se pueden consultar en el historial y quedan fuera de la selección de una compra nueva. El acceso sigue limitado a cuentas de gestión.

### Checkpoint 21 — Stock y ajustes manuales (2026-12-01)

- Stock reúne los 50 movimientos más recientes de Caja, Compras y ajustes. Permite filtrar por producto y ver existencia, mínimo, origen y saldo anterior/posterior.
- Los ajustes de prueba conservan los tipos de escritorio y requieren tipo, cantidad y motivo. El operador se toma de Supabase Auth. El permiso de gestión habilita el historial y los ajustes, y el servidor registra el cambio y su movimiento en una sola transacción.
- El escritorio permite elegir un dueño en el formulario. En esta versión web de prueba se audita la cuenta autenticada. El motivo y el tipo quedan en el historial.

### Checkpoint 20 — Compras, costos, precios y entradas de stock (2026-11-27)

- La compra valida proveedor y productos activos, documento normalizado, cantidades, descuentos, total calculado y total declarado opcional.
- Un mismo proveedor y comprobante se registran una sola vez. El reintento con la misma solicitud recupera la compra original. Un fallo revierte comprobante, líneas, costo, precio y stock.
- El precio se calcula sobre el último costo efectivo de factura con descuento. El costo ponderado se reserva para valuación. Los productos sin control de stock actualizan costo de última compra y precio sin movimiento.
- La vista de Compras muestra el nuevo precio antes de confirmar y conserva el precio anterior/posterior en el historial.

### Checkpoint 19 — Productos y Proveedores de prueba (2026-11-27)

- La gestión tiene permiso explícito. Incorpora búsqueda, alta, edición y cambio de estado de productos y proveedores con validación de unicidad y detección de edición desactualizada.
- Se preserva el stock persistido en la edición y se exige saldo cero para desactivar su control. El precio calculado usa el último costo disponible y el margen sobre costo. La base conserva monto, margen y costo como enteros escalados.
- La versión web exige precio manual o derivado y admite unidad y peso. La venta de artículos genéricos de importe variable y la eliminación física de proveedores quedan pendientes. Los proveedores de prueba se pueden desactivar.

### Checkpoint 18 — Caja web de prueba conectada a Supabase (2026-11-27)

- La entrada `/caja/` incorpora inicio de sesión, búsqueda por nombre/código/barras, venta por unidad o peso, pago simple y combinado y confirmación de stock insuficiente. El cálculo previo reutiliza `src/data/paymentLogic.js`; el servidor conserva la autoridad sobre el cobro.
- El vuelto se solicita y muestra únicamente en efectivo simple. Cuando la confirmación es incierta, la pestaña conserva la solicitud y permite reintentar tras una recarga. La pérdida del almacenamiento de la pestaña elimina la recuperación local.
- El build conserva la entrada Electron/Sites y agrega la entrada web. La guía de uso local está en `docs/WEB_POS.md`.

### Checkpoint 17 — Confirmación atómica de Caja web de prueba en Supabase (2026-11-27)

- La migración versiona productos, venta, líneas, pagos y movimientos con importes en centavos y cantidades en milésimos.
- Supabase Auth identifica al operador y una lista de personal autorizada por administración controla el acceso. RLS limita el catálogo a códigos `TEST-*`; las escrituras de Caja pasan exclusivamente por la RPC.
- El servidor recalcula precio, subtotal, descuento, recargo y vuelto. Bloquea productos en un orden estable, exige confirmar la existencia vista si el stock no alcanza y permite quedar en negativo después de la advertencia, como el escritorio. Los productos sin control de stock no generan movimientos.
- Un mismo operador y solicitud conservan un único recibo. Reutilizar una solicitud con otros datos se rechaza. La venta, los pagos y el stock se confirman o revierten juntos.
- La web de referencia redirige `/caja` a inicio de sesión. Las pantallas y flujos operativos quedaron sin relevar. Se usaron las reglas verificadas de `src/data/paymentLogic.js`, `src/App.jsx` y `electron/services/saleService.mjs`.
- El proyecto Supabase remoto del POS tenía el esquema público vacío al comenzar. La migración se verificó en un Supabase local aislado.
- PR borrador: <https://github.com/Fedee17/fiambreria-fede-pos/pull/1>.

### Checkpoint 16 — Anuncios accesibles de resultados (2026-10-09)

- Las confirmaciones de compra y los resultados de copias de seguridad se anuncian como estados.
- Las notificaciones transitorias usan una región viva sin perder su semántica de botón descartable.
- La prueba estática de accesibilidad impide perder estos anuncios.
- El cambio es exclusivamente semántico y no modifica la presentación visual.
- Se preservó sin cambios el bloque protegido del botón 2.
- PR borrador: <https://github.com/Fedee17/fiambreria-fede-pos/pull/1>.

## Pruebas ejecutadas

- Checkpoint 23: `npm test` (115 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos. Supabase local aplicó la migración y los asesores no señalaron advertencias ni errores.
- La prueba de integración verifica aislamiento entre cuentas de gestión, rechazo de revisiones obsoletas, rollback al cerrar el borrador y reintento con el mismo recibo. En navegador a 1366×768 y 390 px se guardó una compra incompleta, se recuperó tras recargar y se confirmó con doble clic. Quedó un remito por $ 650,00 y una única entrada de stock. También se comprobó el aviso de cambios sin guardar.
- Checkpoint 22: `npm test` (114 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos. La prueba de integración conserva una compra que quedó fuera de las 30 globales tras inactivar al proveedor. Supabase local aplicó la migración y los asesores no señalaron advertencias ni errores.
- En navegador a 1366×768 y 390 px se inactivó un proveedor sintético y se consultó su remito por $ 1.300,00 con las dos unidades y el precio anterior/posterior. Se reactivó la ficha al terminar.
- Checkpoint 21: `npm test` (113 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos.
- Supabase local aplicó la migración y los asesores no señalaron advertencias ni errores. Las pruebas cubren permisos, tipos y cantidades, reintentos y rollback al fallar la escritura del movimiento. Se verificó la interfaz a 1366×768 y 390 px. En navegador, el doble clic produjo un único ajuste de −1 unidad, el historial mostró el remito y la corrección, y Caja reflejó una unidad restante.
- Checkpoint 20: `npm test` (111 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos.
- Supabase local aplicó la migración sin advertencias de los asesores. La compra sintética se verificó en navegador a 1366×768 y 390 px. Doble clic y segundo intento con la misma referencia dejaron un único remito por $ 1.300,00. El costo efectivo quedó en $ 650,00, el precio pasó a $ 812,50 y Caja mostró la entrada de dos unidades.
- Checkpoint 19: `npm test` (108 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos.
- Supabase local aplicó la migración sin advertencias de los asesores. El navegador verificó creación y edición de proveedor, costo y ganancia de un producto calculado a $ 475,00, disponibilidad inmediata en Caja y rechazo al desactivar el control de un producto con existencia. Revisión visual a 1366×768 y 390 px.
- Checkpoint 18: `npm test` (106 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos.
- Revisión local de Caja en navegador con Supabase Auth y productos `TEST-*`: venta simple unidad/peso de $ 6.701,00 con vuelto de $ 299,00 incluso con doble clic. Pago combinado de $ 5.230,55 con recargo y stock negativo confirmado. Recarga y reintento tras una demora del servidor con una sola venta registrada y ningún movimiento para un producto sin control de stock.
- Revisión visual a 1366×768 y 390 px. Se comprobó ausencia de desborde horizontal a 1093, 911 y 320 px, incluidos anchos equivalentes a zoom 125 % y 150 %. Electron inició en Windows con su base temporal y mostró Caja y el catálogo SQLite.
- Checkpoint 17: `npm test` (103 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` y `git diff --check` correctos.
- El test Postgres embebido verifica siete casos de paridad con JavaScript, permisos, reintentos, stock negativo autorizado, cambio de precio y rollback después de actualizar stock. Dos sesiones en Postgres 17.6 confirmaron el mismo ticket mientras una esperaba el bloqueo, devolvieron el mismo recibo y dejaron una sola venta, pago y movimiento.
- Supabase CLI confirmó la migración local. Los asesores no señalaron advertencias ni errores. Las tablas privadas con RLS carecen deliberadamente de políticas para mantener bloqueado el acceso directo.
- En Windows las pruebas SQLite usaron un directorio temporal corto para evitar el límite de longitud de ruta.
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
- Checkpoint 7 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/inventory.test.mjs` (30 aprobadas).
- Checkpoint 7 publicable: `npm test` (88 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 8 focalizado: `node --test tests/sqlite-commerce.test.mjs tests/purchase-sqlite-operational.test.mjs` (26 aprobadas).
- Checkpoint 8 publicable: `npm test` (91 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 9 focalizado: `node --test tests/sqlite-commerce.test.mjs` (12 aprobadas).
- Checkpoint 9 publicable: `npm test` (91 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 10 focalizado: `node --test tests/purchase-sqlite-operational.test.mjs` (16 aprobadas).
- Checkpoint 10 publicable: `npm test` (93 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 11 focalizado: `node --test tests/accessibility.test.mjs tests/fiscal-checkout.test.mjs` (18 aprobadas).
- Checkpoint 11 publicable: `npm test` (94 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 12 focalizado: `node --test tests/purchase-sqlite-operational.test.mjs` (16 aprobadas).
- Checkpoint 12 publicable: `npm test` (94 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 13 focalizado: `node --test tests/accessibility.test.mjs tests/fiscal-checkout.test.mjs` (19 aprobadas).
- Checkpoint 13 publicable: `npm test` (95 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 14 focalizado: `node --test tests/accessibility.test.mjs tests/fiscal-checkout.test.mjs` (20 aprobadas).
- Checkpoint 14 publicable: `npm test` (96 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 15 focalizado: `node --test tests/accessibility.test.mjs tests/fiscal-checkout.test.mjs` (21 aprobadas).
- Checkpoint 15 publicable: `npm test` (97 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- Checkpoint 16 focalizado: `node --test tests/accessibility.test.mjs tests/fiscal-checkout.test.mjs` (22 aprobadas).
- Checkpoint 16 publicable: `npm test` (98 aprobadas), `npm run test:electron-sqlite` (1 aprobada), `npm run test:sites` (4 aprobadas), `npm run build` (correcto).
- `npm run electron:preview:temp`: no inició porque el host no tiene `chrome-sandbox` con propietario root y modo 4755; no se deshabilitó el sandbox.

## Próximo trabajo

- Implementar Inicio con las ventas abiertas, las ventas recientes y los productos a reponer según los permisos vigentes. Cotejar variantes de etiquetas de balanza cuando haya muestras adicionales. Queda pendiente el flujo fiscal.

## Bloqueos

- En la referencia, Compras, Proveedores y Copias de seguridad son pantallas informativas. Se accedió a Bots beta. Su operación y los resultados de las acciones de escritura quedaron sin verificar.

## Decisiones que requieren intervención humana

- Habilitar ventas reales en la web requiere definir la integración con el flujo fiscal autorizado del POS. Este checkpoint habilita únicamente ventas de prueba con productos `TEST-*`.
- Definir los responsables que deben ver borradores ajenos si se requiere compartirlos entre cuentas. El ingreso de importes variables en la sesión de Caja compartida se confirmó para los tres dueños.
- Para habilitar el piloto de balanza, confirmar con el equipo del negocio qué formatos emite, cómo representa importes con centavos y qué debe hacer Caja si el importe impreso difiere del precio vigente. La integración de prueba solo agrega etiquetas cuyo importe coincide.
- Definir la política de respaldo, retención y restauración de Supabase del POS antes de incorporar datos operativos.
- Siguen pendientes las decisiones fiscales, contables, de hardware, impresión y credenciales reales.
