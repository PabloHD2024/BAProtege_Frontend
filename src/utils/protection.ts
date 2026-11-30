import type { ReportedEvent } from '../services/api';
import { normalizeRuleValue, parseAction, validateRuleValue, type RuleAction, type RuleEntry } from './rules';

export type RuleSource = 'system' | 'custom';

export type RuleMatch = {
    source: RuleSource;
    ruleType: 'domain';
    value: string;
    action: RuleAction;
};

export type DomainEvaluation = {
    input: string;
    /** Valor normalizado como lo hace el backend (hostname, minúsculas, sin "www."). */
    normalized: string;
    /** Error de validación del dominio ingresado (no se evaluó). */
    error: string | null;
    /** Reglas que coinciden, en orden de prioridad (la primera es la que se aplica). */
    matches: RuleMatch[];
    /** Acción efectiva: la de la regla aplicada, o null si no coincide ninguna. */
    action: RuleAction | null;
    /**
     * true si coincide en las dos listas con acciones distintas. El backend todavía no definió
     * qué lista tiene prioridad en ese caso, así que el resultado local puede no coincidir.
     */
    priorityConflict: boolean;
};

type DomainList = { domain: RuleEntry[] } | null;

/**
 * Orden en que se aplican las listas cuando un dominio coincide en ambas.
 *
 * PROVISORIO: el backend evita nuevos duplicados (una regla personalizada no puede repetir una
 * de la lista oficial), pero para los ya existentes todavía no confirmó el criterio: su consulta
 * en POST /events toma una sola coincidencia sin un orden definido. Mientras tanto se prioriza
 * la lista oficial y, si las acciones difieren, se marca `priorityConflict`.
 * Cuando el backend defina la prioridad, cambiar SOLO este orden para que coincidan.
 */
export const LIST_PRIORITY: readonly RuleSource[] = ['system', 'custom'];

/**
 * Evalúa un dominio contra las reglas sincronizadas.
 *
 * Replica la clasificación del backend para eventos de tipo `domain`
 * (event.services.js): normaliza el valor y busca coincidencia EXACTA con una regla
 * `domain` activa de la lista general o de la personalizada. No hay coincidencia parcial
 * ni por subdominio, igual que en el backend. Devuelve la acción de la regla, que no
 * siempre es un bloqueo.
 */
export function evaluateDomain(
    input: string,
    system: DomainList,
    custom: DomainList
): DomainEvaluation {
    const normalized = normalizeRuleValue('domain', input);
    const error = validateRuleValue('domain', normalized);
    if (error) return { input, normalized, error, matches: [], action: null, priorityConflict: false };

    const lists: Record<RuleSource, DomainList> = { system, custom };
    const matches: RuleMatch[] = [];
    for (const source of LIST_PRIORITY) {
        const rule = lists[source]?.domain.find(r => r.value === normalized);
        if (rule) matches.push({ source, ruleType: 'domain', value: normalized, action: rule.action });
    }

    const action = matches[0]?.action ?? null;
    const priorityConflict = new Set(matches.map(m => m.action)).size > 1;
    return { input, normalized, error: null, matches, action, priorityConflict };
}

const SOURCE_LABEL: Record<RuleSource, string> = {
    system: 'Lista general',
    custom: 'Lista personalizada',
};

/** Etiqueta legible de dónde viene la regla aplicada. */
export function originLabel(matches: RuleMatch[]): string {
    if (matches.length === 0) return '—';
    if (matches.length > 1 && matches.every(m => m.action === matches[0].action)) {
        return 'Lista general y lista personalizada';
    }
    return SOURCE_LABEL[matches[0].source];
}

/** Estado del registro del evento de prueba (POST /events) tras una simulación. */
export type EventRegistration =
    | { status: 'registering' }
    | { status: 'ok'; event: ReportedEvent }
    | { status: 'error'; message: string }
    | { status: 'skipped'; reason: string };

export type RegistrationView = {
    tone: 'neutral' | 'success' | 'warning';
    /** true solo si el backend registró el evento Y su acción coincide con la evaluación local. */
    confirmed: boolean;
    /** true si el backend clasificó con una acción distinta a la evaluación local. */
    inconsistent: boolean;
    messages: string[];
};

/** Acción que informó el backend, normalizada (null = sin coincidencia). */
export function backendAction(event: ReportedEvent): RuleAction | null {
    return parseAction(event.action);
}

const ACTION_TEXT: Record<RuleAction, string> = {
    block: 'bloqueo',
    alert: 'aviso (alerta)',
    log_only: 'solo registro',
};

function describeAction(action: RuleAction | null): string {
    return action ? ACTION_TEXT[action] : 'sin coincidencia';
}

/** Según el backend, block y alert generan alerta; log_only y sin coincidencia, no. */
function expectsAlert(action: RuleAction | null): boolean {
    return action === 'block' || action === 'alert';
}

/**
 * Traduce el resultado del registro a mensajes para el usuario.
 *
 * Compara la acción EXACTA de la evaluación local con la del backend (block, alert,
 * log_only o null): si difieren, el resultado no se presenta como confirmado. Si se generó
 * una alerta se informa solo a partir de `alert_generated`; nunca se afirma que se envió
 * una notificación push.
 */
export function describeRegistration(localAction: RuleAction | null, reg: EventRegistration): RegistrationView {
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
            const remote = backendAction(reg.event);
            const alertGenerated = reg.event.alert_generated === true;
            const alertMessage = alertGenerated
                ? 'Se registró una alerta en el backend. El responsable podrá verla en su historial.'
                : 'El backend no generó ninguna alerta.';

            if (remote !== localAction) {
                return {
                    tone: 'warning',
                    confirmed: false,
                    inconsistent: true,
                    messages: [
                        'Advertencia: el backend clasificó este dominio de forma distinta a la evaluación local.',
                        `Evaluación local: ${describeAction(localAction)}. Backend: ${describeAction(remote)}.`,
                        alertMessage,
                        'El resultado no está confirmado. Actualizá las reglas y volvé a probar.',
                    ],
                };
            }

            const confirmedText: Record<RuleAction, string> = {
                block: 'Evento registrado: el backend confirmó el bloqueo.',
                alert: 'Evento registrado: el backend confirmó una regla con acción de aviso.',
                log_only: 'Evento registrado: el backend confirmó una regla de solo registro.',
            };
            const messages = [
                localAction
                    ? confirmedText[localAction]
                    : 'Evento registrado: el backend confirmó que ninguna regla coincide con este dominio.',
                alertMessage,
            ];
            // La acción coincide, pero la alerta no es la esperada para esa acción
            const alertMismatch = expectsAlert(localAction) !== alertGenerated;
            if (alertMismatch) {
                messages.push(
                    alertGenerated
                        ? 'Atención: no se esperaba una alerta para esta acción.'
                        : 'Atención: se esperaba una alerta para esta acción y el backend no la generó.'
                );
            }
            return { tone: alertMismatch ? 'warning' : 'success', confirmed: true, inconsistent: false, messages };
        }
    }
}
