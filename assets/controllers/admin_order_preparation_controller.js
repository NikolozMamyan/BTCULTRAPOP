/* stimulusFetch: 'lazy' */
import { Controller } from '@hotwired/stimulus';

export default class extends Controller {
    static targets = [
        'cameraButton', 'finishButton', 'item', 'manualInput', 'message', 'preparedTotal',
        'progressBar', 'progressText', 'remainingTotal', 'status', 'video',
        'missingDates', 'completionHint', 'review', 'reviewItems', 'reviewConfirm',
    ];

    static values = {
        cameraErrorText: String,
        completeUrl: String,
        confirmText: String,
        finishText: String,
        invalidText: String,
        readyText: String,
        savingText: String,
        scanUrl: String,
        scanningText: String,
        stopText: String,
        token: String,
        exported: Boolean,
        notificationSent: Boolean,
        complete: Boolean,
        remainingQuantity: Number,
        missingDates: Number,
        waitingQuantitiesText: String,
        waitingDatesText: String,
        readyToFinishText: String,
        retryMailText: String,
        mailPendingText: String,
        expirySavingText: String,
        successText: String,
    };

    connect() {
        this.detector = null;
        this.inFlight = false;
        this.pendingChanges = 0;
        this.requestQueue = Promise.resolve();
        this.completing = false;
        this.lockedCode = null;
        this.scanFrame = null;
        this.scanning = false;
        this.stream = null;
        this.hardwareBuffer = '';
        this.hardwareTimer = null;
        this.handleHardwareScanner = this.handleHardwareScanner.bind(this);
        document.addEventListener('keydown', this.handleHardwareScanner);

        if (this.hasCameraButtonTarget) {
            this.cameraButtonContent = this.cameraButtonTarget.innerHTML;
        }

        if (this.hasManualInputTarget) {
            this.manualInputTarget.focus({ preventScroll: true });
        }
        if (this.hasFinishButtonTarget) this.finishButtonContent = this.finishButtonTarget.innerHTML;
        this.refreshCompletionState();
    }

    disconnect() {
        this.stopCamera();
        this.closeReview();
        document.removeEventListener('keydown', this.handleHardwareScanner);

        if (this.hardwareTimer) {
            window.clearTimeout(this.hardwareTimer);
        }
    }

    async toggleCamera() {
        if (this.scanning || this.stream) {
            this.stopCamera();
            this.setStatus(this.readyTextValue);

            return;
        }

        await this.startCamera();
    }

    async startCamera() {
        if (!navigator.mediaDevices?.getUserMedia || !('BarcodeDetector' in window)) {
            this.setStatus(this.cameraErrorTextValue, 'error');

            return;
        }

        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false,
            });
            this.videoTarget.srcObject = this.stream;
            await this.videoTarget.play();
            this.detector = new window.BarcodeDetector({ formats: await this.supportedBarcodeFormats() });
            this.scanning = true;
            this.cameraButtonTarget.classList.add('is-active');
            this.cameraButtonTarget.innerHTML = `<i class="fa-solid fa-stop"></i> ${this.escapeHtml(this.stopTextValue)}`;
            this.setStatus(this.scanningTextValue);
            this.detectBarcode();
        } catch (error) {
            this.stopCamera();
            this.setStatus(this.cameraErrorTextValue, 'error');
        }
    }

    stopCamera() {
        this.scanning = false;

        if (this.scanFrame) {
            window.cancelAnimationFrame(this.scanFrame);
            this.scanFrame = null;
        }

        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = null;

        if (this.hasVideoTarget) {
            this.videoTarget.srcObject = null;
        }

        if (this.hasCameraButtonTarget) {
            this.cameraButtonTarget.classList.remove('is-active');
            this.cameraButtonTarget.innerHTML = this.cameraButtonContent;
        }
    }

    async detectBarcode() {
        if (!this.scanning || !this.detector) {
            return;
        }

        try {
            const barcodes = await this.detector.detect(this.videoTarget);
            const code = barcodes.find((candidate) => candidate.rawValue)?.rawValue || null;

            if (!code) {
                this.lockedCode = null;
            } else if (!this.inFlight && !this.pendingChanges && !this.completing && code !== this.lockedCode) {
                this.lockedCode = code;
                await this.submitCode(code);
            }
        } catch (error) {
            this.setStatus(this.cameraErrorTextValue, 'error');
        }

        if (this.scanning) {
            this.scanFrame = window.requestAnimationFrame(() => this.detectBarcode());
        }
    }

    async submitManual(event) {
        event.preventDefault();
        const code = this.manualInputTarget.value;
        if (await this.submitCode(code)) {
            this.manualInputTarget.value = '';
            this.manualInputTarget.focus();
        }
    }

    async submitCode(rawCode) {
        const code = String(rawCode || '').replace(/\D/g, '');

        if (!/^\d{8,13}$/.test(code)) {
            this.showMessage(this.invalidTextValue, 'error');

            return;
        }

        if (this.inFlight || this.pendingChanges || this.completing || this.exportedValue || !this.hasManualInputTarget) {
            return false;
        }

        this.setStatus(`${this.scanningTextValue} ${code}`);

        try {
            const payload = await this.queueChange(this.scanUrlValue, { ean: code });
            this.showMessage(payload.message, 'success');
            return true;
        } catch (error) {
            this.showMessage(error.message, 'error');
            return false;
        } finally {
            this.setStatus(this.scanning ? this.scanningTextValue : this.readyTextValue);
        }
    }

    adjustQuantity(event) {
        const row = event.currentTarget.closest('[data-item-id]');
        const input = row?.querySelector('input[type="number"]');

        if (!input) {
            return;
        }

        const next = Number(input.value) + Number(event.params.step || 0);
        const quantity = Math.max(0, Math.min(Number(input.max), next));
        input.value = quantity;
        this.saveItem(row, { quantity });
    }

    changeQuantity(event) {
        const row = event.currentTarget.closest('[data-item-id]');
        const input = event.currentTarget;
        const quantity = Math.max(0, Math.min(Number(input.max), Number(input.value)));
        this.saveItem(row, { quantity });
    }

    changeExpiryDate(event) {
        this.saveItem(event.currentTarget.closest('[data-item-id]'), { expiryDate: event.currentTarget.value });
    }

    async saveItem(row, values) {
        if (!row || this.completing || this.exportedValue) {
            return;
        }

        this.setStatus('expiryDate' in values ? this.expirySavingTextValue : this.savingTextValue);

        try {
            await this.queueChange(row.dataset.quantityUrl, values, row);
        } catch (error) {
            if ('expiryDate' in values) row.querySelector('[data-expiry-date]').value = row.dataset.expiryDate || '';
            else row.querySelector('input[type="number"]').value = row.dataset.preparedQuantity;
            this.showMessage(error.message, 'error');
        } finally {
            this.setStatus(this.scanning ? this.scanningTextValue : this.readyTextValue);
        }
    }

    queueChange(url, body, row = null) {
        this.pendingChanges += 1;
        this.refreshCompletionState();
        const task = this.requestQueue.then(async () => {
            this.inFlight = true;
            row?.classList.add('is-saving');
            try {
                const payload = await this.request(url, body);
                this.applyPayload(payload);
                return payload;
            } finally {
                row?.classList.remove('is-saving');
                this.inFlight = false;
                this.pendingChanges -= 1;
                this.refreshCompletionState();
            }
        });
        this.requestQueue = task.catch(() => {});
        return task;
    }

    complete() {
        if (this.completing || this.pendingChanges || this.inFlight || this.notificationSentValue) return;
        if (this.exportedValue) { this.confirmComplete(); return; }
        if (!this.completeValue) return;
        this.stopCamera();
        this.reviewItemsTarget.replaceChildren();
        this.itemTargets.forEach((row) => {
            const item = document.createElement('article');
            const name = document.createElement('strong');
            name.textContent = `${row.dataset.productName} · ${row.dataset.productReference || ''}`;
            const details = document.createElement('span');
            const date = row.querySelector('[data-expiry-date]').value;
            details.textContent = `× ${row.dataset.preparedQuantity} · ${date.split('-').reverse().join('/')}`;
            item.append(name, details);
            this.reviewItemsTarget.append(item);
        });
        this.reviewTarget.showModal();
    }

    closeReview() {
        if (this.hasReviewTarget && this.reviewTarget.open) this.reviewTarget.close();
    }

    async confirmComplete() {
        if (this.completing || this.pendingChanges || this.inFlight || this.notificationSentValue || (!this.completeValue && !this.exportedValue)) return;
        this.completing = true;
        this.refreshCompletionState();
        this.reviewConfirmTarget.disabled = true;
        this.stopCamera();

        const button = this.finishButtonTarget;
        const originalContent = button.innerHTML;
        button.disabled = true;
        button.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${this.escapeHtml(this.finishTextValue)}`;

        try {
            const payload = await this.request(this.completeUrlValue, {});
            this.exportedValue = Boolean(payload.exported);
            this.notificationSentValue = Boolean(payload.notification_sent);
            this.closeReview();
            this.showMessage(payload.message, payload.notification_sent ? 'success' : 'warning');
            if (payload.redirectUrl) window.setTimeout(() => { window.location.href = payload.redirectUrl; }, 800);
        } catch (error) {
            this.closeReview();
            this.showMessage(error.message, 'error');
        } finally {
            this.completing = false;
            button.innerHTML = originalContent;
            this.reviewConfirmTarget.disabled = false;
            this.refreshCompletionState();
        }
    }

    applyPayload(payload) {
        if (payload.item) {
            const row = this.itemTargets.find((candidate) => Number(candidate.dataset.itemId) === Number(payload.item.id));

            if (row) {
                row.classList.toggle('is-complete', Boolean(payload.item.complete));
                const input = row.querySelector('input[type="number"]');
                const label = row.querySelector('[data-prepared-label]');
                const expiryInput = row.querySelector('[data-expiry-date]');

                if (input) input.value = payload.item.prepared_quantity;
                if (label) label.textContent = `${payload.item.prepared_quantity} / ${payload.item.quantity}`;
                if (expiryInput) expiryInput.value = payload.item.expiry_date || '';
                row.dataset.preparedQuantity = payload.item.prepared_quantity;
                row.dataset.expiryDate = payload.item.expiry_date || '';
                if (payload.message) {
                    this.itemTargets.forEach((item) => item.classList.remove('is-last-scanned'));
                    row.classList.add('is-last-scanned');
                    if (!this.scanning) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
            }
        }

        if (payload.preparation) {
            const preparation = payload.preparation;
            this.progressBarTarget.style.width = `${preparation.progress}%`;
            this.progressTextTarget.textContent = `${preparation.progress}%`;
            this.preparedTotalTarget.textContent = preparation.prepared_quantity;
            this.remainingTotalTarget.textContent = preparation.remaining_quantity;
            this.missingDatesTarget.textContent = preparation.missing_expiry_dates;
            this.completeValue = preparation.complete;
            this.remainingQuantityValue = preparation.remaining_quantity;
            this.missingDatesValue = preparation.missing_expiry_dates;
            this.refreshCompletionState();
        }
    }

    refreshCompletionState() {
        if (!this.hasFinishButtonTarget) return;
        this.finishButtonTarget.disabled = this.completing || this.pendingChanges > 0 || this.inFlight
            || (this.exportedValue ? this.notificationSentValue : !this.completeValue);
        if (!this.completing) {
            this.finishButtonTarget.innerHTML = this.exportedValue && !this.notificationSentValue
                ? `<i class="fa-solid fa-envelope"></i> ${this.escapeHtml(this.retryMailTextValue)}`
                : this.finishButtonContent;
        }
        if (this.hasCompletionHintTarget) {
            this.completionHintTarget.textContent = this.exportedValue ? (this.notificationSentValue ? this.successTextValue : this.mailPendingTextValue)
                : this.remainingQuantityValue > 0 ? this.waitingQuantitiesTextValue.replace('%count%', this.remainingQuantityValue)
                : this.missingDatesValue > 0 ? this.waitingDatesTextValue.replace('%count%', this.missingDatesValue)
                : this.readyToFinishTextValue;
        }
        this.element.querySelectorAll('.admin-preparation-item input, .admin-preparation-item button, .admin-preparation-scanner input, .admin-preparation-scanner button').forEach((control) => {
            control.disabled = this.completing || this.exportedValue;
        });
    }

    async request(url, body) {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-Token': this.tokenValue,
                'X-Requested-With': 'XMLHttpRequest',
            },
            credentials: 'same-origin',
            body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => ({}));

        if (!response.ok || payload.ok === false) {
            throw new Error(payload.message || `Erreur HTTP ${response.status}`);
        }

        return payload;
    }

    handleHardwareScanner(event) {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
            return;
        }

        if (event.key === 'Enter' && this.hardwareBuffer) {
            const code = this.hardwareBuffer;
            this.hardwareBuffer = '';
            this.submitCode(code);
            event.preventDefault();

            return;
        }

        if (!/^\d$/.test(event.key)) {
            return;
        }

        this.hardwareBuffer += event.key;
        window.clearTimeout(this.hardwareTimer);
        this.hardwareTimer = window.setTimeout(() => { this.hardwareBuffer = ''; }, 120);
    }

    showMessage(message, tone) {
        this.messageTarget.className = `admin-preparation-message is-${tone}`;
        this.messageTarget.innerHTML = `<i class="fa-solid ${tone === 'success' ? 'fa-circle-check' : 'fa-triangle-exclamation'}"></i><span>${this.escapeHtml(message)}</span>`;
    }

    setStatus(message, tone = '') {
        if (this.hasStatusTarget) {
            this.statusTarget.textContent = message || '';
            this.statusTarget.classList.toggle('is-error', tone === 'error');
        }
    }

    escapeHtml(value) {
        return String(value)
            .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;').replaceAll("'", '&#039;');
    }

    async supportedBarcodeFormats() {
        const requested = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

        if (!window.BarcodeDetector.getSupportedFormats) {
            return requested;
        }

        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = requested.filter((format) => supported.includes(format));

        return formats.length ? formats : requested;
    }
}
