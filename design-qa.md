# Design QA

- Resultado final: `passed`
- Referencia visual: `generated_images/exec-40ae63a5-f025-48ac-afb5-11f463eeb2c2.png` (opción 1 elegida)
- Captura implementada: `implementation-final.jpg`
- Comparación normalizada: `qa-comparison-final.jpg`
- Viewport verificado: 1363 × 936 px
- Estado verificado: Fede, venta #0002 activa, sin modal abierto

## Comparación visual

- Tipografía: Inter, jerarquía compacta y legible, consistente con la referencia.
- Color: base blanca, verdes sobrios y bordes grises suaves; sin gradientes.
- Espaciado: densidad baja, foco claro en escaneo, carrito, total y cobro.
- Iconografía: Phosphor Icons, con estilo uniforme y sin símbolos improvisados.
- Contenido: la implementación conserva la estructura esencial y adapta textos a las reglas reales del negocio.
- Diferencias intencionales: se eliminó información promocional o secundaria y se agregó guardado automático, etiqueta Cuora y recuperación de ventas.

## Iteraciones

1. Primera revisión: se detectó una superposición P2 entre el importe de la venta activa y la insignia “ACTUAL”.
2. Corrección: se reservó espacio horizontal dentro de la tarjeta activa.
3. Segunda revisión: sin problemas P0, P1 o P2 pendientes.

## Pruebas funcionales

- Cambio de dueño con un clic.
- Cambio y recuperación de ventas abiertas.
- Escaneo de código interno (`102`).
- Lectura de una etiqueta de balanza completamente sintética (`2999990002005`).
- Apertura del flujo de cobro.
- Crédito: recargo del 10 % aplicado solamente a la parte abonada con crédito.
- Pago combinado: descuento del 10 % aplicado solamente a efectivo + transferencia cuando esa suma supera $40.000.
- Consola de la aplicación: sin errores ni advertencias propios; los únicos mensajes observados pertenecen a una extensión del navegador de inspección.
