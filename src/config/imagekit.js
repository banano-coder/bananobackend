require('dotenv').config();
const ImageKit = require('imagekit');

const hasCredentials = Boolean(
  process.env.IMAGEKIT_PUBLIC_KEY &&
  process.env.IMAGEKIT_PRIVATE_KEY &&
  process.env.IMAGEKIT_URL_ENDPOINT
);

let imagekit;

if (hasCredentials) {
  imagekit = new ImageKit({
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
    urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
  });
} else {
  // Inicialización con placeholders seguros para permitir que el servidor arranque sin fallar
  imagekit = new ImageKit({
    publicKey: 'placeholder_public_key',
    privateKey: 'placeholder_private_key',
    urlEndpoint: 'https://ik.imagekit.io/placeholder',
  });
}

console.log('🖼️ ImageKit Config Check:', {
  hasPublicKey: Boolean(process.env.IMAGEKIT_PUBLIC_KEY),
  hasPrivateKey: Boolean(process.env.IMAGEKIT_PRIVATE_KEY),
  hasUrlEndpoint: Boolean(process.env.IMAGEKIT_URL_ENDPOINT),
  status: hasCredentials ? 'Listo' : 'Pendiente de credenciales en .env'
});

module.exports = imagekit;
