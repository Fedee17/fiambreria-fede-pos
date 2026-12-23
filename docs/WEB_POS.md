# POS web de prueba

La entrada web está en `/caja/`. El inicio de sesión usa Supabase Auth y el acceso se concede a cuentas registradas en `pos_private.staff`. La Caja registra únicamente ventas con productos marcados por la base como parte del piloto.

## Entorno local

1. Iniciá Docker y ejecutá `supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor` desde el repositorio. La API local usa el puerto 55431.
2. Creá una cuenta sintética y confirmada mediante la API administrativa de Supabase Auth **local**. Concedele acceso desde la conexión administrativa de esa base, usando su UUID:

   ```sql
   insert into pos_private.staff (user_id) values ('UUID_DEL_USUARIO_DE_PRUEBA');
   insert into public.pos_products (code, barcode, name, unit_type, price_cents, stock_milli, is_test) values
     ('TEST-001', 'TEST-BAR-01', 'TEST-Producto por unidad', 'unit', 480050, 1000, true),
     ('TEST-002', 'TEST-BAR-02', 'TEST-Producto por peso', 'kg', 380099, 1250, true);
   ```

3. Configurá `VITE_POS_SUPABASE_URL` y `VITE_POS_SUPABASE_KEY` en `.env.local` con la URL y la clave **publicable** de `supabase status`.
4. Ejecutá `npm ci` y `npm run dev -- --host 127.0.0.1 --port 5177 --strictPort`. Abrí <http://127.0.0.1:5177/caja/> e iniciá sesión con la cuenta de prueba.

En Caja, cada cobro se guarda en el navegador antes del envío. Si el servidor no responde en 5 segundos, la venta se cierra en el mostrador, queda en la lista de ventas por registrar de esa PC y se reenvía sola, en orden y con la misma solicitud, hasta que la base la registra. Si la base ya la tenía, devuelve el mismo recibo. Estas ventas se registran con la hora y el precio del cobro (`p_sold_at`), y `pos_private.sales.registered_at` guarda cuándo llegaron. Caja abre sin conexión con el último catálogo y la sesión guardados en ese navegador (`caja/sw.js`, generado al compilar). Borrar los datos del sitio elimina las ventas que falten registrar. Compras y Stock siguen conservando sus confirmaciones pendientes en la pestaña y necesitan conexión.

## Inicio

Elegí **Inicio** en la navegación para ver los borradores del navegador y las últimas cinco ventas de la cuenta. Seleccioná un borrador para retomar su ticket en Caja. Desde **Ver historial** podés consultar más ventas y buscar por número.

Con permiso de gestión también ves los productos activos cuya existencia llegó al mínimo o quedó por debajo. **Ver Stock** abre las existencias y los movimientos.

## Tablero

Con permiso de gestión, **Tablero** muestra lo vendido, la cantidad de ventas, el promedio, la ganancia estimada y el valor del stock a costo. Los períodos son Hoy, 7 días, 30 días, Este mes y Fechas (hasta un año). Cada uno se compara con otro del mismo largo; si incluye el día de hoy, la comparación corta a la misma hora.

**Para decidir hoy** no depende del período: productos que se acaban en menos de una semana según lo vendido en 28 días, productos con precio por debajo del último costo y mercadería con stock a costo que no se vendió ni se compró en 30 días. Cada producto abre su ficha en Stock.

Los importes descuentan lo devuelto y lo restan del día de la venta original. Cada renglón lleva su parte del descuento o recargo de la venta. La ganancia usa el costo promedio guardado en cada renglón vendido; si hay renglones sin costo, se indica sobre qué parte de lo vendido se calculó. La consulta es `pos_real_dashboard`.

## Cierre de caja

En Caja, **Cierre de caja** muestra el fondo inicial, las ventas y devoluciones en efectivo, los movimientos (retiros, pagos a proveedores, gastos e ingresos) y el efectivo esperado. Se cuenta el efectivo, se ve la diferencia y se indica cuánto queda en caja; eso pasa a ser el fondo del período siguiente. Los demás medios se muestran como referencia o se controlan, según la configuración.

Cada período se delimita por número de venta, devolución y movimiento, no por hora: una venta sin conexión que se registra después del cierre cae en el período siguiente. No se puede cerrar mientras haya ventas sin conexión por registrar.

En **Configuración** (permiso de gestión) cada comercio elige: cierre por turnos o uno por día, caja compartida o una por dueño, qué movimientos se usan, conteo total o por billete, y si se controlan transferencias, tarjetas y QR. Por defecto: por turnos, compartida, todos los movimientos, conteo total y sin control de otros medios. Para pasar de caja compartida a una por dueño (o al revés) todas las cajas deben estar cerradas.

## Productos y Proveedores

Una cuenta sintética de gestión se da de alta con `can_manage = true` en `pos_private.staff`. Este permiso habilita el catálogo con costos y el mantenimiento de productos y proveedores de prueba. Una cuenta de Caja conserva acceso al catálogo activo para vender.

Al dar de alta o editar un producto, elegí el Rubro entre las opciones iniciales y las que ya están guardadas en el catálogo. El código interno lo asigna el sistema con el próximo número libre y no se muestra en pantalla. Un producto nuevo queda activo en Caja por defecto. Las altas desde este formulario se identifican automáticamente como fichas del piloto.

Para productos se puede ingresar el precio de venta o calcularlo con costo y ganancia. Si hay último costo registrado, ese valor es la base. Cambiar la ficha conserva el stock actual. Para dejar de controlarlo, primero debe estar en cero. En proveedores, el nombre comercial empieza con `TEST-`, el CUIT de prueba permitido es opcional y el correo, si se indica, termina en `.test`.

Para un artículo genérico, elegí **Importe variable** en Unidad. La ficha queda sin precio fijo y sin control de stock. Estos artículos se cargan desde Caja y quedan fuera de Compras. Una ficha con existencias debe quedar en cero antes de convertirla a este tipo.

La lista de Proveedores indica el importe acumulado y la cantidad de compras confirmadas de cada ficha, incluso si está inactiva. El acumulado abarca todo el historial y excluye los borradores. El importe mide el total de los comprobantes de compra.

## Compras

Creá un proveedor activo y elegí un producto activo. Para un remito de prueba usá una referencia `TEST-*`. Si indicás el total declarado debe coincidir al centavo. El historial muestra las 30 compras más recientes con las líneas y el precio anterior/posterior. Podés filtrar por proveedor, incluidos los inactivos.

Al confirmar, el servidor descuenta el importe de cada línea antes de calcular el costo unitario efectivo. Actualiza el costo promedio solo para valuación con control de stock. El precio de salida usa el costo efectivo del comprobante y la ganancia sobre costo. Recepción, costos, precios y movimientos se registran en la misma transacción.

En **Recepción de mercadería** de productos reales, cada renglón lleva la cantidad, el costo por unidad o kilo de la factura, el descuento del renglón y la ganancia sobre costo. Al registrar, el servidor calcula el costo efectivo, actualiza el último costo, el costo promedio y el precio de venta (redondeado hacia arriba a la centena, como en Productos), y guarda el precio y el costo anterior y posterior. Cada recepción lleva un solo número de comprobante (formato 0005-00002528) e indica si es factura o remito. Si se indica el total del comprobante, debe coincidir con la suma de los renglones. Una factura y un remito pueden compartir número, pero el mismo tipo y número no se puede repetir para el mismo proveedor aunque el nombre se escriba distinto (mayúsculas, acentos, puntos o «S.A.», «S.R.L.»). Si el número ya figura para otro proveedor, se pide confirmar que es otro proveedor con la misma numeración.

Los importes se escriben con coma decimal y punto de miles: «12.345» es doce mil trescientos cuarenta y cinco pesos. En cantidades y costos, un punto ambiguo como «1.000» se rechaza y se pide escribir «1000» o «1,5».

Usá **Guardar borrador** para retomar una compra incompleta desde la misma cuenta de gestión. Guardar solo conserva el formulario. Al confirmar se registra la compra y se cierra el borrador en una sola transacción. Si el borrador cambió en otra sesión, volvé a abrirlo para recuperar la última revisión.

**Anular compra**, dentro de una recepción reciente, resta el stock que entró y devuelve costo, ganancia y precio a los valores anteriores, salvo los que se hayan cambiado después. El número de comprobante queda libre para volver a cargarlo. En las recepciones registradas antes de la migración `20261225120000` no se guardaban el último costo ni la ganancia anteriores: esos dos datos no se recuperan.

## Stock

Con permiso de gestión podés consultar los 50 movimientos más recientes y filtrar por producto. Para ajustar un producto con control de stock, elegí el tipo, ingresá una cantidad positiva y un motivo. El tipo determina si el stock sube o baja. La corrección guarda la cuenta autenticada y las existencias anterior y posterior en la misma transacción.

Para registrar mercadería que ya tenés, seleccioná el producto y elegí **Carga inicial**. Ingresá el recuento inicial en unidades enteras o en kilos, según la ficha, y el motivo. La carga suma esa cantidad a la existencia. Si ya hay saldo y querés corregirlo, ingresá solo la diferencia con la corrección positiva o negativa.

## Circuito de mostrador

Al recibir mercadería, ingresá una vez el comprobante, las cantidades y los costos. Con la confirmación de Compras, el POS actualiza costos, precios de venta, existencias y el acumulado del proveedor. Caja toma los precios vigentes, calcula el importe por cantidad o peso y registra el cobro con la salida de stock. Stock conserva los movimientos para cotejar el saldo.

En efectivo simple, el POS calcula el vuelto a partir del dinero recibido. En un pago combinado, calcula el importe base restante a partir del primer importe ingresado y aplica a cada parte las reglas de su medio de pago.

Fede, María y Juan pueden buscar o escanear un artículo de importe variable e ingresar el monto en pesos con hasta dos decimales. Cada importe se agrega como un renglón independiente, aunque se use varias veces el mismo artículo. Puede cobrarse junto con artículos por unidad o peso. El historial conserva cada importe y la venta registra movimientos solo para los productos con control de stock.

En Caja, **F2** guarda la venta y abre otra, **F3** lleva a Ventas abiertas y **F4** abre el selector de cobro de la app. Seleccioná una venta abierta para retomarla. Los borradores conservan dueño, productos y cantidades al cerrar y reabrir Caja con el mismo perfil de navegador, dirección y cuenta. Las referencias previas siguen disponibles en los datos guardados y se consultan desde el historial de cobros. Si abrís dos pestañas, la segunda espera a que cierres la que está operando.

Escaneá con Caja de prueba en primer plano. La lectura rápida de un lector que funciona como teclado se procesa al recibir Enter o tras una pausa breve. La carga automática requiere un código exacto o una etiqueta de balanza reconocida. Se pausa al editar otro campo, resolver una etiqueta, abrir cobro o historial, o salir de Caja. La búsqueda manual conserva sus sugerencias y se confirma con Enter.

Si Caja avisa que un código no está en el catálogo de prueba, compará el valor mostrado con el impreso. Si coinciden, el lector transmitió el código completo. Podés verificar la carga al ticket con una etiqueta sintética asociada al catálogo local.

Usá **↑**, **↓** y **Enter** para recorrer y agregar sugerencias. Si ingresás un código exacto, Enter agrega ese producto directamente. Los controles **+** y **−** cambian el ticket en una unidad o 50 g por pulsación.

Para probar una etiqueta de balanza, elegí **Kilogramo** en Productos y cargá el **PLU de balanza** que figura en la etiqueta. El PLU es opcional, se guarda con cinco dígitos y se puede editar conservando el código interno. La migración completa el campo para los productos vinculados con el formato anterior. Escaneá o escribí el código completo y presioná **Enter**. El formato probado contiene PLU e importe en pesos enteros. Con el precio por kilo vigente en el sistema, Caja calcula el peso al gramo y agrega el producto si un único peso reproduce el importe de la etiqueta. Como la balanza imprime pesos enteros, se acepta el peso cuyo importe exacto queda a menos de medio peso de la etiqueta (por ejemplo, $2.099,90 para una etiqueta de $2.100). Caja cobra siempre peso por precio vigente. Se supone que la balanza redondea al peso más cercano; si trunca, las etiquetas se rechazan y Caja pide el peso. Si el cálculo no da un único resultado, Caja pide el peso impreso y vuelve a comprobar el importe antes de agregarlo. Si escaneás dos etiquetas del mismo producto, Caja acumula los pesos siempre que conserve la suma de sus importes.

La vista sigue la captura de Caja de escritorio aprobada para la web. El escáner y el ticket tabular quedan a la izquierda del total en pantallas amplias, con las ventas abiertas debajo. Fede, María y Juan comparten una sesión autenticada y alternan con un clic. Cada botón muestra cuántas ventas tiene abiertas el dueño. Al seleccionarlo se recupera su venta más reciente o se abre una nueva. F2 guarda y abre otra para el dueño activo. A los borradores anteriores sin dueño se les asigna Fede. El servidor registra el dueño elegido y la cuenta autenticada en cada nuevo cobro de prueba.

En el pie de Caja, **Historial de ventas** muestra hasta 30 cobros de prueba de la cuenta activa, ordenados del más reciente al más antiguo. Buscá por referencia parcial, número de venta u operación exacta. Abrí un resultado para ver dueño, fecha, productos y pagos. El número que muestra el cobro confirmado lo asigna Supabase y se conserva en los reintentos. Cada borrador conserva su propio número mientras está abierto. El historial muestra «Sin dueño registrado» para ventas anteriores que no guardaron ese dato.

La venta de Caja web queda registrada como operación de prueba. La facturación fiscal, la impresión y la activación comercial requieren una integración autorizada.

En el historial, **Anular venta o productos** devuelve la venta entera o los productos y cantidades elegidos. El importe se reparte por medio de pago con el descuento o recargo original. La mercadería vuelve al stock; si está rota o vencida, se descarga después desde Stock con su motivo. El sistema registra la devolución: entregar el efectivo o devolver el cobro electrónico se hace aparte.

## Referencia funcional y de diseño

Fede eligió la [web de referencia](https://fiambreria-fede-pos-0311.tusistema.ai/) como guía de organización. La revisión se hizo con la sesión autorizada, mediante navegación de solo lectura. Se observaron escritorio a 1366 px y Caja a 390 px.

| Pantalla | Observado en la referencia | Aplicación al POS propio |
| --- | --- | --- |
| Inicio | Ventas abiertas, artículos a reponer, ventas recientes y accesos a módulos. | Inicio consulta los datos del POS y permite retomar una venta abierta. |
| Caja y ventas | Catálogo y pedido activo en paralelo en escritorio, búsqueda, filtros por rubro, cobro junto al pedido y ventas recientes debajo. | Usar esta organización en el próximo diseño con la paleta de Fiambrería Fede. Conservar escaneo, dueños, atajos, ventas abiertas y reglas de cobro de la Caja propia. |
| Productos y stock | Una sección agrupa catálogo, precio, saldo, estado, ajuste y movimientos recientes. | Acercar catálogo y movimientos en la navegación. Ambos flujos están disponibles por separado en el piloto. |
| Compras y precios, Proveedores y Copias de seguridad | Pantallas informativas de funcionalidades futuras. | Mantener las operaciones verificadas de Compras y Proveedores. Definir respaldo y restauración antes de incorporar datos reales. |
| Bots | Sección beta accesible; alcance operativo sin verificar. | Evaluar automatizaciones concretas según el tiempo que ahorren en el local. |

La navegación general toma como guía el menú lateral en pantallas amplias y la navegación compacta en móvil. La Caja actual sigue la estructura de la app propia. El próximo diseño acercará el catálogo al ticket y el total a las acciones de pago. Mantendrá la identidad propia, los controles aprobados y el ticket sin campo de referencia. Los resultados de guardar, cobrar, ajustar y restaurar en la referencia externa quedan sin verificar.

## Respaldo y restauración

El ensayo automatizado toma una copia de una base Postgres local con las migraciones del POS y comprueba su restauración en una segunda base aislada. Verifica catálogo, permisos, movimientos, compras y reintentos de cobro. Los borradores de Caja y las confirmaciones pendientes se conservan en el navegador que los inició.

Fede aprobó una copia cifrada todos los días a las 03:00, hora de Buenos Aires, en una carpeta privada de Google Drive y conservar las últimas 30 copias diarias. El plan gratuito de Supabase no incluye copias diarias automáticas. [Opciones de respaldo de Supabase](https://supabase.com/docs/guides/platform/backups)

En Windows se ensayó la copia con `pg_dump` y `pg_restore` 17.12, `age` 1.4.0 y `rclone` 1.76.0 con un destino local de prueba. Se comprobó que las migraciones vigentes permiten recuperar en una segunda base una identidad de Auth sintética, una compra, una venta y sus movimientos, con la numeración y los saldos originales. La verificación del acceso remoto y de la restauración de una copia del piloto queda pendiente.

`node scripts/backup-web-pos.mjs` exporta en una sola operación los datos de `pos_private`, los objetos `public.pos_*` y las cuentas e identidades de Auth que necesita el POS. Usa las migraciones versionadas como fuente del esquema. La copia excluye sesiones de Auth, configuraciones del servicio, archivos de Storage y borradores que todavía estén en el navegador. La tarea cifra la exportación antes de escribirla a disco, comprueba el SHA-256 al descargarla de Drive y envía solamente las copias diarias excedentes a la papelera. Si se reintenta en el día, vuelve a verificar el mismo archivo. La fecha de la copia usa la hora de Buenos Aires.

### Diseño del servicio de respaldo web

**Alta del negocio.** Desde **Configuración → Respaldos → Conectar Google Drive**, la persona autorizada en el POS elige su cuenta de Google y da permiso una vez. Una única aplicación de Google presta el servicio a todos los negocios. El POS crea una carpeta privada en el Drive autorizado y guarda su identificador. Con el permiso `drive.file`, el servicio accede a los archivos que crea o que el usuario selecciona expresamente. El servidor guarda cifrada la autorización para renovar el acceso cuando el usuario ya cerró sesión. Si Google revoca el acceso, el POS muestra **Reconectar Drive**. [Permisos de Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [Autorización de aplicaciones web](https://developers.google.com/identity/protocols/oauth2/web-server)

**Avance de la autorización.** El piloto en desarrollo tiene un acceso directo **Respaldos → Conectar Google Drive** en el menú de gestión. La función `/api/backup-drive` verifica la sesión con Supabase Auth y obtiene el negocio de la configuración del servidor. El adaptador guarda el permiso cifrado en `pos_backup_private`, un esquema separado del respaldo del negocio. La base comprueba el permiso de gestión, determina el vencimiento y consume cada intento en una sola operación. Se ensayó con PostgreSQL local, Chrome y Google simulado. La pantalla distingue el permiso guardado, la carpeta disponible y la programación pendiente. La conexión con una cuenta real y el respaldo programado siguen pendientes.

**Carpeta privada.** El servidor identifica la cuenta autorizada mediante su identificador de Drive, sin guardar su correo. Persiste un identificador de carpeta por negocio y cuenta antes de crearla. Si se repite la solicitud o se pierde la respuesta, Drive permite recuperar el mismo destino. La carpeta debe pertenecer a la cuenta autorizada, estar disponible para escritura y ser privada. El POS activa el destino en la base solo si la autorización sigue vigente. [Identificadores de Drive](https://developers.google.com/workspace/drive/api/guides/create-file#generate_ids_to_use_with_your_files)

**Configuración de la conexión.** La aplicación de Google registra como URL de retorno `/api/backup-drive` sobre el origen HTTPS canónico del POS. En el servidor se definen `POS_WEB_ORIGIN`, `POS_BACKUP_SHOP_ID`, `POS_SUPABASE_URL`, `POS_SUPABASE_PUBLISHABLE_KEY`, `POS_SUPABASE_SECRET_KEY`, `POS_DRIVE_CLIENT_ID`, `POS_DRIVE_CLIENT_SECRET` y `POS_DRIVE_TOKEN_KEY` (32 bytes en Base64 URL). La clave de cifrado se custodia fuera del respaldo. El frontend solo usa `VITE_POS_DRIVE_BACKUP=1` para mostrar la pantalla al habilitar el servicio. La compilación estática de la web debe publicarse junto con la función para ofrecer la conexión. [Funciones con Vite](https://vercel.com/docs/frameworks/frontend/vite)

**Ejecución en la nube.** Programar el inicio a las 03:00 de Buenos Aires. Supabase Cron puede disparar una solicitud autenticada y breve. Un único servicio de respaldo en la nube ejecuta PostgreSQL y `age`, sube la copia con la API de Drive y la vuelve a leer para verificarla. El proveedor de ejecución se confirma al validar que admite los binarios, la duración del respaldo y el presupuesto acordado. La tarea de Windows del ensayo quedó desactivada y se descarta para operar el POS web. [Supabase Cron](https://supabase.com/docs/guides/cron)

**Proceso del servidor.** `node scripts/backup-connected-pos.mjs` ejecuta una copia para el proyecto y negocio que le asigna el entorno. Usa la configuración privada de `/api/backup-drive` para renovar el permiso y necesita además `POS_BACKUP_PG_SERVICE` y `POS_BACKUP_AGE_RECIPIENT`, un servicio libpq privado y los binarios `pg_dump` y `age`. Supabase reserva el identificador por cuenta y fecha. Así, al reiniciar el proceso, Drive permite recuperar el mismo archivo sin sobrescribirlo. La copia se verifica por descarga antes de aplicar la retención. Se probó con una base temporal y Drive simulado. Quedan pendientes la prueba con un volumen representativo y la restauración desde el Drive del piloto. [Subidas y reintentos en Drive](https://developers.google.com/workspace/drive/api/guides/manage-uploads)

**Separación por negocio.** El servicio vincula del lado del servidor la base autorizada, la carpeta de Drive y la clave pública de recuperación de cada negocio. Reutilizar la configuración del piloto de una sola base. Automatizar el alta de bases aisladas si se agrega un segundo negocio. Antes de hacer copias parciales de una base compartida entre negocios hará falta comprobar el aislamiento de todos los datos exportados. Las credenciales quedan fuera del navegador y del repositorio.

**Copia diaria.** Usar una fecha de Buenos Aires y admitir un solo respaldo verificado por negocio por día. Registrar el resultado en el servidor y mostrar la última copia verificada en Configuración. Reintentar fallos transitorios sin duplicar archivos. Enviar las copias sobrantes a la papelera únicamente después de verificar la nueva y conservar las últimas 30. El estado de copia verificada requiere comprobar el contenido descargado de Drive.

**Activación.** Antes de habilitar el horario, comprobar el acceso concedido y revocado con dos cuentas de prueba, restaurar una copia del piloto descargada de Drive en una instancia separada, verificar la recuperación de la clave privada y observar una ejecución programada con la PC apagada. La clave privada queda fuera de la carpeta de respaldos. Acordar quién revisa los fallos. [Restauración en Supabase](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)

## Base de Supabase y migraciones

- El proyecto vigente es `qcnqhjhuagcxxnmotwxx`. El 18/12/2026 se comparó su estructura con el repositorio (solo lectura).
- Tres migraciones se habían aplicado directo en la base y ahora están en el repo: preparación del catálogo desde la web, precio de la unidad según su pack (`product_pack_links`) y redondeo a la centena de todo precio real (trigger). Las partes que tocaban productos reales no se copiaron.
- Cuatro migraciones se renombraron para coincidir con la versión aplicada en la base (reserva fiscal, liquidación fiscal de prueba, gestión de productos reales y cobro real).
- Las tres migraciones de copias en Google Drive (`20261204*_pos_drive_*`) no están aplicadas en la base.
- Si una recepción trae un pack y su unidad, la unidad conserva el precio calculado con su propio costo de factura; si trae solo el pack, la unidad sigue al pack como antes.
- Las migraciones nuevas se aplican una por una desde el editor SQL; no usar `supabase db push` sin revisar antes qué aplicaría.

## Recepción y Productos: controles manuales

- En un producto sin stock configurado, la cantidad recibida pasa a ser su stock inicial. Si ya había unidades en el local, se corrige con **Recuento** en Stock.
- Enter pasa al campo siguiente y nunca registra la recepción. En el último renglón vuelve al buscador.
- Lo cargado se conserva en el navegador al recargar la página. **Descartar** lo borra.
- Una recepción que no se pudo verificar queda guardada en el navegador aunque se cierre la pestaña, para reintentarla con el mismo número de operación.
- El costo promedio lo calcula solamente Recepción de mercadería. Productos lo muestra, pero no permite cambiarlo; un alta nueva empieza en cero hasta la primera recepción.
- Cada cambio manual de último costo o ganancia en Productos queda en `pos_private.product_cost_changes` con quién y cuándo.
- Un código interno, código de barras o PLU repetido se informa por su nombre.

## Promociones

- Tipos: descuento por porcentaje, «Llevá N, pagá menos» (cada N unidades, la última con X % de descuento: 2x1, 3x2, 2ª al 50 %) y precio especial desde una cantidad (por unidad o por kilo).
- Se aplican a productos por unidad o por kilo, elegidos uno por uno o por rubro. Los artículos de importe variable no llevan promoción.
- Vigencia opcional por fechas y días de la semana, en hora de Buenos Aires.
- Cada renglón toma la promoción que más ahorra; nunca se suman dos. El descuento deja al menos un centavo a cobrar.
- La base recalcula el descuento al cobrar y rechaza el ticket si la promoción cambió (P1001); Caja actualiza el catálogo y muestra el ticket nuevo.
- Una venta cobrada sin conexión conserva el descuento que se cobró.
- Una anulación por producto devuelve la parte proporcional del importe con descuento.
- Migración: `20261228120000_pos_promotions.sql`. Pruebas: `tests/web-promotions.test.mjs` y `tests/web-promotion-model.test.mjs`.
