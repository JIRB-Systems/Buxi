import { coincideBusqueda, normalizarBusqueda } from './buscar';

describe('buscar', () => {
  it('quita tildes, mayúsculas y signos', () => {
    expect(normalizarBusqueda('San José - Cartago')).toBe('san jose cartago');
    expect(normalizarBusqueda('  Tibás  ')).toBe('tibas');
    expect(normalizarBusqueda(null)).toBe('');
  });

  it('encuentra sin tildes y en cualquier orden', () => {
    expect(coincideBusqueda('San José - Cartago', 'san jose')).toBeTrue();
    expect(coincideBusqueda('San José - Cartago', 'cartago san jose')).toBeTrue();
    expect(coincideBusqueda('San José - Alajuela', 'jose alajuela')).toBeTrue();
  });

  it('pide todas las palabras', () => {
    expect(coincideBusqueda('San José - Cartago', 'san jose heredia')).toBeFalse();
  });

  it('una consulta vacía no filtra', () => {
    expect(coincideBusqueda('lo que sea', '   ')).toBeTrue();
  });
});
