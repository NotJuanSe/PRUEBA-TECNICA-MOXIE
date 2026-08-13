import 'dotenv/config';
import { randomUUID } from 'node:crypto';

import { signPayload } from '../src/security/hmac.ts';

/**
 * Simula una entrega de `orders/create` de Shopify contra el servicio local.
 *
 * Sirve para probar los caminos que son incómodos de reproducir con órdenes
 * reales: firma inválida, duplicados, monedas distintas de USD, órdenes de
 * invitado. Firma el payload con el mismo secreto del `.env`, así que es
 * indistinguible de una entrega real desde el punto de vista del servidor.
 *
 * Uso:
 *   npm run webhook:sample -- --amount 750 --currency USD --customer 1234567890
 *   npm run webhook:sample -- --amount 750 --invalid-signature
 *   npm run webhook:sample -- --amount 750 --duplicate
 *   npm run webhook:sample -- --amount 2500000 --currency COP
 *   npm run webhook:sample -- --amount 750 --guest
 */

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || index === process.argv.length - 1) return fallback;
  return process.argv[index + 1];
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const secret = process.env.SHOPIFY_WEBHOOK_SECRET;
if (!secret) {
  console.error('Falta SHOPIFY_WEBHOOK_SECRET en el .env');
  process.exit(1);
}

const port = process.env.PORT ?? '3000';
const url = arg('url', `http://localhost:${port}/api/webhooks/orders-create`) as string;

const amount = arg('amount', '750') as string;
const currency = (arg('currency', 'USD') as string).toUpperCase();
const customerId = arg('customer', '1234567890') as string;
const orderId = Number(arg('order', String(Date.now()).slice(-10)));
const shopDomain = process.env.SHOPIFY_SHOP_DOMAIN ?? 'example.myshopify.com';

const money = { amount, currency_code: currency };

const payload = {
  id: orderId,
  admin_graphql_api_id: `gid://shopify/Order/${orderId}`,
  name: `#TEST${String(orderId).slice(-4)}`,
  currency,
  // Los dos money sets, tal como los manda Shopify: montos como string.
  current_total_price_set: { shop_money: money, presentment_money: money },
  total_price_set: { shop_money: money, presentment_money: money },
  current_total_price: amount,
  customer: flag('guest')
    ? null
    : {
        id: Number(customerId),
        admin_graphql_api_id: `gid://shopify/Customer/${customerId}`,
        email: 'cliente.prueba@example.com',
        tags: '',
      },
};

const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
const signature = flag('invalid-signature')
  ? signPayload(rawBody, 'secreto-equivocado')
  : signPayload(rawBody, secret);

const webhookId = randomUUID();

async function deliver(label: string): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Hmac-Sha256': signature,
      'X-Shopify-Topic': 'orders/create',
      'X-Shopify-Shop-Domain': shopDomain,
      'X-Shopify-Webhook-Id': webhookId,
      'X-Shopify-API-Version': process.env.SHOPIFY_API_VERSION ?? '2025-10',
    },
    body: rawBody,
  });

  const text = await response.text();
  console.log(`[${label}] ${response.status} ${response.statusText} → ${text}`);
}

console.log(
  `→ POST ${url}\n  orden ${orderId} · ${amount} ${currency} · ` +
    `${flag('guest') ? 'sin cliente' : `cliente ${customerId}`}` +
    `${flag('invalid-signature') ? ' · FIRMA INVÁLIDA (se espera 401)' : ''}`,
);

await deliver('entrega 1');
if (flag('duplicate')) {
  await deliver('entrega 2 (reintento con el mismo webhook-id)');
}
