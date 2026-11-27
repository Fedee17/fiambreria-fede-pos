# POS web de prueba

La entrada web está en `/caja/`. El inicio de sesión usa Supabase Auth y el acceso se concede a cuentas registradas en `pos_private.staff`. La Caja registra únicamente ventas de prueba con productos `TEST-*`.

## Entorno local

1. Iniciá Docker y ejecutá `supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor` desde el repositorio. La API local usa el puerto 55431.
2. Creá una cuenta sintética y confirmada mediante la API administrativa de Supabase Auth **local**. Concedele acceso desde la conexión administrativa de esa base, usando su UUID:

   ```sql
   insert into pos_private.staff (user_id) values ('UUID_DEL_USUARIO_DE_PRUEBA');
   insert into public.pos_products (code, barcode, name, unit_type, price_cents, stock_milli) values
     ('TEST-001', 'TEST-BAR-01', 'TEST-Producto por unidad', 'unit', 480050, 1000),
     ('TEST-002', 'TEST-BAR-02', 'TEST-Producto por peso', 'kg', 380099, 1250);
   ```

3. Configurá `VITE_POS_SUPABASE_URL` y `VITE_POS_SUPABASE_KEY` en `.env.local` con la URL y la clave **publicable** de `supabase status`.
4. Ejecutá `npm ci` y `npm run dev -- --host 127.0.0.1 --port 5177 --strictPort`. Abrí <http://127.0.0.1:5177/caja/> e iniciá sesión con la cuenta de prueba.

Las confirmaciones inciertas se conservan en el almacenamiento de la pestaña y sobreviven a una recarga. El reintento usa el mismo identificador. Cerrando la pestaña o eliminando su almacenamiento se pierde la recuperación local del intento.

La venta de Caja web queda registrada como operación de prueba. La facturación fiscal, la impresión y la activación comercial requieren una integración autorizada.
