import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseOrderPayload, qualifiesForVip, OrderParseError } from '../src/domain/order.js';
import { parseMoneyAmount, convertToUsd, MoneyParseError } from '../src/domain/money.js';
import type { ShopifyOrderPayload } from '../src/domain/types.js';

const RATES = { COP: 0.00025, EUR: 1.1 };

function money(amount: string, currency = 'USD') {
  return { amount, currency_code: currency };
}

function order(overrides: Partial<ShopifyOrderPayload> = {}): ShopifyOrderPayload {
  return {
    id: 5678901234,
    name: '#1001',
    currency: 'USD',
    current_total_price_set: {
      shop_money: money('750.00'),
      presentment_money: money('750.00'),
    },
    customer: { id: 1234567890, email: 'a@b.com', tags: '' },
    ...overrides,
  };
}

describe('parseMoneyAmount', () => {
  test('castea strings de Shopify a número', () => {
    assert.equal(parseMoneyAmount('750.00'), 750);
    assert.equal(parseMoneyAmount('0.00'), 0);
    assert.equal(parseMoneyAmount(1200.5), 1200.5);
  });

  test('rechaza basura en vez de truncarla silenciosamente como parseFloat', () => {
    assert.equal(parseMoneyAmount('750abc'), null);
    assert.equal(parseMoneyAmount(''), null);
    assert.equal(parseMoneyAmount('   '), null);
    assert.equal(parseMoneyAmount(null), null);
    assert.equal(parseMoneyAmount(undefined), null);
    assert.equal(parseMoneyAmount('-10.00'), null);
    assert.equal(parseMoneyAmount(Number.NaN), null);
  });
});

describe('convertToUsd', () => {
  test('deja los montos en USD intactos', () => {
    assert.equal(convertToUsd(750, 'USD', RATES), 750);
  });

  test('convierte usando la tasa configurada y redondea a centavos', () => {
    assert.equal(convertToUsd(2_500_000, 'COP', RATES), 625);
    assert.equal(convertToUsd(600, 'EUR', RATES), 660);
  });

  test('lanza en vez de asumir paridad 1:1 cuando no hay tasa', () => {
    assert.throws(() => convertToUsd(600, 'JPY', RATES), MoneyParseError);
  });
});

describe('parseOrderPayload', () => {
  test('prefiere current_total_price_set sobre total_price_set', () => {
    const parsed = parseOrderPayload(
      order({
        current_total_price_set: { presentment_money: money('300.00') },
        total_price_set: { presentment_money: money('900.00') },
      }),
      RATES,
    );

    assert.equal(parsed.totalUsd, 300);
    assert.equal(parsed.amountSource, 'current_total_price_set.presentment_money');
  });

  test('prefiere el money set que ya viene en USD antes que convertir', () => {
    const parsed = parseOrderPayload(
      order({
        current_total_price_set: {
          shop_money: money('600.00', 'USD'),
          presentment_money: money('2400000.00', 'COP'),
        },
      }),
      RATES,
    );

    assert.equal(parsed.totalUsd, 600);
    assert.equal(parsed.amountSource, 'current_total_price_set.shop_money');
  });

  test('convierte a USD cuando ningún money set está en USD', () => {
    const parsed = parseOrderPayload(
      order({
        currency: 'COP',
        current_total_price_set: {
          shop_money: money('2400000.00', 'COP'),
          presentment_money: money('2400000.00', 'COP'),
        },
      }),
      RATES,
    );

    assert.equal(parsed.totalUsd, 600);
    assert.equal(parsed.originalCurrency, 'COP');
  });

  test('cae a los campos planos si no hay money sets', () => {
    const parsed = parseOrderPayload(
      {
        id: 42,
        currency: 'USD',
        current_total_price: '520.00',
        customer: { id: 7 },
      },
      RATES,
    );

    assert.equal(parsed.totalUsd, 520);
  });

  test('construye el GID del cliente cuando el payload no lo trae', () => {
    const parsed = parseOrderPayload(order({ customer: { id: 1234567890 } }), RATES);
    assert.equal(parsed.customer?.gid, 'gid://shopify/Customer/1234567890');
  });

  test('respeta el admin_graphql_api_id cuando viene en el payload', () => {
    const parsed = parseOrderPayload(
      order({ customer: { id: 1, admin_graphql_api_id: 'gid://shopify/Customer/999' } }),
      RATES,
    );
    assert.equal(parsed.customer?.gid, 'gid://shopify/Customer/999');
  });

  test('devuelve customer null en órdenes de invitado', () => {
    const parsed = parseOrderPayload(order({ customer: null }), RATES);
    assert.equal(parsed.customer, null);
  });

  test('parsea la lista de tags que Shopify manda como string separado por comas', () => {
    const parsed = parseOrderPayload(
      order({ customer: { id: 1, tags: 'wholesale, VIP-Customer , newsletter' } }),
      RATES,
    );
    assert.deepEqual(parsed.customer?.tags, ['wholesale', 'VIP-Customer', 'newsletter']);
  });

  test('rechaza payloads sin id o sin monto utilizable', () => {
    assert.throws(() => parseOrderPayload(order({ id: null }), RATES), OrderParseError);
    assert.throws(
      () =>
        parseOrderPayload(
          {
            id: 1,
            current_total_price_set: null,
            total_price_set: null,
            current_total_price: null,
            total_price: null,
          },
          RATES,
        ),
      OrderParseError,
    );
  });
});

describe('qualifiesForVip', () => {
  const withTotal = (totalUsd: number) => ({ ...parseOrderPayload(order(), RATES), totalUsd });

  test('el umbral es estricto: 500 exactos no califica', () => {
    assert.equal(qualifiesForVip(withTotal(500), 500), false);
    assert.equal(qualifiesForVip(withTotal(500.01), 500), true);
  });

  test('no compara strings: 1000 supera el umbral y 60 no', () => {
    // Como strings, "1000.00" < "500" y "60.00" > "500" lexicográficamente.
    assert.equal(qualifiesForVip(withTotal(1000), 500), true);
    assert.equal(qualifiesForVip(withTotal(60), 500), false);
  });
});
