let disposeCurrentPage = () => {};

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function initializeStorefront() {
    const app = document.getElementById('storefront-app');
    if (!app) {
        return () => {};
    }

    const abortController = new AbortController();
    const { signal } = abortController;
    let carouselTimer;
    let promoPopupTimer;
    let promoPopupCloseTimer;
    let promoPopupTracking = Promise.resolve();
    let catalogStateTimer;
    let slideIndex = 0;
    const catalogStateKey = 'ultrapop:catalog-return';
    const catalogRestoreKey = 'ultrapop:catalog-restore';
    const catalogPaths = new Set([
        app.dataset.shopUrl,
        app.dataset.licensesUrl,
        app.dataset.salesUrl,
    ].filter(Boolean));

    const on = (target, eventName, listener, options = {}) => {
        target?.addEventListener(eventName, listener, { ...options, signal });
    };

    const relativeUrl = (url = window.location) => `${url.pathname}${url.search}${url.hash}`;

    const readCatalogState = (key = catalogStateKey) => {
        try {
            const stored = JSON.parse(window.sessionStorage.getItem(key) || 'null');
            const url = new URL(stored?.url || '', window.location.origin);

            if (url.origin !== window.location.origin || !catalogPaths.has(url.pathname)) {
                return null;
            }

            return {
                url: relativeUrl(url),
                scrollY: Math.max(0, Number(stored.scrollY) || 0),
            };
        } catch (error) {
            return null;
        }
    };

    const writeCatalogState = (key, state) => {
        try {
            window.sessionStorage.setItem(key, JSON.stringify(state));
        } catch (error) {
            // Navigation still works with the regular /boutique fallback.
        }
    };

    const rememberCatalogState = () => {
        if (app.dataset.page !== 'shop' || !catalogPaths.has(window.location.pathname)) {
            return;
        }

        writeCatalogState(catalogStateKey, {
            url: relativeUrl(),
            scrollY: window.scrollY,
        });
    };

    const restoreCatalogState = () => {
        if (app.dataset.page !== 'shop') {
            return false;
        }

        const state = readCatalogState(catalogRestoreKey);

        if (!state || state.url !== relativeUrl()) {
            return false;
        }

        try {
            window.sessionStorage.removeItem(catalogRestoreKey);
        } catch (error) {
            // The scroll restoration can still continue.
        }

        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
                window.scrollTo({ top: state.scrollY, behavior: 'auto' });
                rememberCatalogState();
            });
        });

        return true;
    };

    const prepareContinueShoppingLink = (link) => {
        const state = readCatalogState();

        if (state) {
            link.href = state.url;
        }

        return state;
    };

    const setBodyLocked = (locked) => {
        document.body.classList.toggle('overflow-hidden', locked);
    };

    const closeSearch = () => {
        const modal = document.getElementById('search-modal');
        if (!modal) {
            return;
        }

        modal.classList.remove('open');
        window.setTimeout(() => modal.classList.add('hidden'), 300);
        setBodyLocked(false);
    };

    const openSearch = () => {
        const modal = document.getElementById('search-modal');
        if (!modal) {
            return;
        }

        modal.classList.remove('hidden');
        requestAnimationFrame(() => {
            modal.classList.add('open');
            document.getElementById('search-input')?.focus();
        });
        setBodyLocked(true);
    };

    const cartDrawer = document.getElementById('cart-drawer');
    let cartOpener = null;

    const closeCart = () => {
        if (!cartDrawer?.classList.contains('open')) {
            return;
        }

        document.getElementById('cart-overlay')?.classList.add('hidden');
        cartDrawer.classList.remove('open');
        cartDrawer.inert = true;
        setBodyLocked(false);
        cartOpener?.focus({ preventScroll: true });
        cartOpener = null;
    };

    const openCart = () => {
        if (!cartDrawer || cartDrawer.classList.contains('open')) {
            return;
        }

        cartOpener = document.activeElement;
        document.getElementById('cart-overlay')?.classList.remove('hidden');
        cartDrawer.inert = false;
        cartDrawer.classList.add('open');
        cartDrawer.querySelector('.cart-drawer__close')?.focus({ preventScroll: true });
        setBodyLocked(true);
    };

    const promoPopup = document.getElementById('visitor-promo-popup');
    const promoPopupStorageKey = promoPopup?.dataset.version
        ? `ultrapop-promo-popup:${promoPopup.dataset.version}`
        : null;

    const rememberPromoPopup = () => {
        if (!promoPopupStorageKey) {
            return;
        }

        try {
            window.sessionStorage.setItem(promoPopupStorageKey, 'seen');
        } catch (error) {
            // Private browsing can disable storage without preventing the popup itself.
        }
    };

    const trackPromoPopupEngagement = (eventName) => {
        const url = promoPopup?.dataset.engagementUrl;
        const csrfToken = promoPopup?.dataset.engagementCsrf;
        const version = promoPopup?.dataset.version;

        if (!url || !csrfToken || !version) {
            return promoPopupTracking;
        }

        promoPopupTracking = promoPopupTracking
            .catch(() => {})
            .then(() => fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrfToken,
                },
                body: JSON.stringify({ event: eventName, version }),
            }))
            .catch(() => {});

        return promoPopupTracking;
    };

    const closePromoPopup = (remember = true) => {
        if (!promoPopup || promoPopup.classList.contains('hidden')) {
            return;
        }

        window.clearTimeout(promoPopupTimer);
        window.clearTimeout(promoPopupCloseTimer);

        if (remember) {
            rememberPromoPopup();
        }

        promoPopup.classList.remove('is-open');
        promoPopup.setAttribute('aria-hidden', 'true');
        promoPopupCloseTimer = window.setTimeout(() => promoPopup.classList.add('hidden'), 280);
        setBodyLocked(false);
    };

    const openPromoPopup = () => {
        if (!promoPopup) {
            return;
        }

        try {
            if (promoPopupStorageKey && window.sessionStorage.getItem(promoPopupStorageKey)) {
                return;
            }
        } catch (error) {
            // The popup can still be displayed if storage is unavailable.
        }

        promoPopup.classList.remove('hidden');
        promoPopup.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => {
            promoPopup.classList.add('is-open');
            promoPopup.querySelector('[data-promo-popup-copy]')?.focus();
        });
        trackPromoPopupEngagement('viewed');
        setBodyLocked(true);
    };

    const copyPromoCode = async (button) => {
        const code = button.dataset.code || '';
        const status = promoPopup?.querySelector('[data-promo-popup-status]');

        if (!code || !status) {
            return;
        }

        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(code);
            } else {
                const input = document.createElement('textarea');
                input.value = code;
                input.setAttribute('readonly', '');
                input.style.position = 'fixed';
                input.style.opacity = '0';
                document.body.appendChild(input);
                input.select();
                const copied = document.execCommand('copy');
                input.remove();

                if (!copied) {
                    throw new Error('Copy failed');
                }
            }

            button.classList.add('is-copied');
            status.classList.remove('is-error');
            status.textContent = promoPopup.dataset.copySuccess || '';
            rememberPromoPopup();
            trackPromoPopupEngagement('copied');
            promoPopupCloseTimer = window.setTimeout(() => closePromoPopup(false), 1100);
        } catch (error) {
            status.classList.add('is-error');
            status.textContent = promoPopup.dataset.copyError || '';
        }
    };

    if (promoPopup) {
        promoPopupTimer = window.setTimeout(openPromoPopup, 650);
        promoPopup.querySelectorAll('[data-promo-popup-close]').forEach((button) => {
            on(button, 'click', () => closePromoPopup());
        });
        on(promoPopup.querySelector('[data-promo-popup-copy]'), 'click', (event) => copyPromoCode(event.currentTarget));
    }

    const visitCard = (card) => {
        const url = card.dataset.productUrl;

        if (!url) {
            return;
        }

        if (window.Turbo) {
            window.Turbo.visit(url);
            return;
        }

        window.location.href = url;
    };

    const shouldIgnoreCardNavigation = (event) => event.defaultPrevented
        || event.metaKey
        || event.ctrlKey
        || event.shiftKey
        || event.altKey
        || event.target.closest('a, button, input, select, textarea, label');

    const resetCart = () => {
        document.querySelectorAll('.cart-count').forEach((badge) => {
            badge.textContent = '0';
        });

        const shippingBar = document.getElementById('drawer-ship-bar');
        if (shippingBar) {
            shippingBar.style.width = '0%';
        }

        const shippingMessage = document.getElementById('drawer-ship-msg');
        if (shippingMessage) {
            shippingMessage.textContent = app.dataset.cartShippingEmpty;
        }

        const shippingAmount = document.getElementById('drawer-ship-amount');
        if (shippingAmount) {
            shippingAmount.textContent = '—';
            shippingAmount.classList.remove('is-free');
        }

        const shippingCheckpoints = document.getElementById('drawer-shipping-checkpoints');
        if (shippingCheckpoints) {
            shippingCheckpoints.innerHTML = '';
        }

        const cartItems = document.getElementById('cart-items');
        if (cartItems) {
            cartItems.innerHTML = `
                <div class="text-center text-text-light py-16">
                    <i class="fa-solid fa-bag-shopping text-4xl opacity-20 mb-4"></i>
                    <p class="font-bold text-text-dark mb-1">${app.dataset.cartEmptyTitle}</p>
                    <p class="text-sm">${app.dataset.cartEmptyText}</p>
                </div>
            `;
        }

        document.getElementById('cart-subtotal').textContent = '0,00€';
        document.getElementById('cart-shipping').textContent = '—';
        document.getElementById('cart-total').textContent = '0,00€';
    };

    const renderCarouselDots = () => {
        const container = document.getElementById('carousel-dots');
        if (!container) {
            return;
        }

        container.replaceChildren(...Array.from({ length: carouselSlideCount() }, (_, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `h-2.5 rounded-full transition-all ${index === slideIndex ? 'bg-white w-7' : 'bg-white/50 w-2.5'}`;
            button.ariaLabel = app.dataset.carouselGoTo.replace('%number%', index + 1);
            on(button, 'click', () => goToSlide(index));

            return button;
        }));
    };

    const resetCarouselTimer = () => {
        window.clearInterval(carouselTimer);
        if (document.getElementById('carousel-track') && carouselSlideCount() > 1 && !reducedMotion.matches) {
            carouselTimer = window.setInterval(() => goToSlide(slideIndex + 1), 5500);
        }
    };

    const goToSlide = (index) => {
        const track = document.getElementById('carousel-track');
        if (!track) {
            return;
        }

        const count = carouselSlideCount();
        slideIndex = ((index % count) + count) % count;
        track.style.transform = `translateX(-${slideIndex * 100}%)`;
        markActiveSlide();
        renderCarouselDots();
        resetCarouselTimer();
    };

    const markActiveSlide = () => {
        document.querySelectorAll('#carousel-track .carousel-slide').forEach((slide, index) => {
            slide.classList.toggle('is-active', index === slideIndex);
            slide.inert = index !== slideIndex;
        });
    };

    const carouselSlideCount = () => Math.max(document.querySelectorAll('#carousel-track .carousel-slide').length, 1);

    const triggerReveals = () => {
        document.querySelectorAll('.reveal').forEach((element) => {
            if (element.getBoundingClientRect().top < window.innerHeight - 60) {
                element.classList.add('in');
            }
        });
    };

    const updateBackToTop = () => {
        const button = document.getElementById('back-top');
        if (!button) {
            return;
        }

        const visible = window.scrollY > 500;
        button.classList.toggle('opacity-0', !visible);
        button.classList.toggle('pointer-events-none', !visible);
    };

    const bindFallbacks = () => {
        document.querySelectorAll('[data-logo-fallback]').forEach((image) => {
            on(image, 'error', () => {
                const logo = document.createElement('span');
                const white = image.dataset.logoFallback === 'white';
                logo.className = 'font-display font-extrabold text-2xl tracking-tight';
                logo.style.color = white ? '#fff' : '#e82118';
                logo.innerHTML = `ULTRA<span style="color:${white ? '#ffcc07' : '#203263'}">POP</span>`;
                image.replaceWith(logo);
            }, { once: true });
        });

        document.querySelectorAll('[data-banner-fallback]').forEach((image) => {
            on(image, 'error', () => {
                const fallback = document.createElement('div');
                fallback.className = 'home-hero__media-fallback w-full h-[300px] md:h-[480px] flex items-center justify-center';
                fallback.style.background = `linear-gradient(135deg,${image.dataset.fallbackColor},#203263)`;
                fallback.innerHTML = `<span class="font-display text-white text-4xl font-extrabold opacity-90">${image.dataset.bannerFallback}</span>`;
                image.replaceWith(fallback);
            }, { once: true });
        });

        document.querySelectorAll('[data-hide-on-error]').forEach((image) => {
            const remove = () => (image.closest('[data-hide-wrapper]') || image).remove();

            if (image.complete && image.currentSrc && image.naturalWidth === 0) {
                remove();
                return;
            }

            on(image, 'error', remove, { once: true });
        });
    };

    document.querySelectorAll('[data-action="search-open"]').forEach((button) => on(button, 'click', openSearch));
    document.querySelectorAll('[data-action="search-close"]').forEach((button) => on(button, 'click', closeSearch));
    document.querySelectorAll('[data-action="cart-open"]').forEach((button) => on(button, 'click', openCart));
    document.querySelectorAll('[data-action="cart-close"]').forEach((button) => on(button, 'click', closeCart));
    document.querySelectorAll('.shop-product-card[data-product-url]').forEach((card) => {
        on(card, 'click', (event) => {
            if (!shouldIgnoreCardNavigation(event)) {
                visitCard(card);
            }
        });
        on(card, 'keydown', (event) => {
            if ((event.key === 'Enter' || event.key === ' ') && !shouldIgnoreCardNavigation(event)) {
                event.preventDefault();
                visitCard(card);
            }
        });
    });
    document.querySelectorAll('[data-action="carousel-prev"]').forEach((button) => on(button, 'click', () => goToSlide(slideIndex - 1)));
    document.querySelectorAll('[data-action="carousel-next"]').forEach((button) => on(button, 'click', () => goToSlide(slideIndex + 1)));
    document.querySelectorAll('[data-action="back-to-top"]').forEach((button) => on(button, 'click', () => window.scrollTo({ top: 0, behavior: 'smooth' })));
    document.querySelectorAll('[data-continue-shopping]').forEach(prepareContinueShoppingLink);
    on(document, 'click', (event) => {
        const link = event.target.closest('[data-continue-shopping]');

        if (!link) {
            return;
        }

        const state = prepareContinueShoppingLink(link);

        if (state
            && event.button === 0
            && !event.metaKey
            && !event.ctrlKey
            && !event.shiftKey
            && !event.altKey
        ) {
            writeCatalogState(catalogRestoreKey, state);
        }
    });
    on(document, 'turbo:before-visit', rememberCatalogState);
    on(document, 'keydown', (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            openSearch();
        }

        if (event.key === 'Escape') {
            closeSearch();
            closeCart();
            closePromoPopup();
        }
    });

    on(window, 'scroll', () => {
        triggerReveals();
        updateBackToTop();

        if (app.dataset.page === 'shop') {
            window.clearTimeout(catalogStateTimer);
            catalogStateTimer = window.setTimeout(rememberCatalogState, 160);
        }
    }, { passive: true });

    const carousel = document.querySelector('.home-hero__viewport');
    on(carousel, 'pointerenter', () => window.clearInterval(carouselTimer));
    on(carousel, 'pointerleave', resetCarouselTimer);

    bindFallbacks();
    markActiveSlide();
    renderCarouselDots();
    resetCarouselTimer();
    triggerReveals();
    updateBackToTop();
    const catalogStateRestored = restoreCatalogState();

    if (!catalogStateRestored) {
        rememberCatalogState();
    }

    return () => {
        abortController.abort();
        window.clearInterval(carouselTimer);
        window.clearTimeout(promoPopupTimer);
        window.clearTimeout(promoPopupCloseTimer);
        window.clearTimeout(catalogStateTimer);
        setBodyLocked(false);
        document.getElementById('search-modal')?.classList.add('hidden');
        document.getElementById('product-preview')?.classList.add('hidden');
        document.getElementById('product-preview')?.classList.remove('open');
        document.getElementById('cart-overlay')?.classList.add('hidden');
        cartDrawer?.classList.remove('open');

        if (cartDrawer) {
            cartDrawer.inert = true;
        }
    };
}

function bootStorefront() {
    disposeCurrentPage();
    disposeCurrentPage = initializeStorefront();
    window.Turbo?.setProgressBarDelay(120);
}

document.addEventListener('turbo:load', bootStorefront);
document.addEventListener('turbo:before-visit', () => document.documentElement.classList.add('is-page-changing'));
document.addEventListener('turbo:load', () => {
    window.setTimeout(() => document.documentElement.classList.remove('is-page-changing'), 260);
});
document.addEventListener('turbo:before-cache', () => {
    disposeCurrentPage();
    disposeCurrentPage = () => {};
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootStorefront, { once: true });
} else {
    queueMicrotask(bootStorefront);
}
