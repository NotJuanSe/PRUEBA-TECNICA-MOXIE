/* ------------------------------------------------------------------ */
/*  <fly-to-cart>                                                      */
/* ------------------------------------------------------------------ */

class FlyToCart extends HTMLElement {
  connectedCallback() {
    const observer = new IntersectionObserver((entries) => {
      let sourceRect = null;
      let destinationRect = null;

      entries.forEach((entry) => {
        if (entry.target === this.source) {
          sourceRect = entry.boundingClientRect;
        } else if (entry.target === this.destination) {
          destinationRect = entry.boundingClientRect;
        }
      });

      if (sourceRect && destinationRect) {
        this._animate(sourceRect, destinationRect);
      }

      observer.disconnect();
    });

    if (this.source) observer.observe(this.source);
    if (this.destination) observer.observe(this.destination);

    // Red de seguridad: si el observer nunca dispara (ej. el origen o
    // el destino ya no están en el DOM), el elemento se autolimpia.
    setTimeout(() => {
      if (this.isConnected) this.remove();
    }, 2000);
  }

  _animate(sourceRect, destinationRect) {
    const startPoint = {
      x: sourceRect.left + sourceRect.width / 2,
      y: sourceRect.top + sourceRect.height / 2,
    };
    const endPoint = {
      x: destinationRect.left + destinationRect.width / 2,
      y: destinationRect.top + destinationRect.height / 2,
    };

    this.style.setProperty('--start-x', `${startPoint.x}px`);
    this.style.setProperty('--start-y', `${startPoint.y}px`);
    this.style.setProperty('--travel-x', `${endPoint.x - startPoint.x}px`);
    this.style.setProperty('--travel-y', `${endPoint.y - startPoint.y}px`);

    requestAnimationFrame(() => {
      this.classList.add('is-flying');
      Promise.allSettled(this.getAnimations().map((animation) => animation.finished)).then(() => this.remove());
    });
  }
}

if (!customElements.get('fly-to-cart')) {
  customElements.define('fly-to-cart', FlyToCart);
}

/* ------------------------------------------------------------------ */
/*  <bundle-carousel>                                                  */
/* ------------------------------------------------------------------ */

class BundleCarousel extends HTMLElement {
  connectedCallback() {
    this.track = this.querySelector('.custom-bundle-carousel__track');
    this.list = this.querySelector('.custom-bundle-carousel__list');
    this.slides = Array.from(this.querySelectorAll('.custom-bundle-carousel__slide'));
    this.prevButton = this.querySelector('.custom-bundle-carousel__nav--prev');
    this.nextButton = this.querySelector('.custom-bundle-carousel__nav--next');
    this.dotsContainer = this.querySelector('.custom-bundle-carousel__dots');
    this.addBundleButton = this.querySelector('[data-add-bundle]');
    this.statusEl = this.querySelector('[data-status]');

    if (!this.track || this.slides.length === 0) return;

    this._buildDots();
    this._bindCarouselEvents();
    this._updateNavState();

    if (this.addBundleButton) {
      this.addBundleButton.addEventListener('click', () => this._handleAddBundle());
    }
  }

  /* ---------------------------------------------------------------- */
  /*  Carrusel: navegación                                            */
  /* ---------------------------------------------------------------- */

  _buildDots() {
    if (!this.dotsContainer) return;

    this.slides.forEach((_, index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.setAttribute('role', 'tab');
      dot.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
      dot.setAttribute('aria-label', `Ir al producto ${index + 1} de ${this.slides.length}`);
      dot.addEventListener('click', () => this._scrollToSlide(index));
      this.dotsContainer.appendChild(dot);
    });

    this.dots = Array.from(this.dotsContainer.children);
  }

  _bindCarouselEvents() {
    if (this.prevButton) {
      this.prevButton.addEventListener('click', () => this._scrollByAmount(-1));
    }
    if (this.nextButton) {
      this.nextButton.addEventListener('click', () => this._scrollByAmount(1));
    }

    this.track.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this._scrollByAmount(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this._scrollByAmount(-1);
      }
    });

    let scrollTimeout;
    this.track.addEventListener('scroll', () => {
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => {
        this._updateActiveDot();
        this._updateNavState();
      }, 100);
    });
  }

  _slideWidth() {
    return this.slides[0].getBoundingClientRect().width + 16; // + gap
  }

  _scrollByAmount(direction) {
    this.track.scrollBy({ left: direction * this._slideWidth(), behavior: 'smooth' });
  }

  _scrollToSlide(index) {
    const slide = this.slides[index];
    if (!slide) return;
    this.track.scrollTo({ left: slide.offsetLeft, behavior: 'smooth' });
  }

  _updateActiveDot() {
    if (!this.dots) return;
    const trackLeft = this.track.scrollLeft;
    let closestIndex = 0;
    let closestDistance = Infinity;

    this.slides.forEach((slide, index) => {
      const distance = Math.abs(slide.offsetLeft - trackLeft);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestIndex = index;
      }
    });

    this.dots.forEach((dot, index) => {
      dot.setAttribute('aria-selected', index === closestIndex ? 'true' : 'false');
    });
  }

  _updateNavState() {
    const maxScroll = this.track.scrollWidth - this.track.clientWidth - 1;
    if (this.prevButton) this.prevButton.disabled = this.track.scrollLeft <= 0;
    if (this.nextButton) this.nextButton.disabled = this.track.scrollLeft >= maxScroll;
  }

  /* ---------------------------------------------------------------- */
  /*  Añadir bundle al carrito                                        */
  /* ---------------------------------------------------------------- */

  async _handleAddBundle() {
    const availableSlides = this.slides.filter((slide) => slide.dataset.available === 'true');

    if (availableSlides.length === 0) {
      this._setStatus('Todos los productos de este bundle están agotados.', 'error');
      return;
    }

    this._setLoading(true);
    this._setStatus('Añadiendo productos al carrito…');

    const items = availableSlides.map((slide) => ({ variantId: slide.dataset.variantId, quantity: 1 }));

    // Import dinámico y protegido del sistema de eventos REAL de
    // Horizon. Si falla (módulo no disponible en esta página), se sigue
    // con el flujo normal sin el evento nativo — solo se pierde el
    // refresco automático "bonito".
    let CartLinesUpdateEvent = null;
    try {
      ({ CartLinesUpdateEvent } = await import('@shopify/events'));
    } catch (error) {
      CartLinesUpdateEvent = null;
    }

    let deferredEventPromise = null;
    if (CartLinesUpdateEvent) {
      deferredEventPromise = CartLinesUpdateEvent.createPromise();
      document.dispatchEvent(
        new CartLinesUpdateEvent({
          action: 'add',
          context: 'product',
          lines: items.map((item) => ({ merchandiseId: item.variantId, quantity: item.quantity })),
          promise: deferredEventPromise.promise,
        })
      );
    }

    let succeededSlides = [];

    try {
      const payload = { items: items.map((item) => ({ id: Number(item.variantId), quantity: item.quantity })) };
      const response = await fetch(`${window.Shopify?.routes?.root || '/'}cart/add.js`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json();

      if (!response.ok || data.status) {
        throw new Error(data.description || data.message || 'No se pudo añadir el bundle');
      }

      succeededSlides = availableSlides;

      if (deferredEventPromise) {
        await this._resolveCartEvent(deferredEventPromise, CartLinesUpdateEvent, succeededSlides.length, false);
      }
    } catch (error) {
      // Fallback: el request atómico falló completo, Se reintenta uno por uno para salvar los que sí se puedan añadir.
      this._setStatus('Ajustando el bundle, un momento…');
      for (const slide of availableSlides) {
        try {
          await this._addVariantToCart(slide.dataset.variantId);
          succeededSlides.push(slide);
        } catch (itemError) {
          // se cuenta como fallo más abajo, por diferencia de tamaños
        }
      }

      if (deferredEventPromise) {
        await this._resolveCartEvent(
          deferredEventPromise,
          CartLinesUpdateEvent,
          succeededSlides.length,
          succeededSlides.length < availableSlides.length
        );
      }
    }

    const succeeded = succeededSlides.length;
    const failed = availableSlides.length - succeeded;

    this._setLoading(false);

    if (failed === 0) {
      this._showButtonSuccess(`${succeeded} producto(s) añadidos ✓`);
      this._setStatus(`${succeeded} producto(s) añadidos al carrito.`, 'success', { visuallyHidden: true });
    } else if (succeeded > 0) {
      this._setStatus(
        `${succeeded} producto(s) añadidos. ${failed} no se pudieron añadir (sin stock disponible en este momento).`,
        'error'
      );
    } else {
      this._setStatus('No se pudo añadir el bundle al carrito. Intenta de nuevo.', 'error');
    }

    // Animación fly-to-cart: una por producto añadido con éxito, con un
    // pequeño escalonado para que se vea como una ráfaga hacia el carrito.
    succeededSlides.forEach((slide, index) => {
      const image = slide.querySelector('.custom-bundle-carousel__media img');
      if (!image) return;
      setTimeout(() => this._flyToCart(image), index * 90);
    });

    // Red de seguridad: si el drawer no se abrió solo vía el evento
    // nativo, se intenta abrir explícitamente. Es inofensivo si ya estaba abierto.
    if (succeeded > 0) {
      setTimeout(() => {
        const cartDrawer = document.getElementById('cart-drawer');
        if (cartDrawer && typeof cartDrawer.open === 'function') {
          cartDrawer.open();
        }
      }, 350);
    }
  }

  async _resolveCartEvent(deferredEventPromise, CartLinesUpdateEvent, itemCount, didError) {
    try {
      const cartResponse = await fetch(`${window.Shopify?.routes?.root || '/'}cart.js`);
      const cart = await cartResponse.json();
      deferredEventPromise.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: {
          items: cart.items,
          source: 'bundle-carousel',
          sourceId: 'bundle-carousel',
          itemCount,
          didError,
        },
      });
    } catch (error) {
      deferredEventPromise.reject(error);
    }
  }

  _flyToCart(imageEl) {
    const destination = document.querySelector('.header-actions__cart-icon');
    if (!destination || !imageEl) return;

    const flyEl = document.createElement('fly-to-cart');
    flyEl.classList.add('custom-bundle-carousel__fly');
    const bgImage = imageEl.currentSrc || imageEl.src || '';
    if (bgImage) flyEl.style.setProperty('background-image', `url(${bgImage})`);
    flyEl.source = imageEl;
    flyEl.destination = destination;
    document.body.appendChild(flyEl);
  }

  async _addVariantToCart(variantId) {
    const response = await fetch(`${window.Shopify?.routes?.root || '/'}cart/add.js`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: variantId, quantity: 1 }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.description || `No se pudo añadir la variante ${variantId}`);
    }

    return response.json();
  }

  _setLoading(isLoading) {
    if (!this.addBundleButton) return;
    const spinner = this.addBundleButton.querySelector('[data-spinner]');
    const label = this.addBundleButton.querySelector('[data-label]');
    const successLabel = this.addBundleButton.querySelector('[data-success-label]');

    this.addBundleButton.disabled = isLoading;
    this.addBundleButton.setAttribute('aria-busy', String(isLoading));
    if (spinner) spinner.hidden = !isLoading;

    if (isLoading) {
      // Si se vuelve a hacer clic después de un éxito previo, se limpia
      // ese estado antes de arrancar el nuevo loading.
      clearTimeout(this._successTimeout);
      this.addBundleButton.classList.remove('is-success');
      if (successLabel) successLabel.hidden = true;
      if (label) label.hidden = false;
    }
  }

  _showButtonSuccess(text) {
    if (!this.addBundleButton) return;
    const label = this.addBundleButton.querySelector('[data-label]');
    const successLabel = this.addBundleButton.querySelector('[data-success-label]');
    const successText = this.addBundleButton.querySelector('[data-success-text]');
    if (!successLabel || !successText) return;

    if (label) label.hidden = true;
    successText.textContent = text;
    successLabel.hidden = false;
    this.addBundleButton.classList.add('is-success');

    clearTimeout(this._successTimeout);
    this._successTimeout = setTimeout(() => {
      this.addBundleButton.classList.remove('is-success');
      successLabel.hidden = true;
      if (label) label.hidden = false;
    }, 2600);
  }

  _setStatus(message, state, options = {}) {
    if (!this.statusEl) return;
    this.statusEl.textContent = message;
    if (state) {
      this.statusEl.setAttribute('data-state', state);
    } else {
      this.statusEl.removeAttribute('data-state');
    }
    this.statusEl.classList.toggle('visually-hidden', Boolean(options.visuallyHidden));
  }
}

if (!customElements.get('bundle-carousel')) {
  customElements.define('bundle-carousel', BundleCarousel);
}