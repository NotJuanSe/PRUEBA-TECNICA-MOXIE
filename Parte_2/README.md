# Parte 2 — Microservicio de Webhooks (Backend & Integraciones)

Servicio en Node.js + TypeScript que escucha el webhook `orders/create` de Shopify, valida la firma HMAC contra el raw body y, si la orden supera los **$500 USD**, agrega el tag `VIP-Customer` al cliente vía Admin API GraphQL.

---

## Cómo correrlo

Requiere Node 20.11+.

```bash
cd Parte_2 && npm install
```

Copia `.env.example` a `.env` y complétalo:


| Variable                       | De dónde sale                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SHOPIFY_WEBHOOK_SECRET`       | La *signature* que Shopify muestra al crear el webhook manualmente en **Settings → Notifications → Webhooks**. Si el webhook lo registra una app, es el *API secret key* de la app. |
| `SHOPIFY_SHOP_DOMAIN`          | `tu-tienda.myshopify.com`                                                                                                                                                           |
| `SHOPIFY_ADMIN_ACCESS_TOKEN`   | Token de la custom app (`shpat_…`). Scopes: `read_customers`, `write_customers`, `read_orders`.                                                                                     |
| `SHOPIFY_API_VERSION`          | Versión de la Admin API, ej. `2026-07`.                                                                                                                                             |
| `VIP_THRESHOLD_USD`, `VIP_TAG` | Reglas de negocio, configurables sin tocar código.                                                                                                                                  |
| `FX_RATES_TO_USD`              | Tasas para convertir órdenes que no vengan en USD.                                                                                                                                  |


```bash
npm run dev
```

Verifica que arrancó:

```bash
curl http://localhost:3000/health
```



### Exponerlo y registrar el webhook

```bash
ngrok http 3000
```

En el admin de Shopify → **Settings → Notifications → Webhooks → Create webhook**:

- **Event:** `Order creation`
- **Format:** JSON
- **URL:** `https://<tu-subdominio>.ngrok-free.app/api/webhooks/orders-create`

Shopify muestra la *signature* del webhook al crearlo: ese es el valor de `SHOPIFY_WEBHOOK_SECRET`. Reinicia el servidor después de cambiarlo (el `.env` se lee una sola vez, al arrancar).

### Probar sin crear órdenes reales

`scripts/send-test-webhook.ts` firma un payload con el mismo secreto del `.env`, así que para el servidor es indistinguible de una entrega real de Shopify:

```bash
npm run webhook:sample -- --amount 750 --customer 1234567890
```

```bash
npm run webhook:sample -- --amount 750 --invalid-signature
```

```bash
npm run webhook:sample -- --amount 2400000 --currency COP --customer 1234567890
```

```bash
npm run webhook:sample -- --amount 750 --duplicate
```

```bash
npm test
```

---



## Arquitectura

```
POST /api/webhooks/orders-create
      │
      ├─ express.raw()          Buffer intacto — sin esto no hay HMAC posible
      ├─ verifyShopifyWebhook   firma inválida → 401, sin excepciones
      ├─ JSON.parse             recién ahora, con el body ya verificado
      ├─ IdempotencyStore       duplicado → 200 "duplicate-ignored"
      ├─ JobQueue.enqueue
      └─ 200 "accepted"         ← en milisegundos, sin esperar a Shopify
                │
                ▼  (asíncrono, fuera del ciclo request/response)
         processOrderCreated
                ├─ parseOrderPayload   money set → número → USD
                ├─ qualifiesForVip     totalUsd > 500
                └─ ensureCustomerTag   query tags → tagsAdd (con backoff)
```

```
src/
├─ config/env.ts          Config validada al boot; falla temprano si falta un secreto
├─ security/hmac.ts       Validación HMAC — pura, sin Express, testeable
├─ http/
│  ├─ verifyWebhook.ts    Middleware que corta con 401
│  └─ ordersCreateRoute.ts Handler: valida, deduplica, encola, responde
├─ domain/
│  ├─ money.ts            Casteo de montos y conversión a USD
│  ├─ order.ts            Normalización del payload + regla del umbral
│  └─ types.ts            Subconjunto tipado del payload de Shopify
├─ processing/
│  ├─ idempotency.ts      Registro de webhooks vistos, con TTL
│  └─ queue.ts            Cola en proceso, concurrencia limitada y reintentos
├─ shopify/
│  ├─ adminClient.ts      GraphQL con backoff, 429 y THROTTLED por costo
│  └─ customerTags.ts     tagsAdd + lectura previa de tags
└─ services/vipCustomer.ts  El caso de uso, sin saber de HTTP ni de GraphQL
```

Cada capa tiene una sola razón para cambiar: el transporte HTTP no sabe de reglas de negocio, la regla de negocio no sabe de GraphQL, y la validación HMAC no sabe de Express (por eso es trivial de testear).

---



## Decisiones técnicas



### Seguridad: el raw body es el punto crítico

`express.json()` **no** está montado a nivel de app, sólo `express.raw()` en la ruta del webhook. Shopify firma los bytes exactos que envió; si el body pasa por el parser JSON, lo que queda es un objeto, y volver a serializarlo con `JSON.stringify` produce bytes distintos (orden de claves, escapes, espaciado). La firma no coincidiría nunca — o peor, coincidiría a veces, que es el bug difícil.

Tres detalles más:

- **Comparación en tiempo constante** con `timingSafeEqual`. Un `===` sobre strings corta en el primer byte distinto: la diferencia de tiempos revela cuántos bytes del prefijo eran correctos, y con eso se reconstruye una firma válida byte a byte.
- **Todos los rechazos devuelven el mismo 401 genérico.** Distinguir "falta el header" de "firma incorrecta" en la respuesta le regala información a quien esté sondeando el endpoint. El detalle queda en los logs del servidor.
- **Chequeo de** `X-Shopify-Shop-Domain` contra la tienda configurada, como defensa secundaria.



### Moneda: no comparar strings

El total llega como string (`"750.00"`) y no siempre en USD. Comparar `"750.00" > "500"` es una comparación lexicográfica: daría **falso** para `"1000.00"` (porque `"1" < "5"`) y **verdadero** para `"60.00"`. Ambos casos están cubiertos por tests.

El flujo es: `current_total_price_set` (el total *actual*, que refleja ediciones de la orden) → si alguno de los dos money sets ya viene en USD se usa ese valor exacto de Shopify → si ninguno lo está, se convierte desde `presentment_money`, que es lo que el cliente realmente pagó. `total_price_set` y los campos planos quedan como respaldo.

Si no hay tasa configurada para la moneda, **se lanza en vez de asumir paridad 1:1**: asumir 1:1 marcaría como VIP a un cliente que pagó 600.000 COP (~$150).

El umbral es **estricto** (`> 500`): "supera los $500" excluye una orden de exactamente $500.

### Responder rápido, procesar después

Shopify corta la entrega a los ~5 segundos. La llamada a la Admin API, con sus reintentos y esperas por throttling, puede tardar más. Si la lógica corriera dentro del handler, un pico de carga produciría timeouts, Shopify marcaría la entrega como fallida y la reintentaría **aunque el tag ya se hubiera aplicado**.

Por eso el handler sólo valida, deduplica y encola. La cola limita la concurrencia (4 jobs): sin ese límite, un pico de 200 órdenes dispara 200 requests simultáneos a la Admin API y convierte un pico de tráfico en una tormenta de 429.

### Idempotencia

Shopify garantiza **at-least-once, no exactly-once**: reintenta hasta 8 veces durante ~48h si no recibe un 2xx a tiempo, y una entrega que respondió tarde puede repetirse aunque se haya procesado bien.

La clave es `X-Shopify-Webhook-Id`, con fallback a `order:<id>` — que además cubre dos entregas *distintas* del mismo pedido. Un duplicado responde **200**, no 4xx: un error haría que Shopify siguiera reintentando un evento ya resuelto.

Detalle que importa: si un job se abandona por un fallo **transitorio**, la clave se **libera**. Así el siguiente reintento de Shopify sí se procesa, en vez de descartarse como duplicado y perder la orden para siempre.

### Rate limits de la Admin API

La Admin API GraphQL no limita por número de requests sino por **costo**: un bucket de puntos que se rellena a `restoreRate` por segundo. Cuando un query excede lo disponible, Shopify responde **HTTP 200** con `errors[].extensions.code === 'THROTTLED'` — un 200 que en realidad es un fallo. El cliente inspecciona el body, no sólo el status, y calcula la espera a partir del `throttleStatus` real que viene en la respuesta, en vez de dormir un tiempo arbitrario.

- `THROTTLED` → espera lo que tarde el bucket en recuperar el costo del query.
- `429` → respeta `Retry-After`; si no viene, backoff exponencial con jitter.
- `5xx` / red / timeout → backoff exponencial con jitter.
- `401` / `403` / `4xx` → error **permanente**, no se reintenta. Reintentar un token inválido sólo gasta cuota y llena los logs de ruido.



### `tagsAdd`, no `customerUpdate`

`tagsAdd` es **aditivo**. Mandar `tags` en `customerUpdate` reemplaza la lista completa: borraría los tags que pusieron marketing, soporte o cualquier otra integración. Es la diferencia entre un PATCH y un PUT ciego sobre datos compartidos.

Antes de escribir se leen los tags actuales. No es por corrección (`tagsAdd` ya es idempotente del lado de Shopify) sino por cuota: la mayoría de clientes VIP recurrentes ya están etiquetados, y una lectura cuesta 1 punto contra los 10 de la mutation. Además deja en los logs la distinción entre "ya era VIP" y "lo acabamos de marcar".

---



## Tests

26 tests con el runner nativo de Node (`node:test`), sin framework externo.

`test/hmac.test.ts` — 10 tests de la validación de firma: firma válida, secreto equivocado, body alterado después de firmarse, header ausente/vacío/basura, firma en hex en vez de base64, payloads con caracteres multibyte, y los dos casos que representan el bug clásico: **que el raw body se haya perdido en un parseo previo** y **que un re-**`stringify` **cambie los bytes**.

`test/order.test.ts` — 16 tests de moneda y regla de negocio: casteo que rechaza basura en vez de truncarla como `parseFloat`, preferencia entre money sets, conversión desde COP/EUR, fallo explícito sin tasa configurada, GID del cliente, órdenes de invitado, y las dos comparaciones lexicográficas que fallarían si se compararan strings.

### Verificación end-to-end

**Con una entrega real de Shopify**, vía Cloudflare Tunnel y webhook de `Order creation` registrado manualmente en el admin: orden `#1001` de 600.00 USD → HMAC validado contra la firma real de Shopify → `200 accepted` → tag aplicado. Confirmado consultando el cliente por GraphQL:

```json
{ "name": "#1001",
  "currentTotalPriceSet": { "presentmentMoney": { "amount": "600.0", "currencyCode": "USD" } },
  "customer": { "displayName": "Juan Betancur Quintero", "tags": ["VIP-Customer"] } }
```

Que la firma valide contra los **bytes reales que envía Shopify** —y no sólo contra un payload firmado por el script de prueba— es lo que demuestra que el manejo del raw body es correcto: cualquier parseo intermedio lo habría roto justo aquí.

**Con el simulador**, para los caminos incómodos de reproducir con órdenes reales (tienda de desarrollo, Admin API `2026-07`): firma inválida → **401**; orden de 300 USD → **sin acción ni llamada a la Admin API**; orden de **2.400.000 COP** convertida a 600 USD → **tag aplicado**; reenvío con el mismo `webhook-id` → `duplicate-ignored`; reenvío con id nuevo sobre un cliente ya etiquetado → `already-tagged`, sin escritura redundante.

---



## Checklist contra el enunciado

**Obligatorios: 5/5**

- [x] Servidor local en Node.js con Express
- [x] Endpoint `POST /api/webhooks/orders-create` expuesto por túnel
- [x] Webhook de `Order creation` configurado manualmente en la tienda
- [x] HMAC validado con el raw body, **401** ante cualquier fallo
- [x] Tag `VIP-Customer` vía Admin API GraphQL si el total supera $500 USD

**Deseables: 6/6**

- [x] Idempotencia por `X-Shopify-Webhook-Id` con fallback al id de la orden
- [x] 200 inmediato + procesamiento asíncrono en cola
- [x] Moneda: `current_total_price_set` / presentment money, casteo y conversión a USD
- [x] Errores y rate limits: `THROTTLED` por costo, `Retry-After`, backoff con jitter, logs estructurados
- [x] Tests unitarios de la validación HMAC (10, más 16 de la lógica de moneda)
- [x] Secretos en variables de entorno, `.env` fuera del repo, `.env.example` completo

---



## Preguntas de reflexión



### ¿Qué harías distinto en producción con alto volumen de órdenes?

Lo primero que cambiaría es **sacar el estado del proceso**. La cola y el registro de idempotencia viven en memoria: sirven para un proceso único, pero con dos instancias detrás de un balanceador cada una tiene su propio `Map` y el mismo webhook puede procesarse dos veces. Y si el proceso muere entre el `200` y el `tagsAdd`, ese trabajo se pierde en silencio — Shopify ya recibió su 200 y nunca lo reintentará. En producción el handler haría exactamente una cosa: validar la firma, escribir el evento crudo en una cola durable (SQS, Redis Streams, Postgres con `SKIP LOCKED`) y responder. Los workers serían procesos aparte, escalables por separado, con la clave de idempotencia en Redis con TTL en vez de en un `Map`.

Segundo, **el tagging no debería ser una escritura por orden**. Con alto volumen, N órdenes VIP son 2N requests a una API con cuota. Agruparía por cliente en ventanas de unos segundos y usaría `bulkOperationRunMutation`, que es justamente para esto.

Tercero, **observabilidad**. Hoy hay logs estructurados en stdout, que es lo correcto para una prueba, pero no responden "¿cuántos webhooks fallaron esta hora?". Métricas de latencia del handler, profundidad de la cola, tasa de throttling y conteo de DLQ, con alerta sobre esta última.

### ¿Cómo escalarías y harías más resiliente el procesamiento?

La resiliencia depende de una idea: **el ack y el trabajo son dos cosas distintas**. El 200 debe significar "recibí y persistí el evento", no "terminé". Con eso, escalar es horizontal: N workers consumiendo de la misma cola, con la clave de idempotencia compartida garantizando que dos workers no procesen el mismo evento.

Encima de eso: **DLQ** para los eventos que agotan reintentos, para poder inspeccionarlos y reprocesarlos en vez de perderlos; **circuit breaker** sobre la Admin API, porque si Shopify está caído, seguir reintentando 200 jobs sólo empeora las cosas; **backoff con jitter** — ya implementado — para que los reintentos no se sincronicen y produzcan picos coordinados; y un **reconciliador periódico** que consulte por GraphQL las órdenes de las últimas 24h sobre el umbral y verifique que sus clientes tengan el tag. Los webhooks se pierden — es un hecho operativo, no una hipótesis — y un job de reconciliación es la única red que atrapa lo que se cayó entre las grietas.

### ¿Qué dejaste fuera por tiempo y cómo lo abordarías?

**Tasas de cambio reales.** `FX_RATES_TO_USD` es una tabla estática en el `.env`: una tasa desactualizada mueve el umbral sin que nadie se entere. Lo abordaría con un cliente de un proveedor de FX y caché de unas horas. La firma de `convertToUsd(amount, currency, rates)` ya está pensada para que sustituir la fuente no toque la lógica de negocio.

**Tests de integración del endpoint.** Los tests cubren las funciones puras —que es donde está la lógica sutil— pero no hay un test que levante la app con supertest y verifique el 401 y el 200 end-to-end. Eso lo validé manualmente contra la tienda real. Es lo primero que agregaría, porque protege el cableado: que alguien monte un `express.json()` global mañana y rompa el HMAC es exactamente el tipo de regresión que un test de integración atrapa y uno unitario no.

**Verificación de que la orden no sea de prueba o fraudulenta.** Hoy cualquier orden sobre $500 marca VIP, incluidas las de test gateway y las que después se cancelan o reembolsan. En producción filtraría por `test: false` y consideraría escuchar también `orders/updated` y `refunds/create` para revertir el tag.

**Persistencia y métricas**, ya cubiertas arriba.

### Una decisión de la que estás orgulloso y un trade-off que aceptaste

**La decisión:** aislar la validación HMAC en una función pura que no sabe que Express existe. Recibe un `Buffer`, un string y un secreto, y devuelve un booleano. Eso permitió escribir diez tests que cubren los casos que realmente importan —incluido el más traicionero, que el raw body se haya perdido en un parseo previo— sin levantar un servidor ni simular un request. La parte crítica de seguridad del sistema es también la más fácil de leer y la más barata de verificar, y esas dos cosas no suelen ir juntas por accidente.

Muy cerca está el manejo de `THROTTLED`: es el detalle donde más gente se equivoca con esta API, porque llega como un HTTP 200 y parece un éxito. Calcular la espera desde el `throttleStatus` que viene en la propia respuesta, en vez de dormir un tiempo fijo, es la diferencia entre respetar el rate limit y adivinarlo.

**El trade-off:** mantener la cola y la idempotencia **en memoria**. Sé que no sobreviven a un reinicio ni se comparten entre instancias — es la primera limitación que enumero arriba. Lo acepté conscientemente porque una cola durable con Redis obligaría a levantar infraestructura sólo para ver correr el servicio, y el costo de esa fricción es mayor que el beneficio de demostrar algo que puedo explicar en un párrafo. La contrapartida es que `JobQueue` e `IdempotencyStore` tienen interfaces deliberadamente estrechas (`enqueue`, `claim`, `settle`, `release`): cambiar la implementación por una respaldada en Redis no toca ni el handler HTTP ni la lógica de negocio. El trade-off es la implementación, no la arquitectura.