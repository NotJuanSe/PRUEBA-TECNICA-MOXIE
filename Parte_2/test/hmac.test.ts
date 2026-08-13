import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { isValidShopifyHmac, signPayload } from '../src/security/hmac.ts';

const SECRET = 'shpss_test_secret_no_real';
const PAYLOAD = JSON.stringify({
  id: 5678901234,
  current_total_price_set: {
    shop_money: { amount: '750.00', currency_code: 'USD' },
    presentment_money: { amount: '750.00', currency_code: 'USD' },
  },
  customer: { id: 1234567890 },
});

describe('isValidShopifyHmac', () => {
  test('acepta una firma generada con el mismo secreto y el mismo body', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');
    const signature = signPayload(raw, SECRET);

    assert.equal(isValidShopifyHmac(raw, signature, SECRET), true);
  });

  test('rechaza una firma generada con otro secreto', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');
    const signature = signPayload(raw, 'otro-secreto');

    assert.equal(isValidShopifyHmac(raw, signature, SECRET), false);
  });

  test('rechaza si el body fue alterado después de firmarse', () => {
    const original = Buffer.from(PAYLOAD, 'utf8');
    const signature = signPayload(original, SECRET);
    const tampered = Buffer.from(PAYLOAD.replace('750.00', '10.00'), 'utf8');

    assert.equal(isValidShopifyHmac(tampered, signature, SECRET), false);
  });

  test('rechaza cuando falta el header o viene vacío', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');

    assert.equal(isValidShopifyHmac(raw, undefined, SECRET), false);
    assert.equal(isValidShopifyHmac(raw, null, SECRET), false);
    assert.equal(isValidShopifyHmac(raw, '', SECRET), false);
  });

  test('rechaza un header con basura que no es base64 de 32 bytes', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');

    assert.equal(isValidShopifyHmac(raw, 'no-es-una-firma', SECRET), false);
    assert.equal(isValidShopifyHmac(raw, '@@@@@@', SECRET), false);
  });

  test('rechaza una firma válida en hex en vez de base64 (encoding equivocado)', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');
    const hexSignature = createHmac('sha256', SECRET).update(raw).digest('hex');

    assert.equal(isValidShopifyHmac(raw, hexSignature, SECRET), false);
  });

  test('rechaza si el raw body se perdió y llega un objeto ya parseado', () => {
    const signature = signPayload(Buffer.from(PAYLOAD, 'utf8'), SECRET);
    const parsed = JSON.parse(PAYLOAD) as unknown;

    assert.equal(isValidShopifyHmac(parsed as Buffer, signature, SECRET), false);
  });

  test('es sensible a diferencias que un re-stringify introduciría', () => {
    // Mismo objeto, distinta serialización: la firma del uno no vale para el otro.
    const raw = Buffer.from(PAYLOAD, 'utf8');
    const reStringified = Buffer.from(JSON.stringify(JSON.parse(PAYLOAD), null, 2), 'utf8');
    const signature = signPayload(raw, SECRET);

    assert.equal(isValidShopifyHmac(reStringified, signature, SECRET), false);
  });

  test('rechaza si no hay secreto configurado', () => {
    const raw = Buffer.from(PAYLOAD, 'utf8');
    const signature = signPayload(raw, SECRET);

    assert.equal(isValidShopifyHmac(raw, signature, ''), false);
  });

  test('firma correctamente payloads con caracteres multibyte', () => {
    const raw = Buffer.from(JSON.stringify({ note: 'Envío a Bogotá — piso 3° 😀' }), 'utf8');
    const signature = signPayload(raw, SECRET);

    assert.equal(isValidShopifyHmac(raw, signature, SECRET), true);
  });
});
