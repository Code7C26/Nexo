/**
 * sw.js — service worker de Nexo (PWA, CLAUDE.md §31; hist. §94)
 * -----------------------------------------------------------
 * Vive en la raíz de frontend/ para que su alcance sea todo el sitio ("/").
 * Lo registra sesion.js.
 *
 * Qué hace: que la app se pueda abrir sin conexión y muestre lo último que
 * cargó. No escribe sin conexión: los POST/PUT/PATCH/DELETE ni pasan por acá,
 * así que sin red fallan como siempre y api() avisa.
 *
 * Estrategia: primero la red, y lo guardado solo si la red no responde. No hay
 * build step que le ponga versión a cada archivo, así que un caché que sirva
 * primero lo guardado mostraría código viejo hasta cambiar VERSION a mano.
 * Con conexión siempre se ve lo último; lo guardado es solo el respaldo.
 *
 * Dos cachés:
 * - SHELL: los archivos de la app (html, css, js, fuentes, íconos). PRECACHE se
 *   baja al instalar, para que la primera vez sin conexión ya abra.
 *   backend/test/frontend-modulos.test.js controla que liste todo frontend/js
 *   y lo que carga index.html: un archivo nuevo que falte hace fallar npm test.
 * - DATOS: las respuestas 200 de los GET /api. La clave lleva el negocio de la
 *   pestaña (X-Nexo-Negocio), y sesion.js borra este caché en cada login,
 *   logout y 401: lo guardado es siempre de quien lo cargó. Al empleado ya le
 *   llega podado por el servidor (sin costos), así que tampoco se guardan.
 *   /api/auth/* no se guarda, salvo /api/auth/estado, que hace falta para
 *   arrancar sin conexión.
 *
 * Lo que sale de DATOS lleva la cabecera X-Nexo-Guardado-En (milisegundos):
 * sesion.js la ve y muestra el aviso "Sin conexión · lo cargado a las …".
 */

// Globales de un service worker (no de una página): eslint.config.mjs no tiene
// una zona para este archivo, así que se declaran acá.
/* global self, caches, fetch, URL, Headers, Request, Response, setTimeout, clearTimeout */

const VERSION = "v3";
const SHELL = `nexo-shell-${VERSION}`;
const DATOS = `nexo-datos-${VERSION}`;

// La API espera hasta acá antes de mostrar lo guardado (una red que existe
// pero no responde). El shell no tiene tope: mezclar un index.html viejo con
// un app.js nuevo, por una red lenta, rompería la pantalla.
const ESPERA_API_MS = 6000;

const PRECACHE = [
  "/app",
  "/manifest.webmanifest",
  "/css/styles.css",
  "/fonts/inter.woff2",
  "/img/iconos.svg",
  "/img/tiendanube.svg",
  "/img/mercadolibre.svg",
  "/img/mercadopago.svg",
  "/img/whatsapp.svg",
  "/img/gmail.svg",
  "/img/instagram.svg",
  "/img/app/icono-192.png",
  "/img/app/apple-touch-icon.png",
  "/img/logo/nexo-icono_negro_fondo-transparente.png",
  "/img/logo/nexo-icono_blanco_fondo-transparente.png",
  "/js/arranque.js",
  "/js/traductor.js",
  "/js/idioma/en.js",
  "/js/core/idioma.js",
  "/js/core/manual-en.js",
  "/js/sesion.js",
  "/js/app.js",
  "/js/alta.js",
  "/js/core/aceptacion.js",
  "/js/core/al-vender.js",
  "/js/core/api.js",
  "/js/core/balanza.js",
  "/js/core/ofertas.js",
  "/js/core/barra-inferior.js",
  "/js/core/buscar-ayuda.js",
  "/js/core/campos.js",
  "/js/core/canales.js",
  "/js/core/cobro-medio.js",
  "/js/core/codigo.js",
  "/js/core/combo.js",
  "/js/core/descarga-datos.js",
  "/js/core/comprobante.js",
  "/js/core/csv.js",
  "/js/core/descuento.js",
  "/js/core/mensajes.js",
  "/js/core/puntos.js",
  "/js/core/grados.js",
  "/js/core/menu.js",
  "/js/core/arrastrar.js",
  "/js/core/recordar.js",
  "/js/core/filtros.js",
  "/js/core/fiscal.js",
  "/js/core/formato.js",
  "/js/core/graficos.js",
  "/js/core/iconos.js",
  "/js/core/maestros.js",
  "/js/core/manual.js",
  "/js/core/marca.js",
  "/js/core/negocio.js",
  "/js/core/periodos.js",
  "/js/core/planilla.js",
  "/js/core/registro.js",
  "/js/core/router.js",
  "/js/core/seleccion.js",
  "/js/core/tema.js",
  "/js/core/tipos-negocio.js",
  "/js/core/ui.js",
  "/js/dominios/abonos.js",
  "/js/dominios/ayuda.js",
  "/js/dominios/configuracion.js",
  "/js/dominios/crm.js",
  "/js/dominios/cuenta-menu.js",
  "/js/dominios/cuentas-corrientes.js",
  "/js/dominios/gastos.js",
  "/js/dominios/negocios.js",
  "/js/dominios/perfil.js",
  "/js/dominios/plan.js",
  "/js/dominios/plataforma.js",
  "/js/dominios/baja.js",
  "/js/dominios/balanza.js",
  "/js/dominios/medios-cobro.js",
  "/js/dominios/como-te-cobran.js",
  "/js/dominios/sucursales.js",
  "/js/dominios/cierre.js",
  "/js/dominios/horarios.js",
  "/js/dominios/clases.js",
  "/js/dominios/ofertas.js",
  "/js/dominios/puntos.js",
  "/js/dominios/grados.js",
  "/js/dominios/menu.js",
  "/js/dominios/factura-compra.js",
  "/js/dominios/factura-electronica.js",
  "/js/dominios/pos.js",
  "/js/dominios/primeros-pasos.js",
  "/js/dominios/produccion.js",
  "/js/dominios/carga-inicial.js",
  "/js/dominios/socios-anteriores.js",
  "/js/dominios/importar.js",
  "/js/dominios/problema.js",
  "/js/dominios/socios.js",
  "/js/dominios/cuotas.js",
  "/js/dominios/entrada.js",
  "/js/dominios/notificaciones.js",
  "/js/dominios/tablero.js",
  "/js/dominios/mercado-libre.js",
  "/js/dominios/mercado-pago.js",
  "/js/dominios/tienda-nube.js",
  "/js/dominios/trabajos.js",
  "/js/dominios/usuarios.js",
  "/js/dominios/venta-online.js",
  "/js/dominios/lista-proveedor.js",
  "/js/dominios/whatsapp.js",
  "/js/dominios/gmail.js",
  "/js/dominios/mensajes.js",
];

// Satoshi no se versiona (su licencia no deja redistribuirla) y puede faltar:
// se intenta una por una, y si falta, los títulos caen a Inter como siempre.
const OPCIONALES = ["/fonts/satoshi-500.woff2", "/fonts/satoshi-700.woff2"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // no-cache: revalida contra el servidor en vez de tomar lo que tenga el
      // caché HTTP del navegador.
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "no-cache" })));
      await Promise.all(OPCIONALES.map((url) => cache.add(new Request(url, { cache: "no-cache" })).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const vigentes = new Set([SHELL, DATOS]);
      for (const nombre of await caches.keys()) {
        if (nombre.startsWith("nexo-") && !vigentes.has(nombre)) await caches.delete(nombre);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const pedido = event.request;
  if (pedido.method !== "GET") return;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    if (url.pathname.startsWith("/api/auth/") && url.pathname !== "/api/auth/estado") return;
    url.searchParams.set("__negocio", pedido.headers.get("X-Nexo-Negocio") ?? "");
    event.respondWith(redPrimero(event, pedido, url.href, DATOS, ESPERA_API_MS));
    return;
  }

  // Las páginas públicas (la landing en "/", privacidad) no se guardan: son de
  // quien todavía no usa Nexo, y antes de §100 toda navegación se guardaba como
  // la app, así que la landing la habría pisado. La app es siempre /app (con o
  // sin la barra final): el resto de la ruta va en el hash, que no llega acá.
  if (pedido.mode === "navigate") {
    if (url.pathname !== "/app" && url.pathname !== "/app/") return;
    event.respondWith(redPrimero(event, pedido, "/app", SHELL, null));
    return;
  }
  event.respondWith(redPrimero(event, pedido, pedido, SHELL, null));
});

/* ---------- Notificaciones (Web Push, hist. §146) ---------- */

// El aviso llega cifrado y el navegador lo entrega acá ya descifrado: un JSON
// con { titulo, cuerpo, url, etiqueta, urgente } (notificar() en server.js).
self.addEventListener("push", (event) => {
  let aviso;
  try {
    aviso = event.data?.json() ?? {};
  } catch {
    aviso = { titulo: "Nexo", cuerpo: event.data?.text() ?? "" };
  }
  event.waitUntil(
    self.registration.showNotification(aviso.titulo || "Nexo", {
      body: aviso.cuerpo || "",
      icon: "/img/app/icono-192.png",
      badge: "/img/logo/nexo-icono_blanco_fondo-transparente.png",
      tag: aviso.etiqueta || undefined,
      renotify: Boolean(aviso.etiqueta),
      requireInteraction: Boolean(aviso.urgente),
      data: { url: aviso.url || "/app" }
    }),
  );
});

// Tocar el aviso: la pestaña de Nexo que ya esté abierta va a esa pantalla
// sin recargar (dominios/notificaciones.js escucha el mensaje); si no hay
// ninguna, se abre.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destino = new URL(event.notification.data?.url || "/app", self.location.origin);
  event.waitUntil(
    (async () => {
      const abiertas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const app = abiertas.find((c) => new URL(c.url).pathname.startsWith("/app"));
      if (!app) return self.clients.openWindow(destino.href);
      app.postMessage({ nexo: "ir", hash: destino.hash });
      return app.focus();
    })(),
  );
});

// Pide a la red y guarda la copia. Si la red falla (o, con `espera`, tarda más
// que eso), devuelve lo guardado; si no hay nada guardado, lo que haga la red.
async function redPrimero(event, pedido, clave, nombreCache, espera) {
  const cache = await caches.open(nombreCache);
  const red = fetch(pedido).then(async (res) => {
    if (res.status === 200 && res.type === "basic") {
      await cache.put(clave, nombreCache === DATOS ? await conMarca(res.clone()) : res.clone());
    }
    return res;
  });
  // La copia se termina de guardar aunque ya se haya respondido con lo viejo.
  event.waitUntil(red.catch(() => {}));
  try {
    return await (espera ? antesDe(red, espera) : red);
  } catch {
    const guardada = await cache.match(clave);
    return guardada ?? red;
  }
}

function antesDe(promesa, ms) {
  return new Promise((resolver, rechazar) => {
    const reloj = setTimeout(() => rechazar(new Error("tiempo agotado")), ms);
    promesa.then(
      (valor) => {
        clearTimeout(reloj);
        resolver(valor);
      },
      (error) => {
        clearTimeout(reloj);
        rechazar(error);
      },
    );
  });
}

async function conMarca(res) {
  const cabeceras = new Headers(res.headers);
  cabeceras.set("X-Nexo-Guardado-En", String(Date.now()));
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: cabeceras });
}
