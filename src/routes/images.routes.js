const { Router } = require('express');
const path = require('path');
const multer = require('multer');
const { PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../middlewares/requireAuth');
const { r2Client, bucketName, publicUrl: r2PublicUrl, hasUploadCredentials } = require('../config/r2');

const router = Router();

// --- Multer: almacenamiento en memoria para enviar el buffer a Cloudflare R2 ---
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

const isValidHttpUrl = (value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

// --- Endpoints --------------------------------------------------------

/**
 * POST /api/products/:id/images
 * Sube imagen a Cloudflare R2 o registra una URL directa (ej. https://*.r2.dev/...) en BD.
 * Body form-data: field "image" (file) | JSON/form-data: field "url" (string)
 */
router.post('/products/:id/images',
  upload.single('image'),
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const idProd = parseInt(req.params.id, 10);
      if (!Number.isInteger(idProd) || idProd <= 0) return res.status(400).json({ message: 'id inválido' });

      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!req.file && !rawUrl) {
        return res.status(400).json({ message: 'Archivo "image" o campo "url" requerido' });
      }

      // Support for optional variant association
      let idVariante = req.body?.id_variante_producto ? parseInt(req.body.id_variante_producto, 10) : null;
      if (idVariante && isNaN(idVariante)) idVariante = null;

      let url;

      if (req.file) {
        if (!hasUploadCredentials || !r2Client) {
          return res.status(500).json({
            message: 'Cloudflare R2 no está configurado para subir archivos directamente. Define R2_ACCOUNT_ID (o R2_ENDPOINT), R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY y R2_BUCKET_NAME en el archivo .env, o envía directamente el campo "url".'
          });
        }

        const fileExt = path.extname(req.file.originalname) || '.jpg';
        const safeBaseName = path.parse(req.file.originalname).name.replace(/[^a-zA-Z0-9_-]/g, '_');
        const objectKey = `banano_products/p${idProd}_${Date.now()}_${safeBaseName}${fileExt}`;

        await r2Client.send(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: objectKey,
            Body: req.file.buffer,
            ContentType: req.file.mimetype,
          })
        );

        url = `${r2PublicUrl}/${objectKey}`;
      } else {
        if (!isValidHttpUrl(rawUrl)) {
          return res.status(400).json({ message: 'La URL de la imagen no es válida' });
        }
        url = rawUrl;
      }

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
      res.status(201).json({ message: 'Imagen registrada', image: rows[0] });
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

      // Intentar borrar de Cloudflare R2 si la URL pertenece a R2 y hay credenciales S3 configuradas
      try {
        const url = rows[0].url;
        const isR2Url = Boolean(url && (url.startsWith(r2PublicUrl) || url.includes('.r2.dev')));
        if (isR2Url && hasUploadCredentials && r2Client) {
          const parsedUrl = new URL(url);
          const objectKey = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ''));
          if (objectKey) {
            await r2Client.send(
              new DeleteObjectCommand({
                Bucket: bucketName,
                Key: objectKey,
              })
            );
          }
        }
      } catch (e) {
        console.error('Error al eliminar imagen de Cloudflare R2:', e.message);
      }

      res.json({ message: 'Imagen eliminada permanentemente' });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      next(err);
    } finally { client.release(); }
  }
);

module.exports = router;
