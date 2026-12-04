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

En Caja, las confirmaciones inciertas se guardan antes del envío y se recuperan al reabrir el mismo navegador, con el mismo perfil, dirección y cuenta. Elegí **Reintentar confirmación** para enviar la solicitud original. Si Supabase ya registró el cobro, devuelve el mismo recibo. Borrar los datos del sitio elimina esta recuperación local. Compras y Stock siguen conservando sus confirmaciones pendientes en la pestaña.

## Inicio

Elegí **Inicio** en la navegación para ver los borradores del navegador y las últimas cinco ventas de la cuenta. Seleccioná un borrador para retomar su ticket en Caja. Desde **Ver historial** podés consultar más ventas y buscar por número.

Con permiso de gestión también ves los productos activos cuya existencia llegó al mínimo o quedó por debajo. **Ver Stock** abre las existencias y los movimientos.

## Productos y Proveedores

Una cuenta sintética de gestión se da de alta con `can_manage = true` en `pos_private.staff`. Este permiso habilita el catálogo con costos y el mantenimiento de productos y proveedores de prueba. Una cuenta de Caja conserva acceso al catálogo activo para vender.

Al dar de alta o editar un producto, elegí el Rubro entre las opciones iniciales y las que ya están guardadas en el catálogo. El código interno es obligatorio y único. Acepta texto de hasta 80 caracteres y conserva los ceros iniciales. Las altas desde este formulario se identifican automáticamente como fichas del piloto.

Para productos se puede ingresar el precio de venta o calcularlo con costo y ganancia. Si hay último costo registrado, ese valor es la base. Cambiar la ficha conserva el stock actual. Para dejar de controlarlo, primero debe estar en cero. En proveedores, el nombre comercial empieza con `TEST-`, el CUIT de prueba permitido es opcional y el correo, si se indica, termina en `.test`.

Para un artículo genérico, elegí **Importe variable** en Unidad. La ficha queda sin precio fijo y sin control de stock. Estos artículos se cargan desde Caja y quedan fuera de Compras. Una ficha con existencias debe quedar en cero antes de convertirla a este tipo.

La lista de Proveedores indica el importe acumulado y la cantidad de compras confirmadas de cada ficha, incluso si está inactiva. El acumulado abarca todo el historial y excluye los borradores. El importe mide el total de los comprobantes de compra.

## Compras

Creá un proveedor activo y elegí un producto activo. Para un remito de prueba usá una referencia `TEST-*`. Si indicás el total declarado debe coincidir al centavo. El historial muestra las 30 compras más recientes con las líneas y el precio anterior/posterior. Podés filtrar por proveedor, incluidos los inactivos.

Al confirmar, el servidor descuenta el importe de cada línea antes de calcular el costo unitario efectivo. Actualiza el costo promedio solo para valuación con control de stock. El precio de salida usa el costo efectivo del comprobante y la ganancia sobre costo. Recepción, costos, precios y movimientos se registran en la misma transacción.

Usá **Guardar borrador** para retomar una compra incompleta desde la misma cuenta de gestión. Guardar solo conserva el formulario. Al confirmar se registra la compra y se cierra el borrador en una sola transacción. Si el borrador cambió en otra sesión, volvé a abrirlo para recuperar la última revisión.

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

Para probar una etiqueta de balanza, elegí **Kilogramo** en Productos y cargá el **PLU de balanza** que figura en la etiqueta. El PLU es opcional, se guarda con cinco dígitos y se puede editar conservando el código interno. La migración completa el campo para los productos vinculados con el formato anterior. Escaneá o escribí el código completo y presioná **Enter**. El formato probado contiene PLU e importe en pesos enteros. Con el precio por kilo vigente en el sistema, Caja calcula el peso al gramo y agrega el producto si un único peso reproduce el importe de la etiqueta. Si el cálculo no da un único resultado, Caja pide el peso impreso y vuelve a comprobar el importe antes de agregarlo. Si escaneás dos etiquetas del mismo producto, Caja acumula los pesos siempre que conserve la suma de sus importes.

La vista sigue la captura de Caja de escritorio aprobada para la web. El escáner y el ticket tabular quedan a la izquierda del total en pantallas amplias, con las ventas abiertas debajo. Fede, María y Juan comparten una sesión autenticada y alternan con un clic. Cada botón muestra cuántas ventas tiene abiertas el dueño. Al seleccionarlo se recupera su venta más reciente o se abre una nueva. F2 guarda y abre otra para el dueño activo. A los borradores anteriores sin dueño se les asigna Fede. El servidor registra el dueño elegido y la cuenta autenticada en cada nuevo cobro de prueba.

En el pie de Caja, **Historial de ventas** muestra hasta 30 cobros de prueba de la cuenta activa, ordenados del más reciente al más antiguo. Buscá por referencia parcial, número de venta u operación exacta. Abrí un resultado para ver dueño, fecha, productos y pagos. El número que muestra el cobro confirmado lo asigna Supabase y se conserva en los reintentos. Cada borrador conserva su propio número mientras está abierto. El historial muestra «Sin dueño registrado» para ventas anteriores que no guardaron ese dato.

La venta de Caja web queda registrada como operación de prueba. La facturación fiscal, la impresión y la activación comercial requieren una integración autorizada.

## Referencia funcional y de diseño

Fede eligió la [web de referencia](https://fiambreria-fede-pos-0311.tusistema.ai/) como guía de organización. La revisión se hizo con la sesión autorizada, mediante navegación de solo lectura. Se observaron escritorio a 1366 px y Caja a 390 px.

| Pantalla | Observado en la referencia | Aplicación al POS propio |
| --- | --- | --- |
| Inicio | Ventas abiertas, artículos a reponer, ventas recientes y accesos a módulos. | Inicio consulta los datos del POS y permite retomar una venta abierta. |
| Caja y ventas | Catálogo y pedido activo en paralelo en escritorio; búsqueda, cobro, nombre opcional del pedido, opción de guardarlo abierto y sección de ventas del mostrador. | La Caja de la app propia define el diseño y las funciones que se trasladan a la web. |
| Productos y stock | Una sección agrupa catálogo, precio, saldo, estado, ajuste y movimientos recientes. | Acercar catálogo y movimientos en la navegación. Ambos flujos están disponibles por separado en el piloto. |
| Compras y precios, Proveedores y Copias de seguridad | Pantallas informativas de funcionalidades futuras. | Mantener las operaciones verificadas de Compras y Proveedores. Definir respaldo y restauración antes de incorporar datos reales. |
| Bots | Sección beta accesible; alcance operativo sin verificar. | Evaluar automatizaciones concretas según el tiempo que ahorren en el local. |

La navegación general toma como guía el menú lateral en pantallas amplias y la navegación compacta en móvil. La Caja web sigue la estructura de la app propia, con búsqueda por nombre o código encima de la venta actual y un panel de cobro separado, usando la paleta del logo. Los resultados de guardar, cobrar, ajustar y restaurar en la referencia externa quedan sin verificar.

## Respaldo y restauración

El ensayo automatizado toma una copia de una base Postgres local con las migraciones del POS y comprueba su restauración en una segunda base aislada. Verifica catálogo, permisos, movimientos, compras y reintentos de cobro. Los borradores de Caja y las confirmaciones pendientes se conservan en el navegador que los inició.

Fede aprobó una copia cifrada todos los días a las 03:00, hora de Buenos Aires, en una carpeta privada de Google Drive y conservar las últimas 30 copias diarias. El plan gratuito de Supabase no incluye copias diarias automáticas. [Opciones de respaldo de Supabase](https://supabase.com/docs/guides/platform/backups)

En Windows se ensayó la copia con `pg_dump` y `pg_restore` 17.12, `age` 1.4.0 y `rclone` 1.76.0 con un destino local de prueba. Se comprobó que las migraciones vigentes permiten recuperar en una segunda base una identidad de Auth sintética, una compra, una venta y sus movimientos, con la numeración y los saldos originales. La verificación del acceso remoto y de la restauración de una copia del piloto queda pendiente.

`node scripts/backup-web-pos.mjs` exporta en una sola operación los datos de `pos_private`, los objetos `public.pos_*` y las cuentas e identidades de Auth que necesita el POS. Usa las migraciones versionadas como fuente del esquema. La copia excluye sesiones de Auth, configuraciones del servicio, archivos de Storage y borradores que todavía estén en el navegador. La tarea cifra la exportación antes de escribirla a disco, comprueba el SHA-256 al descargarla de Drive y envía solamente las copias diarias excedentes a la papelera. Si se reintenta en el día, vuelve a verificar el mismo archivo. La fecha de la copia usa la hora de Buenos Aires.

Para habilitar la tarea en una sola máquina, preparar lo siguiente:

1. Instalar `pg_dump` y `pg_restore` compatibles con la versión del servidor, `age` y `rclone`. Configurar el servicio de PostgreSQL de este piloto con TLS validado (`sslmode=verify-full`) y guardar su acceso en el perfil restringido de la cuenta que ejecuta la tarea. `POS_BACKUP_PG_SERVICE` apunta al nombre de ese servicio.
2. Crear la identidad de recuperación con `age-keygen`, guardar la clave privada fuera del repositorio y de la carpeta de respaldos y configurar solo la clave pública en `POS_BACKUP_AGE_RECIPIENT`. Verificar que el responsable pueda recuperar esa identidad ante una falla de la PC. [Cifrado age](https://github.com/FiloSottile/age)
3. Autorizar en Google el acceso de `rclone` y limitar la raíz del remoto a la carpeta privada de respaldos. Configurar `POS_BACKUP_DRIVE` con el nombre del remoto seguido de `:` y comprobar su destino antes del primer uso. [Configuración de Drive](https://rclone.org/drive/#root-folder-id)
4. Ejecutar una copia del piloto, descargarla de Drive, descifrarla en un entorno protegido y probarla contra una instancia separada de Supabase con las migraciones de la copia. Revisar `pg_restore --list`, restaurar los datos en una transacción en la instancia aislada, respetar las referencias de Auth y verificar catálogo, compras, pagos, stock y acceso. Mantener el archivo descifrado fuera de Drive y Git. [Restauración en Supabase](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
5. La tarea de Windows «Fiambrería Fede - Respaldo POS web» se registró desactivada, con frecuencia diaria a las 03:00 de Buenos Aires, inicio cuando vuelva a estar disponible y una sola instancia a la vez. Está registrada para la cuenta actual, con sesión iniciada. Confirmar que esta sea la PC que ejecutará el respaldo y comprobar que la tarea arranque en las condiciones de uso nocturno. Acordar quién revisa los fallos y cuánto tiempo puede estar el local sin Caja. Hasta verificar la copia restaurada y una ejecución programada, el respaldo operativo sigue pendiente.
