type Fila = Record<string, unknown>;

const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const fecha = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

function numero(v: unknown): number | null {
  if (typeof v !== "number" && !texto(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function convertir(r: Fila, ahora: string) {
  const codigo = texto(r.codigoFraccionamiento);
  const codigoRuta = texto(r.codigoRuta);
  const tarifa = numero(r.tarifaRegular);
  if (!codigo || !codigoRuta || tarifa === null) return null;
  return {
    codigo_fraccionamiento: codigo,
    codigo_ruta: codigoRuta,
    nombre_ruta: texto(r.nombreRuta),
    codigo_ramal: texto(r.codigoRamal) || null,
    nombre_ramal: texto(r.nombreRamal) || null,
    nombre_fraccionamiento: texto(r.nombreFraccionamiento) || texto(r.nombreRamal),
    km: numero(r.promedioKmViaje),
    tarifa_regular: tarifa,
    tarifa_adulto_mayor: numero(r.tarifaAdultoMayor),
    resolucion: texto(r.resolucion) || null,
    fecha_vigencia: fecha(r.fechaVigencia),
    operadores: texto(r.operadores) || null,
    vigente: true,
    actualizado_at: ahora,
  };
}

export function prepararTarifas(filas: unknown[], ahora: string) {
  const porCodigo = new Map<string, NonNullable<ReturnType<typeof convertir>>>();
  const distanciasEnDisputa = new Set<string>();

  for (const fila of filas) {
    if (!fila || typeof fila !== "object") continue;
    const tarifa = convertir(fila as Fila, ahora);
    if (!tarifa) continue;

    const codigo = tarifa.codigo_fraccionamiento;
    const anterior = porCodigo.get(codigo);
    if (!anterior) {
      porCodigo.set(codigo, tarifa);
      continue;
    }

    // La distancia es informativa. Si lo demás coincide, podemos usar el
    // precio oficial y dejar la distancia sin publicar mientras discrepe.
    const { km: kmAnterior, ...datosAnteriores } = anterior;
    const { km, ...datos } = tarifa;
    if (JSON.stringify(datosAnteriores) !== JSON.stringify(datos)) {
      throw new Error(`ARESEP devolvió datos contradictorios para el tramo ${codigo}.`);
    }
    if (kmAnterior !== km) {
      anterior.km = null;
      distanciasEnDisputa.add(codigo);
    }
  }

  return { tarifas: [...porCodigo.values()], distanciasEnDisputa: [...distanciasEnDisputa] };
}
