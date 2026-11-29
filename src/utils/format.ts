/** Fecha y hora legibles en es-AR; devuelve "—" si el valor falta o es inválido. */
export function formatDateTime(iso?: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('es-AR');
}

/** Hora (HH:MM) en es-AR a partir de un instante en milisegundos. */
export function formatTime(ms: number): string {
    return new Date(ms).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}
