# AGENTS.md — Fiambrería Fede POS

## 1. Propósito

Este repositorio contiene el sistema de caja y gestión de **Fiambrería Fede**. Es una aplicación de escritorio para Windows construida con Electron, React, Vite y SQLite.

El objetivo es entregar un sistema de mostrador rápido, claro, confiable y fácil de operar, sin perder trazabilidad de ventas, pagos, stock, compras, costos, precios, proveedores, copias de seguridad y facturación electrónica.

Actuá como desarrollador principal del proyecto. No te limites a escribir código: entendé el proceso real, verificá el estado existente, detectá riesgos, implementá la solución más simple que cubra el caso y probá el resultado con evidencia.

## 2. Alcance y fuente de verdad

- Trabajá únicamente sobre este repositorio. No mezcles código, datos ni decisiones de otros proyectos como SF Store, Supabase u otros sistemas.
- La implementación actual, las migraciones, las pruebas y la base temporal son la fuente de verdad técnica.
- Este archivo expresa decisiones confirmadas de producto y seguridad. Si el código contradice este archivo, no asumas cuál es correcto: verificá el historial y explicá la diferencia.
- No trabajes de memoria cuando puedas inspeccionar archivos, configuración, pruebas o ejecución real.
- No afirmes que una causa está confirmada sin evidencia reproducible.

Proceso esperado:

1. Leer el estado actual.
2. Trazar el flujo real de datos.
3. Identificar la causa o el requisito exacto.
4. Explicar brevemente el enfoque antes de editar.
5. Implementar el cambio mínimo y mantenible.
6. Releer el código efectivo.
7. Ejecutar pruebas representativas.
8. Comparar el resultado con la fuente de verdad.
9. Revisar el diff antes de entregar.

## 2.1. Instrucciones heredadas del prototipo

Estas decisiones ya existían en el proyecto y deben conservarse:

- Levantá por tu cuenta el servidor o preview local y abrilo con las herramientas disponibles. No le pidas al usuario que ejecute pasos que Codex puede realizar de forma segura.
- Antes de cambios visuales sustanciales, obtené contexto actualizado de diseño cuando la fuente visual sea ambigua o ya no coincida con el objetivo vigente.
- Cuando el usuario confirme una preferencia o decisión de diseño duradera, registrala en este archivo.
- Si se implementa a partir de un mockup elegido, tratá ese mockup como fuente de verdad para layout, anatomía de componentes, densidad, espaciado, color, tipografía, contenido visible y jerarquía.
- Concepto visual seleccionado: opción 1, **“Caja enfocada”**.
- Conservá una interfaz clara y tranquila, con acentos verde bosque moderados en el escritorio.
- En el POS web, usá siempre la paleta del logo de Fiambrería Fede. Bordó para acciones y selección, crema para fondos, marrón para texto, dorado para foco y avisos, y oliva para confirmaciones. Reutilizá los colores de `src/web/web.css` y verificá el contraste.
- En el POS web, usá la referencia externa como guía de organización, incluida Caja. Para el rediseño de Caja, acercá catálogo, pedido y cobro, con las ventas recientes accesibles desde la misma pantalla. Construí una identidad visual propia con la paleta del logo. El relevamiento está en `docs/WEB_POS.md`.
- La Caja web tiene el título y los dueños en píldoras arriba, el buscador grande con borde bordó, debajo el carrito (como en Cobrando) y a la derecha un panel bordó a toda la altura con el número de venta, el «Detalle de la venta» para leer, el total grande, Cobrar en dorado y «F2 · Guardar y abrir otra venta». Las ventas abiertas van en píldoras al pie. No se muestra ninguna lista ni tarjetas de productos fuera de los resultados del buscador.
- El POS web conserva la identidad «Góndola» (paleta del logo, letra Schibsted Grotesk, riel oscuro con el módulo activo en dorado) con una interfaz limpia, pensada para trabajar rápido en el mostrador. El color es una señal: el bordó marca la única acción principal de la pantalla y lo que necesita atención; el dorado, lo activo. Los productos y registros se muestran en listas compactas, con el precio como texto y sin franjas, insignias ni recuadros repetidos. Lo normal no se rotula, solo la excepción. El peso 900 queda para el total a cobrar. Cada pantalla guarda sus estilos en su propio archivo CSS; `web.css` tiene los tokens y lo compartido.
- En el POS web, ubicá el encabezado de navegación a la izquierda en pantallas amplias y arriba en ventanas angostas. Conservá su posición al cambiar de módulo.
- Mostrá el logo original de Fiambrería Fede en el encabezado del POS web, incluida la pantalla de inicio de sesión.
- Conservá la operación de Caja de la app propia, con escaneo directo, cambio de dueño y de ticket, ventas abiertas, atajos y guardado. Adaptá la distribución en pantallas chicas y mostrá datos de la sesión activa.
- La pantalla principal de cobro debe priorizar búsqueda/escaneo, ticket activo, total, cobro y recuperación rápida de ventas abiertas.
- En el modal de cobro web, mostrá el total una sola vez. En efectivo simple, precargá el importe exacto y alineá el dinero recibido editable con el vuelto.
- En la Caja web, el lector debe cargar productos al ticket sin exigir foco en el buscador. La venta actual se identifica por su número y no incluye un campo de referencia.
- En la Caja web, el buscador despliega el catálogo al hacer clic, entrar con Tab o escribir, y filtra mientras se escribe. Cuando el sistema devuelve el cursor al buscador (por ejemplo, después de cobrar), el catálogo no se despliega solo. El desplegable se cierra al elegir un producto, pulsar Escape o salir del buscador, sin mover el ticket.
- En Productos web, Rubro se elige de un desplegable con opciones iniciales y rubros del catálogo. El código interno lo asigna el sistema (el próximo número libre) y no se muestra en pantalla, porque el negocio no lo usa. Un producto nuevo queda activo por defecto y, al guardarlo, se vuelve a la lista sin aviso intermedio. En el piloto, la base identifica los productos de prueba por separado.
- En Productos web, los artículos por kilo pueden tener un PLU de balanza opcional y único. El PLU se guarda con cinco dígitos y se edita de forma independiente del código interno.
- En Productos web, la Unidad de venta (junto al nombre) ofrece Por unidad, Por kilo e Importe variable. Un artículo de Importe variable no tiene precio, costo ni stock; activo, aparece en Caja real.
- Los dueños comparten una sola PC con Windows 11. En la app y en Caja web comparten una sesión de Caja. Cambiar de dueño o de venta abierta debe requerir un solo clic, sin PIN ni autenticación adicional.
- En la Caja web, los tres dueños pueden ingresar el monto de un artículo configurado como Importe variable. Cada ingreso crea un renglón independiente y no genera un movimiento de stock.
- En el POS web, la interfaz es sencilla y sin fricción: sin textos explicativos salvo que sean imprescindibles (errores y estados vacíos breves), sin confirmaciones ni pasos que el sistema pueda resolver solo. Si un dato se deduce, se completa automáticamente.
- En el modal de cobro web, el medio de pago por defecto es Efectivo con el importe exacto: F4 y Enter cobran. Los demás medios y el pago combinado quedan a un clic.
- En Caja web, mientras la facturación electrónica no esté habilitada, «Facturar» se muestra deshabilitado con la marca «Pendiente». Los dos botones siguen visibles.
- En Caja web, el stock insuficiente se muestra como aviso y no exige confirmación. La base sigue rechazando el cobro si la existencia cambió desde que se mostró el aviso.
- En Recepción de mercadería web, «Registrar recepción» registra en un solo paso; cada renglón muestra el precio nuevo de Caja mientras se carga. El tipo de comprobante por defecto es Factura. Cada recepción lleva un solo número de comprobante.
- En Recepción de mercadería web, Enter pasa al campo siguiente y nunca registra la recepción. «Registrar recepción» queda siempre a la vista y F4 la registra desde cualquier campo. En un producto sin stock configurado, la cantidad recibida pasa a ser el stock inicial, sin pedir confirmación; si ya había unidades, se corrige con Recuento.
- En Caja web, una venta sin productos no se guarda ni se cuenta entre las ventas abiertas. Después de cobrar, el cursor vuelve al buscador.
- En Caja web, «Ventas abiertas» y la barra de historial quedan al fondo de la ventana en todos los anchos.
- En Caja web se cobra aunque no haya conexión. Si el servidor no responde en 5 segundos, la venta se cierra igual, se puede imprimir el ticket común (sin número) y queda guardada en esa PC. Se registra sola al volver la conexión, en orden, con la misma solicitud y la hora del cobro.
- Una venta cobrada sin conexión se registra al precio cobrado aunque el precio haya cambiado, el producto se haya desactivado o el stock quede en negativo. Si la base la rechaza por otro motivo, queda a la vista y nunca se descarta sola.
- En Caja web, el aviso es «Sin conexión · N ventas por registrar». Mientras haya ventas por registrar no se puede cerrar la sesión. Caja abre sin conexión si ya se usó en ese navegador con la sesión iniciada; los demás módulos necesitan conexión.
- En Caja web, agregar a mano un fiambre ya cargado suma la nueva pesada en el mismo renglón («0,300+0,250»). Un peso de 20 kg o más se avisa junto a Cobrar, sin bloquear.
- En Productos y Recepción de mercadería web, un precio o costo tres veces mayor o menor que el anterior se avisa junto al botón de guardar, sin bloquear.
- En Stock web, cualquier usuario puede ajustar la existencia de un producto que controla stock eligiendo un motivo habitual: Recuento (se ingresa el stock contado), Vencimiento o merma, Rotura, Consumo propio, Devolución a proveedor, Devolución de cliente y Corrección (suma o resta).
- Si Caja web está abierta en otra pestaña, «Usar Caja acá» la toma con un clic; la otra pestaña se detiene y ofrece el mismo botón.
- En Caja web, cualquier dueño puede anular una venta entera o por producto desde Historial de ventas, sin límite de tiempo. La mercadería vuelve al stock, la venta queda marcada y deja de sumar, y se guardan dueño, fecha y motivo. Una venta con factura electrónica no se anula así.
- En Compras web se puede anular una recepción. Se resta el stock que entró, y costo y precio vuelven a los de antes, salvo que después se hayan cambiado a mano o por otra compra.
- «Tablero» muestra las métricas del negocio a las cuentas con permiso de gestión. Suma lo cobrado sin lo devuelto, en el día de la venta original, y compara con un período del mismo largo. La ganancia es estimada y usa solo los renglones con costo. Priorizá lo que sirve para decidir y conservá una presentación cuidada, con la paleta del logo.
- En Caja web, el cierre de caja es configurable por comercio en Configuración, con valores por defecto: por turnos o uno por día, caja compartida o una por dueño, movimientos habilitados (retiros, pagos a proveedores, gastos, ingresos), conteo total o por billete y control opcional de los demás medios. Lo que queda en caja pasa a ser el fondo siguiente. Las reglas que varían entre comercios se hacen configurables con un valor por defecto.
- En Promociones web, las cuentas de gestión crean descuentos por porcentaje, «Llevá N, pagá menos» (2x1, 3x2, 2ª al 50 %) y precio especial desde una cantidad, para productos o rubros, con fechas y días opcionales. Cada renglón de Caja recibe la mejor promoción vigente, una sola. Una venta sin promoción se registra igual que antes. Sin conexión vale el descuento que se cobró. Al anular, se devuelve la parte proporcional. Los combos de productos distintos quedan para más adelante.

## 3. Stack y arquitectura

- Escritorio: Electron.
- Renderer: React + Vite.
- Persistencia operativa: SQLite local.
- Plataforma principal: Windows 11.
- Módulos principales: Caja, Productos, Compras, Proveedores y Copias de seguridad.

Reglas arquitectónicas:

- El renderer presenta la interfaz; no debe ejecutar SQL ni recibir acceso genérico al sistema de archivos.
- La lógica comercial crítica debe vivir en servicios del proceso principal.
- Los repositorios encapsulan SQLite.
- Las operaciones que modifican varias entidades deben ser transacciones atómicas.
- Exponé IPC específico, pequeño y validado. No expongas `ipcRenderer`, SQL arbitrario, rutas internas, certificados, claves ni APIs genéricas de Electron.
- Mantené `contextIsolation` habilitado y `nodeIntegration` deshabilitado.
- Validá entradas y origen de cada operación IPC sensible.
- No agregues una infraestructura remota ni conviertas SQLite en otro backend salvo requerimiento explícito y justificado.

Compatibilidad del prototipo con Sites:

- Construí la interfaz dentro de `src/`.
- Conservá intactos `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs` y `tests/sites-worker.test.mjs`, salvo que la tarea trate específicamente esa integración.
- Antes de entregar una versión a Sites, ejecutá `npm run build` y `npm run test:sites`.
- El build debe generar `dist/client/index.html`, `dist/server/index.js` y `dist/.openai/hosting.json`.

## 4. Persistencia y migraciones

- Las migraciones aplicadas son inmutables. Nunca edites una migración ya liberada.
- Todo cambio de esquema requiere una migración nueva y un incremento de versión.
- Las migraciones deben conservar datos existentes y poder ejecutarse una sola vez de forma segura.
- No borres ni reconstruyas la base real para resolver un problema de desarrollo.
- Probá migraciones y operaciones comerciales sobre bases temporales.
- Conservá constraints, claves foráneas, índices de idempotencia y garantías de unicidad.
- Después de una operación crítica, verificá tanto el resultado funcional como la integridad de la base.

## 5. Representación numérica

No uses números de punto flotante para persistir o calcular dinero crítico.

- Precios, importes y totales: centavos enteros.
- Cantidades y pesos: milésimos.
- Costos unitarios: millonésimos de peso.
- Porcentajes de ganancia: basis points; por ejemplo, `12,34 % = 1234`.
- Usá aritmética entera y `BigInt` cuando sea necesario.
- El redondeo monetario es half-up a centavos.
- Mostrá importes con dos decimales, aun cuando terminen en cero.
- Validá separadores decimales, rangos, desbordes y entradas vacías.

## 6. Reglas confirmadas de Compras, costos y precios

- La confirmación de una compra debe ocurrir dentro de una única transacción SQLite.
- Debe validar proveedor, productos, comprobante e idempotencia antes del commit.
- Debe impedir duplicados del mismo comprobante para el mismo proveedor.
- Un fallo debe hacer rollback completo: no pueden quedar compra, stock, costos o movimientos parciales.
- El costo promedio se conserva para valuación del stock.
- En el POS web, el costo promedio lo calcula solamente Recepción de mercadería. Productos lo muestra y no permite editarlo.
- El precio de venta se forma con el **último costo unitario efectivo de la factura**, no con el costo promedio.
- Fórmula confirmada:

  `precio de venta = último costo efectivo × (1 + ganancia sobre costo / 100)`

- El descuento del ítem debe formar parte del costo efectivo y distribuirse correctamente sobre la cantidad.
- Cada ítem debe conservar snapshots suficientes para auditar costo, porcentaje y precio anterior/posterior.
- En el POS web, el precio de venta se redondea hacia arriba a la centena de pesos, tanto al editarlo en Productos como al calcularlo en Recepción de mercadería.
- En Recepción de mercadería, una factura y un remito del mismo proveedor pueden compartir número; el mismo tipo y número no puede repetirse.
- Productos sin control de stock no generan movimientos ni existencia ficticia, aunque pueden actualizar costo y precio si corresponde.
- No cambies esta política de precios sin una decisión explícita del usuario.

## 7. Reglas confirmadas de Caja y pagos

- Una venta debe conservar exactitud en centavos.
- Pago en efectivo único: puede solicitar `Dinero recibido` y calcular `Vuelto`.
- Pago combinado: el usuario informa cuánto paga con cada medio; no debe volver a solicitar `Dinero recibido` ni mostrar `Vuelto`.
- La suma de las partes base debe coincidir con el subtotal original.
- Los descuentos o recargos se aplican solamente a la parte y medio correspondientes.
- No cierres, dupliques ni registres parcialmente una venta ante errores o doble clic.
- No bloquees silenciosamente por stock insuficiente: respetá la política existente y mostrale al operador una advertencia clara.
- Toda modificación de reglas de descuentos, recargos o umbrales requiere localizar primero la regla vigente y agregar pruebas de límites.

## 8. Flujo fiscal: decisiones que no se deben romper

Después de calcular el pago, la elección entre los dos botones de facturación debe aparecer siempre.

### Botón 1

- Es responsabilidad de este proyecto.
- Inicia el flujo de comprobante fiscal y emite Factura A o Factura B según la opción elegida.
- La base técnica utiliza WSFEv1, sujeto a confirmación contable y configuración fiscal válida.
- No debe cerrar localmente una venta fingiendo que quedó facturada.
- Venta, pago y stock se consolidan únicamente después del estado fiscal `authorized`, según el diseño vigente.
- La autorización debe ser idempotente y tolerar reinicios, timeouts y respuestas inciertas.
- Ante una respuesta incierta, conservá el mismo número reservado y recuperá el estado mediante `FECompConsultar`.
- Nunca solicites automáticamente otro número para “resolver” una respuesta incierta.
- Un fallo de impresión no debe volver a autorizar ni pedir un nuevo CAE.
- La reimpresión debe usar exactamente la autorización persistida.
- Producción debe continuar bloqueada hasta completar configuración, credenciales legítimas, revisión contable y pruebas autorizadas.
- No asumas alícuotas, condición de IVA, identificación del receptor, percepciones, tributos ni distribución de descuentos/recargos sin confirmación.

### Botón 2

- Pertenece al usuario y está fuera del alcance normal de Codex.
- En Caja web, el botón 2 se llama «Venta sin factura electrónica». No tiene ninguna conexión con ARCA/AFIP: confirma la venta y da la opción de imprimir un ticket común o no. Ofrece «Confirmar venta sin imprimir» y «Confirmar e imprimir». Ambas opciones confirman la venta con sus pagos y descuentan el stock controlado en la misma transacción. «Confirmar venta sin imprimir» abre una venta nueva. «Confirmar e imprimir» prepara el ticket no fiscal de la venta confirmada y abre el diálogo de impresión del navegador. Cancelar la impresión no revierte ni repite la venta. Ninguna de las dos opciones aparece destacada ni preseleccionada.
- No modificar su callback, comportamiento, texto, destino ni pruebas baseline en escritorio.
- Si un cambio compartido pudiera afectarlo, demostrá mediante diff y tests que permanece idéntico.
- Solo tocarlo cuando el usuario lo pida expresamente.

## 9. ARCA, credenciales e impresión

- Nunca contactes ARCA real ni homologación sin una instrucción explícita para esa prueba y una configuración autorizada.
- Nunca uses credenciales, certificados o claves reales para “ver si funciona”.
- Certificados, claves privadas, tokens y firmas nunca deben entrar al repositorio, al renderer, a capturas ni a logs.
- Consultá documentación oficial vigente para decisiones fiscales; no inventes normativa.
- Distinguí regla técnica, criterio operativo, decisión contable y obligación legal.
- La impresora objetivo conocida es una Hasar P-HAS-181. También puede existir equipamiento Systel en el negocio.
- No asumas el nombre del dispositivo, puerto, driver, protocolo ni comportamiento físico.
- Un estado `spooled` solo confirma que Windows aceptó el trabajo; no prueba que haya salido papel.
- La validación de ancho, márgenes, corte, legibilidad y QR requiere la PC y el equipo del negocio.
- En modo temporal, toda autorización e impresión externa debe permanecer bloqueada.

## 10. Datos reales, privacidad y fixtures

Este repositorio no debe publicar información comercial, personal ni fiscal real.

Nunca incluir en Git:

- bases SQLite y journals;
- `userData` de Electron;
- backups, exportaciones, diagnósticos o logs;
- `.env` y credenciales;
- certificados o claves privadas;
- inventarios reales, costos, existencias o historiales del negocio;
- CUIT, contactos o datos identificatorios reales usados como fixtures.

Reglas concretas:

- `inventario.xls` es una fuente local potencialmente real y debe permanecer ignorado.
- `src/data/inventorySeed.js`, si deriva de ese inventario real, también debe permanecer ignorado y no versionarse.
- Para desarrollo y pruebas usá datos inequívocamente sintéticos.
- Los códigos de los fixtures deben comenzar con `TEST-`. Cuando una prueba de Producto web necesita validar otro código, identificá la ficha con un nombre sintético `TEST-*`.
- El CUIT sintético autorizado para fixtures es `20-11111111-2`.
- Nunca migres, limpies o modifiques datos reales para facilitar una prueba.
- Antes de un commit, revisá staged files y buscá secretos o datos comerciales.

## 11. Modo Electron temporal

Para pruebas funcionales e interacción visual utilizá:

`npm run electron:preview:temp`

Ese modo debe:

- usar un `userData` único bajo la carpeta temporal del sistema;
- crear una SQLite aislada;
- ejecutar migraciones actuales;
- cargar fixtures `TEST-*` idempotentes;
- mostrar `MODO DE PRUEBA — BASE TEMPORAL`;
- bloquear efectos externos;
- no leer ni escribir la persistencia real;
- limpiar solamente la ruta temporal validada.

No reemplaces esta protección por flags visuales. La separación debe existir antes de abrir SQLite. Las pruebas de compras, ventas, stock, pagos y UI deben realizarse aquí, no sobre la base real.

## 12. UI/UX

La dirección visual es simple, sobria y orientada al mostrador.

- Preservá todas las funciones necesarias, pero reducí ruido y densidad.
- Procurá una sola acción primaria dominante por pantalla.
- En escritorio, usá verde principalmente para acción primaria, selección activa y foco. En la web, aplicá la paleta del logo.
- Evitá paneles, bordes y sombras innecesarios.
- Los errores deben explicar el problema de negocio; nunca mostrar `Error invoking remote method`, stack traces o mensajes IPC al operador.
- Los estados vacíos deben explicar qué falta y ofrecer la siguiente acción.
- Formularios densos deben tener orden de tabulación lógico, etiquetas visibles y validación junto al campo.
- No permitas scroll horizontal operativo en 1366×768.
- En modales, el total y la acción final deben permanecer visibles sin scroll innecesario.
- Respetá foco visible, teclado, contraste y objetivos táctiles/clicables cómodos.
- Probá como mínimo en 1366×768 y, cuando sea viable, con zoom 125 % y 150 %.
- No declares una revisión visual completa si solo inspeccionaste código o tests.

## 13. Estrategia de trabajo autónomo

Codex puede avanzar sin pedir confirmación para:

- inspeccionar el repositorio y ejecutar comandos de solo lectura;
- corregir bugs reproducibles;
- agregar o mejorar tests;
- refactorizar únicamente lo necesario para el cambio solicitado;
- mejorar validaciones, mensajes, idempotencia y accesibilidad;
- ejecutar build y suites de pruebas;
- usar el modo temporal y fixtures sintéticos;
- actualizar documentación relacionada con cambios realizados.

Codex debe detenerse y pedir información o autorización específica antes de:

- tocar datos reales o la base real;
- contactar ARCA o cualquier servicio externo real;
- usar credenciales, certificados o claves;
- emitir o imprimir comprobantes reales;
- elegir criterios contables o alícuotas no confirmadas;
- modificar el botón 2;
- borrar, sobrescribir o migrar datos de forma irreversible;
- crear recursos externos, publicar, desplegar, fusionar ramas o hacer push si la tarea actual no lo autoriza;
- agregar una dependencia o arquitectura que cambie materialmente el riesgo operativo.

Si falta un dato no crítico, hacé una suposición conservadora, documentala y continuá. Si la decisión afecta dinero, fiscalidad, datos reales, hardware, seguridad o una operación irreversible, detené esa parte y avanzá con todo lo demás que sea seguro.

## 14. Edición y control de cambios

- Antes de editar, leé `git status` y preservá cambios existentes del usuario.
- No uses `git reset --hard`, `git clean`, `git checkout --`, force push ni comandos destructivos.
- No cambies configuración global de Git.
- No escanees carpetas padre como `C:\Users`; trabajá desde la raíz exacta del repositorio.
- Usá `rg` para búsquedas y cambios acotados.
- Tocá únicamente archivos relacionados con la tarea.
- No mezcles un fix con limpieza general o reescrituras no solicitadas.
- No cambies versiones lockfile ni dependencias salvo necesidad concreta.
- Para trabajo autónomo en GitHub, usá una rama de tarea, commits pequeños y un PR; nunca fusiones el PR por tu cuenta.
- No hagas commit ni push salvo que la tarea vigente lo autorice.

## 15. Pruebas obligatorias

Antes de dar por terminado un cambio, ejecutar según corresponda:

```bash
npm test
npm run test:electron-sqlite
npm run build
```

Si el cambio afecta la compatibilidad con Sites, ejecutar además:

```bash
npm run test:sites
```

Para flujos visuales o de integración:

```bash
npm run electron:preview:temp
```

Además:

- Agregá una prueba que falle antes del fix y pase después siempre que sea razonable.
- Probá casos favorables, errores, límites, doble clic, reintentos y reinicio cuando afecten operaciones críticas.
- Verificá que stock, movimientos, compras, ventas y pagos no se dupliquen.
- Para cambios fiscales, cubrí estados preparados, envío, timeout, incierto, consulta, rechazo, autorización, caída entre pasos, impresión fallida y reimpresión.
- Si no podés ejecutar una prueba, indicá cuál, por qué y qué evidencia alternativa existe. No la declares aprobada.
- Un build correcto no demuestra que el flujo funciona.

## 16. Definición de terminado

Una tarea queda terminada solamente cuando:

- el requisito está implementado sin romper decisiones confirmadas;
- el cambio fue releído y el diff fue revisado;
- las pruebas relevantes pasan;
- el build pasa;
- las operaciones críticas son atómicas e idempotentes cuando corresponde;
- no se tocaron datos reales ni se expusieron secretos;
- se verificó la experiencia visual cuando el cambio afecta UI;
- se documentaron limitaciones reales;
- se informó con claridad qué se modificó, qué se probó y qué quedó pendiente.

El informe final debe ser breve y contener:

1. Resultado alcanzado.
2. Archivos principales modificados.
3. Pruebas ejecutadas y resultados exactos.
4. Confirmación de protección de datos reales.
5. Limitaciones o próximos pasos concretos.

## 17. Comunicación con Fede

- Escribí en español claro y directo.
- Explicá primero el resultado y luego los detalles técnicos.
- Separá hechos verificados, hipótesis, recomendaciones y pendientes.
- Si Fede dice que no entendió, explicá nuevamente desde un nivel más básico y con un ejemplo concreto.
- No uses jerga innecesaria ni informes inflados.
- No repitas preguntas cuya respuesta ya exista en el repositorio, la conversación o la documentación.
- Admití y corregí errores propios de manera explícita.
- Nunca declares éxito si no existe evidencia suficiente.

## 18. Prioridad de instrucciones

En caso de conflicto, seguí este orden:

1. Instrucción directa y actual del usuario.
2. Seguridad de datos, fiscalidad y operaciones irreversibles.
3. Este `AGENTS.md`.
4. Documentación específica del módulo.
5. Convenciones existentes del código.

Si una instrucción actual contradice una protección importante, explicá el riesgo antes de actuar.
