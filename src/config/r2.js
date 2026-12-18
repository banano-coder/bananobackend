require('dotenv').config();
const { S3Client } = require('@aws-sdk/client-s3');

const endpoint =
  process.env.R2_ENDPOINT ||
  (process.env.R2_ACCOUNT_ID ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');

const publicUrl = (
  process.env.R2_PUBLIC_URL ||
  'https://pub-a35af1c0dd6b4c369f3bc2afa6bce39e.r2.dev'
).replace(/\/+$/, '');

const bucketName = process.env.R2_BUCKET_NAME || '';

const hasUploadCredentials = Boolean(
  endpoint &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY &&
  bucketName
);

const r2Client = hasUploadCredentials
  ? new S3Client({
      region: 'auto',
      endpoint,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    })
  : null;

console.log('☁️ Cloudflare R2 Config Check:', {
  hasEndpoint: Boolean(endpoint),
  hasAccessKeyId: Boolean(process.env.R2_ACCESS_KEY_ID),
  hasSecretAccessKey: Boolean(process.env.R2_SECRET_ACCESS_KEY),
  hasBucketName: Boolean(bucketName),
  publicUrl,
  status: hasUploadCredentials ? 'Listo para subida directa' : 'Modo solo URLs (faltan credenciales S3 para subir archivos)'
});

module.exports = {
  r2Client,
  bucketName,
  publicUrl,
  hasUploadCredentials,
};
