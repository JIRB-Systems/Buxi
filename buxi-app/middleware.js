// Portada de buxci.com.
//
// buxci.com y app.buxci.com sirven el mismo deploy. En buxci.com, la portada
// (/ y /empresas) es la landing estática de landing/, copiada al build en
// www/portada/ (ver angular.json). No alcanza con un rewrite de vercel.json:
// el sistema de archivos tiene prioridad sobre los rewrites, y www/index.html
// (la app) ganaría siempre en "/". El middleware corre antes.
//
// Solo actúa en estas cuatro rutas y solo en buxci.com / www.buxci.com. En
// cualquier otro dominio (app.buxci.com, previews) no devuelve nada y la
// petición sigue como siempre.
import { rewrite } from '@vercel/functions';

export const config = {
  matcher: ['/', '/empresas', '/robots.txt', '/sitemap.xml'],
};

const PORTADA = new Set(['buxci.com', 'www.buxci.com']);
const DESTINO = {
  '/': '/portada/index.html',
  '/empresas': '/portada/empresas.html',
  '/robots.txt': '/portada/robots.txt',
  '/sitemap.xml': '/portada/sitemap.xml',
};

export default function middleware(request) {
  const url = new URL(request.url);
  if (!PORTADA.has(url.hostname)) return;
  const destino = DESTINO[url.pathname];
  if (!destino) return;
  return rewrite(new URL(destino, url));
}
