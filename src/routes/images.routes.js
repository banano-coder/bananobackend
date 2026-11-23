const { Router } = require('express');
const path = require('path');
const multer = require('multer');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../middlewares/requireAuth');
const imagekit = require('../config/imagekit');

const router = Router();

// --- Multer: almacenamiento en memoria para enviar el buffer a ImageKit ---
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Formato no permitido. Solo se aceptan imágenes JPG, PNG, WEBP o GIF.'));
    }
  }
});

// --- Endpoints --------------------------------------------------------

/**
 * POST /api/products/:id/images
 * Sube imagen a ImageKit y la registra en BD.
 * Body form-data: field "image" (file)
 */
router.post('/products/:id/images',
  upload.single('image'),
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const idProd = parseInt(req.params.id, 10);
      if (!Number.isInteger(idProd) || idProd <= 0) return res.status(400).json({ message: 'id inválido' });
      if (!req.file) return res.status(400).json({ message: 'Archivo "image" requerido' });

      if (!process.env.IMAGEKIT_PRIVATE_KEY || !process.env.IMAGEKIT_PUBLIC_KEY || !process.env.IMAGEKIT_URL_ENDPOINT) {
        return res.status(500).json({
          message: 'ImageKit no está configurado. Por favor define IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY y IMAGEKIT_URL_ENDPOINT en el archivo .env'
        });
      }

      // Support for optional variant association
      let idVariante = req.body.id_variante_producto ? parseInt(req.body.id_variante_producto, 10) : null;
      if (idVariante && isNaN(idVariante)) idVariante = null;

      // Subir archivo a ImageKit
      const fileExt = path.extname(req.file.originalname) || '.jpg';
      const safeBaseName = path.parse(req.file.originalname).name.replace(/[^a-zA-Z0-9_-]/g, '_');
      const uniqueFileName = `p${idProd}_${Date.now()}_${safeBaseName}${fileExt}`;

      const uploadResponse = await imagekit.upload({
        file: req.file.buffer,
        fileName: uniqueFileName,
        folder: '/banano_products'
      });

      const url = uploadResponse.url;

      await client.query('BEGIN');

      // ¿Ya hay principal para este producto?
      const { rows: rp } = await client.query(
        `SELECT 1 FROM public.imagen_producto WHERE id_producto = $1 AND es_principal = true AND activo = true LIMIT 1`,
        [idProd]
      );
      const esPrincipal = rp.length === 0;

      const { rows } = await client.query(
        `INSERT INTO public.imagen_producto (id_producto, id_variante_producto, url, es_principal, activo)
         VALUES ($1, $2, $3, $4, true)
         RETURNING id_imagen_producto, id_producto, id_variante_producto, url, es_principal, activo`,
        [idProd, idVariante, url, esPrincipal]
      );

      await client.query('COMMIT');
      res.status(201).json({ message: 'Imagen subida', image: rows[0] });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      next(err);
    } finally { client.release(); }
  }
);

/**
 * GET /api/products/:id/images
 */
router.get('/products/:id/images',
  async (req, res, next) => {
    try {
      const idProd = parseInt(req.params.id, 10);
      if (!Number.isInteger(idProd) || idProd <= 0) return res.status(400).json({ message: 'id inválido' });

      const { rows } = await pool.query(
        `SELECT id_imagen_producto, id_producto, id_variante_producto, url, es_principal, activo
           FROM public.imagen_producto
          WHERE id_producto = $1 AND activo = true
          ORDER BY es_principal DESC, id_variante_producto NULLS FIRST, id_imagen_producto`,
        [idProd]
      );
      res.json({ data: rows });
    } catch (err) { next(err); }
  }
);

/**
 * PATCH /api/products/:id/images/:imgId/principal
 */
router.patch('/products/:id/images/:imgId/principal',
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const idProd = parseInt(req.params.id, 10);
      const idImg  = parseInt(req.params.imgId, 10);
      if (!idProd || !idImg) return res.status(400).json({ message: 'ids inválidos' });

      await client.query('BEGIN');

      const { rows: chk } = await client.query(
        `SELECT id_imagen_producto FROM public.imagen_producto WHERE id_imagen_producto=$1 AND id_producto=$2 AND activo=true`,
        [idImg, idProd]
      );
      if (!chk.length) { 
        await client.query('ROLLBACK'); 
        return res.status(404).json({ message: 'Imagen no encontrada/activa' }); 
      }

      await client.query(
        `UPDATE public.imagen_producto SET es_principal=false WHERE id_producto=$1`,
        [idProd]
      );
      await client.query(
        `UPDATE public.imagen_producto SET es_principal=true WHERE id_imagen_producto=$1`,
        [idImg]
      );

      await client.query('COMMIT');
      res.json({ message: 'Imagen establecida como principal' });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      next(err);
    } finally { client.release(); }
  }
);

/**
 * DELETE /api/products/:id/images/:imgId
 */
router.delete('/products/:id/images/:imgId',
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const idProd = parseInt(req.params.id, 10);
      const idImg  = parseInt(req.params.imgId, 10);
      if (!idProd || !idImg) return res.status(400).json({ message: 'ids inválidos' });

      await client.query('BEGIN');

      const { rows } = await client.query(
        `DELETE FROM public.imagen_producto
          WHERE id_imagen_producto=$1 AND id_producto=$2
          RETURNING url`,
        [idImg, idProd]
      );
      if (!rows.length) { 
        await client.query('ROLLBACK'); 
        return res.status(404).json({ message: 'Imagen no encontrada' }); 
      }

      await client.query('COMMIT');

      // Intentar borrar de ImageKit si la URL pertenece a ImageKit
      try {
        const url = rows[0].url;
        if (url && url.includes('imagekit.io') && process.env.IMAGEKIT_PRIVATE_KEY) {
          const fileName = url.split('/').pop().split('?')[0];
          const files = await imagekit.listFiles({
            searchQuery: `name = "${fileName}"`
          });
          if (files && files.length > 0 && files[0].fileId) {
            await imagekit.deleteFile(files[0].fileId);
          }
        }
      } catch (e) {
        console.error("Error al eliminar imagen de ImageKit:", e.message);
      }

      res.json({ message: 'Imagen eliminada permanentemente' });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      next(err);
    } finally { client.release(); }
  }
);

module.exports = router;
