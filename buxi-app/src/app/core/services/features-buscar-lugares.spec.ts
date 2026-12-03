import { FeaturesService } from './features.service';

// El buscador de lugares consultaba solo la función `geocode` de Supabase, que
// devolvía la lista vacía para todo. Ahora consulta OpenStreetMap y MapTiler
// directo y junta lo que llegue.
describe('FeaturesService · buscar lugares', () => {
  let service: FeaturesService;
  let respuestas: (url: string) => any;
  let urls: string[];

  beforeEach(() => {
    service = new FeaturesService();
    urls = [];
    (service as any).supabase = {
      from: () => ({ select: () => ({ ilike: () => ({ limit: async () => ({ data: [], error: null }) }) }) }),
    };
    spyOn(window, 'fetch').and.callFake(async (input: any) => {
      const url = String(input);
      urls.push(url);
      const body = respuestas(url);
      if (body === undefined) throw new Error('sin red');
      return new Response(JSON.stringify(body), { status: 200 });
    });
  });

  it('junta OpenStreetMap y MapTiler sin repetir el mismo lugar', async () => {
    respuestas = (url) => url.includes('nominatim')
      ? (url.includes('q=Liberia') ? [{ display_name: 'Liberia, Guanacaste, Costa Rica', lat: '10.6320', lon: '-85.4393' }] : [])
      : { features: [
          { place_name: 'Liberia, Costa Rica', center: [-85.4391, 10.6318] },
          { place_name: 'Liberia Centro, Costa Rica', center: [-85.43, 10.63] },
        ] };
    const r = await service.searchPlaces('Liberia');
    expect(r.map(x => x.label)).toEqual(['Liberia, Guanacaste, Costa Rica', 'Liberia Centro, Costa Rica']);
    expect(urls.some(u => u.includes('supabase.co/functions/v1/geocode'))).toBeFalse();
  });

  it('si OpenStreetMap no responde, quedan los de MapTiler', async () => {
    respuestas = (url) => url.includes('nominatim') ? undefined : { features: [{ place_name: 'Cartago, Costa Rica', center: [-83.92, 9.86] }] };
    const r = await service.searchPlaces('Cartago');
    expect(r).toEqual([{ label: 'Cartago, Costa Rica', lat: 9.86, lng: -83.92 }]);
  });

  it('geocode usa el primero que encuentre', async () => {
    respuestas = (url) => url.includes('nominatim') ? [] : { features: [{ place_name: 'Heredia, Costa Rica', center: [-84.11, 10.0] }] };
    expect(await service.geocode('Heredia')).toEqual({ lat: 10.0, lng: -84.11 });
  });
});
