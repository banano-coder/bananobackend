const { pool } = require('../db/pool');

async function migrate() {
  const client = await pool.connect();
  try {
    console.log('--- Iniciando Migración: Descuentos en Divisas y Productos de Regalo ---');
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE public.pedido
      ADD COLUMN IF NOT EXISTS descuento_pct NUMERIC(5, 2) DEFAULT 0.00,
      ADD COLUMN IF NOT EXISTS descuento_monto_usd NUMERIC(15, 2) DEFAULT 0.00;
    `);

    await client.query(`
      ALTER TABLE public.pedido_item
      ADD COLUMN IF NOT EXISTS es_regalo BOOLEAN DEFAULT false;
    `);

    await client.query(`
      ALTER TABLE public.gasto
      ADD COLUMN IF NOT EXISTS id_pedido INTEGER REFERENCES public.pedido(id_pedido) ON DELETE SET NULL;
    `);

    await client.query(`
      INSERT INTO public.categoria_gasto (nombre, descripcion, icono, color)
      SELECT 'Obsequios / Promociones', 'Costo de productos entregados gratuitamente como obsequio o muestra.', 'Gift', '#ec4899'
      WHERE NOT EXISTS (
        SELECT 1 FROM public.categoria_gasto WHERE nombre = 'Obsequios / Promociones' AND eliminado = false
      );
    `);

    await client.query('COMMIT');
    console.log('✅ Migración completada con éxito.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('❌ Error en migración:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
