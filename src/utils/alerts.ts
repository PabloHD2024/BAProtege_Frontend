import type { AlertSeverity } from '../services/api';

/** Nombres legibles de los tipos de evento del backend. */
export const EVENT_LABEL: Record<string, string> = {
    domain: 'Acceso a dominio',
    keyword: 'Palabra clave',
    regex: 'Patrón bloqueado',
    uninstall_attempt: 'Intento de desinstalación',
    app_install_attempt: 'Intento de instalar una app',
    os_permission_change: 'Cambio de permisos',
    score_exceeded: 'Umbral de riesgo excedido',
    custom: 'Evento personalizado',
};

export function eventLabel(eventType: string): string {
    return EVENT_LABEL[eventType] ?? eventType;
}

/**
 * Severidad de las alertas. El backend usa `critical` para bloqueos (acción block) y
 * `warning` para advertencias (acción alert); `info` para el resto.
 * `color` es el nombre de un token de FIGMA_COLORS.
 */
export const SEVERITY_META: Record<AlertSeverity, { label: string; color: 'danger' | 'warning' | 'primary' }> = {
    critical: { label: 'Crítica', color: 'danger' },
    warning: { label: 'Advertencia', color: 'warning' },
    info: { label: 'Informativa', color: 'primary' },
};

export function severityMeta(severity: string) {
    return SEVERITY_META[severity as AlertSeverity] ?? SEVERITY_META.info;
}
