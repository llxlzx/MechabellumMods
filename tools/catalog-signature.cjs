const { createPrivateKey, createPublicKey, sign, verify } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const { spkiBase64 } = require('./catalog-public-key.json');

const protocol = 'mmm-mod-catalog-v1';
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const productionKey = createPublicKey({ key: Buffer.from(spkiBase64, 'base64'), format: 'der', type: 'spki' });
const decoder = new TextDecoder('utf-8', { fatal: true });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateCatalog(catalog) {
  if (!object(catalog) || Object.hasOwn(catalog, 'catalogSigned') || !Array.isArray(catalog.mods)
      || catalog.mods.length > 1000 || typeof catalog.updatedAt !== 'string'
      || !Number.isFinite(Date.parse(catalog.updatedAt))) throw Error('invalid_catalog');
  const ids = new Set();
  for (const mod of catalog.mods) {
    if (!object(mod) || typeof mod.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(mod.id)
        || ids.has(mod.id) || typeof mod.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(mod.sha256))
      throw Error('invalid_catalog');
    ids.add(mod.id);
  }
}

function parse(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_CATALOG_BYTES)
    throw Error('invalid_catalog');
  const document = JSON.parse(decoder.decode(bytes));
  if (!object(document)) throw Error('invalid_catalog');
  return document;
}

function verifyCatalog(bytes, key = productionKey) {
  const { catalogSigned, ...publicCatalog } = parse(bytes);
  if (!object(catalogSigned) || typeof catalogSigned.payload !== 'string' || typeof catalogSigned.signature !== 'string'
      || catalogSigned.signature.length !== 88) throw Error('invalid_catalog_signature');
  const payload = Buffer.from(catalogSigned.payload, 'base64');
  const signature = Buffer.from(catalogSigned.signature, 'base64');
  if (signature.length !== 64 || payload.toString('base64') !== catalogSigned.payload
      || signature.toString('base64') !== catalogSigned.signature
      || !verify('sha256', payload, { key, dsaEncoding: 'ieee-p1363' }, signature))
    throw Error('invalid_catalog_signature');
  const { format, catalog } = parse(payload);
  if (format !== protocol || !isDeepStrictEqual(catalog, publicCatalog)) throw Error('invalid_catalog_signature');
  validateCatalog(catalog);
  return catalog;
}

function signCatalog(input, privateKey, publicKey = productionKey) {
  const catalog = parse(input);
  validateCatalog(catalog);
  if (!createPublicKey(privateKey).equals(publicKey) || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw Error('catalog_signing_key_mismatch');
  const payload = Buffer.from(JSON.stringify({ format: protocol, catalog }));
  const envelope = { payload: payload.toString('base64'),
    signature: sign('sha256', payload, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') };
  const bytes = Buffer.from(JSON.stringify({ ...catalog, catalogSigned: envelope }, null, 2) + '\n');
  verifyCatalog(bytes, publicKey);
  return bytes;
}

if (require.main === module) {
  try {
    const input = readFileSync(0);
    if (process.argv[2] === '--verify') {
      verifyCatalog(input);
    } else if (process.argv[2] === '--sign' && process.env.AUTHOR_CATALOG_SIGNING_KEY) {
      const key = createPrivateKey({ key: Buffer.from(process.env.AUTHOR_CATALOG_SIGNING_KEY, 'base64'),
        type: 'pkcs8', format: 'der' });
      process.stdout.write(signCatalog(input, key));
    } else throw Error('catalog_signing_configuration');
  } catch {
    console.error('Catalog signature could not be confirmed');
    process.exitCode = 1;
  }
}

module.exports = { signCatalog, verifyCatalog, MAX_CATALOG_BYTES };
