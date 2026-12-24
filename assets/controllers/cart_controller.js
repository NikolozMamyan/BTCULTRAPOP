/* stimulusFetch: 'lazy' */
import { Controller } from '@hotwired/stimulus';
import { pushEcommerceEvent } from '../lib/ecommerce_tracking.js';
import { showStorefrontToast } from '../lib/storefront_toast.js';

export default class extends Controller {
    static values = {
        addUrl: String,
        csrf: String,
        error: String,
        pageUrl: String,
        url: String,
        viewLabel: String,
    };

    connect() {
        this.stateVersion = 0;
        this.pendingMutations = new Map();
        this.mutationQueue = Promise.resolve();
        this.quantityAnimationTimers = new WeakMap();
        this.cart = null;
        this.boundAddFromEvent = (event) => this.addFromEvent(event);
        window.addEventListener('cart:add', this.boundAddFromEvent);
        this.initializeProductQuantities();
        this.load();
    }

    disconnect() {
        window.removeEventListener('cart:add', this.boundAddFromEvent);
    }

    async load() {
        const versionAtStart = this.stateVersion;
        const response = await this.request('GET', this.urlValue);

        if (response?.cart && versionAtStart === this.stateVersion) {
            this.render(response.cart);
        }
    }

    async add(event) {
        const quantityInput = event.currentTarget
            .closest('[data-product-purchase]')
            ?.querySelector('[data-product-quantity]');

        await this.addProduct({
            productId: event.params.productId,
            quantity: quantityInput
                ? this.normalizeQuantityInput(quantityInput)
                : (event.params.quantity || 1),
            button: event.currentTarget,
        });
    }

    incrementProductQuantity(event) {
        this.stepProductQuantity(event.currentTarget, 1);
    }

    decrementProductQuantity(event) {
        this.stepProductQuantity(event.currentTarget, -1);
    }

    normalizeProductQuantity(event) {
        const input = event.currentTarget;
        const quantity = this.normalizeQuantityInput(input);

        this.renderProductQuantity(input, quantity, true);
    }

    async addFromEvent(event) {
        await this.addProduct(event.detail || {});
    }

    async increment(event) {
        const quantity = Number(event.params.quantity || 0) + 1;
        await this.updateItem(event.params.url, quantity, event.currentTarget);
    }

    async decrement(event) {
        const quantity = Number(event.params.quantity || 0) - 1;
        await this.updateItem(event.params.url, quantity, event.currentTarget);
    }

    async remove(event) {
        await this.mutate('DELETE', event.params.url, null, event.currentTarget);
    }

    async applyPromo(event) {
        event.preventDefault();
        await this.submitPromo(event.currentTarget);
    }

    async removePromo(event) {
        event.preventDefault();
        await this.submitPromo(event.currentTarget);
    }

    async addProduct({ productId, quantity = 1, button = null }) {
        if (!productId) {
            this.showToast(this.errorValue, true);
            return;
        }

        this.animateAdd(button);

        const response = await this.mutate('POST', this.addUrlValue, {
            productId: Number(productId),
            quantity: Number(quantity) || 1,
        }, button, {
            label: this.viewLabelValue,
            url: this.pageUrlValue,
        });

        if (response?.analytics?.event && response.analytics.ecommerce) {
            pushEcommerceEvent(response.analytics.event, response.analytics.ecommerce);
        }
    }

    async updateItem(url, quantity, button = null) {
        await this.mutate('PATCH', url, { quantity }, button);
    }

    stepProductQuantity(button, step) {
        const input = button
            .closest('[data-product-purchase]')
            ?.querySelector('[data-product-quantity]');

        if (!input) {
            return;
        }

        const currentQuantity = this.normalizeQuantityInput(input);
        const quantity = this.normalizeQuantityInput(input, currentQuantity + step);

        this.renderProductQuantity(input, quantity, true);
    }

    normalizeQuantityInput(input, requestedQuantity = Number(input.value)) {
        const minimum = Math.max(1, Number(input.min) || 1);
        const maximum = Math.max(minimum, Number(input.max) || 99);
        const normalizedQuantity = Number.isFinite(requestedQuantity)
            ? Math.trunc(requestedQuantity)
            : minimum;
        const quantity = Math.min(maximum, Math.max(minimum, normalizedQuantity));

        input.value = String(quantity);

        return quantity;
    }

    initializeProductQuantities() {
        this.element.querySelectorAll('[data-product-quantity]').forEach((input) => {
            const quantity = this.normalizeQuantityInput(input);

            this.renderProductQuantity(input, quantity);
        });
    }

    renderProductQuantity(input, quantity, animate = false) {
        const purchase = input.closest('[data-product-purchase]');
        const addButton = purchase?.querySelector('.shop-product-card__add');
        const decrementButton = purchase?.querySelector('[data-action="cart#decrementProductQuantity"]');
        const incrementButton = purchase?.querySelector('[data-action="cart#incrementProductQuantity"]');
        const minimum = Math.max(1, Number(input.min) || 1);
        const maximum = Math.max(minimum, Number(input.max) || 99);

        if (addButton) {
            const label = addButton.dataset.productAddLabel || addButton.textContent.trim();

            addButton.setAttribute('aria-label', `${label} × ${quantity}`);
        }

        if (decrementButton) {
            decrementButton.disabled = quantity <= minimum;
        }

        if (incrementButton) {
            incrementButton.disabled = quantity >= maximum;
        }

        if (animate) {
            this.animateProductQuantity([input]);
        }
    }

    animateProductQuantity(targets) {
        targets.forEach((target) => {
            window.clearTimeout(this.quantityAnimationTimers.get(target));
            target.classList.remove('is-changing');
            void target.offsetWidth;
            target.classList.add('is-changing');

            const timer = window.setTimeout(() => {
                target.classList.remove('is-changing');
                this.quantityAnimationTimers.delete(target);
            }, 260);

            this.quantityAnimationTimers.set(target, timer);
        });
    }

    async mutate(method, url, body = null, button = null, successAction = null) {
        if (!url) {
            this.showToast(this.errorValue, true);
            return;
        }

        const mutationKey = `${method}:${url}:${body?.productId ?? ''}`;

        if (this.pendingMutations.has(mutationKey)) {
            return null;
        }

        ++this.stateVersion;
        // Disabling the pressed button drops its focus, so remember it first.
        const focusKey = this.focusedCartControl();
        this.pendingMutations.set(mutationKey, { method, url });
        this.setMutationBusy(url, true, button);

        if (method === 'DELETE') {
            this.setItemLinesHidden(url, true);
        }

        const operation = async () => {
            const response = await this.request(method, url, body);

            if (response?.cart) {
                this.render(response.cart);
                this.reloadCartPageIfNeeded(response.cart);

                // The cart icons and the cart page already show additions and quantity changes.
                if (method === 'DELETE' || (successAction && !this.showsCartFeedback)) {
                    this.showToast(response.message || this.errorValue, false, successAction);
                }

                return response;
            }

            if (method === 'DELETE') {
                this.setItemLinesHidden(url, false);
            }

            return response;
        };
        const queuedOperation = this.mutationQueue.then(operation, operation);
        this.mutationQueue = queuedOperation.catch(() => {});

        try {
            return await queuedOperation;
        } finally {
            this.pendingMutations.delete(mutationKey);
            this.setMutationBusy(url, false, button);
            this.restoreCartFocus(focusKey);
        }
    }

    async request(method, url, body = null) {
        try {
            const response = await fetch(url, {
                method,
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': this.csrfValue,
                },
                body: body === null ? null : JSON.stringify(body),
            });
            const payload = await response.json();

            if (!response.ok) {
                this.showToast(payload?.message || this.errorValue, true);
                return null;
            }

            return payload;
        } catch (error) {
            this.showToast(this.errorValue, true);
            return null;
        }
    }

    async submitPromo(form) {
        const button = form.querySelector('button[type="submit"]');

        if (!form.action || button?.disabled) {
            return;
        }

        this.setBusy(button, true);

        try {
            const response = await fetch(form.action, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                },
                body: new FormData(form),
            });
            const payload = await response.json();

            if (payload?.cart) {
                this.render(payload.cart);
            }

            this.showToast(payload?.message || this.errorValue, !response.ok);
        } catch (error) {
            this.showToast(this.errorValue, true);
        } finally {
            this.setBusy(button, false);
        }
    }

    get page() {
        return this.element.dataset.page || '';
    }

    get showsDock() {
        return !['cart', 'profile'].includes(this.page) && !this.page.startsWith('checkout');
    }

    get showsCartFeedback() {
        return this.showsDock || 'cart' === this.page;
    }

    render(cart) {
        const previousCart = this.cart;
        const focusKey = this.focusedCartControl();
        this.cart = cart;

        document.querySelectorAll('.cart-count').forEach((badge) => {
            badge.textContent = String(cart.totalQuantity);
            badge.hidden = Boolean(cart.empty);
            badge.classList.remove('badge-pulse');

            if (previousCart && previousCart.totalQuantity !== cart.totalQuantity) {
                requestAnimationFrame(() => badge.classList.add('badge-pulse'));
            }
        });

        this.renderCartSummary(cart, previousCart);

        this.renderShippingMeter('drawer', cart);
        this.renderShippingMeter('page', cart);

        const cartItems = document.getElementById('cart-items');
        if (cartItems) {
            cartItems.innerHTML = cart.empty ? this.emptyTemplate() : cart.items.map((item) => this.itemTemplate(item)).join('');
        }

        const cartPageItems = document.getElementById('cart-page-items');
        if (cartPageItems) {
            cartPageItems.innerHTML = cart.empty ? this.pageEmptyTemplate() : cart.items.map((item) => this.itemTemplate(item)).join('');
        }

        this.setText('cart-subtotal', cart.subtotalFormatted);
        this.setText('cart-total', cart.totalFormatted);
        this.setShippingText('cart-shipping', cart);
        this.setText('cart-page-subtotal', cart.subtotalFormatted);
        this.setText('cart-page-total', cart.totalFormatted);
        this.setText('cart-mobile-total', cart.totalFormatted);
        this.setShippingText('cart-page-shipping', cart);
        this.renderDiscount('cart-discount-row', 'cart-discount', cart);
        this.renderDiscount('cart-page-discount-row', 'cart-page-discount', cart);
        this.setText('cart-discount-label', cart.discountLabel || '');
        this.setText('cart-page-discount-label', cart.discountLabel || '');
        this.setText('cart-page-promo-code', cart.promoCode || '');
        this.setText('cart-minimum-order-title', cart.minimumOrderTitle || '');
        this.setText('cart-minimum-order-current', cart.subtotalFormatted || '');
        this.setText('cart-checkout-label', cart.checkoutLabel || '');
        this.setText('cart-mobile-checkout-label', cart.checkoutLabel || '');

        const mobileCheckout = document.getElementById('cart-mobile-checkout');
        if (mobileCheckout) {
            mobileCheckout.hidden = Boolean(cart.empty);
        }

        const minimumOrder = document.getElementById('cart-minimum-order');
        if (minimumOrder) {
            minimumOrder.classList.toggle('hidden', Boolean(cart.minimumOrderReached || cart.empty));

            const progress = Math.max(0, Math.min(100, Number(cart.minimumOrderProgress) || 0));
            const progressElement = minimumOrder.querySelector('[data-cart-minimum-progress]');
            const progressBar = minimumOrder.querySelector('[data-cart-minimum-progress-bar]');

            progressElement?.setAttribute('aria-valuenow', String(progress));

            if (progressBar) {
                progressBar.style.width = `${progress}%`;
            }
        }

        document.querySelectorAll('[data-cart-checkout-button]').forEach((button) => {
            button.disabled = !cart.checkoutAllowed;
            button.classList.toggle('cart-page__checkout--enabled', Boolean(cart.checkoutAllowed));
        });
        this.renderPromoControls(cart);
        this.syncPendingMutations();
        this.highlightChanges(previousCart, cart);
        this.restoreCartFocus(focusKey);

        document.querySelector('.cart-page__layout')?.classList.toggle('is-empty', Boolean(cart.empty));
        document.querySelectorAll('[data-cart-filled-only]').forEach((element) => {
            element.hidden = Boolean(cart.empty);
        });
    }

    renderCartSummary(cart, previousCart) {
        const dock = document.getElementById('cart-dock');
        const showsDock = this.showsDock && !cart.empty;

        if (dock) {
            dock.hidden = !showsDock;
        }

        this.element.classList.toggle('has-cart-dock', showsDock);
        document.querySelector('[data-cart-nav]')?.classList.toggle('has-items', !cart.empty);
        document.querySelectorAll('[data-cart-subtotal]').forEach((element) => {
            element.textContent = cart.subtotalFormatted;
        });

        if (previousCart && previousCart.totalQuantity !== cart.totalQuantity) {
            this.setText('cart-status', `${cart.subtotalFormatted}. ${cart.shippingMessage}`);
        }

        if (previousCart && previousCart.totalQuantity < cart.totalQuantity) {
            document.querySelectorAll('[data-cart-fly-target]').forEach((target) => {
                target.classList.remove('is-receiving');
                requestAnimationFrame(() => target.classList.add('is-receiving'));
            });
        }
    }

    // The address form is rendered by the server, so an empty cart page needs a refresh once it is filled.
    reloadCartPageIfNeeded(cart) {
        if ('cart' !== this.page || cart.empty || document.getElementById('checkout-address-form')) {
            return;
        }

        if (window.Turbo) {
            window.Turbo.visit(this.pageUrlValue, { action: 'replace' });
            return;
        }

        window.location.assign(this.pageUrlValue);
    }

    // Lines are re-rendered after each change: keep keyboard users on the button they were using.
    focusedCartControl() {
        const button = document.activeElement?.closest?.('.cart-line [data-cart-url-param]');

        return button ? { action: button.dataset.action, list: button.closest('[id]')?.id, url: button.dataset.cartUrlParam } : null;
    }

    restoreCartFocus(key) {
        if (!key || document.activeElement?.matches('input, select, textarea, a')) {
            return;
        }

        [...document.querySelectorAll(`#${key.list} [data-cart-url-param]`)]
            .find((button) => button.dataset.action === key.action && button.dataset.cartUrlParam === key.url)
            ?.focus({ preventScroll: true });
    }

    highlightChanges(previousCart, cart) {
        if (!previousCart) {
            return;
        }

        const previousQuantities = new Map(previousCart.items.map((item) => [item.id, item.quantity]));

        cart.items
            .filter((item) => previousQuantities.get(item.id) !== item.quantity)
            .forEach((item) => {
                document.querySelectorAll(`.cart-line[data-cart-item-id="${Number(item.id)}"]`).forEach((line) => {
                    line.classList.add(previousQuantities.has(item.id) ? 'is-updated' : 'is-new');
                });
            });
    }

    renderDiscount(rowId, amountId, cart) {
        const row = document.getElementById(rowId);

        if (row) {
            row.classList.toggle('hidden', !cart.hasDiscount);
        }

        this.setText(amountId, cart.discountFormatted);
    }

    renderPromoControls(cart) {
        document.querySelectorAll('[data-cart-promo]').forEach((container) => {
            const body = container.querySelector('[data-cart-promo-body]');

            if (!body) {
                return;
            }

            container.classList.toggle('hidden', Boolean(cart.empty));

            if (cart.promoCode) {
                container.querySelector('[data-cart-promo-details]')?.setAttribute('open', '');
            }

            if (cart.promoCode) {
                body.innerHTML = `
                <div class="cart-promo__active">
                    <span>
                        <i class="fa-solid fa-circle-check"></i>
                        <strong>${this.escape(cart.promoCode)}</strong>
                        <small data-cart-promo-active-discount>${this.escape(cart.discountFormatted)}</small>
                    </span>
                    <form action="${this.escapeAttribute(container.dataset.removeUrl)}" method="post" data-action="submit->cart#removePromo">
                        <input type="hidden" name="_csrf_token" value="${this.escapeAttribute(container.dataset.csrfToken)}">
                        <button type="submit" aria-label="${this.escapeAttribute(container.dataset.removeLabel)}">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </form>
                </div>
            `;
                return;
            }

            const inputId = `${container.dataset.prefix || 'cart'}-cart-promo-code`;
            body.innerHTML = `
            <form action="${this.escapeAttribute(container.dataset.applyUrl)}" method="post" class="cart-promo__form" data-action="submit->cart#applyPromo">
                <input type="hidden" name="_csrf_token" value="${this.escapeAttribute(container.dataset.csrfToken)}">
                <label class="sr-only" for="${this.escapeAttribute(inputId)}">${this.escape(container.dataset.label)}</label>
                <div>
                    <input id="${this.escapeAttribute(inputId)}" name="promo_code" type="text" required autocomplete="off" placeholder="${this.escapeAttribute(container.dataset.placeholder)}">
                    <button type="submit">${this.escape(container.dataset.applyLabel)}</button>
                </div>
            </form>
        `;
        });
    }

    renderShippingMeter(prefix, cart) {
        this.setText(`${prefix}-ship-msg`, cart.shippingMessage);
        this.setShippingText(`${prefix}-ship-amount`, cart);

        const bar = document.getElementById(`${prefix}-ship-bar`);
        if (bar) {
            bar.style.width = `${cart.shippingProgress}%`;
        }

        const checkpoints = document.getElementById(`${prefix}-shipping-checkpoints`);
        if (checkpoints) {
            checkpoints.innerHTML = (cart.shippingCheckpoints || [])
                .map((checkpoint) => this.shippingCheckpointTemplate(checkpoint))
                .join('');
        }
    }

    shippingCheckpointTemplate(checkpoint) {
        const classes = [
            'shipping-meter__checkpoint',
            checkpoint.reached ? 'is-reached' : '',
            checkpoint.current ? 'is-current' : '',
            Number(checkpoint.shippingAmountCents) === 0 ? 'is-free-checkpoint' : '',
        ].filter(Boolean).join(' ');

        return `
            <span class="${classes}" style="--checkpoint-position: ${Number(checkpoint.position) || 0}%">
                <i></i>
                <small>${this.escape(Number(checkpoint.thresholdCents) === 0 ? '0 €' : checkpoint.thresholdFormatted)}</small>
            </span>
        `;
    }

    setShippingText(id, cart) {
        const element = document.getElementById(id);

        if (!element) {
            return;
        }

        element.textContent = cart.shippingDisplay;
        element.classList.toggle('is-free', Boolean(cart.shippingFree));
    }

    emptyTemplate() {
        return `
            <div class="text-center text-text-light py-16">
                <p class="font-bold text-text-dark mb-1">${this.escape(this.element.dataset.cartEmptyTitle)}</p>
                <p class="text-sm">${this.escape(this.element.dataset.cartEmptyText)}</p>
            </div>
        `;
    }

    pageEmptyTemplate() {
        return `
            <div class="catalog-empty">
                <div class="catalog-empty__visual" aria-hidden="true">
                    <span class="catalog-empty__orb catalog-empty__orb--yellow"></span>
                    <span class="catalog-empty__orb catalog-empty__orb--red"></span>
                    <i class="fa-solid fa-bag-shopping"></i>
                </div>
                <h2>${this.escape(this.element.dataset.cartEmptyTitle)}</h2>
                <p>${this.escape(this.element.dataset.cartEmptyText)}</p>
                <a href="${this.escapeAttribute(this.element.dataset.shopUrl)}" class="catalog-empty__action" data-continue-shopping>
                    ${this.escape(this.element.dataset.cartEmptyAction)}
                    <i class="fa-solid fa-arrow-right"></i>
                </a>
            </div>
        `;
    }

    itemTemplate(item) {
        return `
            <article class="cart-line" data-cart-item-id="${Number(item.id)}" data-cart-remove-url="${this.escapeAttribute(item.removeUrl)}">
                <a class="cart-line__media" data-tone="${this.escapeAttribute(item.licenseSlug)}" href="${this.escapeAttribute(item.productUrl || '#')}">
                    ${item.image ? `<img src="${this.escapeAttribute(item.image)}" alt="">` : '<i class="fa-solid fa-box"></i>'}
                </a>
                <div class="cart-line__content">
                    <div class="cart-line__top">
                        <a href="${this.escapeAttribute(item.productUrl || '#')}" title="${this.escapeAttribute(item.name)}"><small>${this.escape(item.license)}</small>${this.escape(item.shortName || item.name)}</a>
                        <button type="button" class="cart-line__remove" data-action="cart#remove" data-cart-url-param="${this.escapeAttribute(item.removeUrl)}" aria-label="${this.escapeAttribute(this.element.dataset.cartRemoveLabel)}">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                    <div class="cart-line__bottom">
                        <div class="cart-line__quantity">
                            <button type="button" data-action="cart#decrement" data-cart-url-param="${this.escapeAttribute(item.updateUrl)}" data-cart-quantity-param="${item.quantity}" aria-label="${this.escapeAttribute(this.element.dataset.cartQuantityLess)}">
                                <i class="fa-solid fa-minus"></i>
                            </button>
                            <strong>${item.quantity}</strong>
                            <button type="button" data-action="cart#increment" data-cart-url-param="${this.escapeAttribute(item.updateUrl)}" data-cart-quantity-param="${item.quantity}" aria-label="${this.escapeAttribute(this.element.dataset.cartQuantityMore)}">
                                <i class="fa-solid fa-plus"></i>
                            </button>
                        </div>
                        <span class="cart-line__price">
                            ${item.quantity > 1 ? `<small>${Number(item.quantity)} × ${this.escape(item.unitPriceFormatted)}</small>` : ''}
                            <strong>${this.escape(item.totalFormatted)}</strong>
                        </span>
                    </div>
                </div>
            </article>
        `;
    }

    showToast(message, error = false, action = null) {
        showStorefrontToast(message, {
            error,
            actionLabel: action?.label || '',
            actionUrl: action?.url || '',
        });
    }

    setBusy(button, busy) {
        if (!button) {
            return;
        }

        button.disabled = busy;
        button.classList.toggle('is-loading', busy);
        button.setAttribute('aria-busy', String(busy));
    }

    setMutationBusy(url, busy, fallbackButton = null) {
        let matched = false;

        document.querySelectorAll('[data-cart-url-param]').forEach((button) => {
            if (button.dataset.cartUrlParam !== url) {
                return;
            }

            matched = true;
            this.setBusy(button, busy);
        });

        if (!matched) {
            this.setBusy(fallbackButton, busy);
        }
    }

    setItemLinesHidden(removeUrl, hidden) {
        document.querySelectorAll('.cart-line[data-cart-remove-url]').forEach((line) => {
            if (line.dataset.cartRemoveUrl !== removeUrl) {
                return;
            }

            line.hidden = hidden;
            line.classList.toggle('is-removing', hidden);
            line.setAttribute('aria-hidden', String(hidden));
        });
    }

    syncPendingMutations() {
        this.pendingMutations.forEach(({ method, url }) => {
            this.setMutationBusy(url, true);

            if (method === 'DELETE') {
                this.setItemLinesHidden(url, true);
            }
        });
    }

    // Sends the product picture to the visible cart so the shopper sees where it went.
    flyToCart(source) {
        const image = source?.querySelector('img');
        const visibleTargets = [...document.querySelectorAll('[data-cart-fly-target]')].filter((target) => {
            const { bottom, height, top } = target.getBoundingClientRect();

            return height > 0 && bottom > 0 && top < window.innerHeight;
        });
        const target = visibleTargets.at(-1);

        if (!image || !target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return;
        }

        const from = image.getBoundingClientRect();
        const to = target.getBoundingClientRect();
        const clone = image.cloneNode();
        const x = to.left + to.width / 2 - (from.left + from.width / 2);
        const y = to.top + to.height / 2 - (from.top + from.height / 2);

        clone.removeAttribute('data-product-detail-target');
        clone.alt = '';
        clone.className = 'cart-fly';
        clone.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
        document.body.append(clone);

        const flight = clone.animate([
            { transform: 'translate(0, 0) scale(1)', opacity: 1, easing: 'cubic-bezier(.2, .7, .4, 1)' },
            { transform: `translate(${x * .35}px, ${Math.min(y * .35, -60)}px) scale(.7) rotate(-8deg)`, opacity: 1, offset: .4, easing: 'cubic-bezier(.5, 0, .8, .4)' },
            { transform: `translate(${x}px, ${y}px) scale(.08) rotate(14deg)`, opacity: .4 },
        ], { duration: 620 });

        flight.finished.catch(() => {}).finally(() => clone.remove());
    }

    animateAdd(button) {
        if (!button) {
            return;
        }

        const source = button.closest('.shop-product-card, .cart-suggestion')
            || document.querySelector('.product-detail__visual');
        const targets = new Set([button, source].filter(Boolean));

        this.flyToCart(source);

        targets.forEach((target) => target.classList.remove('is-cart-bursting'));
        requestAnimationFrame(() => {
            targets.forEach((target) => target.classList.add('is-cart-bursting'));
            window.setTimeout(() => {
                targets.forEach((target) => target.classList.remove('is-cart-bursting'));
            }, 720);
        });
    }

    setText(id, value) {
        const element = document.getElementById(id);

        if (element) {
            element.textContent = value;
        }
    }

    escape(value) {
        return String(value ?? '')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#039;');
    }

    escapeAttribute(value) {
        return this.escape(value).replaceAll('`', '&#096;');
    }
}
