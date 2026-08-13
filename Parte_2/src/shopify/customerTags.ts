import { shopifyGraphQL, ShopifyApiError } from './adminClient.ts';
import { logger } from '../lib/logger.ts';

/**
 * Lectura y escritura de tags de cliente vía Admin API (GraphQL).
 *
 * Se usa la mutation `tagsAdd`, no `customerUpdate`: `tagsAdd` **agrega** tags
 * de forma aditiva, mientras que mandar `tags` en `customerUpdate` reemplaza la
 * lista completa — es decir, borraría los tags que otros sistemas (marketing,
 * soporte) hayan puesto en ese cliente. Es la diferencia entre un PATCH y un PUT
 * ciego sobre datos compartidos.
 */

const GET_CUSTOMER_TAGS = /* GraphQL */ `
  query CustomerTags($id: ID!) {
    customer(id: $id) {
      id
      tags
    }
  }
`;

const TAGS_ADD = /* GraphQL */ `
  mutation AddCustomerTags($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      node {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

interface CustomerTagsQuery {
  customer: { id: string; tags: string[] } | null;
}

interface TagsAddMutation {
  tagsAdd: {
    node: { id: string } | null;
    userErrors: Array<{ field: string[] | null; message: string }>;
  } | null;
}

export async function fetchCustomerTags(
  customerGid: string,
  context: Record<string, unknown> = {},
): Promise<string[] | null> {
  const data = await shopifyGraphQL<CustomerTagsQuery>(
    GET_CUSTOMER_TAGS,
    { id: customerGid },
    { ...context, operation: 'CustomerTags' },
  );

  if (!data.customer) return null;
  return data.customer.tags ?? [];
}

export interface TagResult {
  /** `false` cuando el cliente ya tenía el tag y no hizo falta escribir. */
  applied: boolean;
  tags: string[];
}

/**
 * Agrega un tag al cliente, saltándose la escritura si ya lo tiene.
 *
 * `tagsAdd` ya es idempotente del lado de Shopify (agregar dos veces el mismo
 * tag no lo duplica), así que la lectura previa no es por corrección sino por
 * cuota: en una tienda con volumen, la mayoría de clientes VIP recurrentes ya
 * están etiquetados, y un query de lectura cuesta bastante menos puntos que una
 * mutation. Además deja en los logs la distinción entre "ya era VIP" y "lo
 * acabamos de marcar", que es justo lo que uno quiere saber al debuggear.
 */
export async function ensureCustomerTag(
  customerGid: string,
  tag: string,
  context: Record<string, unknown> = {},
): Promise<TagResult> {
  const currentTags = await fetchCustomerTags(customerGid, context);

  if (currentTags === null) {
    throw new ShopifyApiError(`El cliente ${customerGid} no existe o no es accesible.`, {
      retryable: false,
    });
  }

  const alreadyTagged = currentTags.some((t) => t.toLowerCase() === tag.toLowerCase());
  if (alreadyTagged) {
    logger.info('El cliente ya tenía el tag, no se escribe nada', { ...context, customerGid, tag });
    return { applied: false, tags: currentTags };
  }

  const data = await shopifyGraphQL<TagsAddMutation>(
    TAGS_ADD,
    { id: customerGid, tags: [tag] },
    { ...context, operation: 'AddCustomerTags' },
  );

  const userErrors = data.tagsAdd?.userErrors ?? [];
  if (userErrors.length > 0) {
    // Los `userErrors` son errores de negocio (id inválido, tag no permitido):
    // reintentarlos daría exactamente el mismo resultado, así que no son retryable.
    throw new ShopifyApiError(
      `tagsAdd devolvió userErrors: ${userErrors.map((e) => `${e.field?.join('.') ?? '-'}: ${e.message}`).join('; ')}`,
      { retryable: false },
    );
  }

  if (!data.tagsAdd?.node) {
    throw new ShopifyApiError('tagsAdd no devolvió el nodo actualizado.', { retryable: true });
  }

  return { applied: true, tags: [...currentTags, tag] };
}
