import { deepStrictEqual, equal, throws } from "node:assert/strict";
import { prepararTarifas } from "./tarifas.ts";

const ahora = "2026-12-02T10:00:00.000Z";
const tramo = {
  codigoFraccionamiento: "T7223",
  codigoRuta: "286",
  codigoRamal: "R2215",
  nombreFraccionamiento: "CIUDAD QUESADA-LOS ANGELES",
  tarifaRegular: "1330.00",
  tarifaAdultoMayor: "670.00",
  fechaVigencia: "2026-10-28T00:00:00.000",
  promedioKmViaje: "33.00",
};

Deno.test("las repeticiones del mismo tramo solo cuentan una vez", () => {
  const { tarifas, distanciasEnDisputa } = prepararTarifas([tramo, { ...tramo }], ahora);
  equal(tarifas.length, 1);
  equal(tarifas[0].km, 33);
  deepStrictEqual(distanciasEnDisputa, []);
});

Deno.test("conserva los precios de T7223 si solo difiere la distancia", () => {
  const segundo = { ...tramo, promedioKmViaje: "33.10" };
  const resultado = prepararTarifas([tramo, segundo], ahora);
  deepStrictEqual(resultado, prepararTarifas([segundo, tramo], ahora));
  equal(resultado.tarifas.length, 1);
  equal(resultado.tarifas[0].tarifa_regular, 1330);
  equal(resultado.tarifas[0].tarifa_adulto_mayor, 670);
  equal(resultado.tarifas[0].km, null);
  deepStrictEqual(resultado.distanciasEnDisputa, ["T7223"]);
});

Deno.test("si el precio discrepa, rechaza la descarga antes de guardarla", () => {
  const segundo = { ...tramo, tarifaRegular: "1350.00" };
  throws(() => prepararTarifas([tramo, segundo], ahora), /datos contradictorios.*T7223/);
});

Deno.test("una tarifa ausente se descarta y un precio cero se conserva", () => {
  const { tarifas } = prepararTarifas([tramo, { ...tramo, tarifaRegular: null }, {
    ...tramo, codigoFraccionamiento: "T7224", tarifaRegular: "0", tarifaAdultoMayor: null,
  }], ahora);
  equal(tarifas.length, 2);
  equal(tarifas[1].tarifa_regular, 0);
  equal(tarifas[1].tarifa_adulto_mayor, null);
});
