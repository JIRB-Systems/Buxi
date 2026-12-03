// Buscar texto como lo escribe la gente en el teléfono.
//
// Casi nadie pone tildes ni respeta el orden del nombre: escribe "san jose
// cartago" y espera encontrar "San José - Cartago". Con un `includes` del
// texto tal cual, "jose" no encuentra "José" y casi todas las rutas del país
// empiezan con "San José", así que el buscador de rutas parecía roto.

/** Minúsculas, sin tildes y sin signos: "San José - Cartago" → "san jose cartago" (la ñ queda como n, igual en los dos lados). */
export function normalizarBusqueda(texto: string | null | undefined): string {
  return (texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * ¿El texto tiene todas las palabras de la consulta, en cualquier orden?
 * `texto` puede venir ya normalizado (para no repetir el trabajo en listas
 * largas); normalizarlo de nuevo no le cambia nada.
 */
export function coincideBusqueda(texto: string | null | undefined, consulta: string | null | undefined): boolean {
  const palabras = normalizarBusqueda(consulta).split(' ').filter(Boolean);
  if (!palabras.length) return true;
  const t = normalizarBusqueda(texto);
  return palabras.every(p => t.includes(p));
}
