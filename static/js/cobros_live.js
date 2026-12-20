(function () {
    'use strict';

    const status = document.getElementById('cobros-live-status');
    if (!status) return;

    const button = status.querySelector('button');
    const message = status.querySelector('[role="status"]');
    const lastCheck = status.querySelector('[data-live-time]');
    if (!button || !message || !lastCheck) return;
    const timeFormat = new Intl.DateTimeFormat('es-UY', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const manual = status.dataset.manual === 'true';
    const interval = 3000;
    const idleDelay = 1500;
    const positionKey = 'sonrisarCobrosLivePosition';
    const scrollAreas = '.hp-month-scroll, .table-wrap, .gr-table-wrap, .annual-table-scroll, .table-responsive';
    const fields = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select';
    const original = new WeakMap();
    const newEdits = new WeakSet();
    let pending = false;
    let checking = false;
    let leaving = false;
    let submitting = false;
    let stopped = false;
    let timer;
    let lastInteraction = Date.now();

    function value(field) {
        if (['checkbox', 'radio'].includes(field.type)) return field.checked;
        if (field.type === 'file') return field.value;
        if (field.multiple) return JSON.stringify(Array.from(field.selectedOptions, option => option.value));
        return field.value;
    }

    for (const field of document.querySelectorAll(fields)) {
        original.set(field, value(field));
    }

    function editing() {
        // A focused but unchanged filter or amount field is not an unsaved
        // operation. Recent interaction and all dirty values remain protected.
        const active = document.activeElement;
        return Boolean(active?.matches('[contenteditable="true"], input[type="file"]')
            || document.querySelector('dialog[open], .modal.show, .offcanvas.show, .dropdown-menu.show, .select2-container--open, [aria-busy="true"]')
            || Array.from(document.querySelectorAll(fields)).some(field =>
                original.has(field) ? original.get(field) !== value(field) : newEdits.has(field)));
    }

    function busy() {
        return submitting || editing();
    }

    function savePosition() {
        try {
            const anchors = Array.from(document.querySelectorAll('[data-live-anchor][id]'));
            const anchor = anchors.find(el => {
                const bounds = el.getBoundingClientRect();
                return !el.closest(scrollAreas) && bounds.bottom > 0 && bounds.top < window.innerHeight;
            });
            const areas = Array.from(document.querySelectorAll(scrollAreas));
            const panels = areas.map(el => {
                const bounds = el.getBoundingClientRect();
                const first = Array.from(el.querySelectorAll('[data-live-anchor][id]')).find(item => {
                    const rect = item.getBoundingClientRect();
                    return rect.bottom > bounds.top && rect.top < bounds.bottom;
                });
                return {
                    id: el.id || '', x: el.scrollLeft, y: el.scrollTop,
                    anchor: first?.id || '',
                    offset: first ? first.getBoundingClientRect().top - bounds.top : 0,
                };
            });
            sessionStorage.setItem(positionKey, JSON.stringify({
                url: location.pathname + location.search,
                x: window.scrollX, y: window.scrollY,
                anchor: anchor?.id || '',
                offset: anchor ? anchor.getBoundingClientRect().top : 0,
                panels, savedAt: Date.now(),
            }));
            return true;
        } catch (_) {
            return false;
        }
    }

    function restorePosition() {
        let saved;
        try {
            saved = JSON.parse(sessionStorage.getItem(positionKey));
            if (!saved || saved.url !== location.pathname + location.search) return;
            sessionStorage.removeItem(positionKey);
        } catch (_) { return; }
        if (!Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > 300000) return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const anchor = saved.anchor && document.getElementById(saved.anchor);
            const y = anchor && Number.isFinite(saved.offset)
                ? window.scrollY + anchor.getBoundingClientRect().top - saved.offset : saved.y;
            window.scrollTo(Number.isFinite(saved.x) ? saved.x : 0, Number.isFinite(y) ? Math.max(0, y) : 0);
            const areas = Array.from(document.querySelectorAll(scrollAreas));
            const panels = Array.isArray(saved.panels) ? saved.panels : [];
            panels.forEach((panel, i) => {
                const el = panel.id ? document.getElementById(panel.id) :
                    areas.length === panels.length ? areas[i] : null;
                if (!el || !el.matches(scrollAreas)) return;
                if (Number.isFinite(panel.x)) el.scrollLeft = panel.x;
                const first = panel.anchor && document.getElementById(panel.anchor);
                const y = first && el.contains(first) && Number.isFinite(panel.offset)
                    ? el.scrollTop + first.getBoundingClientRect().top - el.getBoundingClientRect().top - panel.offset
                    : panel.y;
                if (Number.isFinite(y)) el.scrollTop = Math.max(0, y);
            });
        }));
    }

    function show(text, showButton = false) {
        if (message.textContent !== text) message.textContent = text;
        button.hidden = !showButton;
        button.disabled = busy();
    }

    function refresh(force = false) {
        if (!pending || leaving || document.hidden) return;
        if (busy() || (manual && !force) || (!force && Date.now() - lastInteraction < idleDelay)) return;
        if (!force && !savePosition()) {
            show('Hay cambios nuevos. Pulsá Actualizar para verlos.', true);
            return;
        }
        if (force) savePosition();
        leaving = true;
        clearTimeout(timer);
        show('Actualizando…');
        location.reload();
    }

    function schedule() {
        clearTimeout(timer);
        if (!stopped && !leaving && !document.hidden) timer = setTimeout(check, interval);
    }

    async function check() {
        if (document.hidden || checking || leaving || stopped) return;
        if (!navigator.onLine) {
            show('Sin conexión. Se actualizará al reconectar.', pending);
            schedule();
            return;
        }
        checking = true;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch(status.dataset.url, {
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'manual',
                signal: controller.signal,
                headers: {Accept: 'application/json'},
            });
            if (response.redirected || response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
                stopped = true;
                pending = true;
                button.textContent = 'Volver a ingresar';
                show('La sesión terminó. Guardá tu trabajo antes de volver a ingresar.', true);
                return;
            }
            if (!response.ok) throw new Error('Revision request failed');
            const {revision} = await response.json();
            if (typeof revision !== 'string') throw new Error('Invalid revision');
            lastCheck.textContent = 'Última comprobación ' + timeFormat.format(new Date());
            lastCheck.hidden = false;
            // Always compare to the displayed page, not the last poll.
            pending = revision !== status.dataset.revision;
            if (pending) {
                if (busy()) show('Hay cambios nuevos. Actualizaremos al terminar tu trabajo.', true);
                else if (manual) show('Hay cambios nuevos. Actualizá con tu PIN.', true);
                else show('Hay cambios nuevos. Actualizando automáticamente…', true);
                refresh();
            } else {
                show(manual ? 'Avisos de cambios activos · Acceso protegido' : 'Actualización automática activa');
            }
        } catch (_) {
            show('Sin conexión con la actualización automática. Reintentando…', pending);
        } finally {
            clearTimeout(timeout);
            checking = false;
            schedule();
        }
    }

    button.addEventListener('click', () => refresh(true));
    for (const event of ['pointerdown', 'keydown', 'input', 'change', 'touchstart', 'scroll']) {
        document.addEventListener(event, () => { lastInteraction = Date.now(); }, {capture: true, passive: true});
    }
    for (const event of ['input', 'change']) {
        document.addEventListener(event, event => {
            if (event.target.matches?.(fields) && !original.has(event.target)) newEdits.add(event.target);
            if (pending) button.disabled = busy();
        }, true);
    }
    document.addEventListener('submit', event => {
        lastInteraction = Date.now();
        submitting = true;
        // Protect real form submissions (including DGI operations). Canceled
        // forms, new tabs and downloads leave the current page usable.
        setTimeout(() => {
            const target = event.submitter?.getAttribute('formtarget') || event.target.target;
            const download = event.target.method?.toLowerCase() === 'get'
                && event.submitter?.name === 'salida' && event.submitter.value === 'excel';
            if (event.defaultPrevented || (target && target !== '_self') || download) submitting = false;
        }, 0);
    }, true);
    if (document.readyState === 'complete') restorePosition();
    else window.addEventListener('load', restorePosition, {once: true});
    window.addEventListener('pagehide', () => { leaving = true; clearTimeout(timer); });
    window.addEventListener('pageshow', () => { leaving = false; submitting = false; check(); });
    document.addEventListener('visibilitychange', () => { clearTimeout(timer); check(); });
    window.addEventListener('online', () => { clearTimeout(timer); check(); });
    check();
}());
