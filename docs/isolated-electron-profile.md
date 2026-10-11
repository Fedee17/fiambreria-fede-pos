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

Este cambio no agrega inyección de errores ni simulación de pérdida de respuesta. Esas situaciones no deben declararse verificadas si no se provocan de forma controlada. El perfil no puede reemplazar una validación nativa en Windows.
