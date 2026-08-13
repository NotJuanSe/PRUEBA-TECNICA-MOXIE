import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Validación de la firma HMAC de los webhooks de Shopify.
 *
 * Shopify firma el **cuerpo crudo** del request (los bytes exactos que envió)
 * con el secreto del webhook, usando SHA-256, y manda el resultado en base64 en
 * el header `X-Shopify-Hmac-Sha256`.
 *
 * Dos detalles que hacen o rompen esta función:
 *
 * 1. Hay que firmar el Buffer original. Si el body pasó por `express.json()`,
 *    lo que queda es un objeto ya parseado; volver a serializarlo con
 *    `JSON.stringify` produce bytes distintos (orden de claves, escapes,
 *    espaciado) y la firma no coincide nunca. Por eso el router monta
 *    `express.raw()` y el parseo JSON ocurre *después* de validar.
 * 2. La comparación debe ser en tiempo constante. Un `===` sobre strings corta
 *    en el primer byte distinto y filtra, por diferencia de tiempos, cuántos
 *    bytes del prefijo eran correctos — suficiente para reconstruir una firma
 *    válida byte a byte.
 *
 * Esta función es pura y no depende de Express: por eso es trivial de testear.
 */
export function isValidShopifyHmac(
  rawBody: Buffer,
  hmacHeader: string | undefined | null,
  secret: string,
): boolean {
  // Sin header o sin secreto no hay nada que comparar: se rechaza.
  if (!hmacHeader || typeof hmacHeader !== 'string' || !secret) return false;

  // Un body no-Buffer significa que el raw body se perdió en el pipeline.
  // Es un bug de configuración, y ante la duda se rechaza.
  if (!Buffer.isBuffer(rawBody)) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest();

  let received: Buffer;
  try {
    received = Buffer.from(hmacHeader, 'base64');
  } catch {
    return false;
  }

  // `timingSafeEqual` lanza si los buffers difieren en longitud, así que el
  // chequeo previo es obligatorio. La longitud no es un secreto (siempre son 32
  // bytes en SHA-256), por lo que compararla directamente no filtra nada útil.
  if (received.length !== expected.length) return false;

  return timingSafeEqual(received, expected);
}

/**
 * Genera la firma de un payload. Solo se usa en tests y en el script de
 * simulación de webhooks; el servidor nunca firma nada.
 */
export function signPayload(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('base64');
}
