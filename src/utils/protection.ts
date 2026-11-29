import type { ReportedEvent } from '../services/api';
import { normalizeRuleValue, validateRuleValue } from './rules';

export type RuleMatch = {
    source: 'system' | 'custom';
    ruleType: 'domain';
    value: string;
};

export type DomainEvaluation = {
    input: string;
    /** Valor normalizado como lo hace el backend (hostname, minúsculas, sin "www."). */
    normalized: string;
    /** Error de validación del dominio ingresado (no se evaluó). */
    error: string | null;
    matched: boolean;
    matches: RuleMatch[];
};

type DomainList = { domain: string[] } | null;

/**
 * Evalúa un dominio contra las reglas sincronizadas.
 *
 * Replica la clasificación del backend para eventos de tipo `domain`
 * (event.services.js): normaliza el valor y busca coincidencia EXACTA con una regla
 * `domain` activa de la lista general o de la personalizada. No hay coincidencia parcial
 * ni por subdominio, igual que en el backend.
 */
export function evaluateDomain(
    input: string,
    system: DomainList,
    custom: DomainList
): DomainEvaluation {
    const normalized = normalizeRuleValue('domain', input);
    const error = validateRuleValue('domain', normalized);
    if (error) return { input, normalized, error, matched: false, matches: [] };

    const matches: RuleMatch[] = [];
    // La lista personalizada es la de la familia: se informa primero
    if (custom?.domain.includes(normalized)) {
        matches.push({ source: 'custom', ruleType: 'domain', value: normalized });
    }
    if (system?.domain.includes(normalized)) {
        matches.push({ source: 'system', ruleType: 'domain', value: normalized });
    }
    return { input, normalized, error: null, matched: matches.length > 0, matches };
}

/** Etiqueta legible de dónde viene la regla que coincidió. */
export function originLabel(matches: RuleMatch[]): string {
    const custom = matches.some(m => m.source === 'custom');
    const system = matches.some(m => m.source === 'system');
    if (custom && system) return 'Lista personalizada y lista general';
    if (custom) return 'Lista personalizada';
    if (system) return 'Lista general';
    return '—';
}

/** Estado del registro del evento de prueba (POST /events) tras una simulación. */
export type EventRegistration =
    | { status: 'registering' }
    | { status: 'ok'; event: ReportedEvent }
    | { status: 'error'; message: string }
    | { status: 'skipped'; reason: string };

export type RegistrationView = {
    tone: 'neutral' | 'success' | 'warning';
    /** true solo si el backend registró el evento Y su clasificación coincide con la evaluación local. */
    confirmed: boolean;
    /** true si el backend clasificó distinto que la evaluación local. */
    inconsistent: boolean;
    messages: string[];
};

/** El backend considera que el evento fue un bloqueo/alerta (acción de la regla que coincidió). */
export function backendFlagged(event: ReportedEvent): boolean {
    return event.action === 'block' || event.action === 'alert';
}

/**
 * Traduce el resultado del registro a mensajes para el usuario.
 * Distingue la evaluación local de lo que informó el backend: si difieren, no se presenta
 * el resultado como confirmado. Tampoco se afirma que se envió una notificación push:
 * solo se informa si el backend registró una alerta.
 */
export function describeRegistration(matched: boolean, reg: EventRegistration): RegistrationView {
    switch (reg.status) {
        case 'registering':
            return { tone: 'neutral', confirmed: false, inconsistent: false, messages: ['Registrando evento de prueba…'] };

        case 'skipped':
            return { tone: 'warning', confirmed: false, inconsistent: false, messages: [reg.reason] };

        case 'error':
            return {
                tone: 'warning',
                confirmed: false,
                inconsistent: false,
                messages: [
                    `No se pudo registrar el evento en el backend: ${reg.message}`,
                    'El resultado corresponde solo a la evaluación local.',
                ],
            };

        case 'ok': {
            const flagged = backendFlagged(reg.event);
            if (flagged !== matched) {
                return {
                    tone: 'warning',
                    confirmed: false,
                    inconsistent: true,
                    messages: [
                        'Advertencia: el backend clasificó este dominio de forma distinta a la evaluación local.',
                        matched
                            ? 'Localmente coincide con una regla, pero el backend no registró un bloqueo.'
                            : 'Localmente no coincide con ninguna regla, pero el backend lo registró como bloqueo.',
                        'El resultado no está confirmado. Actualizá las reglas y volvé a probar.',
                    ],
                };
            }
            const alert = reg.event.alert_generated
                ? 'Se registró una alerta en el backend. El responsable podrá consultarla en su historial.'
                : 'El backend no generó una alerta para este evento.';
            if (matched) {
                return {
                    tone: 'success',
                    confirmed: true,
                    inconsistent: false,
                    messages: [
                        reg.event.action === 'alert'
                            ? 'Evento registrado: el backend confirmó una regla con acción de alerta.'
                            : 'Evento registrado: el backend confirmó el bloqueo.',
                        alert,
                    ],
                };
            }
            return {
                tone: 'success',
                confirmed: true,
                inconsistent: false,
                messages: [
                    'Evento registrado: el backend confirmó que no hay una regla de bloqueo para este dominio.',
                    reg.event.alert_generated ? alert : 'No se generó ninguna alerta.',
                ],
            };
        }
    }
}
