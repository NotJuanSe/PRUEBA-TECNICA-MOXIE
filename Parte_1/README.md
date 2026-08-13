# Parte 1 — Bundle Carousel (Frontend & Ecosistema Nativo)

## Qué construí

Una sección de Shopify (`custom-bundle-carousel.liquid`) que le permite al comerciante armar, desde el editor del tema, un carrusel con hasta 10 productos configurados como "bundle". El cliente recorre el carrusel y añade todos los productos disponibles al carrito con un solo clic, sin recargar la página.

Archivos entregados:
- `sections/custom-bundle-carousel.liquid` — schema, markup y estilos de la sección.
- `assets/custom-bundle-carousel.js` — lógica del carrusel y del flujo de "añadir al carrito".

## Decisiones de arquitectura

**`product_list` en vez de blocks repetidos.** El setting nativo `product_list` ya trae selección múltiple, límite configurable y reordenamiento desde el picker del admin. Usar blocks de tipo `product` habría significado reconstruir esa UX desde cero para el mismo resultado.

**Carrusel con CSS `scroll-snap` + Web Component vanilla, sin librerías.** Además de ser el deseable explícito de la prueba, es consistente con la filosofía "web-native" que Horizon ya aplica en sus propios componentes: si el JS falla, el carrusel sigue siendo utilizable vía scroll nativo en móvil — progressive enhancement real, no solo una capa cosmética.

**Sección desacoplada de la configuración global del tema.** Inicialmente usé el setting `color_scheme` del editor, pero depende de que `settings_data.json` tenga esquemas de color sincronizados a nivel de tienda, y en esta development store esa dependencia generaba errores de configuración en el editor. Decidí que la sección heredara el color/tipografía directamente de las custom properties de Horizon (`--color-foreground`, `--color-background`, `--font-body-family`, etc.) sin depender de ese setting — más robusto y portable entre tiendas.

**Componentes de UI propios en vez de las clases `.button` del tema.** Evalué reutilizar `.button`/`.button--icon` de Horizon para las flechas y el botón principal, pero generaban conflictos de especificidad con mis estilos (el reset del tema pisaba el tamaño/forma que necesitaba). Construí los controles desde cero con `all: unset` y consumo directo de los *tokens* de diseño del tema — cumple la restricción de "usar los tokens, no un diseño ajeno" sin heredar comportamiento de un componente que no controlaba.

## Notas técnicas: carrito y concurrencia

Dos decisiones de esta sección vale la pena documentar porque no son obvias a primera vista.

**Escritura atómica en la Cart AJAX API.** `/cart/add.js` lee y reescribe el carrito completo de la sesión en cada llamada. Durante pruebas de carga con los 10 productos del bundle, confirmé que disparar múltiples requests en paralelo (uno por producto) genera un *lost update*: cada request individual responde `200 OK`, pero las escrituras concurrentes se pisan entre sí y el carrito final termina con menos productos de los esperados. La solución no es sacrificar velocidad volviendo todo secuencial, sino aprovechar que la misma API acepta un **array de items en un solo POST**, que el servidor procesa como una única transacción — mismo resultado "simultáneo" que pide el enunciado, sin condición de carrera. Dejo un fallback secuencial solo para el caso borde en que ese request atómico falle completo (ej. un producto se agota justo antes del clic), preservando el requisito de que un fallo puntual no rompa el resto del bundle.

**Refresco reactivo vía el sistema de eventos real del tema.** Para que el drawer y el contador del carrito se actualicen sin F5, inspeccioné el código fuente de los componentes nativos de "add to cart" de esta instalación de Horizon y confirmé que el tema usa una clase `CartLinesUpdateEvent` (paquete `@shopify/events`) como contrato interno para notificar cambios de carrito al resto de la UI. La sección dispara ese mismo evento — vía `import()` dinámico, protegido en `try/catch` para que la ausencia del módulo en alguna página no afecte el flujo principal — en vez de depender de un mecanismo propio o de una suposición sobre cómo debería funcionar el tema.

**Animación fly-to-cart.** Implementé una versión propia del componente `<fly-to-cart>` (sin depender de utilidades internas del tema, para que no bloquee el flujo si ese import no está disponible), que anima la miniatura de cada producto añadido volando hacia el ícono del carrito en el header, con un pequeño escalonado entre productos para que se lea como una sola acción de bundle y no como animaciones superpuestas.

## Accesibilidad

- `role="region"` + `aria-roledescription="carousel"` en el track, con `aria-label` dinámico.
- Dots como `role="tablist"` / `aria-selected`, con indicador visual tipo "pill" (el activo se agranda) — con 10 productos, un simple cambio de color no era suficiente señal de posición.
- Flechas de navegación con `aria-label` explícito y estado `disabled` en los extremos del carrusel.
- Navegación por teclado (flechas izquierda/derecha) además del scroll nativo.
- Foco visible (`:focus-visible`) en todos los controles interactivos.
- `prefers-reduced-motion` respetado en spinner, animación de éxito, ícono de check y fly-to-cart.
- Botón de bundle con `aria-busy` durante la carga; resultado anunciado vía `aria-live="polite"` incluso cuando el mensaje de éxito se muestra visualmente dentro del botón (queda oculto solo a nivel visual, no se elimina del DOM).

## Checklist final contra el enunciado

**Obligatorios: 6/6**
- [x] Sección `custom-bundle-carousel.liquid`
- [x] Schema con título, subtítulo y hasta 10 productos (`product_list`)
- [x] Carrusel responsive (2–4 en escritorio configurable, 2 en tablet/móvil) con flechas y dots
- [x] Imagen, título y precio por producto
- [x] Botón "Añadir Bundle al Carrito": AJAX, sin recargar, loading state, actualiza el carrito y muestra mensaje de éxito
- [x] Badge "Agotado" + el bundle solo intenta añadir productos con stock

**Deseables: 3/4**
- [x] Accesibilidad completa
- [x] Manejo de errores por producto sin romper el resto del bundle
- [x] Carrusel nativo/ligero, sin librería pesada
- [ ] Selección parcial del bundle o cantidades por producto — fuera de alcance por tiempo. El bundle siempre añade todos los productos disponibles con cantidad 1 fija. La implementaría con un checkbox/stepper por tarjeta y ajustando el payload del request atómico para excluir deselecciones o reflejar la cantidad elegida.

**Restricciones**
- [x] Usa los tokens de Horizon (color, tipografía, radios) en vez de un diseño ajeno pegado encima.
- [x] Se configura desde el editor sin romperlo (0 errores de Theme Check, sin dependencias frágiles de configuración global).