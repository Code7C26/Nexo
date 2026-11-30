// Saca las imágenes de Instagram (npm run carruseles, en redes/): una PNG de
// 1080 × 1440 por lámina (1080 × 1920 por historia), en carruseles/salida/.
// Las páginas son carruseles.html (los tres fijados, en carrusel-N/),
// contenido.html (las publicaciones, una carpeta cada una), historias.html y
// destacadas.html (las portadas cuadradas de 1080 × 1080, en .cuadrada).
// Las portadas de los fijados salen de .panorama, cortada en tres para que
// una al lado de la otra formen el logo.
//
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { servirRepo } from '../servidor.mjs';

const salida = join(dirname(fileURLToPath(import.meta.url)), 'salida');
const ANCHO = 1080;
const ALTO = 1440;
const PAGINAS = ['carruseles.html', 'contenido.html', 'historias.html', 'destacadas.html'];
const altoDe = (el) => (el.matches('.historia') ? 1920 : el.matches('.cuadrada') ? 1080 : 1440);

const servidor = await servirRepo();

// El Chrome de la compu: así no hace falta bajar el Chromium de Playwright.
const navegador = await chromium.launch({ channel: 'chrome' });
try {
  const pagina = await navegador.newPage({ viewport: { width: 3400, height: 1600 } });
  const faltan = [];
  pagina.on('response', (r) => r.status() >= 400 && faltan.push(r.url()));

  // Se borran las imágenes viejas y no la carpeta: abierta en el Explorador
  // de Windows, no se deja borrar.
  mkdirSync(salida, { recursive: true });
  for (const archivo of readdirSync(salida, { recursive: true })) {
    if (archivo.endsWith('.png')) rmSync(join(salida, archivo));
  }
  const guardar = async (archivo, clip) => {
    const destino = join(salida, archivo);
    mkdirSync(dirname(destino), { recursive: true });
    await pagina.screenshot({ path: destino, clip, fullPage: true });
  };

  // Con fullPage, el recorte va en coordenadas de la página entera, no de lo
  // que se ve.
  const enLaPagina = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
  };

  // Lo que se pasa del borde de abajo de su lámina (menos el margen) quedaría
  // cortado en la imagen sin que nadie lo note.
  const seCorta = (lamina) => {
    const abajo = lamina.getBoundingClientRect().bottom - 60;
    return [...lamina.children].some((hijo) => !hijo.matches('.cabeza, .desliza, .marca-final') && hijo.getBoundingClientRect().bottom > abajo + 1);
  };

  let total = 0;
  for (const archivoHtml of PAGINAS) {
    await pagina.goto(`${servidor.base}/redes/carruseles/${archivoHtml}`, { waitUntil: 'networkidle' });
    await pagina.evaluate(() => document.fonts.ready);
    if (faltan.length) throw new Error(`No cargó: ${faltan.join(', ')}`);

    // Las portadas: la panorámica cortada en tres.
    for (const panorama of await pagina.locator('.panorama').all()) {
      const caja = await panorama.evaluate(enLaPagina);
      const portadas = (await panorama.getAttribute('data-portadas')).split(' ');
      for (const [i, archivo] of portadas.entries()) {
        await guardar(archivo, { x: caja.x + i * ANCHO, y: caja.y, width: ANCHO, height: ALTO });
        total++;
      }
    }

    // El resto, una lámina (o una historia, o una portada) por imagen.
    for (const lamina of await pagina.locator('.lamina, .historia, .cuadrada').all()) {
      const archivo = await lamina.getAttribute('data-archivo');
      const { x, y, width, height } = await lamina.evaluate(enLaPagina);
      const alto = await lamina.evaluate(altoDe);
      if (width !== ANCHO || height !== alto) throw new Error(`${archivo} mide ${width} × ${height}`);
      if (await lamina.evaluate(seCorta)) console.warn(`Ojo: en ${archivo} algo se pasa del borde de abajo`);
      await guardar(archivo, { x, y, width, height });
      total++;
    }
  }
  console.log(`${total} imágenes en ${salida}`);
} finally {
  await navegador.close();
  servidor.cerrar();
}
