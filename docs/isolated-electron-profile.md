# Perfil de prueba aislado

En un checkout de desarrollo de este proyecto:

```sh
npm run build
npm run electron:preview:isolated
```

Este comando ejecuta Electron con el comportamiento normal de repositorios SQLite y ajustes, incluyendo la recuperación de pendientes. No activa `isTemporaryTestMode`. La ventana y la interfaz muestran **Perfil de prueba aislado**.

El perfil predeterminado es un hijo directo de `os.tmpdir()` con nombre `fiambreria-fede-isolated-test-<hash del checkout>`. La consola informa la ubicación exacta. SQLite queda en `<perfil>/data/business.sqlite`; Chromium conserva allí también la sesión y el pendiente del renderer. Al cerrar solo se cierra SQLite: el perfil no se elimina. Volver a ejecutar el mismo comando desde el mismo checkout reutiliza el perfil y las existencias. La primera apertura carga exclusivamente fixtures `TEST-*`; las siguientes no reinician el stock.

Opcionalmente, en PowerShell se puede seleccionar otro perfil dedicado:

```powershell
$env:POS_FIAMBRERIA_ISOLATED_PROFILE = Join-Path ([System.IO.Path]::GetTempPath()) 'fiambreria-fede-isolated-test-stock-v1'
npm run electron:preview:isolated
```

La ruta debe ser absoluta, hija directa del directorio temporal y tener el prefijo indicado. Se rechazan enlaces simbólicos, junctions, archivos con enlaces duros, solapamientos con el perfil normal y directorios existentes sin la marca del mismo proyecto. No se copian perfiles ni bases normales. No hay comando de limpieza ni borrado automático; el sistema operativo puede limpiar su directorio temporal.

El modo requiere simultáneamente `--isolated-test-profile` y `POS_FIAMBRERIA_ISOLATED_MODE=1`; una solicitud incompleta, mezclada con modo temporal o en una aplicación empaquetada se rechaza antes de abrir SQLite. Usa el build local, ignorando cualquier URL de servidor de desarrollo.

El proceso principal bloquea autorización, consulta de recuperación fiscal e impresión, exportación a rutas externas, importación y restauración. La ventana bloquea solicitudes de red, permisos, navegación fuera del build local y ventanas nuevas. Los repositorios operativos y sus contratos no se sustituyen.

## Comprobación en Windows

1. Ejecutar el build y el comando aislado. Verificar el banner, la ruta temporal informada, los productos `TEST-*` y el ticket vacío.
2. Anotar stock y movimientos de un producto TEST. Registrar un ingreso, confirmar stock visible y SQLite; cerrar y volver a abrir con el mismo comando y ruta.
3. Verificar que el stock y el movimiento persisten. Probar egreso y doble clic; cada operación debe generar un solo movimiento.
4. Confirmar que las acciones externas están bloqueadas. No configurar credenciales, impresoras, ARCA ni servicios externos.

## Pérdida controlada de una respuesta de ajuste

Este comando usa exactamente el mismo perfil y SQLite que el comando aislado normal:

```powershell
npm run build
npm run electron:preview:isolated:drop-adjustment-response
```

El banner muestra **Perfil aislado — se perderá una respuesta de ajuste**. La primera respuesta exitosa de ajustes se sustituye por un error transitorio sanitizado, después de que el servicio normal confirme su transacción. Las solicitudes inválidas y los errores del servicio no consumen la falla. Se pierde solo una respuesta por ejecución, sin demoras, red ni aleatoriedad. El banner identifica el comando usado y permanece después de consumir la falla.

Procedimiento nativo en Windows:

1. Cerrar cualquier otra ventana de Electron del proyecto. Mantener el mismo checkout y, si se eligió `POS_FIAMBRERIA_ISOLATED_PROFILE`, el mismo valor para ambos comandos. No copiar ninguna base ni perfil real.
2. Abrir con el comando de pérdida. Usar solo productos `TEST-*` y anotar stock y movimientos anteriores. Si hay un pendiente previo, recuperarlo primero con el comando aislado normal: su recuperación también podría consumir la primera respuesta exitosa.
3. Registrar un ingreso de cantidad `2`. SQLite aumenta el stock en `2` y guarda un movimiento; el formulario muestra el error de confirmación, conserva su identificador y pendiente y mantiene el stock visible anterior. No volver a confirmar ni editar el ajuste para esta prueba.
4. Cerrar la ventana normalmente, sin borrar el perfil. Reabrir con `npm run electron:preview:isolated`, que no inyecta ninguna falla.
5. Esperar **Ajuste pendiente recuperado**. Verificar stock visible y SQLite: deben coincidir, con un solo movimiento para ese `id`. El pendiente se elimina tras la reconciliación.
6. Registrar otro ajuste sintético para comprobar que el comando normal confirma sin inyección. Si hubo movimientos posteriores al ajuste original, la recuperación debe mostrar el stock actual y no el `stockAfter` histórico.

La simulación requiere `--drop-adjustment-response` además de la activación aislada explícita. Se rechaza en modo normal, temporal, aplicación empaquetada o ruta insegura, antes de registrar el interceptor. No modifica el servicio, el contrato de ajustes ni la lógica productiva de React. Los bloqueos de efectos externos siguen activos.

El perfil no reemplaza una validación nativa en Windows. Las pruebas automatizadas comprueban el interceptor y la recuperación; no prueban por sí solas el cierre y la apertura de la ventana nativa.
